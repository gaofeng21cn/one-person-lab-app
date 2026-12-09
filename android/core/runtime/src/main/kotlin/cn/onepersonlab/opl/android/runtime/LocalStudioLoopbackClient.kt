package cn.onepersonlab.opl.android.runtime

import java.net.HttpURLConnection
import java.net.Proxy
import java.net.URI
import java.net.URL

data class LocalRemoteHarness(
    val id: String,
    val kind: String,
    val name: String,
    val mode: String,
    val online: Boolean,
    val enabled: Boolean,
    val statusDetail: String? = null,
)

data class LocalRemoteDevice(
    val id: String,
    val name: String,
    val lastSeenAtMillis: Long = 0L,
    val connected: Boolean? = null,
)

data class LocalRemoteAccessStatus(
    val status: String,
    val enabled: Boolean,
    val reasonCode: String? = null,
    val deviceCount: Int = 0,
    val hostMode: String? = null,
    val approvalMode: String = "auto",
    val harnesses: List<LocalRemoteHarness> = emptyList(),
    val devices: List<LocalRemoteDevice> = emptyList(),
)

data class LocalRemotePairing(
    val link: String,
    val fingerprint: String,
    val expiresAtMillis: Long,
)

/** In-memory credentials for this one authenticated loopback origin. */
class StudioWebSession internal constructor(
    val origin: String,
    val cookie: String,
    internal val csrf: String,
    internal val instanceGeneration: Long = 0L,
)

/** Talks exclusively to the local loopback opl-studio instance to authenticate WebUI sessions and manage Link access. */
object LocalStudioLoopbackClient {
    private const val MAX_RESPONSE_BYTES = 64 * 1024

    private data class CachedAdminSession(
        val port: Int,
        val password: String,
        val session: StudioWebSession,
    )

    private val adminSessionLock = Any()
    private var cachedAdminSession: CachedAdminSession? = null

    internal fun clearCachedAdminSession() {
        synchronized(adminSessionLock) { cachedAdminSession = null }
    }

    internal fun obtainAdminSession(
        port: Int,
        password: String,
        loginFn: (Int, String) -> StudioWebSession = { p, pw -> loginWebSession(p, pw) },
    ): StudioWebSession {
        synchronized(adminSessionLock) {
            val cached = cachedAdminSession
            if (cached != null && cached.port == port && cached.password == password) {
                return cached.session
            }
        }
        val fresh = loginFn(port, password)
        synchronized(adminSessionLock) {
            cachedAdminSession = CachedAdminSession(port, password, fresh)
        }
        return fresh
    }

    internal fun invalidateAdminSession(session: StudioWebSession) {
        synchronized(adminSessionLock) {
            if (cachedAdminSession?.session === session) {
                cachedAdminSession = null
            }
        }
    }

    internal fun withAdminResponse(
        port: Int,
        password: String,
        loginFn: (Int, String) -> StudioWebSession = { p, pw -> loginWebSession(p, pw) },
        call: (StudioWebSession) -> Response,
    ): Response {
        val first = obtainAdminSession(port, password, loginFn)
        val response = call(first)
        if (response.status != 401 && response.status != 403) return response
        invalidateAdminSession(first)
        val refreshed = obtainAdminSession(port, password, loginFn)
        return call(refreshed)
    }

    internal fun loginWebSession(port: Int, password: String, instanceGeneration: Long = 0L): StudioWebSession {
        require(port in 1..65535 && password.length >= 32)
        val origin = "http://127.0.0.1:$port"
        val login = request(origin, "/api/auth/login", "POST", body = jsonObject(
            "username" to jsonString("opl"), "password" to jsonString(password),
        ))
        require(login.status == 200) { "本机 Studio 登录失败（HTTP ${login.status}）。" }
        val cookie = login.headers["set-cookie"]?.substringBefore(';')
            ?.takeIf { it.length <= 4096 && it.matches(Regex("opl-studio-session=[A-Za-z0-9_-]+[.][A-Za-z0-9_-]+")) }
            ?: throw IllegalStateException("本机 Studio 未签发工作台会话。")
        val csrf = login.json().text("csrfToken")
        require(csrf.isNotBlank() && csrf.length <= 512 && csrf.none(Char::isISOControl))
        return StudioWebSession(origin, cookie, csrf, instanceGeneration)
    }

    fun readRemoteAccess(port: Int, password: String): LocalRemoteAccessStatus {
        val origin = "http://127.0.0.1:$port"
        val response = withAdminResponse(port, password) { session ->
            request(origin, "/api/link-management/devices", "GET", mapOf("cookie" to session.cookie))
        }
        require(response.status == 200) { "读取远程接入状态失败（HTTP ${response.status}）。" }
        return parseRemoteDevices(response.json())
    }

    fun setRemoteAccess(port: Int, password: String, enable: Boolean): LocalRemoteAccessStatus {
        val origin = "http://127.0.0.1:$port"
        val path = if (enable) "/api/link-management/enable" else "/api/link-management/disable"
        val response = withAdminResponse(port, password) { session ->
            request(origin, path, "POST", mapOf("cookie" to session.cookie, "x-csrf-token" to session.csrf), jsonObject())
        }
        require(response.status == 200) {
            val detail = runCatching { response.json()["error"]?.get("message")?.string }.getOrNull()
            detail ?: "切换本机远程接入失败（HTTP ${response.status}）。"
        }
        return runCatching { readRemoteAccess(port, password) }
            .getOrElse { parseRemoteInternetObject(response.json(), 0) }
    }

    fun reconnectRemoteAccess(port: Int, password: String): LocalRemoteAccessStatus {
        val origin = "http://127.0.0.1:$port"
        val response = withAdminResponse(port, password) { session ->
            request(
                origin,
                "/api/link-management/reconnect",
                "POST",
                mapOf("cookie" to session.cookie, "x-csrf-token" to session.csrf),
                jsonObject(),
            )
        }
        require(response.status == 200) { "重连本机远程服务失败（HTTP ${response.status}）。" }
        return runCatching { readRemoteAccess(port, password) }
            .getOrElse { parseRemoteInternetObject(response.json(), 0) }
    }

    fun createRemotePairing(port: Int, password: String): LocalRemotePairing {
        val origin = "http://127.0.0.1:$port"
        val response = withAdminResponse(port, password) { session ->
            request(
                origin,
                "/api/link-management/pair",
                "POST",
                mapOf("cookie" to session.cookie, "x-csrf-token" to session.csrf),
                jsonObject(),
            )
        }
        require(response.status == 200) {
            val detail = runCatching { response.json()["error"]?.get("message")?.string }.getOrNull()
            detail ?: "生成本机配对链接失败（HTTP ${response.status}）。"
        }
        val payload = response.json()
        val link = (payload["pairingURL"] ?: payload["url"] ?: payload["link"])?.string?.trim()
            ?.takeIf { it.startsWith("opllink://pair?", ignoreCase = true) }
            ?: throw IllegalStateException("本机 OPL App 未返回有效的配对链接。")
        val fingerprint = (payload["hostFingerprint"] ?: payload["fingerprint"])?.string?.trim().orEmpty()
        val expiresAtMillis = parseTimestampMillis(payload["expiresAt"])
        return LocalRemotePairing(link = link, fingerprint = fingerprint, expiresAtMillis = expiresAtMillis)
    }

    fun setRemoteHarnesses(port: Int, password: String, harnesses: List<String>): LocalRemoteAccessStatus {
        val origin = "http://127.0.0.1:$port"
        val response = withAdminResponse(port, password) { session ->
            request(
                origin = origin,
                path = "/api/link-management/harnesses",
                method = "POST",
                headers = mapOf("cookie" to session.cookie, "x-csrf-token" to session.csrf),
                body = jsonObject("harnesses" to JsonValue.Array(harnesses.map(::jsonString))),
            )
        }
        require(response.status == 200) {
            val detail = runCatching { response.json()["error"]?.get("message")?.string }.getOrNull()
            detail ?: "更新远控工具开关失败（HTTP ${response.status}）。"
        }
        return runCatching { readRemoteAccess(port, password) }
            .getOrElse { parseRemoteDevices(response.json()) }
    }

    fun setRemoteApprovalMode(port: Int, password: String, approvalMode: String): LocalRemoteAccessStatus {
        val normalized = if (approvalMode.trim().lowercase() == "manual") "manual" else "auto"
        val origin = "http://127.0.0.1:$port"
        val response = withAdminResponse(port, password) { session ->
            request(
                origin = origin,
                path = "/api/link-management/preferences",
                method = "POST",
                headers = mapOf("cookie" to session.cookie, "x-csrf-token" to session.csrf),
                body = jsonObject("approvalMode" to jsonString(normalized)),
            )
        }
        require(response.status == 200) {
            val detail = runCatching { response.json()["error"]?.get("message")?.string }.getOrNull()
            detail ?: "更新远控审批策略失败（HTTP ${response.status}）。"
        }
        return runCatching { readRemoteAccess(port, password) }
            .getOrElse { parseRemoteDevices(response.json()) }
    }

    fun revokeRemoteDevice(port: Int, password: String, deviceId: String): LocalRemoteAccessStatus {
        require(deviceId.isNotBlank()) { "设备 ID 不能为空。" }
        val origin = "http://127.0.0.1:$port"
        val response = withAdminResponse(port, password) { session ->
            request(
                origin = origin,
                path = "/api/link-management/revoke",
                method = "POST",
                headers = mapOf("cookie" to session.cookie, "x-csrf-token" to session.csrf),
                body = jsonObject("id" to jsonString(deviceId.trim())),
            )
        }
        require(response.status == 200) {
            val detail = runCatching { response.json()["error"]?.get("message")?.string }.getOrNull()
            detail ?: "断开远控设备失败（HTTP ${response.status}）。"
        }
        return runCatching { readRemoteAccess(port, password) }
            .getOrElse { parseRemoteDevices(response.json()) }
    }

    fun loginGatewayAccount(
        port: Int,
        password: String,
        email: String,
        accountPassword: String,
    ): LocalRemoteAccessStatus {
        require(email.isNotBlank() && accountPassword.isNotEmpty()) { "请输入 OPL 账号邮箱与密码。" }
        val origin = "http://127.0.0.1:$port"
        val response = withAdminResponse(port, password) { session ->
            request(
                origin = origin,
                path = "/api/opl-runtime/gateway-account-login",
                method = "POST",
                headers = mapOf("cookie" to session.cookie, "x-csrf-token" to session.csrf),
                body = jsonObject("email" to jsonString(email.trim()), "password" to jsonString(accountPassword)),
                readTimeoutMs = 30_000,
            )
        }
        require(response.status == 200) {
            val detail = runCatching {
                val err = response.json()
                err["error"]?.get("message")?.string
                    ?: err["errorCode"]?.string
                    ?: err["message"]?.string
            }.getOrNull()
            android.util.Log.w("OplApp", "Local gateway login HTTP ${response.status}: $detail")
            detail ?: "本机登录 OPL 账号失败（HTTP ${response.status}）。"
        }
        val payload = runCatching { response.json() }.getOrNull()
        val ok = payload?.get("ok")?.boolean == true || payload?.get("stateRefreshRequired")?.boolean == true
        if (!ok) {
            val errCode = payload?.get("errorCode")?.string
                ?: payload?.get("error")?.get("message")?.string
                ?: payload?.get("message")?.string
                ?: "unknown"
            android.util.Log.w("OplApp", "Local gateway login rejected: code=$errCode")
            throw IllegalStateException("未能完成 OPL 账号登录（$errCode）。")
        }
        runCatching {
            val activate = withAdminResponse(port, password) { session ->
                request(
                    origin = origin,
                    path = "/api/opl/action",
                    method = "POST",
                    headers = mapOf("cookie" to session.cookie, "x-csrf-token" to session.csrf),
                    body = jsonObject(
                        "actionId" to jsonString("gateway_account_use_for_model_access"),
                        "dryRun" to JsonValue.Bool(false),
                    ),
                    readTimeoutMs = 30_000,
                )
            }
            android.util.Log.i("OplApp", "Local gateway model activation HTTP ${activate.status}")
        }.onFailure { err ->
            android.util.Log.w("OplApp", "Local gateway model activation warning: ${err.message}")
        }
        var status = readRemoteAccess(port, password)
        repeat(3) {
            if (status.status !in setOf("account_required", "connecting", "reconnecting") &&
                status.reasonCode != "account_required"
            ) return status
            Thread.sleep(1_500)
            status = readRemoteAccess(port, password)
        }
        return status
    }

    internal fun parseRemoteDevices(value: JsonValue): LocalRemoteAccessStatus {
        val rawDevices = (value["devices"] as? JsonValue.Array)?.values.orEmpty()
        val parsedDevices = rawDevices.mapNotNull { entry ->
            val id = (entry["id"] ?: entry["deviceId"])?.string?.trim().orEmpty()
            val name = (entry["name"] ?: entry["deviceName"] ?: entry["label"])?.string?.trim()
                ?.takeIf { it.isNotEmpty() } ?: id
            if (id.isEmpty() && name.isEmpty()) return@mapNotNull null
            LocalRemoteDevice(
                id = id,
                name = name,
                lastSeenAtMillis = parseTimestampMillis(entry["lastSeenAt"] ?: entry["pairedAt"]),
                connected = entry["connected"]?.boolean,
            )
        }
        val harnesses = ((value["harnesses"] as? JsonValue.Array)?.values.orEmpty()).mapNotNull { entry ->
            val id = entry["id"]?.string?.trim().orEmpty()
            if (id.isEmpty()) return@mapNotNull null
            LocalRemoteHarness(
                id = id,
                kind = entry["kind"]?.string?.trim().orEmpty().ifEmpty { id },
                name = entry["name"]?.string?.trim().orEmpty().ifEmpty { id },
                mode = entry["mode"]?.string?.trim().orEmpty().ifEmpty { "readwrite" },
                online = entry["online"]?.boolean == true,
                enabled = entry["enabled"]?.boolean ?: true,
                statusDetail = entry["statusDetail"]?.string?.trim()?.takeIf { it.isNotEmpty() },
            )
        }
        val hostMode = value["hostMode"]?.string?.trim()?.takeIf { it.isNotEmpty() }
        val approvalMode = value["approvalMode"]?.string?.trim()?.lowercase()
            ?.takeIf { it == "auto" || it == "manual" } ?: "auto"
        val internet = value["internet"]
        return parseRemoteInternetObject(
            internet = internet,
            deviceCount = maxOf(rawDevices.size, parsedDevices.size),
            hostMode = hostMode,
            approvalMode = approvalMode,
            harnesses = harnesses,
            devices = parsedDevices,
        )
    }

    private fun parseRemoteInternetObject(
        internet: JsonValue?,
        deviceCount: Int,
        hostMode: String? = null,
        approvalMode: String = "auto",
        harnesses: List<LocalRemoteHarness> = emptyList(),
        devices: List<LocalRemoteDevice> = emptyList(),
    ): LocalRemoteAccessStatus {
        val status = internet?.get("status")?.string?.trim().orEmpty().ifEmpty { "disabled" }
        val enabled = internet?.get("enabled")?.boolean ?: (status !in setOf("disabled", "off"))
        val reason = internet?.get("reasonCode")?.string?.trim()?.takeIf { it.isNotEmpty() }
        return LocalRemoteAccessStatus(
            status = status,
            enabled = enabled,
            reasonCode = reason,
            deviceCount = deviceCount,
            hostMode = hostMode,
            approvalMode = approvalMode,
            harnesses = harnesses,
            devices = devices,
        )
    }

    private fun parseTimestampMillis(raw: JsonValue?): Long = when (raw) {
        is JsonValue.Number -> runCatching { raw.value.toLong() }.getOrDefault(0L)
        is JsonValue.StringValue -> runCatching { java.time.Instant.parse(raw.value).toEpochMilli() }.getOrDefault(0L)
        else -> 0L
    }

    private fun request(
        origin: String,
        path: String,
        method: String,
        headers: Map<String, String> = emptyMap(),
        body: JsonValue.Object? = null,
        readTimeoutMs: Int = 10_000,
    ): Response {
        require(path in API_PATHS)
        require(method in setOf("GET", "POST"))
        val uri = URI(origin)
        require(uri.scheme == "http" && uri.host == "127.0.0.1" && uri.port in 1..65535 &&
            uri.rawUserInfo == null && uri.rawPath.isEmpty() && uri.rawQuery == null && uri.rawFragment == null)
        val connection = (URL(origin + path).openConnection(Proxy.NO_PROXY) as HttpURLConnection).apply {
            connectTimeout = 3_000
            readTimeout = readTimeoutMs
            instanceFollowRedirects = false
            requestMethod = method
            setRequestProperty("accept", "application/json")
            headers.forEach { (name, value) -> setRequestProperty(name, value) }
            if (body != null) {
                doOutput = true
                setRequestProperty("content-type", "application/json")
            }
        }
        try {
            if (body != null) connection.outputStream.use { it.write(JsonCodec.encode(body)) }
            val status = connection.responseCode
            val source = if (status in 200..399) connection.inputStream else connection.errorStream
            val bytes = source?.use { input ->
                val output = java.io.ByteArrayOutputStream()
                val buffer = ByteArray(8 * 1024)
                while (true) {
                    val count = input.read(buffer)
                    if (count < 0) break
                    require(count <= MAX_RESPONSE_BYTES - output.size()) { "本机 OPL App 响应超过大小限制。" }
                    output.write(buffer, 0, count)
                }
                output.toByteArray()
            } ?: ByteArray(0)
            return Response(status, connection.headerFields.entries
                .filter { it.key != null && it.value.size == 1 }
                .associate { it.key!!.lowercase() to it.value.single() }, bytes)
        } finally {
            connection.disconnect()
        }
    }

    internal data class Response(val status: Int, val headers: Map<String, String>, val body: ByteArray) {
        fun json(): JsonValue = JsonCodec.decode(body, MAX_RESPONSE_BYTES)
    }

    private val API_PATHS = setOf(
        "/api/auth/login",
        "/api/link-management/devices",
        "/api/link-management/enable",
        "/api/link-management/disable",
        "/api/link-management/reconnect",
        "/api/link-management/pair",
        "/api/link-management/revoke",
        "/api/link-management/harnesses",
        "/api/link-management/preferences",
        "/api/opl-runtime/gateway-account-login",
        "/api/opl/action",
    )
}

private fun jsonObject(vararg pairs: Pair<String, JsonValue>) = JsonValue.Object(pairs.toMap())
private fun jsonString(value: String) = JsonValue.StringValue(value)
private fun JsonValue.text(key: String): String =
    this[key]?.string ?: throw JsonWireException("Missing local Studio field: $key")
