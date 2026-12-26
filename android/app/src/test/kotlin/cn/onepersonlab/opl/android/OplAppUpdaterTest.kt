package cn.onepersonlab.opl.android

import cn.onepersonlab.opl.android.runtime.AdaptiveDownloadPolicy
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.BufferedReader
import java.io.File
import java.io.InputStreamReader
import java.io.OutputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.security.MessageDigest
import java.util.concurrent.atomic.AtomicBoolean

class OplAppUpdaterTest {
    @Test
    fun parsesAtomTagsAndExpandedAssetsForAndroidRelease() {
        val xml = """
            <feed>
              <entry><link href="https://github.com/gaofeng21cn/one-person-lab-app/releases/tag/v1.0.1"/></entry>
              <entry><link href="https://github.com/gaofeng21cn/one-person-lab-app/releases/tag/android-v1.0.1-beta.2"/></entry>
            </feed>
        """.trimIndent()
        val tags = OplAppUpdater.parseAtomReleaseTags(xml, OplAppUpdater.REPO)
        assertEquals(listOf("v1.0.1", "android-v1.0.1-beta.2"), tags)

        val html = """
            <a href="/gaofeng21cn/one-person-lab-app/releases/download/android-v1.0.1-beta.2/OnePersonLab-Android-arm64.apk">apk</a>
            <a href="/gaofeng21cn/one-person-lab-app/releases/download/android-v1.0.1-beta.2/Android-SHA256SUMS.txt">sums</a>
        """.trimIndent()
        val names = OplAppUpdater.parseExpandedAssetNames(html, OplAppUpdater.REPO, "android-v1.0.1-beta.2")
        assertTrue("OnePersonLab-Android-arm64.apk" in names)
        assertTrue("Android-SHA256SUMS.txt" in names)
    }

    @Test
    fun parsesSemVerIncludingAndroidPrefixAndDetectsNewerBeta() {
        val v1 = OplSemVer.parse("1.0.1-beta.1")
        val v2 = OplSemVer.parse("android-v1.0.1-beta.2")
        val v10 = OplSemVer.parse("android-v1.0.1-beta.10")
        val vRc = OplSemVer.parse("1.0.1-rc.1")
        val vStable = OplSemVer.parse("1.0.1")
        assertNotNull(v1)
        assertNotNull(v2)
        assertNotNull(v10)
        assertNotNull(vRc)
        assertNotNull(vStable)
        assertTrue(v2!! > v1!!)
        assertTrue(v10!! > v2)
        assertTrue(vRc!! > v10)
        assertTrue(vStable!! > vRc)
        assertEquals("1.0.1-beta.10", OplAppUpdater.formatVersion(v10))
        assertTrue(OplAppUpdater.isCandidateNewer(v2, "1.0.1-beta.2", v10, "android-v1.0.1-beta.10"))
        assertFalse(OplAppUpdater.isCandidateNewer(v10, "1.0.1-beta.10", v2, "android-v1.0.1-beta.2"))

        val urls = OplAppUpdater.candidateChecksumUrls(
            downloadBaseUrl = "${OplAppUpdater.MIRROR_BASE_URL}/app-releases",
            fallbackDownloadBaseUrl = "${OplAppUpdater.MIRROR_BASE_URL}/app-releases/download",
            tag = "android-v1.0.1-beta.4",
            checksumFile = "Android-SHA256SUMS.txt",
        )
        assertEquals(2, urls.size)
        assertTrue(urls[0].endsWith("/app-releases/android-v1.0.1-beta.4/Android-SHA256SUMS.txt"))
        assertTrue(urls[1].endsWith("/app-releases/download/android-v1.0.1-beta.4/Android-SHA256SUMS.txt"))
    }

    @Test
    fun parsesChecksumsAndEnforcesHttpsAllowlist() {
        val sha = "a".repeat(64)
        val parsed = OplAppUpdater.parseChecksumFromText("$sha  OnePersonLab-Android-arm64.apk\n", "OnePersonLab-Android-arm64.apk")
        assertEquals(sha, parsed)

        OplAppUpdater.requireAllowlistedHttpsUrl("https://github.com/gaofeng21cn/one-person-lab-app/releases")
        OplAppUpdater.requireAllowlistedHttpsUrl("https://objects.githubusercontent.com/foo")
        OplAppUpdater.requireAllowlistedHttpsUrl("https://dl.medopl.cn/app-releases/android-v1.0.1-beta.3/OnePersonLab-Android-arm64.apk")
        OplAppUpdater.requireAllowlistedHttpsUrl("https://dl.medopl.com/app-releases/android-v1.0.1-beta.3/OnePersonLab-Android-arm64.apk")
        assertTrue(
            OplAppUpdater.sourceLabelForUrl("https://dl.medopl.cn/app-releases/android-v1.0.1-beta.3/OnePersonLab-Android-arm64.apk")
                .contains("dl.medopl.cn"),
        )
        assertTrue(
            OplAppUpdater.sourceLabelForUrl("https://dl.medopl.com/app-releases/android-v1.0.1-beta.3/OnePersonLab-Android-arm64.apk")
                .contains("dl.medopl.com"),
        )
        assertEquals(
            "GitHub Releases",
            OplAppUpdater.sourceLabelForUrl("https://github.com/gaofeng21cn/one-person-lab-app/releases/download/android-v1.0.1-beta.3/OnePersonLab-Android-arm64.apk"),
        )
    }

    @Test
    fun cachesDeterministicContentSecurityPolicyPerOriginAndHtmlDigest() {
        val html = "<html><head><script>window.__OPL=1;</script></head><body></body></html>".toByteArray()
        val first = studioContentSecurityPolicy("http://127.0.0.1:46779", 46779, html)
        val second = studioContentSecurityPolicy("http://127.0.0.1:46779", 46779, html)
        assertEquals(first, second)
        assertTrue(first.contains("'sha256-"))
    }

    @Test
    fun parsesCarrierChannelPointerAndSelectsDefaultChannelFromVersion() {
        assertEquals(
            cn.onepersonlab.opl.android.runtime.OplUpdateChannel.CANARY,
            cn.onepersonlab.opl.android.runtime.OplUpdateChannel.defaultForInstalledVersion("1.0.1-beta.4"),
        )
        assertEquals(
            cn.onepersonlab.opl.android.runtime.OplUpdateChannel.STABLE,
            cn.onepersonlab.opl.android.runtime.OplUpdateChannel.defaultForInstalledVersion("1.0.2"),
        )
        val sha = "c".repeat(64)
        val json = """
            {
              "schema": "opl_channel_manifest.v1",
              "channel": "canary",
              "snapshot_id": "2026-12-09T06-00-00Z-canary",
              "android_carrier": {
                "display_version": "1.0.1-beta.5",
                "release_tag": "android-v1.0.1-beta.5",
                "apk_asset": "OnePersonLab-Android-arm64.apk",
                "apk_sha256": "sha256:$sha",
                "mirror_base_path": "/app-releases/android-v1.0.1-beta.5",
                "prerelease": true
              }
            }
        """.trimIndent().toByteArray(Charsets.UTF_8)
        val canary = cn.onepersonlab.opl.android.runtime.OplUpdateChannelStore.parseAndroidCarrierPointer(
            json,
            cn.onepersonlab.opl.android.runtime.OplUpdateChannel.CANARY,
        )
        assertNotNull(canary)
        assertEquals("1.0.1-beta.5", canary?.displayVersion)
        assertEquals(sha, canary?.apkSha256)
        val stableRejected = cn.onepersonlab.opl.android.runtime.OplUpdateChannelStore.parseAndroidCarrierPointer(
            json,
            cn.onepersonlab.opl.android.runtime.OplUpdateChannel.STABLE,
        )
        assertEquals(null, stableRejected)
    }

    @Test
    fun localDefaultBuildConfigVersionAlignsWithRootPackageJsonSemVer() {
        val parsed = OplSemVer.parse(BuildConfig.VERSION_NAME)
        assertNotNull("BuildConfig.VERSION_NAME (${BuildConfig.VERSION_NAME}) must be valid SemVer", parsed)
        if (System.getenv("OPL_ANDROID_VERSION_NAME").isNullOrBlank()) {
            val rootPkg = listOf(java.io.File("../../package.json"), java.io.File("../package.json"))
                .firstOrNull { it.isFile }
            assertNotNull("Root package.json must be readable from :app unit tests", rootPkg)
            val pkgVer = Regex(""""version"\s*:\s*"([^"]+)"""").find(rootPkg!!.readText())?.groupValues?.getOrNull(1)
            assertEquals(pkgVer, BuildConfig.VERSION_NAME)
            assertEquals(1_000_099, BuildConfig.VERSION_CODE)
        }
    }

    @Test
    fun ranksEpoch1AboveLegacyCalendarBacklogAndPrefersNewerMirrorOverLaggingChannel() {
        val vEpoch1Ga = requireNotNull(OplSemVer.parse("v1.0.2"))
        val vEpoch1Beta = requireNotNull(OplSemVer.parse("android-v1.0.1-beta.6"))
        val vLegacyCal = requireNotNull(OplSemVer.parse("v26.12.5"))
        val vEpoch0 = requireNotNull(OplSemVer.parse("v0.5.0"))
        assertTrue("Epoch-1 GA must outrank legacy 26.x calendar release", vEpoch1Ga > vLegacyCal)
        assertTrue("Epoch-1 beta must outrank legacy 26.x calendar release", vEpoch1Beta > vLegacyCal)
        assertTrue("Epoch-1 must outrank 0.x", vEpoch1Ga > vEpoch0)

        val calendarBacklog = (1..10).map { "v26.12.$it" }
        val feedTags = calendarBacklog + listOf("android-v1.0.1-beta.6", "v1.0.2")
        val prioritizedCanary = OplAppUpdater.prioritizeCarrierTags(feedTags, includePrereleases = true)
        assertEquals("v1.0.2", prioritizedCanary[0].second)
        assertEquals("android-v1.0.1-beta.6", prioritizedCanary[1].second)

        val prioritizedStable = OplAppUpdater.prioritizeCarrierTags(feedTags, includePrereleases = false)
        assertEquals("v1.0.2", prioritizedStable[0].second)
        assertFalse(prioritizedStable.any { it.second.contains("beta") })

        val channelLagging = requireNotNull(OplSemVer.parse("1.0.1-beta.4")) to OplAppReleaseInfo(
            tag = "android-v1.0.1-beta.4",
            version = "1.0.1-beta.4",
            assetName = OplAppUpdater.EXPECTED_ASSET,
            downloadUrl = "${OplAppUpdater.MIRROR_BASE_URL}/app-releases/android-v1.0.1-beta.4/${OplAppUpdater.EXPECTED_ASSET}",
            sizeBytes = 0L,
            expectedSha256 = "a".repeat(64),
            notes = "",
            prerelease = true,
        )
        val mirrorNewer = vEpoch1Ga to OplAppReleaseInfo(
            tag = "v1.0.2",
            version = "1.0.2",
            assetName = OplAppUpdater.EXPECTED_ASSET,
            downloadUrl = "${OplAppUpdater.MIRROR_BASE_URL}/app-releases/v1.0.2/${OplAppUpdater.EXPECTED_ASSET}",
            sizeBytes = 0L,
            expectedSha256 = "b".repeat(64),
            notes = "",
            prerelease = false,
        )
        val picked = OplAppUpdater.selectPreferredCarrierCandidate(channelLagging, mirrorNewer, isChannelRollbackPin = false)
        assertEquals("v1.0.2", picked?.second?.tag)

        val pinned = OplAppUpdater.selectPreferredCarrierCandidate(channelLagging, mirrorNewer, isChannelRollbackPin = true)
        assertEquals("android-v1.0.1-beta.4", pinned?.second?.tag)
    }

    private class TinyApkServer(
        private val handler: (rangeHeader: String?, out: OutputStream) -> Unit,
    ) : AutoCloseable {
        private val server = ServerSocket(0, 16, InetAddress.getByName("127.0.0.1"))
        val port: Int get() = server.localPort
        private val running = AtomicBoolean(true)

        init {
            Thread({
                while (running.get()) {
                    val socket = runCatching { server.accept() }.getOrNull() ?: break
                    Thread({
                        runCatching {
                            socket.use { sock ->
                                val reader = BufferedReader(InputStreamReader(sock.getInputStream(), Charsets.ISO_8859_1))
                                var range: String? = null
                                var line = reader.readLine()
                                while (!line.isNullOrEmpty()) {
                                    if (line.startsWith("Range:", ignoreCase = true)) {
                                        range = line.substringAfter(':').trim()
                                    }
                                    line = reader.readLine()
                                }
                                val out = sock.getOutputStream()
                                handler(range, out)
                                out.flush()
                            }
                        }
                    }, "opl-apk-http-conn").apply {
                        isDaemon = true
                        start()
                    }
                }
            }, "opl-apk-http-accept").apply {
                isDaemon = true
                start()
            }
        }

        override fun close() {
            running.set(false)
            runCatching { server.close() }
        }
    }

    private fun writeApkHttpHeader(
        out: OutputStream,
        status: Int,
        contentLength: Long,
        contentRange: String? = null,
    ) {
        val reason = if (status == 206) "Partial Content" else "OK"
        val sb = StringBuilder()
        sb.append("HTTP/1.1 ").append(status).append(' ').append(reason).append("\r\n")
        sb.append("Content-Length: ").append(contentLength).append("\r\n")
        if (contentRange != null) {
            sb.append("Content-Range: ").append(contentRange).append("\r\n")
        }
        sb.append("Connection: close\r\n\r\n")
        out.write(sb.toString().toByteArray(Charsets.ISO_8859_1))
        out.flush()
    }

    @Test
    fun apkUpdaterRanksFasterSourceAndSupportsMidTransferRangeSwitch() {
        val totalSize = 768 * 1024
        val payload = ByteArray(totalSize) { ((it * 17 + 3) and 0xFF).toByte() }
        val expectedSha = MessageDigest.getInstance("SHA-256").digest(payload).joinToString("") { "%02x".format(it) }
        val serverBRanges = mutableListOf<String>()

        val serverSlowAfterBurst = TinyApkServer { range, out ->
            if (range == "bytes=0-65535") {
                writeApkHttpHeader(out, 206, 65536L, "bytes 0-65535/$totalSize")
                out.write(payload, 0, 65536)
                return@TinyApkServer
            }
            writeApkHttpHeader(out, 200, totalSize.toLong())
            var off = 0
            while (off < totalSize) {
                val chunk = if (off < 128 * 1024) 65536 else 4096
                val end = minOf(off + chunk, totalSize)
                out.write(payload, off, end - off)
                out.flush()
                off = end
                if (off > 128 * 1024) Thread.sleep(60)
            }
        }
        val serverFast = TinyApkServer { range, out ->
            if (range == "bytes=0-65535") {
                Thread.sleep(50)
                writeApkHttpHeader(out, 206, 65536L, "bytes 0-65535/$totalSize")
                out.write(payload, 0, 65536)
                return@TinyApkServer
            }
            val start = range?.let { Regex("^bytes=(\\d+)-$").matchEntire(it.trim()) }
                ?.groupValues?.get(1)?.toInt() ?: 0
            if (range != null) synchronized(serverBRanges) { serverBRanges.add(range) }
            val len = totalSize - start
            writeApkHttpHeader(out, 206, len.toLong(), "bytes $start-${totalSize - 1}/$totalSize")
            out.write(payload, start, len)
        }

        val tmpDir = createTempDir(prefix = "opl-apk-adaptive-")
        try {
            val part = File(tmpDir, "OnePersonLab.apk.part")
            val updater = OplAppUpdater(
                context = object : android.content.ContextWrapper(null) {
                    override fun getApplicationContext() = this
                },
                currentVersionName = "1.0.2",
                currentVersionCode = 1_000_299L,
                debugBuild = true,
                apkUriProvider = { android.net.Uri.EMPTY },
            )
            val policy = AdaptiveDownloadPolicy(
                probeBytes = 64L * 1024L,
                probeEarlyFinishGraceMs = 300L,
                probeEarlyFinishMinBps = 200_000L,
                probeOverallBudgetMs = 2_000L,
                sustainedSlowWindowMs = 250L,
                slowSpeedThresholdBps = 200_000L,
                minRemainingBytesForSwitch = 192L * 1024L,
                minSwitchGainRatio = 1.5,
                minAlternateSpeedBps = 300_000L,
                reprobeCooldownMs = 1_000L,
            )
            val sources = mutableListOf<String>()
            val actualSha = updater.downloadApkAcrossSources(
                urls = listOf(
                    "http://127.0.0.1:${serverSlowAfterBurst.port}/app.apk",
                    "http://127.0.0.1:${serverFast.port}/app.apk",
                ),
                part = part,
                sizeBytes = totalSize.toLong(),
                allowResume = true,
                policy = policy,
                urlValidator = { url -> require(url.startsWith("http://127.0.0.1:")) },
                onSourceChanged = { sources.add(it) },
            )
            assertEquals(expectedSha, actualSha)
            assertTrue("Expected Range handover to fast server, got $serverBRanges", serverBRanges.isNotEmpty())
            assertTrue(sources.any { it.contains("自动切源") })
        } finally {
            tmpDir.deleteRecursively()
            serverSlowAfterBurst.close()
            serverFast.close()
        }
    }

    @Test
    fun protectsInFlightDownloadFromConcurrentSweepAndMovesAtomically() {
        val tmpDir = createTempDir(prefix = "opl-apk-singleflight-")
        try {
            val target = File(tmpDir, "v1.0.3-OnePersonLab-Android-arm64.apk")
            val part = File(tmpDir, "v1.0.3-OnePersonLab-Android-arm64.apk.part")
            val stale = File(tmpDir, "v1.0.1-OnePersonLab-Android-arm64.apk.part").apply { writeText("stale") }
            target.writeText("previous-verified-apk")

            val enteredFirst = java.util.concurrent.CountDownLatch(1)
            val releaseFirst = java.util.concurrent.CountDownLatch(1)
            val secondStartedBody = AtomicBoolean(false)

            val worker1 = Thread {
                OplAppUpdater.withSingleFlightDownload(target, part) {
                    part.writeText("in-flight-bytes")
                    enteredFirst.countDown()
                    releaseFirst.await(5, java.util.concurrent.TimeUnit.SECONDS)
                    OplAppUpdater.moveVerifiedDownloadAtomically(part, target)
                }
            }
            val worker2 = Thread {
                enteredFirst.await(5, java.util.concurrent.TimeUnit.SECONDS)
                OplAppUpdater.withSingleFlightDownload(target, part) {
                    secondStartedBody.set(true)
                }
            }
            worker1.start()
            assertTrue(enteredFirst.await(5, java.util.concurrent.TimeUnit.SECONDS))
            worker2.start()
            Thread.sleep(60)
            // Second flight for same target must block on single-flight lock!
            assertFalse(secondStartedBody.get())

            // Concurrent cleanupUpdatesDirectory (e.g., cleanupCache()) must delete stale file but preserve active part & target!
            OplAppUpdater.cleanupUpdatesDirectory(tmpDir)
            assertFalse(stale.exists())
            assertTrue(part.isFile)
            assertTrue(target.isFile)

            releaseFirst.countDown()
            worker1.join(5_000)
            worker2.join(5_000)
            assertTrue(secondStartedBody.get())
            assertFalse(part.exists())
            assertEquals("in-flight-bytes", target.readText())
        } finally {
            tmpDir.deleteRecursively()
        }
    }
}
