package cn.onepersonlab.opl.android

import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import cn.onepersonlab.opl.android.runtime.AdaptiveDownloadPolicy
import cn.onepersonlab.opl.android.runtime.AdaptiveDownloadRouter
import cn.onepersonlab.opl.android.runtime.OplUpdateChannel
import cn.onepersonlab.opl.android.runtime.OplUpdateChannelStore
import cn.onepersonlab.opl.android.runtime.SourceProbeSample
import cn.onepersonlab.opl.android.runtime.SwitchSourceException
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URI
import java.net.URL
import java.net.URLDecoder
import java.net.URLEncoder
import java.security.MessageDigest
import java.util.Locale
import java.util.concurrent.atomic.AtomicBoolean

data class OplAppReleaseInfo(
    val tag: String,
    val version: String,
    val assetName: String,
    val downloadUrl: String,
    val sizeBytes: Long,
    val expectedSha256: String?,
    val notes: String,
    val prerelease: Boolean,
    val fallbackDownloadUrl: String? = null,
    val sourceLabel: String = OplAppUpdater.sourceLabelForUrl(downloadUrl),
    val alternateDownloadUrls: List<String> = emptyList(),
)

sealed interface OplAppUpdateCheckResult {
    data class UpdateAvailable(val currentVersion: String, val release: OplAppReleaseInfo) : OplAppUpdateCheckResult
    data class UpToDate(val currentVersion: String, val latestTag: String?) : OplAppUpdateCheckResult
}

sealed interface OplInstallLaunchResult {
    data object LaunchedInstaller : OplInstallLaunchResult
    data class NeedsInstallPermission(val settingsIntent: Intent) : OplInstallLaunchResult
}

internal data class OplSemVer(
    val major: Int,
    val minor: Int,
    val patch: Int,
    val preParts: List<String> = emptyList(),
) : Comparable<OplSemVer> {
    val isPrerelease: Boolean get() = preParts.isNotEmpty()
    val epoch: Int get() = if (major in 1..19) 1 else 0

    override fun compareTo(other: OplSemVer): Int {
        compareValues(epoch, other.epoch).let { if (it != 0) return it }
        compareValues(major, other.major).let { if (it != 0) return it }
        compareValues(minor, other.minor).let { if (it != 0) return it }
        compareValues(patch, other.patch).let { if (it != 0) return it }
        if (preParts.isEmpty() && other.preParts.isEmpty()) return 0
        if (preParts.isEmpty()) return 1
        if (other.preParts.isEmpty()) return -1
        val count = maxOf(preParts.size, other.preParts.size)
        for (i in 0 until count) {
            if (i >= preParts.size) return -1
            if (i >= other.preParts.size) return 1
            val left = preParts[i]
            val right = other.preParts[i]
            if (left == right) continue
            val leftNum = left.toLongOrNull()
            val rightNum = right.toLongOrNull()
            if (leftNum != null && rightNum != null) {
                val diff = leftNum.compareTo(rightNum)
                if (diff != 0) return diff
                continue
            }
            if ((leftNum != null) != (rightNum != null)) {
                return if (leftNum != null) -1 else 1
            }
            val diff = left.compareTo(right)
            if (diff != 0) return diff
        }
        return 0
    }

    companion object {
        private val PATTERN = Regex("^(?:android-)?v?(\\d+)\\.(\\d+)\\.(\\d+)(?:-([0-9A-Za-z.-]+))?$")

        fun parse(raw: String): OplSemVer? {
            val match = PATTERN.matchEntire(raw.trim()) ?: return null
            val preRaw = match.groupValues[4].takeIf { it.isNotEmpty() }
            val preSegments = if (preRaw != null) {
                val split = preRaw.split('.')
                if (split.any { it.isEmpty() }) return null
                split.map { it.lowercase(Locale.ROOT) }
            } else {
                emptyList()
            }
            return OplSemVer(
                major = match.groupValues[1].toIntOrNull() ?: return null,
                minor = match.groupValues[2].toIntOrNull() ?: return null,
                patch = match.groupValues[3].toIntOrNull() ?: return null,
                preParts = preSegments,
            )
        }
    }
}

/**
 * Self-contained APK OTA updater for One Person Lab Android (`cn.onepersonlab.opl`).
 * Supports `api.github.com` and rate-limit-resilient `releases.atom` + `expanded_assets` fallback,
 * enforces allowlisted HTTPS URLs, verifies SHA-256 + pinned release certificate, and avoids downgrade.
 */
class OplAppUpdater(
    private val context: Context,
    private val currentVersionName: String,
    private val currentVersionCode: Long,
    private val debugBuild: Boolean,
    private val apkUriProvider: (File) -> Uri,
) {
    private val appContext = context.applicationContext

    fun cleanupCache() {
        cleanupUpdatesDirectory(updatesDir())
    }

    fun checkForUpdate(channel: OplUpdateChannel): OplAppUpdateCheckResult =
        checkForUpdate(includePrereleases = channel.includePrereleases, channel = channel)

    private data class ChannelCarrierResult(
        val candidate: Pair<OplSemVer, OplAppReleaseInfo>,
        val isRollbackPin: Boolean,
        val channelEpoch: Long? = null,
    )

    private data class FeedCheckResult(
        val latestTagSeen: String?,
        val candidate: Pair<OplSemVer, OplAppReleaseInfo>?,
        val authoritativeComplete: Boolean,
    )

    fun checkForUpdate(
        includePrereleases: Boolean = true,
        channel: OplUpdateChannel? = null,
    ): OplAppUpdateCheckResult {
        val currentSemVer = OplSemVer.parse(currentVersionName)
        var best: Pair<OplSemVer, OplAppReleaseInfo>? = null
        var latestTagSeen: String? = null
        var succeededAny = false
        var lastError: Throwable? = null
        var channelRollbackPinned = false
        var mirrorAuthoritativeComplete = false

        if (channel != null) {
            val channelResult = runCatching { checkViaChannelManifest(channel) }.getOrNull()
            if (channelResult != null) {
                channelResult.channelEpoch?.let { epoch -> OplUpdateChannelStore.recordEpoch(appContext, channel, epoch) }
                val candidate = channelResult.candidate
                val isNewer = if (channelResult.isRollbackPin) {
                    candidate.second.expectedSha256 != null && formatVersion(candidate.first) != currentVersionName
                } else {
                    isCandidateNewer(currentSemVer, currentVersionName, candidate.first, candidate.second.tag)
                }
                return if (isNewer) {
                    OplAppUpdateCheckResult.UpdateAvailable(currentVersionName, candidate.second)
                } else {
                    OplAppUpdateCheckResult.UpToDate(currentVersionName, candidate.second.tag)
                }
            }
        }

        if (!channelRollbackPinned) {
            val mirrorResult = listOf(
                CN_MIRROR_BASE_URL to SOURCE_CN_MIRROR,
                MIRROR_BASE_URL to SOURCE_MIRROR,
            ).fold(Result.failure<FeedCheckResult>(IOException("No mirror reachable"))) { acc, (base, label) ->
                if (acc.isSuccess && acc.getOrThrow().let { it.candidate != null || it.authoritativeComplete }) {
                    acc
                } else {
                    val altMirror = if (base == CN_MIRROR_BASE_URL) MIRROR_BASE_URL else CN_MIRROR_BASE_URL
                    runCatching {
                        checkViaFeeds(
                            atomUrl = "$base/feeds/one-person-lab-app/releases.atom",
                            expandedAssetsBaseUrl = "$base/feeds/one-person-lab-app/expanded_assets",
                            downloadBaseUrl = "$base/app-releases",
                            fallbackDownloadBaseUrl = "$altMirror/app-releases",
                            sourceLabel = label,
                            includePrereleases = includePrereleases,
                        )
                    }.recoverCatching { err ->
                        lastError = err
                        throw err
                    }
                }
            }
            if (mirrorResult.isSuccess) {
                val feed = mirrorResult.getOrThrow()
                if (feed.authoritativeComplete) {
                    succeededAny = true
                    mirrorAuthoritativeComplete = true
                }
                if (feed.latestTagSeen != null && (best == null || (feed.candidate != null && feed.candidate.first > best.first))) {
                    latestTagSeen = feed.latestTagSeen
                }
                if (feed.candidate != null) {
                    succeededAny = true
                    best = selectPreferredCarrierCandidate(
                        channelCandidate = best,
                        mirrorCandidate = feed.candidate,
                        isChannelRollbackPin = false,
                    )
                    latestTagSeen = best?.second?.tag ?: latestTagSeen
                }
            } else {
                lastError = mirrorResult.exceptionOrNull()
            }
        }

        if (best == null && !mirrorAuthoritativeComplete) {
            val apiResult = runCatching {
                val body = fetchAllowlistedBytes(
                    url = "https://api.github.com/repos/$REPO/releases?per_page=20",
                    accept = "application/vnd.github+json",
                    apiHeaders = true,
                    limitBytes = MAX_API_BYTES,
                    errorPrefix = "检查应用更新失败",
                )
                JSONArray(body.toString(Charsets.UTF_8))
            }
            if (apiResult.isSuccess) {
                succeededAny = true
                val array = apiResult.getOrThrow()
                for (i in 0 until array.length()) {
                    val entry = array.optJSONObject(i) ?: continue
                    if (entry.optBoolean("draft", false)) continue
                    val prerelease = entry.optBoolean("prerelease", false)
                    if (!includePrereleases && prerelease) continue
                    val tag = entry.optString("tag_name").trim()
                    val semVer = OplSemVer.parse(tag) ?: continue
                    if (latestTagSeen == null) latestTagSeen = tag
                    val assets = entry.optJSONArray("assets") ?: continue
                    val targetAsset = findAsset(assets, EXPECTED_ASSET) ?: continue
                    val downloadUrl = targetAsset.optString("browser_download_url")
                    if (runCatching { requireAllowlistedHttpsUrl(downloadUrl) }.isFailure) continue
                    val size = targetAsset.optLong("size", 0L)
                    if (size <= 0L || size > MAX_APK_BYTES) continue
                    val digest = parseSha256Digest(targetAsset.optString("digest", "").ifBlank { null })
                        ?: findChecksumFromAssets(assets, EXPECTED_ASSET)
                    val mirrorFallback = "$MIRROR_BASE_URL/app-releases/$tag/$EXPECTED_ASSET"
                        .takeIf { it != downloadUrl }
                    val info = OplAppReleaseInfo(
                        tag = tag,
                        version = formatVersion(semVer),
                        assetName = EXPECTED_ASSET,
                        downloadUrl = downloadUrl,
                        sizeBytes = size,
                        expectedSha256 = digest,
                        notes = entry.optString("body").trim(),
                        prerelease = prerelease,
                        fallbackDownloadUrl = mirrorFallback,
                        sourceLabel = SOURCE_GITHUB,
                    )
                    if (best == null || semVer > best.first) best = semVer to info
                }
            } else {
                lastError = apiResult.exceptionOrNull()
                val atomResult = runCatching {
                    checkViaFeeds(
                        atomUrl = "https://github.com/$REPO/releases.atom",
                        expandedAssetsBaseUrl = "https://github.com/$REPO/releases/expanded_assets",
                        downloadBaseUrl = "https://github.com/$REPO/releases/download",
                        fallbackDownloadBaseUrl = "$MIRROR_BASE_URL/app-releases",
                        sourceLabel = SOURCE_GITHUB,
                        includePrereleases = includePrereleases,
                    )
                }
                if (atomResult.isSuccess) {
                    succeededAny = true
                    val feed = atomResult.getOrThrow()
                    if (feed.latestTagSeen != null) latestTagSeen = feed.latestTagSeen
                    if (feed.candidate != null) best = feed.candidate
                } else {
                    lastError = atomResult.exceptionOrNull()
                }
            }
        }

        if (!succeededAny && lastError != null) throw lastError
        val candidate = best ?: return OplAppUpdateCheckResult.UpToDate(currentVersionName, latestTagSeen)
        val isNewer = isCandidateNewer(currentSemVer, currentVersionName, candidate.first, candidate.second.tag)
        return if (isNewer) {
            OplAppUpdateCheckResult.UpdateAvailable(currentVersionName, candidate.second)
        } else {
            OplAppUpdateCheckResult.UpToDate(currentVersionName, candidate.second.tag)
        }
    }

    private fun checkViaChannelManifest(
        channel: OplUpdateChannel,
    ): ChannelCarrierResult? {
        val minEpoch = OplUpdateChannelStore.readEpoch(appContext, channel)
        var lastErr: Throwable? = null
        var bestResult: ChannelCarrierResult? = null
        for ((base, label) in listOf(CN_MIRROR_BASE_URL to SOURCE_CN_MIRROR, MIRROR_BASE_URL to SOURCE_MIRROR)) {
            val manifestResult = runCatching {
                fetchAllowlistedBytes(
                    url = "$base/channels/${channel.id}/manifest.json",
                    accept = "application/json",
                    apiHeaders = false,
                    limitBytes = MAX_WEB_BYTES,
                    errorPrefix = "读取更新通道快照失败",
                )
            }
            if (manifestResult.isFailure) {
                lastErr = manifestResult.exceptionOrNull()
                continue
            }
            val manifestBytes = manifestResult.getOrThrow()
            val pointer = OplUpdateChannelStore.parseAndroidCarrierPointer(manifestBytes, channel, minEpoch) ?: continue
            if (pointer.apkAsset != EXPECTED_ASSET) continue
            val semVer = OplSemVer.parse(pointer.displayVersion) ?: OplSemVer.parse(pointer.releaseTag) ?: continue
            val cnUrl = "$CN_MIRROR_BASE_URL${pointer.mirrorBasePath}/${pointer.apkAsset}"
            val hkUrl = "$MIRROR_BASE_URL${pointer.mirrorBasePath}/${pointer.apkAsset}"
            val ghUrl = "https://github.com/$REPO/releases/download/${pointer.releaseTag}/${pointer.apkAsset}"
            val downloadUrl = "$base${pointer.mirrorBasePath}/${pointer.apkAsset}"
            requireAllowlistedHttpsUrl(downloadUrl)
            val altMirror = if (base == CN_MIRROR_BASE_URL) hkUrl else cnUrl
            val candidate = semVer to OplAppReleaseInfo(
                tag = pointer.releaseTag,
                version = formatVersion(semVer),
                assetName = EXPECTED_ASSET,
                downloadUrl = downloadUrl,
                sizeBytes = 0L,
                expectedSha256 = pointer.apkSha256,
                notes = "",
                prerelease = pointer.prerelease,
                fallbackDownloadUrl = altMirror,
                sourceLabel = label,
                alternateDownloadUrls = listOf(ghUrl),
            )
            val result = ChannelCarrierResult(
                candidate = candidate,
                isRollbackPin = pointer.isRollbackPin,
                channelEpoch = pointer.channelEpoch,
            )
            if (bestResult == null || (result.channelEpoch ?: -1L) > (bestResult.channelEpoch ?: -1L)) {
                bestResult = result
            }
        }
        if (bestResult != null) return bestResult
        if (lastErr != null) throw lastErr
        return null
    }

    private fun checkViaFeeds(
        atomUrl: String,
        expandedAssetsBaseUrl: String,
        downloadBaseUrl: String,
        fallbackDownloadBaseUrl: String?,
        sourceLabel: String,
        includePrereleases: Boolean,
    ): FeedCheckResult {
        val atomXml = fetchAllowlistedBytes(
            url = atomUrl,
            accept = "application/atom+xml, application/xml, text/xml",
            apiHeaders = false,
            limitBytes = MAX_WEB_BYTES,
            errorPrefix = "检查应用更新失败",
        ).toString(Charsets.UTF_8)
        val tags = parseAtomReleaseTags(atomXml, REPO)
        val prioritized = prioritizeCarrierTags(tags, includePrereleases)
        val latestSeen = prioritized.firstOrNull()?.second
        var hadExpandedFetchFailure = false
        for ((semVer, tag) in prioritized.take(8)) {
            val html = runCatching {
                fetchAllowlistedBytes(
                    url = "$expandedAssetsBaseUrl/$tag",
                    accept = "text/html",
                    apiHeaders = false,
                    limitBytes = MAX_WEB_BYTES,
                    errorPrefix = "读取发行资产失败",
                ).toString(Charsets.UTF_8)
            }.getOrElse {
                hadExpandedFetchFailure = true
                null
            } ?: continue
            val names = parseExpandedAssetNames(html, REPO, tag)
            if (EXPECTED_ASSET !in names) continue
            val downloadUrl = "$downloadBaseUrl/$tag/$EXPECTED_ASSET"
            if (runCatching { requireAllowlistedHttpsUrl(downloadUrl) }.isFailure) continue
            val fallbackUrl = fallbackDownloadBaseUrl?.let { "$it/$tag/$EXPECTED_ASSET" }
                ?.takeIf { it != downloadUrl && runCatching { requireAllowlistedHttpsUrl(it) }.isSuccess }
            val checksumFile = CHECKSUM_ASSETS.firstOrNull { it in names }
            val sha = checksumFile?.let { name ->
                candidateChecksumUrls(downloadBaseUrl, fallbackDownloadBaseUrl, tag, name)
                    .firstNotNullOfOrNull { checksumUrl ->
                        runCatching {
                            val text = fetchAllowlistedBytes(
                                url = checksumUrl,
                                accept = "text/plain",
                                apiHeaders = false,
                                limitBytes = MAX_WEB_BYTES,
                                errorPrefix = "读取校验摘要失败",
                            ).toString(Charsets.UTF_8)
                            parseChecksumFromText(text, EXPECTED_ASSET)
                        }.getOrNull()
                    }
            }
            val extraAlternates = listOf(
                "$CN_MIRROR_BASE_URL/app-releases/$tag/$EXPECTED_ASSET",
                "$MIRROR_BASE_URL/app-releases/$tag/$EXPECTED_ASSET",
                "https://github.com/$REPO/releases/download/$tag/$EXPECTED_ASSET",
            ).filter { it != downloadUrl && it != fallbackUrl }
            return FeedCheckResult(
                latestTagSeen = latestSeen,
                candidate = semVer to OplAppReleaseInfo(
                    tag = tag,
                    version = formatVersion(semVer),
                    assetName = EXPECTED_ASSET,
                    downloadUrl = downloadUrl,
                    sizeBytes = 0L,
                    expectedSha256 = sha,
                    notes = "",
                    prerelease = semVer.isPrerelease,
                    fallbackDownloadUrl = fallbackUrl,
                    sourceLabel = sourceLabel,
                    alternateDownloadUrls = extraAlternates,
                ),
                authoritativeComplete = true,
            )
        }
        return FeedCheckResult(
            latestTagSeen = latestSeen,
            candidate = null,
            authoritativeComplete = tags.isNotEmpty() && !hadExpandedFetchFailure,
        )
    }

    fun downloadAndVerify(
        release: OplAppReleaseInfo,
        onProgress: (downloadedBytes: Long, totalBytes: Long) -> Unit = { _, _ -> },
    ): File = downloadAndVerifyWithSource(release = release, onProgress = onProgress)

    fun downloadAndVerifyWithSource(
        release: OplAppReleaseInfo,
        onSourceChanged: (String) -> Unit = {},
        onProgress: (downloadedBytes: Long, totalBytes: Long) -> Unit = { _, _ -> },
    ): File {
        requireAllowlistedHttpsUrl(release.downloadUrl)
        require(release.assetName == EXPECTED_ASSET) { "安装包文件名不匹配。" }
        val dir = updatesDir().apply { mkdirs() }
        val safeTag = release.tag.replace(Regex("[^A-Za-z0-9._-]"), "_")
        val target = File(dir, "$safeTag-${release.assetName}")
        val part = File(dir, "$safeTag-${release.assetName}.part")
        return withSingleFlightDownload(target, part) {
            cleanupUpdatesDirectory(dir, keepNames = setOf(part.name, target.name))
            val expectedSha = release.expectedSha256
            if (expectedSha == null) {
                part.delete()
            }
            val urls = (listOfNotNull(release.downloadUrl, release.fallbackDownloadUrl) + release.alternateDownloadUrls).distinct()
            val resolvedSha = downloadApkAcrossSources(
                urls = urls,
                part = part,
                sizeBytes = release.sizeBytes,
                allowResume = expectedSha != null,
                policy = AdaptiveDownloadPolicy(),
                urlValidator = ::requireAllowlistedHttpsUrl,
                onSourceChanged = onSourceChanged,
                onProgress = onProgress,
            )
            try {
                expectedSha?.let { expected ->
                    require(resolvedSha.equals(expected, ignoreCase = true)) { "更新包 SHA-256 校验失败。" }
                }
                verifyDownloadedApkArchive(part)
                moveVerifiedDownloadAtomically(part, target)
                target
            } catch (error: Throwable) {
                part.delete()
                throw error
            }
        }
    }

    internal fun downloadApkAcrossSources(
        urls: List<String>,
        part: File,
        sizeBytes: Long,
        allowResume: Boolean,
        policy: AdaptiveDownloadPolicy = AdaptiveDownloadPolicy(),
        urlValidator: (String) -> Unit = ::requireAllowlistedHttpsUrl,
        onSourceChanged: (String) -> Unit = {},
        onProgress: (downloadedBytes: Long, totalBytes: Long) -> Unit = { _, _ -> },
    ): String {
        val uniqueUrls = urls.distinct()
        require(uniqueUrls.isNotEmpty()) { "缺少有效的应用更新下载地址。" }
        val orderedUrls = if (uniqueUrls.size > 1) {
            onSourceChanged("正在测速择优（边缘镜像 / GitHub）")
            AdaptiveDownloadRouter.rankSources(uniqueUrls, sizeBytes, policy) { probeUrl, headers, connectTimeout, readTimeout, onOpen, block ->
                openAllowlistedGet(
                    initialUrl = probeUrl,
                    accept = "application/octet-stream",
                    apiHeaders = false,
                    timeoutMs = readTimeout,
                    connectTimeoutMs = connectTimeout,
                    extraHeaders = headers,
                    allowedStatusCodes = setOf(200, 206),
                    urlValidator = urlValidator,
                    onConnectionOpen = onOpen,
                    block = block,
                )
            }.map { it.url }
        } else {
            uniqueUrls
        }

        val queue = ArrayDeque(orderedUrls)
        val failedUrls = mutableSetOf<String>()
        var switchesUsed = 0
        var switchedOnce = false
        var lastError: Throwable? = null

        while (queue.isNotEmpty()) {
            val currentUrl = queue.removeFirst()
            val alternates = if (switchesUsed < policy.maxMidTransferSwitches) {
                uniqueUrls.filter { it != currentUrl && it !in failedUrls }
            } else {
                emptyList()
            }
            val label = sourceLabelForUrl(currentUrl) + (if (switchedOnce) " · 自动切源" else "")
            onSourceChanged(label)
            try {
                return downloadApkWithResume(
                    url = currentUrl,
                    part = part,
                    sizeBytes = sizeBytes,
                    allowResume = allowResume,
                    alternates = alternates,
                    policy = policy,
                    urlValidator = urlValidator,
                    onProgress = onProgress,
                )
            } catch (switchErr: SwitchSourceException) {
                switchesUsed++
                switchedOnce = true
                queue.removeAll { it == switchErr.targetUrl || it == currentUrl }
                queue.addFirst(switchErr.targetUrl)
                queue.addLast(currentUrl)
            } catch (error: Throwable) {
                failedUrls.add(currentUrl)
                lastError = error
            }
        }
        throw (lastError ?: IOException("下载应用更新失败。"))
    }

    private fun downloadApkWithResume(
        url: String,
        part: File,
        sizeBytes: Long,
        allowResume: Boolean,
        alternates: List<String>,
        policy: AdaptiveDownloadPolicy,
        urlValidator: (String) -> Unit,
        onProgress: (downloadedBytes: Long, totalBytes: Long) -> Unit,
    ): String {
        val digest = MessageDigest.getInstance("SHA-256")
        repeat(2) { attempt ->
            digest.reset()
            val offset = if (allowResume && part.isFile && part.length() in 1L until MAX_APK_BYTES) {
                if (sizeBytes > 0L && part.length() >= sizeBytes) 0L else part.length()
            } else 0L
            val headers = buildMap {
                put("Accept-Encoding", "identity")
                if (offset > 0L) put("Range", "bytes=$offset-")
            }
            var retryWithoutRange = false
            var resultSha: String? = null
            val monitor = if (allowResume && alternates.isNotEmpty()) {
                AdaptiveDownloadRouter.MidTransferFailoverMonitor(
                    alternateUrls = alternates,
                    expectedTotalBytes = sizeBytes,
                    policy = policy,
                ) { cancelSignal ->
                    AdaptiveDownloadRouter.probeSources(
                        urls = alternates,
                        expectedTotalBytes = sizeBytes,
                        policy = policy,
                        externalCancel = cancelSignal,
                    ) { probeUrl, probeHeaders, connectTimeout, readTimeout, onOpen, block ->
                        openAllowlistedGet(
                            initialUrl = probeUrl,
                            accept = "application/octet-stream",
                            apiHeaders = false,
                            timeoutMs = readTimeout,
                            connectTimeoutMs = connectTimeout,
                            extraHeaders = probeHeaders,
                            allowedStatusCodes = setOf(200, 206),
                            urlValidator = urlValidator,
                            onConnectionOpen = onOpen,
                            block = block,
                        )
                    }
                }
            } else {
                null
            }
            try {
                openAllowlistedGet(
                    initialUrl = url,
                    accept = "application/octet-stream",
                    apiHeaders = false,
                    timeoutMs = 120_000,
                    extraHeaders = headers,
                    allowedStatusCodes = setOf(200, 206, 416),
                    urlValidator = urlValidator,
                ) { conn ->
                    val code = conn.responseCode
                    if (code == 416 && attempt == 0) {
                        part.delete()
                        retryWithoutRange = true
                        return@openAllowlistedGet
                    }
                    if (code != 200 && code != 206) throw IOException("下载更新失败（HTTP $code）。")
                    val isResumed = offset > 0L && code == 206
                    val contentLength: Long
                    if (isResumed) {
                        val rangeTotal = parseContentRangeTotal(conn.getHeaderField("Content-Range"), offset)
                            ?: throw IOException("断点续传响应范围异常。")
                        contentLength = rangeTotal
                        hashFileIntoDigest(part, digest)
                    } else {
                        contentLength = conn.contentLengthLong.takeIf { it > 0L } ?: sizeBytes
                        require(contentLength in 1L..MAX_APK_BYTES) { "更新包体积异常。" }
                    }

                    conn.inputStream.use { input ->
                        FileOutputStream(part, isResumed).use { output ->
                            val buffer = ByteArray(128 * 1024)
                            var total = if (isResumed) offset else 0L
                            var lastEmitNs = System.nanoTime()
                            val speedTracker = AdaptiveDownloadRouter.SlidingSpeedTracker(
                                windowNs = policy.sustainedSlowWindowMs * 1_000_000L,
                            ).apply {
                                reset(lastEmitNs, total)
                            }
                            onProgress(total, contentLength)
                            while (true) {
                                val read = input.read(buffer)
                                if (read < 0) break
                                total += read
                                require(total <= MAX_APK_BYTES) { "更新包超过允许大小。" }
                                digest.update(buffer, 0, read)
                                output.write(buffer, 0, read)
                                val nowNs = System.nanoTime()
                                speedTracker.record(nowNs, total)
                                if (nowNs - lastEmitNs >= 100_000_000L || total == contentLength) {
                                    onProgress(total, contentLength)
                                    lastEmitNs = nowNs
                                }
                                monitor?.let { activeMonitor ->
                                    activeMonitor.onSample(nowNs, total, speedTracker.sustainedBps(nowNs, total))
                                    val pending = activeMonitor.consumePendingSwitch()
                                    if (pending != null && total < contentLength) {
                                        output.fd.sync()
                                        throw pending
                                    }
                                }
                            }
                            output.fd.sync()
                            require(sizeBytes <= 0L || total == sizeBytes) {
                                "下载大小不匹配（已下载 $total，预期 $sizeBytes）。"
                            }
                        }
                    }
                    resultSha = digest.digest().joinToString("") { "%02x".format(Locale.ROOT, it) }
                }
            } finally {
                monitor?.cancel()
            }
            if (!retryWithoutRange) return requireNotNull(resultSha)
        }
        throw IOException("应用安装包断点续传失败（HTTP 416）。")
    }

    private fun hashFileIntoDigest(file: File, digest: MessageDigest) {
        val buffer = ByteArray(128 * 1024)
        file.inputStream().use { input ->
            while (true) {
                val read = input.read(buffer)
                if (read < 0) break
                digest.update(buffer, 0, read)
            }
        }
    }

    private fun parseContentRangeTotal(header: String?, expectedStart: Long): Long? {
        val trimmed = header?.trim() ?: return null
        val match = Regex("^bytes\\s+(\\d+)-(\\d+)/(\\d+)$", RegexOption.IGNORE_CASE).matchEntire(trimmed)
            ?: return null
        val start = match.groupValues[1].toLongOrNull() ?: return null
        val end = match.groupValues[2].toLongOrNull() ?: return null
        val total = match.groupValues[3].toLongOrNull() ?: return null
        if (start != expectedStart || end < start || total !in 1L..MAX_APK_BYTES) return null
        return total
    }

    fun launchInstaller(apkFile: File): OplInstallLaunchResult {
        require(apkFile.isFile) { "安装包不存在。" }
        verifyDownloadedApkArchive(apkFile)
        if (!appContext.packageManager.canRequestPackageInstalls()) {
            val intent = Intent(
                Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                Uri.parse("package:${appContext.packageName}"),
            ).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            return OplInstallLaunchResult.NeedsInstallPermission(intent)
        }
        val uri = apkUriProvider(apkFile)
        val installIntent = Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(uri, "application/vnd.android.package-archive")
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        appContext.startActivity(installIntent)
        return OplInstallLaunchResult.LaunchedInstaller
    }

    private fun verifyDownloadedApkArchive(apkFile: File) {
        val pm = appContext.packageManager
        val archiveInfo = pm.getPackageArchiveInfo(apkFile.absolutePath, PackageManager.GET_SIGNING_CERTIFICATES)
            ?: throw SecurityException("无法解析下载的安装包。")
        require(archiveInfo.packageName == appContext.packageName) {
            "更新包标识不匹配：${archiveInfo.packageName}"
        }
        val nextCode = archiveInfo.longVersionCode
        require(nextCode >= currentVersionCode) {
            "拒绝降级安装包（versionCode $nextCode < 当前 $currentVersionCode）。"
        }
        val archiveSigners = extractSignerSha256(archiveInfo)
        require(archiveSigners.isNotEmpty()) { "更新包缺少签名证书。" }
        val installedSigners = extractInstalledSignerSha256()
        require(archiveSigners == installedSigners) {
            "更新包签名证书与当前已安装应用不一致。"
        }
        if (!debugBuild) {
            require(archiveSigners == setOf(PINNED_RELEASE_CERT_SHA256)) {
                "正式版更新包未通过固定签名证书校验。"
            }
        }
    }

    private fun extractInstalledSignerSha256(): Set<String> {
        val pkgInfo = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            appContext.packageManager.getPackageInfo(
                appContext.packageName,
                PackageManager.PackageInfoFlags.of(PackageManager.GET_SIGNING_CERTIFICATES.toLong()),
            )
        } else {
            @Suppress("DEPRECATION")
            appContext.packageManager.getPackageInfo(appContext.packageName, PackageManager.GET_SIGNING_CERTIFICATES)
        }
        return extractSignerSha256(pkgInfo)
    }

    private fun extractSignerSha256(info: android.content.pm.PackageInfo): Set<String> {
        val signingInfo = info.signingInfo ?: return emptySet()
        val signatures = if (signingInfo.hasMultipleSigners()) {
            signingInfo.apkContentsSigners
        } else {
            signingInfo.signingCertificateHistory
        }.orEmpty()
        return signatures.map { sig ->
            MessageDigest.getInstance("SHA-256").digest(sig.toByteArray())
                .joinToString("") { "%02x".format(Locale.ROOT, it) }
        }.toSet()
    }

    private fun findAsset(assets: JSONArray, name: String): JSONObject? {
        for (i in 0 until assets.length()) {
            val item = assets.optJSONObject(i) ?: continue
            if (item.optString("name") == name) return item
        }
        return null
    }

    private fun findChecksumFromAssets(assets: JSONArray, targetAsset: String): String? {
        for (sumName in CHECKSUM_ASSETS) {
            val sumAsset = findAsset(assets, sumName) ?: continue
            val url = sumAsset.optString("browser_download_url")
            if (runCatching { requireAllowlistedHttpsUrl(url) }.isFailure) continue
            val text = runCatching {
                fetchAllowlistedBytes(url, "text/plain", false, MAX_WEB_BYTES, "读取校验摘要失败").toString(Charsets.UTF_8)
            }.getOrNull() ?: continue
            parseChecksumFromText(text, targetAsset)?.let { return it }
        }
        return null
    }

    private fun fetchAllowlistedBytes(
        url: String,
        accept: String,
        apiHeaders: Boolean,
        limitBytes: Int,
        errorPrefix: String,
    ): ByteArray = openAllowlistedGet(url, accept, apiHeaders, 20_000) { conn ->
        if (conn.responseCode !in 200..299) throw IOException("$errorPrefix（HTTP ${conn.responseCode}）。")
        conn.inputStream.use { input ->
            val out = ByteArrayOutputStream()
            val buf = ByteArray(16 * 1024)
            while (true) {
                val read = input.read(buf)
                if (read < 0) break
                require(read <= limitBytes - out.size()) { "更新元数据超出大小限制。" }
                out.write(buf, 0, read)
            }
            out.toByteArray()
        }
    }

    private fun <T> openAllowlistedGet(
        initialUrl: String,
        accept: String,
        apiHeaders: Boolean,
        timeoutMs: Int,
        connectTimeoutMs: Int = 15_000,
        extraHeaders: Map<String, String> = emptyMap(),
        allowedStatusCodes: Set<Int> = emptySet(),
        urlValidator: (String) -> Unit = ::requireAllowlistedHttpsUrl,
        onConnectionOpen: (HttpURLConnection) -> Unit = {},
        block: (HttpURLConnection) -> T,
    ): T {
        var current = initialUrl
        repeat(6) {
            urlValidator(current)
            val conn = (URL(current).openConnection() as HttpURLConnection).apply {
                instanceFollowRedirects = false
                connectTimeout = connectTimeoutMs
                readTimeout = timeoutMs
                requestMethod = "GET"
                setRequestProperty("Accept", accept)
                setRequestProperty("User-Agent", "one-person-lab-android/$currentVersionName")
                if (apiHeaders) setRequestProperty("X-GitHub-Api-Version", "2022-11-28")
                extraHeaders.forEach { (key, value) -> setRequestProperty(key, value) }
            }
            onConnectionOpen(conn)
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
                    throw IOException("下载更新失败（HTTP $code）。")
                }
                return block(conn)
            } finally {
                conn.disconnect()
            }
        }
        throw IOException("检查更新重定向次数过多。")
    }

    private fun updatesDir(): File = File(appContext.cacheDir, "updates")

    companion object {
        internal const val REPO = "gaofeng21cn/one-person-lab-app"
        internal const val CN_MIRROR_BASE_URL = "https://dl.medopl.cn"
        internal const val MIRROR_BASE_URL = "https://dl.medopl.com"
        internal const val EXPECTED_ASSET = "OnePersonLab-Android-arm64.apk"
        private const val SOURCE_CN_MIRROR = "dl.medopl.cn (广州边缘加速)"
        private const val SOURCE_MIRROR = "dl.medopl.com (香港边缘加速)"
        private const val SOURCE_GITHUB = "GitHub Releases"
        private val CHECKSUM_ASSETS = listOf("Android-SHA256SUMS.txt", "SHA256SUMS.txt")
        internal const val PINNED_RELEASE_CERT_SHA256 =
            "06656ff9f6f32d4e42670b3128391a8f6d5d350057ad816e049114b41923e814"
        private const val MAX_API_BYTES = 2 * 1024 * 1024
        private const val MAX_WEB_BYTES = 256 * 1024
        private const val MAX_APK_BYTES = 256L * 1024 * 1024
        private val downloadFlightLocks = java.util.concurrent.ConcurrentHashMap<String, Any>()
        private val protectedDownloadPaths = java.util.concurrent.ConcurrentHashMap.newKeySet<String>()
        private val cacheSweepLock = Any()
        internal val ALLOWED_GITHUB_HOSTS = setOf(
            "api.github.com",
            "github.com",
            "objects.githubusercontent.com",
            "release-assets.githubusercontent.com",
            "dl.medopl.cn",
            "dl.medopl.com",
        )

        internal fun <T> withSingleFlightDownload(target: File, part: File, block: () -> T): T {
            val targetKey = target.canonicalFile.absolutePath
            val partKey = part.canonicalFile.absolutePath
            val mutex = downloadFlightLocks.computeIfAbsent(targetKey) { Any() }
            return synchronized(mutex) {
                protectedDownloadPaths.add(targetKey)
                protectedDownloadPaths.add(partKey)
                try {
                    block()
                } finally {
                    protectedDownloadPaths.remove(partKey)
                    protectedDownloadPaths.remove(targetKey)
                }
            }
        }

        internal fun cleanupUpdatesDirectory(dir: File, keepNames: Set<String> = emptySet()) {
            synchronized(cacheSweepLock) {
                if (!dir.isDirectory) return
                dir.listFiles().orEmpty().forEach { file ->
                    if (!file.isFile) return@forEach
                    val isManaged = keepNames.isNotEmpty() || file.name.endsWith(".part") || file.name.endsWith(".apk")
                    if (!isManaged || file.name in keepNames) return@forEach
                    val canonicalPath = runCatching { file.canonicalFile.absolutePath }.getOrDefault(file.absolutePath)
                    if (canonicalPath in protectedDownloadPaths) return@forEach
                    file.delete()
                }
            }
        }

        internal fun moveVerifiedDownloadAtomically(part: File, target: File) {
            try {
                java.nio.file.Files.move(
                    part.toPath(),
                    target.toPath(),
                    java.nio.file.StandardCopyOption.ATOMIC_MOVE,
                    java.nio.file.StandardCopyOption.REPLACE_EXISTING,
                )
            } catch (_: java.nio.file.AtomicMoveNotSupportedException) {
                java.nio.file.Files.move(
                    part.toPath(),
                    target.toPath(),
                    java.nio.file.StandardCopyOption.REPLACE_EXISTING,
                )
            }
        }

        internal fun formatVersion(semVer: OplSemVer): String =
            "${semVer.major}.${semVer.minor}.${semVer.patch}" +
                (if (semVer.preParts.isNotEmpty()) "-${semVer.preParts.joinToString(".")}" else "")

        internal fun candidateChecksumUrls(
            downloadBaseUrl: String,
            fallbackDownloadBaseUrl: String?,
            tag: String,
            checksumFile: String,
        ): List<String> = listOfNotNull(
            "$downloadBaseUrl/$tag/$checksumFile",
            fallbackDownloadBaseUrl?.let { "$it/$tag/$checksumFile" },
        ).distinct().filter { url -> runCatching { requireAllowlistedHttpsUrl(url) }.isSuccess }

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

        internal fun sourceLabelForUrl(rawUrl: String): String {
            val host = runCatching { URI(rawUrl).host }.getOrNull()
            return when {
                host.equals("dl.medopl.cn", ignoreCase = true) -> SOURCE_CN_MIRROR
                host.equals("dl.medopl.com", ignoreCase = true) -> SOURCE_MIRROR
                else -> SOURCE_GITHUB
            }
        }

        internal fun requireAllowlistedHttpsUrl(rawUrl: String) {
            val uri = URI(rawUrl)
            val scheme = uri.scheme?.lowercase(Locale.ROOT)
            val host = uri.host?.lowercase(Locale.ROOT)
            require(scheme == "https" && uri.rawUserInfo == null && host in ALLOWED_GITHUB_HOSTS) {
                "拒绝访问未授权的更新域名：$host"
            }
        }

        internal fun parseSha256Digest(raw: String?): String? {
            val trimmed = raw?.trim()?.lowercase(Locale.ROOT) ?: return null
            val hex = if (trimmed.startsWith("sha256:")) trimmed.removePrefix("sha256:") else trimmed
            return hex.takeIf { it.matches(Regex("^[0-9a-f]{64}$")) }
        }

        internal fun parseChecksumFromText(text: String, assetName: String): String? {
            for (line in text.lineSequence()) {
                val trimmed = line.trim()
                if (trimmed.isEmpty() || trimmed.startsWith("#")) continue
                val parts = trimmed.split(Regex("\\s+"), limit = 2)
                if (parts.size != 2) continue
                val digest = parseSha256Digest(parts[0]) ?: continue
                val file = parts[1].removePrefix("*").substringAfterLast('/')
                if (file == assetName) return digest
            }
            return null
        }

        internal fun prioritizeCarrierTags(
            tags: List<String>,
            includePrereleases: Boolean,
        ): List<Pair<OplSemVer, String>> = (
            tags.filter { it.contains("android", ignoreCase = true) } + tags
            )
            .distinct()
            .mapNotNull { tag ->
                val semVer = OplSemVer.parse(tag) ?: return@mapNotNull null
                if (!includePrereleases && semVer.isPrerelease) return@mapNotNull null
                semVer to tag
            }
            .sortedWith(
                compareByDescending<Pair<OplSemVer, String>> { it.first }
                    .thenByDescending { it.second.startsWith("v", ignoreCase = true) },
            )

        internal fun selectPreferredCarrierCandidate(
            channelCandidate: Pair<OplSemVer, OplAppReleaseInfo>?,
            mirrorCandidate: Pair<OplSemVer, OplAppReleaseInfo>?,
            isChannelRollbackPin: Boolean = false,
        ): Pair<OplSemVer, OplAppReleaseInfo>? {
            if (channelCandidate != null && isChannelRollbackPin) return channelCandidate
            if (channelCandidate == null) return mirrorCandidate
            if (mirrorCandidate == null) return channelCandidate
            return if (mirrorCandidate.first > channelCandidate.first) mirrorCandidate else channelCandidate
        }

        internal fun isCandidateNewer(
            currentSemVer: OplSemVer?,
            currentVersionName: String,
            candidateSemVer: OplSemVer,
            candidateTag: String,
        ): Boolean {
            if (currentSemVer == null) {
                return candidateTag.removePrefix("android-").removePrefix("v") != currentVersionName
            }
            return candidateSemVer > currentSemVer
        }
    }
}
