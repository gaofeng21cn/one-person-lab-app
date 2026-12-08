package cn.onepersonlab.opl.android.runtime

import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URI
import java.net.URL
import java.net.URLDecoder
import java.net.URLEncoder
import java.util.Locale

data class RuntimeOnlineCandidate(
    val tag: String,
    val manifest: AndroidRuntimeArtifactVerifier.Manifest,
    val manifestBytes: ByteArray,
    val signatureBytes: ByteArray,
    val archiveUrl: String,
    val alreadyInstalled: Boolean,
)

/**
 * Discovers, cryptographically authenticates (pinned Ed25519 SSHSIG), and installs or upgrades
 * the Linux ARM64 Studio runtime directly from GitHub Releases without needing USB.
 */
object RuntimeOnlineUpdater {
    private val REPOS = listOf(
        "gaofeng21cn/one-person-lab-app",
        "gaofeng21cn/opl-studio",
        "gaofeng21cn/opl-link-android",
    )
    private val ALLOWED_HOSTS = setOf(
        "api.github.com",
        "github.com",
        "objects.githubusercontent.com",
        "release-assets.githubusercontent.com",
        "dl.medopl.com",
    )
    private const val MAX_API_BYTES = 2 * 1024 * 1024
    private const val MAX_WEB_BYTES = 256 * 1024
    private const val MAX_MANIFEST_BYTES = 64 * 1024
    private const val MAX_SIGNATURE_BYTES = 16 * 1024

    fun checkLatest(currentActive: AndroidRuntimeArtifactVerifier.Manifest?): RuntimeOnlineCandidate? {
        var best: RuntimeOnlineCandidate? = null
        for (repo in REPOS) {
            val apiUrl = "https://api.github.com/repos/$repo/releases?per_page=10"
            val releases = runCatching { fetchJsonArray(apiUrl) }.getOrNull()
            if (releases != null) {
                for (release in releases) {
                    if (release["draft"]?.boolean == true) continue
                    val tag = release["tag_name"]?.string?.trim().orEmpty()
                    val assets = (release["assets"] as? JsonValue.Array)?.values.orEmpty()
                    val archiveAsset = assets.firstOrNull { asset ->
                        val name = asset["name"]?.string.orEmpty()
                        name.startsWith("opl-studio-android-") && name.endsWith("-linux-arm64.tar.gz")
                    } ?: continue
                    val archiveName = archiveAsset["name"]?.string.orEmpty()
                    val manifestAsset = assets.firstOrNull { it["name"]?.string == "$archiveName.json" } ?: continue
                    val sigAsset = assets.firstOrNull { it["name"]?.string == "$archiveName.json.sig" } ?: continue

                    val archiveUrl = archiveAsset["browser_download_url"]?.string.orEmpty()
                    val manifestUrl = manifestAsset["browser_download_url"]?.string.orEmpty()
                    val sigUrl = sigAsset["browser_download_url"]?.string.orEmpty()
                    val candidate = verifyCandidateUrls(tag, archiveUrl, manifestUrl, sigUrl, currentActive) ?: continue
                    if (best == null || compareStudioVersion(candidate.manifest.studioVersion, best.manifest.studioVersion) > 0) {
                        best = candidate
                    }
                }
            } else {
                val candidate = runCatching { checkRepoViaAtom(repo, currentActive) }.getOrNull()
                if (candidate != null && (best == null || compareStudioVersion(candidate.manifest.studioVersion, best.manifest.studioVersion) > 0)) {
                    best = candidate
                }
            }
        }
        return best
    }

    private fun checkRepoViaAtom(
        repo: String,
        currentActive: AndroidRuntimeArtifactVerifier.Manifest?,
    ): RuntimeOnlineCandidate? {
        val atomXml = fetchBytes(
            "https://github.com/$repo/releases.atom",
            MAX_WEB_BYTES,
            accept = "application/atom+xml, application/xml, text/xml",
        ).toString(Charsets.UTF_8)
        val allTags = parseAtomReleaseTags(atomXml, repo)
        val prioritized = (allTags.filter { it.contains("runtime", ignoreCase = true) } + allTags)
            .distinct()
            .take(8)
        var best: RuntimeOnlineCandidate? = null
        for (tag in prioritized) {
            val html = runCatching {
                fetchBytes("https://github.com/$repo/releases/expanded_assets/$tag", MAX_WEB_BYTES, accept = "text/html")
                    .toString(Charsets.UTF_8)
            }.getOrNull() ?: continue
            val names = parseExpandedAssetNames(html, repo, tag)
            val archiveName = names.firstOrNull {
                it.startsWith("opl-studio-android-") && it.endsWith("-linux-arm64.tar.gz")
            } ?: continue
            if ("$archiveName.json" !in names || "$archiveName.json.sig" !in names) continue
            val base = "https://github.com/$repo/releases/download/$tag"
            val candidate = verifyCandidateUrls(
                tag = tag,
                archiveUrl = "$base/$archiveName",
                manifestUrl = "$base/$archiveName.json",
                sigUrl = "$base/$archiveName.json.sig",
                currentActive = currentActive,
            ) ?: continue
            if (best == null || compareStudioVersion(candidate.manifest.studioVersion, best.manifest.studioVersion) > 0) {
                best = candidate
            }
        }
        return best
    }

    private fun verifyCandidateUrls(
        tag: String,
        archiveUrl: String,
        manifestUrl: String,
        sigUrl: String,
        currentActive: AndroidRuntimeArtifactVerifier.Manifest?,
    ): RuntimeOnlineCandidate? {
        if (!isAllowlistedUrl(archiveUrl) || !isAllowlistedUrl(manifestUrl) || !isAllowlistedUrl(sigUrl)) {
            return null
        }
        return runCatching {
            val manifestBytes = fetchBytes(manifestUrl, MAX_MANIFEST_BYTES)
            val sigBytes = fetchBytes(sigUrl, MAX_SIGNATURE_BYTES)
            val parsed = AndroidRuntimeArtifactVerifier.verifySignedManifest(manifestBytes, sigBytes)
            val installedSame = currentActive != null && currentActive.artifactSha256 == parsed.artifactSha256
            RuntimeOnlineCandidate(
                tag = tag,
                manifest = parsed,
                manifestBytes = manifestBytes,
                signatureBytes = sigBytes,
                archiveUrl = archiveUrl,
                alreadyInstalled = installedSame,
            )
        }.getOrNull()
    }

    internal fun parseAtomReleaseTags(xml: String, repo: String): List<String> {
        val pattern = Regex("/${Regex.escape(repo)}/releases/tag/([^\"<\\s?#]+)")
        return pattern.findAll(xml).mapNotNull { match ->
            runCatching { URLDecoder.decode(match.groupValues[1], "UTF-8").trim() }.getOrNull()
                ?.takeIf { it.isNotEmpty() }
        }.distinct().toList()
    }

    internal fun parseExpandedAssetNames(html: String, repo: String, tag: String): Set<String> {
        val encodedTag = URLEncoder.encode(tag, "UTF-8").replace("+", "%20")
        val tagPattern = "(?:${Regex.escape(tag)}|${Regex.escape(encodedTag)})"
        val pattern = Regex("/${Regex.escape(repo)}/releases/download/$tagPattern/([^\"<\\s?#]+)")
        return pattern.findAll(html).mapNotNull { match ->
            runCatching { URLDecoder.decode(match.groupValues[1], "UTF-8").trim() }.getOrNull()
                ?.takeIf { it.isNotEmpty() }
        }.toSet()
    }

    fun downloadAndInstall(
        manager: AndroidLocalRuntimeManager,
        cacheDir: File,
        candidate: RuntimeOnlineCandidate,
        onProgress: (stage: String, downloadedBytes: Long, totalBytes: Long) -> Unit,
    ): LocalRuntimeSnapshot {
        require(isAllowlistedUrl(candidate.archiveUrl)) { "未授权的运行环境下载地址" }
        val stagingDir = File(cacheDir, "runtime-download").apply { mkdirs() }
        val tempFile = File.createTempFile("opl-runtime-", ".tar.gz", stagingDir)
        try {
            val expectedBytes = candidate.manifest.artifactBytes
            openAllowlistedGet(candidate.archiveUrl, accept = "application/octet-stream", timeoutMs = 120_000) { conn ->
                val contentLength = conn.contentLengthLong.takeIf { it > 0L } ?: expectedBytes
                require(contentLength == expectedBytes) {
                    "远端运行环境长度（$contentLength）与已签名 manifest（$expectedBytes）不匹配"
                }
                conn.inputStream.use { input ->
                    FileOutputStream(tempFile).use { output ->
                        val buffer = ByteArray(128 * 1024)
                        var total = 0L
                        while (true) {
                            val count = input.read(buffer)
                            if (count < 0) break
                            total += count
                            require(total <= expectedBytes) { "下载运行环境大小超出 manifest 声明" }
                            output.write(buffer, 0, count)
                            onProgress("downloading", total, expectedBytes)
                        }
                        output.fd.sync()
                        require(total == expectedBytes) { "下载运行环境不完整（$total / $expectedBytes）" }
                    }
                }
            }
            onProgress("verifying", expectedBytes, expectedBytes)
            return manager.install(candidate.manifestBytes, candidate.signatureBytes, tempFile, moveSource = true)
        } finally {
            tempFile.delete()
        }
    }

    internal fun compareStudioVersion(left: String, right: String): Int {
        val l = left.split('-', limit = 2)
        val r = right.split('-', limit = 2)
        val lp = l[0].split('.').map { it.toIntOrNull() ?: 0 }
        val rp = r[0].split('.').map { it.toIntOrNull() ?: 0 }
        for (i in 0 until maxOf(lp.size, rp.size)) {
            val diff = lp.getOrElse(i) { 0 }.compareTo(rp.getOrElse(i) { 0 })
            if (diff != 0) return diff
        }
        val lPre = l.getOrNull(1)
        val rPre = r.getOrNull(1)
        if (lPre == null && rPre == null) return 0
        if (lPre == null) return 1
        if (rPre == null) return -1
        return lPre.compareTo(rPre)
    }

    internal fun isAllowlistedUrl(raw: String): Boolean = runCatching {
        val uri = URI(raw)
        uri.scheme?.equals("https", ignoreCase = true) == true &&
            uri.host?.lowercase(Locale.ROOT) in ALLOWED_HOSTS
    }.getOrDefault(false)

    private fun fetchJsonArray(url: String): List<JsonValue> {
        val bytes = fetchBytes(url, MAX_API_BYTES, accept = "application/vnd.github+json")
        return (JsonCodec.decode(bytes, MAX_API_BYTES) as? JsonValue.Array)?.values
            ?: throw IOException("Releases response is not an array")
    }

    private fun fetchBytes(url: String, limit: Int, accept: String = "application/octet-stream"): ByteArray =
        openAllowlistedGet(url, accept = accept, timeoutMs = 20_000) { conn ->
            conn.inputStream.use { input ->
                val out = java.io.ByteArrayOutputStream()
                val buf = ByteArray(16 * 1024)
                while (true) {
                    val count = input.read(buf)
                    if (count < 0) break
                    require(count <= limit - out.size()) { "Response exceeds limit" }
                    out.write(buf, 0, count)
                }
                out.toByteArray()
            }
        }

    private fun <T> openAllowlistedGet(
        initialUrl: String,
        accept: String,
        timeoutMs: Int,
        block: (HttpURLConnection) -> T,
    ): T {
        var current = initialUrl
        repeat(6) {
            require(isAllowlistedUrl(current)) { "拒绝访问未授权域名：$current" }
            val conn = (URL(current).openConnection() as HttpURLConnection).apply {
                instanceFollowRedirects = false
                connectTimeout = 15_000
                readTimeout = timeoutMs
                requestMethod = "GET"
                setRequestProperty("Accept", accept)
                setRequestProperty("User-Agent", "one-person-lab-android")
            }
            val code = conn.responseCode
            if (code in setOf(301, 302, 303, 307, 308)) {
                val location = conn.getHeaderField("Location")
                conn.disconnect()
                require(!location.isNullOrBlank()) { "Redirect missing Location" }
                current = URI(current).resolve(location).toString()
                return@repeat
            }
            try {
                if (code !in 200..299) throw IOException("下载运行环境失败（HTTP $code）")
                return block(conn)
            } finally {
                conn.disconnect()
            }
        }
        throw IOException("Too many redirects while fetching runtime")
    }
}
