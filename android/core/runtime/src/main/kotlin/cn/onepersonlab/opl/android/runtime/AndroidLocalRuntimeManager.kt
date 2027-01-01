package cn.onepersonlab.opl.android.runtime

import android.app.ActivityManager
import android.content.Context
import android.os.Build
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.nio.file.Files
import java.nio.file.LinkOption
import java.security.SecureRandom
import java.util.Base64
import java.util.concurrent.CopyOnWriteArraySet
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong

enum class LocalRuntimeStatus {
    NOT_INSTALLED,
    VERIFIED,
    RUNNING,
    FAILED,
}

data class LocalRuntimeSnapshot(
    val status: LocalRuntimeStatus,
    val detail: String,
    val version: String? = null,
    val port: Int? = null,
    val seccompAccelerated: Boolean? = null,
    val previousVersion: String? = null,
)

/** Android lifecycle owner for the signed Studio/PRoot runtime (`One Person Lab Android`). */
class AndroidLocalRuntimeManager(context: Context) {
    private val applicationContext = context.applicationContext
    private val installStore = RuntimeInstallStore(File(applicationContext.filesDir, "local-runtime"))
    private val etcDir = File(applicationContext.filesDir, "local-host/etc")
    private val lastAutoReconnectAtMillis = AtomicLong(0L)
    private val dnsSync = LocalRuntimeDnsSync(
        applicationContext,
        etcDir,
        preferIpv4Only = false,
        onNetworkChanged = ::scheduleDebouncedRemoteReconnect,
    )
    private var process: Process? = null
    private var port: Int? = null
    private var instanceGeneration = 0L
    private var seccompSupported: Boolean? = null
    @Volatile private var stoppingByUser = false
    private val perfPrefs by lazy {
        runCatching { applicationContext.getSharedPreferences("opl_runtime_perf", Context.MODE_PRIVATE) }.getOrNull()
    }
    private val snapshotListeners = CopyOnWriteArraySet<(LocalRuntimeSnapshot) -> Unit>()
    private var current = LocalRuntimeSnapshot(LocalRuntimeStatus.NOT_INSTALLED, "尚未安装已验签的 Linux ARM64 运行环境。")
    private val outputLock = Any()
    private val recentOutput = ArrayDeque<String>(MAX_OUTPUT_LINES)

    @Synchronized
    fun snapshot(): LocalRuntimeSnapshot = current

    fun addSnapshotListener(listener: (LocalRuntimeSnapshot) -> Unit): () -> Unit {
        snapshotListeners.add(listener)
        listener(snapshot())
        return { snapshotListeners.remove(listener) }
    }

    private fun publishSnapshot(next: LocalRuntimeSnapshot): LocalRuntimeSnapshot {
        if (next == current) return next
        current = next
        snapshotListeners.forEach { listener -> runCatching { listener(next) } }
        return next
    }

    @Synchronized
    fun activeManifest(): AndroidRuntimeArtifactVerifier.Manifest? =
        runCatching { installStore.active()?.manifest }.getOrNull()

    @Synchronized
    fun previousVersion(): String? = runCatching { installStore.previousVersion() }.getOrNull()

    @Synchronized
    fun instanceGeneration(): Long = instanceGeneration

    fun readRecentOutput(): List<String> = synchronized(outputLock) { recentOutput.toList() }

    private fun recordOutput(rawLine: String) {
        val sanitized = sanitizeLogLine(rawLine)
        if (sanitized.isEmpty()) return
        synchronized(outputLock) {
            if (recentOutput.size >= MAX_OUTPUT_LINES) recentOutput.removeFirst()
            recentOutput.addLast(sanitized)
        }
    }

    fun openWorkbenchSession(): StudioWebSession {
        val (expectedPort, password, gen) = runningSessionTarget()
        return LocalStudioLoopbackClient.loginWebSession(expectedPort, password, gen)
    }

    @Synchronized
    fun isWorkbenchActive(session: StudioWebSession): Boolean = process?.isAlive == true &&
        current.status == LocalRuntimeStatus.RUNNING && session.origin == "http://127.0.0.1:$port" &&
        session.instanceGeneration == instanceGeneration

    fun remoteAccessStatus(): LocalRemoteAccessStatus {
        val (expectedPort, password) = runningAdminCredentials()
        return LocalStudioLoopbackClient.readRemoteAccess(expectedPort, password)
    }

    fun setRemoteAccess(enable: Boolean): LocalRemoteAccessStatus {
        val (expectedPort, password) = runningAdminCredentials()
        return LocalStudioLoopbackClient.setRemoteAccess(expectedPort, password, enable)
    }

    fun reconnectRemoteAccess(): LocalRemoteAccessStatus {
        val (expectedPort, password) = runningAdminCredentials()
        return LocalStudioLoopbackClient.reconnectRemoteAccess(expectedPort, password)
    }

    fun createRemotePairing(): LocalRemotePairing {
        val (expectedPort, password) = runningAdminCredentials()
        return LocalStudioLoopbackClient.createRemotePairing(expectedPort, password)
    }

    fun loginGatewayAccount(email: String, accountPassword: String): LocalRemoteAccessStatus {
        val (expectedPort, password) = runningAdminCredentials()
        return LocalStudioLoopbackClient.loginGatewayAccount(expectedPort, password, email, accountPassword)
    }

    fun setRemoteHarnesses(harnesses: List<String>): LocalRemoteAccessStatus {
        val (expectedPort, password) = runningAdminCredentials()
        return LocalStudioLoopbackClient.setRemoteHarnesses(expectedPort, password, harnesses)
    }

    fun setRemoteApprovalMode(approvalMode: String): LocalRemoteAccessStatus {
        val (expectedPort, password) = runningAdminCredentials()
        return LocalStudioLoopbackClient.setRemoteApprovalMode(expectedPort, password, approvalMode)
    }

    fun revokeRemoteDevice(deviceId: String): LocalRemoteAccessStatus {
        val (expectedPort, password) = runningAdminCredentials()
        return LocalStudioLoopbackClient.revokeRemoteDevice(expectedPort, password, deviceId)
    }

    private fun scheduleDebouncedRemoteReconnect() {
        if (snapshot().status != LocalRuntimeStatus.RUNNING) return
        val now = System.currentTimeMillis()
        val previous = lastAutoReconnectAtMillis.get()
        if (!shouldTriggerDebouncedReconnect(now, previous)) return
        if (!lastAutoReconnectAtMillis.compareAndSet(previous, now)) return
        Thread({
            val remote = runCatching { remoteAccessStatus() }.getOrNull()
            if (remote?.enabled == true && remote.reasonCode != "account_required") {
                runCatching { reconnectRemoteAccess() }
            }
        }, "opl-link-net-reconnect").apply {
            isDaemon = true
            start()
        }
    }

    private fun runningSessionTarget(): Triple<Int, String, Long> {
        val (expectedPort, gen) = synchronized(this) {
            val portValue = checkNotNull(port) { "本机内核尚未启动。" }
            check(process?.isAlive == true && current.status == LocalRuntimeStatus.RUNNING) { "本机内核未在运行。" }
            portValue to instanceGeneration
        }
        val password = File(applicationContext.filesDir, "local-host/data/.opl-studio/webui-password")
            .readText(Charsets.US_ASCII).trim()
        return Triple(expectedPort, password, gen)
    }

    private fun runningAdminCredentials(): Pair<Int, String> {
        val (expectedPort, password, _) = runningSessionTarget()
        return expectedPort to password
    }

    @Synchronized
    fun install(
        manifest: ByteArray,
        signature: ByteArray,
        archive: File,
        moveSource: Boolean = false,
    ): LocalRuntimeSnapshot {
        require(process?.isAlive != true) { "停止本机内核后才能升级运行环境" }
        return try {
            val installed = installStore.install(manifest, signature, archive, moveSource = moveSource)
            publishSnapshot(
                LocalRuntimeSnapshot(
                    status = LocalRuntimeStatus.VERIFIED,
                    detail = "运行环境已验签并安装到应用私有目录。",
                    version = installed.manifest.studioVersion,
                    previousVersion = installStore.previousVersion(),
                ),
            )
        } catch (error: Throwable) {
            publishSnapshot(
                LocalRuntimeSnapshot(
                    status = LocalRuntimeStatus.FAILED,
                    detail = "运行环境安装失败：${error.message ?: error::class.java.simpleName}",
                    previousVersion = previousVersion(),
                ),
            )
        }
    }

    @Synchronized
    fun rollback(): LocalRuntimeSnapshot {
        require(process?.isAlive != true) { "停止本机内核后才能回滚运行环境" }
        val rolledBack = installStore.rollback()
        return if (rolledBack != null) {
            publishSnapshot(
                LocalRuntimeSnapshot(
                    status = LocalRuntimeStatus.VERIFIED,
                    detail = "已回滚到上一个已验签版本 v${rolledBack.manifest.studioVersion}。",
                    version = rolledBack.manifest.studioVersion,
                    previousVersion = installStore.previousVersion(),
                ),
            )
        } else {
            refresh()
        }
    }

    @Synchronized
    fun refresh(): LocalRuntimeSnapshot {
        val running = process
        val prev = previousVersion()
        if (running?.isAlive == true) {
            return publishSnapshot(
                LocalRuntimeSnapshot(
                    LocalRuntimeStatus.RUNNING,
                    "本机 OPL App 内核正在运行。",
                    current.version,
                    port,
                    seccompSupported,
                    prev,
                ),
            )
        }
        dnsSync.close()
        process = null
        port = null
        val next = try {
            val installed = installStore.active()
            if (installed == null) {
                LocalRuntimeSnapshot(LocalRuntimeStatus.NOT_INSTALLED, "尚未安装已验签的 Linux ARM64 运行环境。", previousVersion = prev)
            } else {
                LocalRuntimeSnapshot(LocalRuntimeStatus.VERIFIED, "运行环境已验签，正在准备启动。", installed.manifest.studioVersion, previousVersion = prev)
            }
        } catch (error: Throwable) {
            LocalRuntimeSnapshot(LocalRuntimeStatus.FAILED, "运行环境校验失败：${error.message ?: error::class.java.simpleName}", previousVersion = prev)
        }
        return publishSnapshot(next)
    }

    @Synchronized
    fun start(): LocalRuntimeSnapshot {
        if (process?.isAlive == true) return refresh()
        stoppingByUser = false
        instanceGeneration++
        synchronized(outputLock) { recentOutput.clear() }
        val prev = previousVersion()
        val installed = try {
            installStore.active()
        } catch (error: Throwable) {
            return publishSnapshot(LocalRuntimeSnapshot(LocalRuntimeStatus.FAILED, "运行环境校验失败：${error.message ?: error::class.java.simpleName}", previousVersion = prev))
        } ?: run {
            return publishSnapshot(LocalRuntimeSnapshot(LocalRuntimeStatus.NOT_INSTALLED, "尚未安装已验签的 Linux ARM64 运行环境。", previousVersion = prev))
        }
        val native = try {
            LocalNativeRuntimeFiles.ensure(applicationContext)
        } catch (error: Throwable) {
            return publishSnapshot(LocalRuntimeSnapshot(LocalRuntimeStatus.FAILED, "无法准备本机 PRoot 依赖：${error.message ?: error::class.java.simpleName}", installed.manifest.studioVersion, previousVersion = prev))
        }
        val proot = File(native, "libproot.so")
        val loader = File(native, "libloader.so")
        if (!proot.isFile || !loader.isFile) {
            return publishSnapshot(
                LocalRuntimeSnapshot(
                    LocalRuntimeStatus.FAILED,
                    "安装包缺少 PRoot 启动器（libproot.so/libloader.so）。",
                    installed.manifest.studioVersion,
                    previousVersion = prev,
                ),
            )
        }
        var startedProcess: Process? = null
        return try {
            val data = File(applicationContext.filesDir, "local-host/data").also { require(it.mkdirs() || it.isDirectory) }
            GUEST_XDG_SUBDIRS.forEach { rel -> File(data, rel).mkdirs() }
            File(data, ".opl-studio/node-compile-cache").mkdirs()
            val projects = workspaceForStudio()
            val temporary = File(applicationContext.cacheDir, "local-host/tmp").also { require(it.mkdirs() || it.isDirectory) }
            prepareGuestMounts(installed.rootfs)
            dnsSync.start()
            rotateSecret(data, "webui-password")
            rotateSecret(data, "webui-session-secret")
            val seccompCacheKey = "seccomp:${Build.FINGERPRINT}:${installed.manifest.artifactSha256}"
            val cachedSeccomp = perfPrefs?.let { prefs ->
                if (prefs.contains(seccompCacheKey)) prefs.getBoolean(seccompCacheKey, true) else null
            }
            val useSeccomp = seccompSupported ?: cachedSeccomp
                ?: probeSeccomp(proot, loader, native, installed.rootfs, temporary).also { probed ->
                    runCatching { perfPrefs?.edit()?.putBoolean(seccompCacheKey, probed)?.apply() }
                }
            seccompSupported = useSeccomp
            val maxOldSpaceMb = resolvedNodeMaxOldSpaceMb()
            val uvThreadPoolSize = Runtime.getRuntime().availableProcessors().coerceIn(4, 8).toString()
            // --link2symlink emulates hard-link(2) (denied by Android SELinux) so gateway locks & Codex instruction saves succeed.
            val command = listOf(
                proot.absolutePath,
                "--kill-on-exit",
                "--link2symlink",
                "-r", installed.rootfs.absolutePath,
                "-b", "${data.absolutePath}:/data",
                "-b", "${projects.absolutePath}:/projects",
                "-b", "${dnsSync.resolvConfFile.absolutePath}:/etc/resolv.conf",
                "-b", "${dnsSync.hostsFile.absolutePath}:/etc/hosts",
                "-b", "/dev:/dev",
                "-b", "/proc:/proc",
                "-b", "${temporary.absolutePath}:/tmp",
                "-w", "/",
                "/usr/bin/dash", "-c", STUDIO_SUPERVISOR, "opl-supervisor",
                installed.manifest.entrypoint,
            )
            val environment = linkedMapOf(
                "PROOT_TMP_DIR" to temporary.absolutePath,
                "PROOT_LOADER" to loader.absolutePath,
                "LD_LIBRARY_PATH" to native.absolutePath,
            ).apply {
                putAll(buildGuestDirectoryEnvironment("/data"))
                putAll(
                    linkedMapOf(
                        "TMPDIR" to "/tmp",
                        "PATH" to "/data/.local/state/opl/runtime/current/bin:/opt/opl-framework/bin:/opt/codex/bin:/opt/agy/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
                        "NODE_COMPILE_CACHE" to "/data/.opl-studio/node-compile-cache",
                        "NODE_OPTIONS" to "--max-old-space-size=$maxOldSpaceMb",
                        "UV_THREADPOOL_SIZE" to uvThreadPoolSize,
                        "MALLOC_ARENA_MAX" to "2",
                        "OPL_HEADLESS_HOST" to "127.0.0.1",
                        "OPL_HEADLESS_PORT" to "0",
                        "OPL_LINK_ALLOW_LOOPBACK_HTTP" to "1",
                        "OPL_LINK_HOST_NAME" to localHostName(),
                        "OPL_LINK_HOST_PLATFORM" to "android",
                        // Unify engine slot resolution & 4-layer modular OTA with Desktop (OPL_RUNTIME_ROOT first, /opt/* seed fallback).
                        "OPL_CODEX_RUNTIME_SOURCE" to "opl_managed_current",
                        "OPL_AGY_RUNTIME_SOURCE" to "opl_managed_current",
                        "OPL_AGY_BIN" to "/opt/agy/bin/agy",
                        "OPL_FULL_RUNTIME_HOME" to "/opt/opl/full-seed",
                        "OPL_STUDIO_MANAGED_UPDATES" to "1",
                        "OPL_HEADLESS_ALLOW_SELF_RESTART" to "1",
                        "DOTNET_SYSTEM_GLOBALIZATION_INVARIANT" to "1",
                        "OPL_WEBUI_PASSWORD_FILE" to "/data/.opl-studio/webui-password",
                        "OPL_WEBUI_SESSION_SECRET_FILE" to "/data/.opl-studio/webui-session-secret",
                        "SSL_CERT_FILE" to "/etc/ssl/certs/ca-certificates.crt",
                    ),
                )
            }
            if (!useSeccomp) environment["PROOT_NO_SECCOMP"] = "1"
            val started = ProcessBuilder(command).apply {
                directory(applicationContext.filesDir)
                redirectErrorStream(true)
                environment().clear()
                environment().putAll(environment)
            }.start()
            startedProcess = started
            process = started
            val detectedPort = awaitReportedPort(started)
            port = detectedPort
            publishSnapshot(
                LocalRuntimeSnapshot(
                    LocalRuntimeStatus.RUNNING,
                    "本机 OPL App 已在回环地址启动" + if (useSeccomp) "（seccomp 加速）。" else "。",
                    installed.manifest.studioVersion,
                    detectedPort,
                    useSeccomp,
                    prev,
                ),
            )
        } catch (error: Throwable) {
            startedProcess?.let { started -> stopProcess(started) }
            dnsSync.close()
            process = null
            port = null
            publishSnapshot(
                LocalRuntimeSnapshot(
                    LocalRuntimeStatus.FAILED,
                    "本机内核启动失败：${error.message ?: error::class.java.simpleName}",
                    installed.manifest.studioVersion,
                    seccompAccelerated = seccompSupported,
                    previousVersion = prev,
                ),
            )
        }
    }

    fun health(publishFailure: Boolean = true): LocalRuntimeSnapshot {
        val (running, currentPort, gen, baselineSnapshot) = synchronized(this) {
            val activeProcess = process
            val activePort = port
            if (activeProcess?.isAlive != true || activePort == null) return refresh()
            HealthTarget(activeProcess, activePort, instanceGeneration, current)
        }
        return try {
            val connection = (URL("http://127.0.0.1:$currentPort/healthz").openConnection() as HttpURLConnection).apply {
                connectTimeout = 3_500
                readTimeout = 3_500
                instanceFollowRedirects = false
                requestMethod = "GET"
            }
            val code = connection.responseCode
            connection.disconnect()
            require(code in 200..299) { "Studio health check returned HTTP $code" }
            synchronized(this) {
                if (process !== running || instanceGeneration != gen || current.status != LocalRuntimeStatus.RUNNING) {
                    return current
                }
                publishSnapshot(current.copy(detail = "本机 OPL App 健康检查通过。"))
            }
        } catch (error: Throwable) {
            val failure = baselineSnapshot.copy(
                status = LocalRuntimeStatus.FAILED,
                detail = "本机内核健康检查失败：${error.message ?: error::class.java.simpleName}",
            )
            if (!publishFailure) return failure
            synchronized(this) {
                if (process !== running || instanceGeneration != gen) return current
                publishSnapshot(
                    current.copy(
                        status = LocalRuntimeStatus.FAILED,
                        detail = failure.detail,
                    ),
                )
            }
        }
    }

    private data class HealthTarget(
        val process: Process,
        val port: Int,
        val generation: Long,
        val baselineSnapshot: LocalRuntimeSnapshot,
    )

    @Synchronized
    fun stop(expectedGeneration: Long? = null): LocalRuntimeSnapshot {
        if (expectedGeneration != null && expectedGeneration != instanceGeneration) {
            return current
        }
        stoppingByUser = true
        val running = process
        if (running != null) instanceGeneration++
        running?.let(::stopProcess)
        dnsSync.close()
        process = null
        port = null
        return refresh()
    }

    @Synchronized
    fun uninstall(): LocalRuntimeSnapshot {
        stop()
        installStore.uninstall()
        return refresh()
    }

    private fun prepareGuestMounts(rootfs: File) {
        listOf("data", "projects", "dev", "proc", "tmp", "etc").forEach {
            val directory = File(rootfs, it)
            require(directory.mkdirs() || directory.isDirectory) { "Cannot create guest mount $it" }
        }
        listOf("resolv.conf", "hosts").forEach { targetName ->
            val target = File(rootfs, "etc/$targetName")
            if (Files.isSymbolicLink(target.toPath())) {
                Files.deleteIfExists(target.toPath())
            }
            if (!target.exists()) target.createNewFile()
        }
    }

    private fun probeSeccomp(
        proot: File,
        loader: File,
        native: File,
        rootfs: File,
        temporary: File,
    ): Boolean = runCatching {
        val probe = ProcessBuilder(
            proot.absolutePath,
            "--kill-on-exit",
            "-r", rootfs.absolutePath,
            "-b", "/dev:/dev",
            "-b", "/proc:/proc",
            "-b", "${temporary.absolutePath}:/tmp",
            "-w", "/",
            "/usr/bin/dash", "-c", "echo ok",
        ).apply {
            directory(applicationContext.filesDir)
            redirectErrorStream(true)
            environment().clear()
            environment()["PROOT_TMP_DIR"] = temporary.absolutePath
            environment()["PROOT_LOADER"] = loader.absolutePath
            environment()["LD_LIBRARY_PATH"] = native.absolutePath
            environment()["PATH"] = "/usr/bin:/bin"
        }.start()
        val finished = probe.waitFor(5, TimeUnit.SECONDS)
        if (!finished) {
            probe.destroyForcibly()
            false
        } else {
            probe.exitValue() == 0
        }
    }.getOrDefault(false)

    private fun localHostName(): String {
        val manufacturer = Build.MANUFACTURER.orEmpty().trim().filter { !it.isISOControl() }
        val model = Build.MODEL.orEmpty().trim().filter { !it.isISOControl() }
        val combined = when {
            model.isEmpty() -> "Android 平板"
            manufacturer.isNotEmpty() && !model.startsWith(manufacturer, ignoreCase = true) -> "$manufacturer $model"
            else -> model
        }.take(64)
        return combined.ifEmpty { "One Person Lab Android" }
    }

    private fun workspaceForStudio(): File {
        val workspace = LocalWorkspace.root(applicationContext)
        val previous = File(applicationContext.filesDir, "local-host/projects")
        if (previous.exists()) {
            require(!Files.isSymbolicLink(previous.toPath()) && previous.isDirectory)
            val entries = requireNotNull(previous.list()) { "无法读取旧版工作区" }
            if (entries.isNotEmpty()) {
                var name = "从旧版本恢复的项目"
                var counter = 1
                while (Files.exists(File(workspace, name).toPath(), LinkOption.NOFOLLOW_LINKS)) {
                    name = "从旧版本恢复的项目-${counter++}"
                }
                Files.move(previous.toPath(), File(workspace, name).toPath())
            }
        }
        return workspace
    }

    private fun rotateSecret(data: File, name: String) {
        val directory = File(data, ".opl-studio").also { require(it.mkdirs() || it.isDirectory) }
        require(!Files.isSymbolicLink(directory.toPath()))
        val temporary = File.createTempFile(".new-secret-", null, directory)
        try {
            val bytes = ByteArray(48).also(SecureRandom()::nextBytes)
            temporary.writeText(Base64.getEncoder().encodeToString(bytes) + "\n", Charsets.US_ASCII)
            android.system.Os.chmod(temporary.absolutePath, 384)
            android.system.Os.rename(temporary.absolutePath, File(directory, name).absolutePath)
        } finally {
            temporary.delete()
        }
    }

    private fun stopProcess(started: Process) {
        started.outputStream.close()
        if (!started.waitFor(12, TimeUnit.SECONDS)) {
            started.destroy()
            if (!started.waitFor(2, TimeUnit.SECONDS)) started.destroyForcibly()
        }
    }

    private fun handleProcessExit(exited: Process) {
        val exitCode = runCatching { exited.exitValue() }.getOrNull()
        runCatching { exited.outputStream.close() }
        val shouldGracefulRestart = synchronized(this) {
            if (process !== exited) return
            val graceful = isGracefulRestartExit(exitCode, stoppingByUser)
            if (!graceful) {
                refresh()
                return@synchronized false
            }
            instanceGeneration++
            dnsSync.close()
            process = null
            port = null
            publishSnapshot(
                LocalRuntimeSnapshot(
                    LocalRuntimeStatus.VERIFIED,
                    "正在重启本机内核以应用模块更新…",
                    current.version,
                    null,
                    seccompSupported,
                    previousVersion(),
                ),
            )
            true
        }
        if (shouldGracefulRestart) {
            Thread({ start() }, "opl-studio-graceful-restart").apply {
                isDaemon = true
                start()
            }
        }
    }

    private fun resolvedNodeMaxOldSpaceMb(): Int {
        val am = runCatching { applicationContext.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager }.getOrNull()
        val totalMb = if (am != null) {
            val info = ActivityManager.MemoryInfo()
            runCatching { am.getMemoryInfo(info); info.totalMem / (1024L * 1024L) }.getOrDefault(0L)
        } else {
            0L
        }
        return if (totalMb >= 12_000L) 2048 else 1536
    }

    private fun awaitReportedPort(started: Process): Int {
        val reportedPort = AtomicInteger(0)
        val ready = CountDownLatch(1)
        val startupError = java.util.concurrent.atomic.AtomicReference<String>()
        Thread({
            try {
                started.inputStream.bufferedReader().useLines { lines ->
                    lines.forEach { line ->
                        recordOutput(line)
                        if (reportedPort.get() == 0 && line.startsWith("{") && line.length <= 4096) {
                            val event = runCatching { JSONObject(line) }.getOrNull()
                            when (event?.optString("status")) {
                                "headless_server_listening" -> {
                                    val candidate = event.optInt("port")
                                    if (event.optString("address") == "127.0.0.1" && candidate in 1..65535) {
                                        reportedPort.set(candidate)
                                        ready.countDown()
                                    }
                                }
                                "headless_server_start_failed" -> startupError.set("Studio 初始化失败")
                            }
                        }
                    }
                }
            } finally {
                ready.countDown()
                if (reportedPort.get() in 1..65535) {
                    if (started.isAlive) runCatching { started.waitFor() }
                    handleProcessExit(started)
                }
            }
        }, "opl-studio-output").apply {
            isDaemon = true
            start()
        }

        require(ready.await(45, TimeUnit.SECONDS)) { "Studio 启动超时，未能监听本地回环端口" }
        val port = reportedPort.get()
        require(port in 1..65535) {
            val exit = if (started.isAlive) "still running" else "exited with code ${started.exitValue()}"
            startupError.get() ?: "Studio 未能报告回环端口（$exit）"
        }
        return port
    }

    internal companion object {
        const val GRACEFUL_RESTART_EXIT_CODE = 75
        private const val MAX_OUTPUT_LINES = 80
        internal val GUEST_XDG_SUBDIRS = listOf(
            ".config",
            ".local/share",
            ".local/state/opl/runtime",
            ".cache",
            ".dsh",
        )
        private val SECRET_LINE_PATTERN = Regex("(Bearer\\s+[A-Za-z0-9._~+/=-]+|Authorization:|opl-studio-session=|\"password\"|\"token\"|\"access_token\"|\"refresh_token\")", RegexOption.IGNORE_CASE)

        internal fun buildGuestDirectoryEnvironment(dataRoot: String = "/data"): Map<String, String> {
            val base = dataRoot.trimEnd('/').ifEmpty { "/data" }
            return linkedMapOf(
                "HOME" to base,
                "XDG_CONFIG_HOME" to "$base/.config",
                "XDG_DATA_HOME" to "$base/.local/share",
                "XDG_STATE_HOME" to "$base/.local/state",
                "XDG_CACHE_HOME" to "$base/.cache",
                "DSH_HOME" to "$base/.dsh",
                "OPL_RUNTIME_ROOT" to "$base/.local/state/opl/runtime",
                "OPL_FRAMEWORK_UPDATE_TARGET_ROOT" to "$base/.local/state/opl/runtime/current/opl",
            )
        }

        internal fun isGracefulRestartExit(exitCode: Int?, stoppingByUser: Boolean): Boolean =
            !stoppingByUser && exitCode == GRACEFUL_RESTART_EXIT_CODE

        internal fun shouldTriggerDebouncedReconnect(
            nowMillis: Long,
            lastAttemptMillis: Long,
            minIntervalMillis: Long = 5_000L,
        ): Boolean = lastAttemptMillis <= 0L || (nowMillis - lastAttemptMillis) >= minIntervalMillis

        fun sanitizeLogLine(line: String): String {
            val trimmed = line.trim()
            if (trimmed.isEmpty()) return ""
            return if (SECRET_LINE_PATTERN.containsMatchIn(trimmed)) {
                "[redacted sensitive output]"
            } else {
                trimmed.take(240)
            }
        }

        val STUDIO_SUPERVISOR = """
            exec 3<&0
            /usr/bin/dash "$1" </dev/null 3<&- &
            studio_pid=$!
            (read -r stop <&3
             kill -TERM "${'$'}studio_pid" 2>/dev/null
             sleep 6
             kill -KILL "${'$'}studio_pid" 2>/dev/null) </dev/null >/dev/null 2>&1 &
            watchdog_pid=$!
            wait "${'$'}studio_pid"
            rc=$?
            kill "${'$'}watchdog_pid" 2>/dev/null
            exit "${'$'}rc"
        """.trimIndent()
    }
}
