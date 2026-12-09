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

data class RuntimeDownloadProgress(
    val stage: String,
    val downloadedBytes: Long,
    val totalBytes: Long,
    val bytesPerSecond: Long = 0L,
    val resumed: Boolean = false,
    val sourceLabel: String = "",
)

data class RuntimeOnlineCandidate(
    val tag: String,
    val manifest: AndroidRuntimeArtifactVerifier.Manifest,
    val manifestBytes: ByteArray,
    val signatureBytes: ByteArray,
    val archiveUrl: String,
    val alreadyInstalled: Boolean,
    val fallbackArchiveUrl: String? = null,
    val sourceLabel: String = RuntimeOnlineUpdater.sourceLabelForUrl(archiveUrl),
)

/**
 * Discovers, cryptographically authenticates (pinned Ed25519 SSHSIG), and installs or upgrades
 * the Linux ARM64 Studio runtime via Hong Kong edge mirror (`dl.medopl.com`) with GitHub Releases fallback.
 */
object RuntimeOnlineUpdater {
    internal const val PRIMARY_REPO = "gaofeng21cn/one-person-lab-app"
    internal const val MIRROR_BASE_URL = "https://dl.medopl.com"
    private const val SOURCE_MIRROR = "dl.medopl.com (香港边缘加速)"
    private const val SOURCE_GITHUB = "GitHub Releases"

    internal val REPOS = listOf(
        PRIMARY_REPO,
        "gaofeng21cn/opl-studio",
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

    private data class ChannelRuntimeResult(
        val candidate: RuntimeOnlineCandidate,
        val isRollbackPin: Boolean,
    )

    internal fun pickPreferredCandidate(
        channelCandidate: RuntimeOnlineCandidate?,
        mirrorCandidate: RuntimeOnlineCandidate?,
        isChannelRollbackPin: Boolean = false,
    ): RuntimeOnlineCandidate? {
        if (channelCandidate != null && isChannelRollbackPin) return channelCandidate
        if (channelCandidate == null) return mirrorCandidate
        if (mirrorCandidate == null) return channelCandidate
        return if (compareStudioVersion(mirrorCandidate.manifest.studioVersion, channelCandidate.manifest.studioVersion) > 0) {
            mirrorCandidate
        } else {
            channelCandidate
        }
    }

    fun checkLatest(
        currentActive: AndroidRuntimeArtifactVerifier.Manifest?,
        channel: OplUpdateChannel = OplUpdateChannel.CANARY,
    ): RuntimeOnlineCandidate? {
        val channelResult = runCatching { checkChannelManifest(currentActive, channel) }.getOrNull()
        if (channelResult != null && channelResult.isRollbackPin) {
            return channelResult.candidate
        }

        val mirrorResult = runCatching { checkPrimaryMirror(currentActive, channel.includePrereleases) }
        val bestEdge = pickPreferredCandidate(
            channelCandidate = channelResult?.candidate,
            mirrorCandidate = mirrorResult.getOrNull(),
            isChannelRollbackPin = channelResult?.isRollbackPin == true,
        )
        if (bestEdge != null) return bestEdge

        val primaryCheckedCleanly = mirrorResult.isSuccess
        var best: RuntimeOnlineCandidate? = null
        for (repo in REPOS) {
            if (repo == PRIMARY_REPO && primaryCheckedCleanly) continue
            val apiUrl = "https://api.github.com/repos/$repo/releases?per_page=10"
            val releases = runCatching { fetchJsonArray(apiUrl) }.getOrNull()
            if (releases != null) {
                for (release in releases) {
                    if (release["draft"]?.boolean == true) continue
                    val tag = release["tag_name"]?.string?.trim().orEmpty()
                    val prerelease = release["prerelease"]?.boolean == true || isPrereleaseVersionOrTag(tag)
                    if (!channel.includePrereleases && prerelease) continue
                    val assets = (release["assets"] as? JsonValue.Array)?.values.orEmpty()
                    val assetByName = assets.mapNotNull { asset ->
                        val name = asset["name"]?.string?.takeIf { it.isNotBlank() } ?: return@mapNotNull null
                        name to asset
                    }.toMap()
                    val archiveName = selectPreferredArchiveName(assetByName.keys) ?: continue
                    val archiveAsset = assetByName[archiveName] ?: continue
                    val manifestAsset = assetByName["$archiveName.json"] ?: continue
                    val sigAsset = assetByName["$archiveName.json.sig"] ?: continue

                    val githubArchiveUrl = archiveAsset["browser_download_url"]?.string.orEmpty()
                    val manifestUrl = manifestAsset["browser_download_url"]?.string.orEmpty()
                    val sigUrl = sigAsset["browser_download_url"]?.string.orEmpty()
                    val mirrorUrl = if (repo == PRIMARY_REPO && tag.isNotBlank()) {
                        "$MIRROR_BASE_URL/app-releases/$tag/$archiveName"
                    } else null
                    val candidate = verifyCandidateUrls(
                        tag = tag,
                        archiveUrl = githubArchiveUrl,
                        manifestUrl = manifestUrl,
                        sigUrl = sigUrl,
                        currentActive = currentActive,
                        fallbackArchiveUrl = mirrorUrl,
                        sourceLabel = SOURCE_GITHUB,
                    ) ?: continue
                    if (!channel.includePrereleases && isPrereleaseVersionOrTag(candidate.manifest.studioVersion)) {
                        continue
                    }
                    if (best == null || compareStudioVersion(candidate.manifest.studioVersion, best.manifest.studioVersion) > 0) {
                        best = candidate
                    }
                }
            } else {
                val candidate = runCatching { checkRepoViaAtom(repo, currentActive, channel.includePrereleases) }.getOrNull()
                if (candidate != null && (best == null || compareStudioVersion(candidate.manifest.studioVersion, best.manifest.studioVersion) > 0)) {
                    best = candidate
                }
            }
        }
        return best
    }

    private fun checkChannelManifest(
        currentActive: AndroidRuntimeArtifactVerifier.Manifest?,
        channel: OplUpdateChannel,
    ): ChannelRuntimeResult? {
        val manifestBytes = fetchBytes(
            "$MIRROR_BASE_URL/channels/${channel.id}/manifest.json",
            MAX_WEB_BYTES,
            accept = "application/json",
        )
        val pointer = OplUpdateChannelStore.parseAndroidRuntimePointer(manifestBytes, channel) ?: return null
        val mirrorBase = "$MIRROR_BASE_URL${pointer.mirrorBasePath}"
        val fallbackBase = githubReleaseDownloadBase(PRIMARY_REPO, pointer.releaseTag)
        val candidate = verifyCandidateUrls(
            tag = pointer.releaseTag,
            archiveUrl = "$mirrorBase/${pointer.archiveAsset}",
            manifestUrl = "$mirrorBase/${pointer.manifestAsset}",
            sigUrl = "$mirrorBase/${pointer.signatureAsset}",
            currentActive = currentActive,
            fallbackArchiveUrl = "$fallbackBase/${pointer.archiveAsset}",
            fallbackManifestUrl = "$fallbackBase/${pointer.manifestAsset}",
            fallbackSigUrl = "$fallbackBase/${pointer.signatureAsset}",
            sourceLabel = SOURCE_MIRROR,
        ) ?: return null
        if (!candidate.manifest.artifactSha256.equals(pointer.archiveSha256, ignoreCase = true)) {
            return null
        }
        return ChannelRuntimeResult(candidate = candidate, isRollbackPin = pointer.isRollbackPin)
    }

    private fun githubReleaseDownloadBase(repo: String, tag: String): String =
        "https://github.com/$repo/releases/download/$tag"

    internal fun isPrereleaseVersionOrTag(raw: String): Boolean {
        val stripped = raw.trim().replace(Regex("^(?:android-runtime-|android-)?v?", RegexOption.IGNORE_CASE), "")
        return stripped.contains('-')
    }

    private fun checkPrimaryMirror(
        currentActive: AndroidRuntimeArtifactVerifier.Manifest?,
        includePrereleases: Boolean = true,
    ): RuntimeOnlineCandidate? {
        return checkRepoViaFeeds(
            repo = PRIMARY_REPO,
            atomUrl = "$MIRROR_BASE_URL/feeds/one-person-lab-app/releases.atom",
            expandedAssetsBaseUrl = "$MIRROR_BASE_URL/feeds/one-person-lab-app/expanded_assets",
            downloadBaseUrl = "$MIRROR_BASE_URL/app-releases",
            fallbackDownloadBaseUrl = "https://github.com/$PRIMARY_REPO/releases/download",
            sourceLabel = SOURCE_MIRROR,
            currentActive = currentActive,
            includePrereleases = includePrereleases,
        )
    }

    private fun checkRepoViaAtom(
        repo: String,
        currentActive: AndroidRuntimeArtifactVerifier.Manifest?,
        includePrereleases: Boolean = true,
    ): RuntimeOnlineCandidate? {
        return checkRepoViaFeeds(
            repo = repo,
            atomUrl = "https://github.com/$repo/releases.atom",
            expandedAssetsBaseUrl = "https://github.com/$repo/releases/expanded_assets",
            downloadBaseUrl = "https://github.com/$repo/releases/download",
            fallbackDownloadBaseUrl = if (repo == PRIMARY_REPO) "$MIRROR_BASE_URL/app-releases" else null,
            sourceLabel = SOURCE_GITHUB,
            currentActive = currentActive,
            includePrereleases = includePrereleases,
        )
    }

    private fun checkRepoViaFeeds(
        repo: String,
        atomUrl: String,
        expandedAssetsBaseUrl: String,
        downloadBaseUrl: String,
        fallbackDownloadBaseUrl: String?,
        sourceLabel: String,
        currentActive: AndroidRuntimeArtifactVerifier.Manifest?,
        includePrereleases: Boolean = true,
    ): RuntimeOnlineCandidate? {
        val atomXml = fetchBytes(
            atomUrl,
            MAX_WEB_BYTES,
            accept = "application/atom+xml, application/xml, text/xml",
        ).toString(Charsets.UTF_8)
        val allTags = parseAtomReleaseTags(atomXml, repo)
            .filter { includePrereleases || !isPrereleaseVersionOrTag(it) }
        val prioritized = prioritizeFeedTags(allTags)
        var best: RuntimeOnlineCandidate? = null
        for (tag in prioritized) {
            val html = runCatching {
                fetchBytes("$expandedAssetsBaseUrl/$tag", MAX_WEB_BYTES, accept = "text/html")
                    .toString(Charsets.UTF_8)
            }.getOrNull() ?: continue
            val names = parseExpandedAssetNames(html, repo, tag)
            val archiveName = selectPreferredArchiveName(names) ?: continue
            if ("$archiveName.json" !in names || "$archiveName.json.sig" !in names) continue
            val base = "$downloadBaseUrl/$tag"
            val fallbackBase = fallbackDownloadBaseUrl?.let { "$it/$tag" }
            val candidate = verifyCandidateUrls(
                tag = tag,
                archiveUrl = "$base/$archiveName",
                manifestUrl = "$base/$archiveName.json",
                sigUrl = "$base/$archiveName.json.sig",
                currentActive = currentActive,
                fallbackArchiveUrl = fallbackBase?.let { "$it/$archiveName" },
                fallbackManifestUrl = fallbackBase?.let { "$it/$archiveName.json" },
                fallbackSigUrl = fallbackBase?.let { "$it/$archiveName.json.sig" },
                sourceLabel = sourceLabel,
            ) ?: continue
            if (!includePrereleases && isPrereleaseVersionOrTag(candidate.manifest.studioVersion)) continue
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
        fallbackArchiveUrl: String? = null,
        fallbackManifestUrl: String? = null,
        fallbackSigUrl: String? = null,
        sourceLabel: String = sourceLabelForUrl(archiveUrl),
    ): RuntimeOnlineCandidate? {
        if (!isAllowlistedUrl(archiveUrl) || !isAllowlistedUrl(manifestUrl) || !isAllowlistedUrl(sigUrl)) {
            return null
        }
        val safeFallback = fallbackArchiveUrl?.takeIf { it != archiveUrl && isAllowlistedUrl(it) }
        val safeFallbackManifest = fallbackManifestUrl?.takeIf { it != manifestUrl && isAllowlistedUrl(it) }
        val safeFallbackSig = fallbackSigUrl?.takeIf { it != sigUrl && isAllowlistedUrl(it) }
        return runCatching {
            val manifestBytes = runCatching { fetchBytes(manifestUrl, MAX_MANIFEST_BYTES) }
                .getOrElse { err -> safeFallbackManifest?.let { fetchBytes(it, MAX_MANIFEST_BYTES) } ?: throw err }
            val sigBytes = runCatching { fetchBytes(sigUrl, MAX_SIGNATURE_BYTES) }
                .getOrElse { err -> safeFallbackSig?.let { fetchBytes(it, MAX_SIGNATURE_BYTES) } ?: throw err }
            val parsed = AndroidRuntimeArtifactVerifier.verifySignedManifest(manifestBytes, sigBytes)
            val alreadyCurrentOrNewer = isAlreadyInstalledOrNotNewer(
                installedSha256 = currentActive?.artifactSha256,
                installedVersion = currentActive?.studioVersion,
                candidateSha256 = parsed.artifactSha256,
                candidateVersion = parsed.studioVersion,
            )
            RuntimeOnlineCandidate(
                tag = tag,
                manifest = parsed,
                manifestBytes = manifestBytes,
                signatureBytes = sigBytes,
                archiveUrl = archiveUrl,
                alreadyInstalled = alreadyCurrentOrNewer,
                fallbackArchiveUrl = safeFallback,
                sourceLabel = sourceLabel,
            )
        }.getOrNull()
    }

    internal fun prioritizeFeedTags(allTags: List<String>, maxTags: Int = 10): List<String> = (
        allTags.take(5) +
            allTags.filter { it.contains("runtime", ignoreCase = true) || it.contains("android", ignoreCase = true) } +
            allTags
        ).distinct().take(maxTags)

    internal fun isRuntimeArchiveAsset(name: String): Boolean =
        name.startsWith("opl-studio-android-") &&
            (name.endsWith("-linux-arm64.tar.zst") || name.endsWith("-linux-arm64.tar.gz"))

    internal fun selectPreferredArchiveName(names: Collection<String>): String? =
        names.firstOrNull { isRuntimeArchiveAsset(it) && it.endsWith(".tar.zst") }
            ?: names.firstOrNull { isRuntimeArchiveAsset(it) && it.endsWith(".tar.gz") }

    internal fun sourceLabelForUrl(rawUrl: String): String =
        if (runCatching { URI(rawUrl).host?.equals("dl.medopl.com", ignoreCase = true) }.getOrNull() == true) {
            SOURCE_MIRROR
        } else {
            SOURCE_GITHUB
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
    ): LocalRuntimeSnapshot = downloadAndInstallWithTelemetry(manager, cacheDir, candidate) { progress ->
        onProgress(progress.stage, progress.downloadedBytes, progress.totalBytes)
    }

    fun downloadAndInstallWithTelemetry(
        manager: AndroidLocalRuntimeManager,
        cacheDir: File,
        candidate: RuntimeOnlineCandidate,
        onProgress: (RuntimeDownloadProgress) -> Unit,
    ): LocalRuntimeSnapshot {
        require(isAllowlistedUrl(candidate.archiveUrl)) { "未授权的运行环境下载地址" }
        val stagingDir = File(cacheDir, "runtime-download").apply { mkdirs() }
        val ext = if (candidate.manifest.artifactName.endsWith(".tar.zst")) ".tar.zst" else ".tar.gz"
        val partFile = File(stagingDir, "opl-runtime-${candidate.manifest.artifactSha256}$ext.part")
        cleanupStalePartFiles(stagingDir, partFile.name)

        val expectedBytes = candidate.manifest.artifactBytes
        if (partFile.isFile && partFile.length() > expectedBytes) {
            partFile.delete()
        }
        var downloadComplete = partFile.isFile && partFile.length() == expectedBytes
        var activeSourceLabel = candidate.sourceLabel

        if (downloadComplete) {
            onProgress(
                RuntimeDownloadProgress(
                    stage = "verifying",
                    downloadedBytes = expectedBytes,
                    totalBytes = expectedBytes,
                    bytesPerSecond = 0L,
                    resumed = true,
                    sourceLabel = "本地已缓存完整包",
                ),
            )
        } else {
            val urls = listOfNotNull(candidate.archiveUrl, candidate.fallbackArchiveUrl).distinct()
            var lastError: Throwable? = null
            for (url in urls) {
                val sourceLabel = if (url == candidate.archiveUrl) candidate.sourceLabel else sourceLabelForUrl(url)
                val attempt = runCatching {
                    downloadWithResume(url, partFile, expectedBytes) { downloaded, speedBps, resumed ->
                        onProgress(
                            RuntimeDownloadProgress(
                                stage = "downloading",
                                downloadedBytes = downloaded,
                                totalBytes = expectedBytes,
                                bytesPerSecond = speedBps,
                                resumed = resumed,
                                sourceLabel = sourceLabel,
                            ),
                        )
                    }
                }
                if (attempt.isSuccess) {
                    activeSourceLabel = sourceLabel
                    downloadComplete = true
                    break
                }
                lastError = attempt.exceptionOrNull()
            }
            if (!downloadComplete) {
                throw (lastError ?: IOException("下载运行环境失败"))
            }
        }

        onProgress(
            RuntimeDownloadProgress(
                stage = "verifying",
                downloadedBytes = expectedBytes,
                totalBytes = expectedBytes,
                bytesPerSecond = 0L,
                resumed = false,
                sourceLabel = activeSourceLabel,
            ),
        )
        return try {
            manager.install(candidate.manifestBytes, candidate.signatureBytes, partFile, moveSource = true)
        } catch (error: Throwable) {
            partFile.delete()
            throw error
        }
    }

    private fun cleanupStalePartFiles(stagingDir: File, keepName: String) {
        stagingDir.listFiles().orEmpty().forEach { file ->
            if (file.isFile && file.name != keepName) {
                file.delete()
            }
        }
    }

    private fun downloadWithResume(
        url: String,
        partFile: File,
        expectedBytes: Long,
        onTransfer: (downloadedBytes: Long, bytesPerSecond: Long, resumed: Boolean) -> Unit,
    ) {
        repeat(2) { attempt ->
            val offset = if (partFile.isFile && partFile.length() in 1L until expectedBytes) partFile.length() else 0L
            val headers = buildMap {
                put("Accept-Encoding", "identity")
                if (offset > 0L) put("Range", "bytes=$offset-")
            }
            var retryWithoutRange = false
            openAllowlistedGet(
                initialUrl = url,
                accept = "application/octet-stream",
                timeoutMs = 120_000,
                extraHeaders = headers,
                allowedStatusCodes = setOf(200, 206, 416),
            ) { conn ->
                val code = conn.responseCode
                if (code == 416 && attempt == 0) {
                    partFile.delete()
                    retryWithoutRange = true
                    return@openAllowlistedGet
                }
                if (code != 200 && code != 206) {
                    throw IOException("下载运行环境失败（HTTP $code）")
                }
                val isResumed = offset > 0L && code == 206
                if (isResumed) {
                    val contentRange = conn.getHeaderField("Content-Range")
                    require(isValidContentRangeStart(contentRange, offset, expectedBytes)) {
                        "断点续传响应范围异常（$contentRange）"
                    }
                } else {
                    val contentLength = conn.contentLengthLong.takeIf { it > 0L } ?: expectedBytes
                    require(contentLength == expectedBytes) {
                        "远端运行环境长度（$contentLength）与已签名 manifest（$expectedBytes）不匹配"
                    }
                }

                val startingBytes = if (isResumed) offset else 0L
                conn.inputStream.use { input ->
                    FileOutputStream(partFile, isResumed).use { output ->
                        val buffer = ByteArray(128 * 1024)
                        var total = startingBytes
                        var windowBytes = 0L
                        var windowStartNs = System.nanoTime()
                        var lastEmitNs = windowStartNs
                        var currentSpeedBps = 0L
                        onTransfer(total, 0L, isResumed)
                        while (true) {
                            val count = input.read(buffer)
                            if (count < 0) break
                            total += count
                            windowBytes += count
                            require(total <= expectedBytes) { "下载运行环境大小超出 manifest 声明" }
                            output.write(buffer, 0, count)
                            val nowNs = System.nanoTime()
                            val speedElapsedNs = nowNs - windowStartNs
                            if (speedElapsedNs >= 500_000_000L) {
                                currentSpeedBps = (windowBytes * 1_000_000_000L) / speedElapsedNs.coerceAtLeast(1L)
                                windowBytes = 0L
                                windowStartNs = nowNs
                            }
                            if (nowNs - lastEmitNs >= 120_000_000L || total == expectedBytes) {
                                onTransfer(total, currentSpeedBps, isResumed)
                                lastEmitNs = nowNs
                            }
                        }
                        output.fd.sync()
                        require(total == expectedBytes) { "下载运行环境不完整（$total / $expectedBytes）" }
                    }
                }
            }
            if (!retryWithoutRange) return
        }
        throw IOException("断点续传失败（HTTP 416）")
    }

    internal fun isValidContentRangeStart(
        header: String?,
        expectedStart: Long,
        expectedTotal: Long,
    ): Boolean {
        val trimmed = header?.trim() ?: return false
        val match = Regex("^bytes\\s+(\\d+)-(\\d+)/(\\d+|\\*)$", RegexOption.IGNORE_CASE).matchEntire(trimmed)
            ?: return false
        val start = match.groupValues[1].toLongOrNull() ?: return false
        val total = match.groupValues[3]
        if (start != expectedStart) return false
        return total == "*" || total.toLongOrNull() == expectedTotal
    }

    internal fun compareSemVerPrerelease(leftPre: String, rightPre: String): Int {
        val leftParts = leftPre.split('.')
        val rightParts = rightPre.split('.')
        val count = maxOf(leftParts.size, rightParts.size)
        for (i in 0 until count) {
            if (i >= leftParts.size) return -1
            if (i >= rightParts.size) return 1
            val leftId = leftParts[i]
            val rightId = rightParts[i]
            if (leftId == rightId) continue
            val leftNum = leftId.toLongOrNull()
            val rightNum = rightId.toLongOrNull()
            if (leftNum != null && rightNum != null) {
                val diff = leftNum.compareTo(rightNum)
                if (diff != 0) return diff
                continue
            }
            if ((leftNum != null) != (rightNum != null)) {
                return if (leftNum != null) -1 else 1
            }
            val diff = leftId.compareTo(rightId)
            if (diff != 0) return diff
        }
        return 0
    }

    internal fun isAlreadyInstalledOrNotNewer(
        installedSha256: String?,
        installedVersion: String?,
        candidateSha256: String,
        candidateVersion: String,
    ): Boolean {
        if (installedSha256 != null && installedSha256.equals(candidateSha256, ignoreCase = true)) {
            return true
        }
        if (!installedVersion.isNullOrBlank() && compareStudioVersion(candidateVersion, installedVersion) < 0) {
            return true
        }
        return false
    }

    internal fun compareStudioVersion(left: String, right: String): Int {
        val l = left.trim().replace(Regex("^(?:android-runtime-|android-)?v?", RegexOption.IGNORE_CASE), "").split('-', limit = 2)
        val r = right.trim().replace(Regex("^(?:android-runtime-|android-)?v?", RegexOption.IGNORE_CASE), "").split('-', limit = 2)
        val lp = l[0].split('.').map { it.toIntOrNull() ?: 0 }
        val rp = r[0].split('.').map { it.toIntOrNull() ?: 0 }
        val lEpoch = if (lp.getOrElse(0) { 0 } in 1..19) 1 else 0
        val rEpoch = if (rp.getOrElse(0) { 0 } in 1..19) 1 else 0
        if (lEpoch != rEpoch) return lEpoch.compareTo(rEpoch)
        for (i in 0 until maxOf(lp.size, rp.size)) {
            val diff = lp.getOrElse(i) { 0 }.compareTo(rp.getOrElse(i) { 0 })
            if (diff != 0) return diff
        }
        val lPre = l.getOrNull(1)?.takeIf { it.isNotEmpty() }
        val rPre = r.getOrNull(1)?.takeIf { it.isNotEmpty() }
        if (lPre == null && rPre == null) return 0
        if (lPre == null) return 1
        if (rPre == null) return -1
        return compareSemVerPrerelease(lPre, rPre)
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
        extraHeaders: Map<String, String> = emptyMap(),
        allowedStatusCodes: Set<Int> = emptySet(),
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
                extraHeaders.forEach { (key, value) -> setRequestProperty(key, value) }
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
                if (code !in 200..299 && code !in allowedStatusCodes) {
                    throw IOException("下载运行环境失败（HTTP $code）")
                }
                return block(conn)
            } finally {
                conn.disconnect()
            }
        }
        throw IOException("Too many redirects while fetching runtime")
    }
}
