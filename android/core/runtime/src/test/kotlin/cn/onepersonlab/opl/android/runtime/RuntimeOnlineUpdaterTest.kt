package cn.onepersonlab.opl.android.runtime

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.BufferedReader
import java.io.File
import java.io.InputStreamReader
import java.io.OutputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.net.URL
import java.security.MessageDigest
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger

class RuntimeOnlineUpdaterTest {
    @Test
    fun parsesRuntimeTagsAndExpandedAssetsFromAtomFallback() {
        val xml = """
            <feed>
              <entry><link href="https://github.com/gaofeng21cn/one-person-lab-app/releases/tag/v1.0.1"/></entry>
              <entry><link href="https://github.com/gaofeng21cn/one-person-lab-app/releases/tag/android-v1.0.1-beta.5"/></entry>
            </feed>
        """.trimIndent()
        assertEquals(
            listOf("v1.0.1", "android-v1.0.1-beta.5"),
            RuntimeOnlineUpdater.parseAtomReleaseTags(xml, RuntimeOnlineUpdater.PRIMARY_REPO),
        )
        assertFalse("gaofeng21cn/opl-link-android" in RuntimeOnlineUpdater.REPOS)

        val html = """
            <a href="/gaofeng21cn/one-person-lab-app/releases/download/android-v1.0.1-beta.5/opl-studio-android-0.1.23-linux-arm64.tar.zst">archive</a>
            <a href="/gaofeng21cn/one-person-lab-app/releases/download/android-v1.0.1-beta.5/opl-studio-android-0.1.23-linux-arm64.tar.zst.json">json</a>
            <a href="/gaofeng21cn/one-person-lab-app/releases/download/android-v1.0.1-beta.5/opl-studio-android-0.1.23-linux-arm64.tar.zst.json.sig">sig</a>
        """.trimIndent()
        val names = RuntimeOnlineUpdater.parseExpandedAssetNames(html, RuntimeOnlineUpdater.PRIMARY_REPO, "android-v1.0.1-beta.5")
        assertTrue("opl-studio-android-0.1.23-linux-arm64.tar.zst" in names)
        assertTrue("opl-studio-android-0.1.23-linux-arm64.tar.zst.json" in names)
        assertTrue("opl-studio-android-0.1.23-linux-arm64.tar.zst.json.sig" in names)
    }

    @Test
    fun comparesStudioSemVerProperly() {
        assertTrue(RuntimeOnlineUpdater.compareStudioVersion("0.1.20", "0.1.19") > 0)
        assertTrue(RuntimeOnlineUpdater.compareStudioVersion("0.1.21-beta.10", "0.1.21-beta.2") > 0)
        assertTrue(RuntimeOnlineUpdater.compareStudioVersion("0.1.21-beta.2", "0.1.21-beta.10") < 0)
        assertTrue(RuntimeOnlineUpdater.compareStudioVersion("0.1.21", "0.1.21-beta.10") > 0)
        assertTrue(RuntimeOnlineUpdater.compareStudioVersion("0.1.21-rc.1", "0.1.21-beta.10") > 0)
        assertEquals(0, RuntimeOnlineUpdater.compareStudioVersion("0.1.19", "0.1.19"))
    }

    @Test
    fun prefersZstdArchiveAndValidatesContentRangeAndMirrorLabels() {
        assertEquals(
            "opl-studio-android-0.1.21-linux-arm64.tar.zst",
            RuntimeOnlineUpdater.selectPreferredArchiveName(
                listOf(
                    "opl-studio-android-0.1.21-linux-arm64.tar.gz",
                    "opl-studio-android-0.1.21-linux-arm64.tar.zst",
                ),
            ),
        )
        assertEquals(
            "opl-studio-android-0.1.20-linux-arm64.tar.gz",
            RuntimeOnlineUpdater.selectPreferredArchiveName(
                listOf("opl-studio-android-0.1.20-linux-arm64.tar.gz"),
            ),
        )

        assertTrue(RuntimeOnlineUpdater.isValidContentRangeStart("bytes 1024-2047/2048", 1024L, 2048L))
        assertTrue(RuntimeOnlineUpdater.isValidContentRangeStart("bytes 1024-2047/*", 1024L, 2048L))
        assertFalse(RuntimeOnlineUpdater.isValidContentRangeStart("bytes 512-2047/2048", 1024L, 2048L))
        assertFalse(RuntimeOnlineUpdater.isValidContentRangeStart("bytes 1024-2047/4096", 1024L, 2048L))
        assertFalse(RuntimeOnlineUpdater.isValidContentRangeStart(null, 1024L, 2048L))

        assertTrue(
            RuntimeOnlineUpdater.sourceLabelForUrl("https://dl.medopl.cn/app-releases/android-v1.0.1-beta.3/opl-studio-android-0.1.21-linux-arm64.tar.zst")
                .contains("dl.medopl.cn"),
        )
        assertTrue(
            RuntimeOnlineUpdater.sourceLabelForUrl("https://dl.medopl.com/app-releases/android-v1.0.1-beta.3/opl-studio-android-0.1.21-linux-arm64.tar.zst")
                .contains("dl.medopl.com"),
        )
        assertEquals(
            "GitHub Releases",
            RuntimeOnlineUpdater.sourceLabelForUrl("https://github.com/gaofeng21cn/one-person-lab-app/releases/download/android-v1.0.1-beta.3/opl-studio-android-0.1.21-linux-arm64.tar.zst"),
        )
    }

    @Test
    fun prioritizesUnifiedLatestTagsAheadOfLargeBacklogOfBetaTags() {
        val tags = listOf("v1.0.2", "v1.0.1") + (10 downTo 1).map { "android-v1.0.1-beta.$it" }
        val prioritized = RuntimeOnlineUpdater.prioritizeFeedTags(tags)
        assertEquals("v1.0.2", prioritized.first())
        assertTrue("v1.0.2" in prioritized)
        assertTrue("v1.0.1" in prioritized)
        assertTrue("android-v1.0.1-beta.10" in prioritized)
    }

    @Test
    fun allowsOfficialGithubAndMirrorHttpsOriginsOnly() {
        assertTrue(RuntimeOnlineUpdater.isAllowlistedUrl("https://github.com/gaofeng21cn/one-person-lab-app/releases/download/android-v1.0.1-beta.3/opl-studio-android-0.1.21-linux-arm64.tar.zst"))
        assertTrue(RuntimeOnlineUpdater.isAllowlistedUrl("https://dl.medopl.cn/app-releases/android-v1.0.1-beta.3/opl-studio-android-0.1.21-linux-arm64.tar.zst"))
        assertTrue(RuntimeOnlineUpdater.isAllowlistedUrl("https://dl.medopl.com/app-releases/android-v1.0.1-beta.3/opl-studio-android-0.1.21-linux-arm64.tar.zst"))
        assertFalse(RuntimeOnlineUpdater.isAllowlistedUrl("http://dl.medopl.com/android/opl-studio-android-0.1.20-linux-arm64.tar.gz"))
        assertFalse(RuntimeOnlineUpdater.isAllowlistedUrl("https://evil.example.com/runtime.tar.gz"))
    }

    @Test
    fun parsesChannelRuntimePointerAndEnforcesStablePrereleaseGate() {
        val sha = "b".repeat(64)
        val canaryJson = """
            {
              "schema": "opl_channel_manifest.v1",
              "channel": "canary",
              "snapshot_id": "2026-12-09T06-00-00Z-canary",
              "android_runtime": {
                "studio_version": "0.1.22-beta.1",
                "release_tag": "android-v1.0.1-beta.5",
                "archive_asset": "opl-studio-android-0.1.22-beta.1-linux-arm64.tar.zst",
                "archive_sha256": "sha256:$sha",
                "manifest_asset": "opl-studio-android-0.1.22-beta.1-linux-arm64.tar.zst.json",
                "signature_asset": "opl-studio-android-0.1.22-beta.1-linux-arm64.tar.zst.json.sig",
                "signature_namespace": "opl-studio-android-runtime-v1",
                "mirror_base_path": "/app-releases/android-v1.0.1-beta.5",
                "prerelease": true
              }
            }
        """.trimIndent().toByteArray(Charsets.UTF_8)

        val canaryPointer = OplUpdateChannelStore.parseAndroidRuntimePointer(canaryJson, OplUpdateChannel.CANARY)
        assertEquals("0.1.22-beta.1", canaryPointer?.studioVersion)
        assertEquals(sha, canaryPointer?.archiveSha256)
        assertEquals("/app-releases/android-v1.0.1-beta.5", canaryPointer?.mirrorBasePath)
        assertEquals(null, OplUpdateChannelStore.parseAndroidRuntimePointer(canaryJson, OplUpdateChannel.STABLE))

        val stableJson = """
            {
              "schema": "opl_channel_manifest.v1",
              "channel": "stable",
              "snapshot_id": "2026-12-09T06-00-00Z-stable",
              "android_runtime": {
                "studio_version": "1.0.2",
                "release_tag": "v1.0.2",
                "archive_asset": "opl-studio-android-1.0.2-linux-arm64.tar.zst",
                "archive_sha256": "sha256:$sha",
                "manifest_asset": "opl-studio-android-1.0.2-linux-arm64.tar.zst.json",
                "signature_asset": "opl-studio-android-1.0.2-linux-arm64.tar.zst.json.sig",
                "mirror_base_path": "/app-releases/v1.0.2",
                "prerelease": false
              }
            }
        """.trimIndent().toByteArray(Charsets.UTF_8)
        val stablePointer = OplUpdateChannelStore.parseAndroidRuntimePointer(stableJson, OplUpdateChannel.STABLE)
        assertEquals("1.0.2", stablePointer?.studioVersion)
        assertEquals("opl-studio-android-runtime-v1", stablePointer?.signatureNamespace)

        assertFalse(RuntimeOnlineUpdater.isPrereleaseVersionOrTag("v1.0.2"))
        assertFalse(RuntimeOnlineUpdater.isPrereleaseVersionOrTag("android-runtime-v0.1.19"))
        assertTrue(RuntimeOnlineUpdater.isPrereleaseVersionOrTag("android-v1.0.1-beta.4"))
        assertTrue(RuntimeOnlineUpdater.isPrereleaseVersionOrTag("0.1.22-rc.1"))
    }

    @Test
    fun preventsRuntimeVersionDowngradeAndHonorsRollbackPins() {
        assertTrue(RuntimeOnlineUpdater.compareStudioVersion("1.0.2", "0.1.22") > 0)
        assertTrue(RuntimeOnlineUpdater.compareStudioVersion("1.0.0", "26.12.5") > 0)
        assertFalse(
            RuntimeOnlineUpdater.isAlreadyInstalledOrNotNewer(
                installedSha256 = "a".repeat(64),
                installedVersion = "0.1.22",
                candidateSha256 = "b".repeat(64),
                candidateVersion = "1.0.2",
            ),
        )
        // Downgrade candidate (0.1.22 when 1.0.2 is already active) must be marked alreadyInstalled=true
        assertTrue(
            RuntimeOnlineUpdater.isAlreadyInstalledOrNotNewer(
                installedSha256 = "b".repeat(64),
                installedVersion = "1.0.2",
                candidateSha256 = "a".repeat(64),
                candidateVersion = "0.1.22",
            ),
        )
        // Same version with different SHA (hotfix rebuild) remains upgradable
        assertFalse(
            RuntimeOnlineUpdater.isAlreadyInstalledOrNotNewer(
                installedSha256 = "a".repeat(64),
                installedVersion = "1.0.2",
                candidateSha256 = "c".repeat(64),
                candidateVersion = "1.0.2",
            ),
        )

        val sha = "d".repeat(64)
        val rolledJson = """
            {
              "schema": "opl_channel_manifest.v1",
              "channel": "stable",
              "snapshot_id": "2026-12-09T05-00-00Z-s1",
              "rolled_back_from": "2026-12-09T08-00-00Z-s2",
              "android_runtime": {
                "studio_version": "1.0.1",
                "release_tag": "v1.0.1",
                "archive_asset": "opl-studio-android-1.0.1-linux-arm64.tar.zst",
                "archive_sha256": "sha256:$sha",
                "manifest_asset": "opl-studio-android-1.0.1-linux-arm64.tar.zst.json",
                "signature_asset": "opl-studio-android-1.0.1-linux-arm64.tar.zst.json.sig",
                "signature_namespace": "opl-studio-android-runtime-v1",
                "mirror_base_path": "/app-releases/v1.0.1",
                "prerelease": false
              }
            }
        """.trimIndent().toByteArray(Charsets.UTF_8)
        val rolledPointer = OplUpdateChannelStore.parseAndroidRuntimePointer(rolledJson, OplUpdateChannel.STABLE)
        assertTrue(rolledPointer?.isRollbackPin == true)
    }

    private class TinyHttpServer(
        @Volatile var handler: (rangeHeader: String?, out: OutputStream) -> Unit,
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
                    }, "opl-test-http-conn").apply {
                        isDaemon = true
                        start()
                    }
                }
            }, "opl-test-http-accept").apply {
                isDaemon = true
                start()
            }
        }

        override fun close() {
            running.set(false)
            runCatching { server.close() }
        }
    }

    private fun writeHttpHeader(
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
    fun adaptiveRouterPrefersFasterSourceAndStopsOnHttp200Probe() {
        val single = AdaptiveDownloadRouter.rankSources(
            urls = listOf("https://dl.medopl.com/only.tar.zst"),
            expectedTotalBytes = 50L * 1024L * 1024L,
        ) { _, _, _, _, _, _ -> error("single source should not probe") }
        assertEquals(1, single.size)

        val payload = ByteArray(512 * 1024) { (it % 251).toByte() }
        val slowBytesServed = AtomicInteger(0)
        val serverSlow = TinyHttpServer { _, out ->
            // Ignore Range and return full 200 OK stream slowly to confirm early probe cutoff.
            writeHttpHeader(out, 200, payload.size.toLong())
            var off = 0
            while (off < payload.size) {
                val end = minOf(off + 4096, payload.size)
                out.write(payload, off, end - off)
                out.flush()
                slowBytesServed.addAndGet(end - off)
                off = end
                Thread.sleep(20)
            }
        }
        val serverFast = TinyHttpServer { _, out ->
            val slice = payload.copyOfRange(0, 64 * 1024)
            writeHttpHeader(out, 206, slice.size.toLong(), "bytes 0-${slice.size - 1}/${payload.size}")
            out.write(slice)
        }
        try {
            val slowUrl = "http://127.0.0.1:${serverSlow.port}/artifact.tar.zst"
            val fastUrl = "http://127.0.0.1:${serverFast.port}/artifact.tar.zst"
            val policy = AdaptiveDownloadPolicy(
                probeBytes = 64L * 1024L,
                probeEarlyFinishGraceMs = 80L,
                probeEarlyFinishMinBps = 200_000L,
                probeOverallBudgetMs = 2_000L,
            )
            val tmpDir = createTempDir(prefix = "opl-adaptive-probe-")
            try {
                val outFile = File(tmpDir, "runtime.tar.zst.part")
                val destHitsSlow = AtomicBoolean(false)
                val ranked = AdaptiveDownloadRouter.rankSources(listOf(slowUrl, fastUrl), payload.size.toLong(), policy) { u, hdrs, ct, rt, onOpen, block ->
                    val conn = (URL(u).openConnection() as java.net.HttpURLConnection).apply {
                        connectTimeout = ct
                        readTimeout = rt
                        hdrs.forEach { (k, v) -> setRequestProperty(k, v) }
                    }
                    onOpen(conn)
                    try {
                        block(conn)
                    } finally {
                        conn.disconnect()
                    }
                }
                assertEquals(fastUrl, ranked.first().url)
                assertTrue("Probe cutoff should stop before draining slow full HTTP 200 body", slowBytesServed.get() < payload.size)

                // Now verify downloadArchiveWithRouting selects fastUrl directly over throttled slowUrl.
                val smallPayload = ByteArray(192 * 1024) { (it * 7 % 256).toByte() }
                serverFast.handler = { range, out ->
                    val m = range?.let { Regex("^bytes=(\\d+)-(\\d*)$").matchEntire(it.trim()) }
                    if (m != null) {
                        val s = m.groupValues[1].toInt()
                        val e = m.groupValues[2].toIntOrNull()?.coerceAtMost(smallPayload.lastIndex) ?: smallPayload.lastIndex
                        val slice = smallPayload.copyOfRange(s, e + 1)
                        writeHttpHeader(out, 206, slice.size.toLong(), "bytes $s-$e/${smallPayload.size}")
                        out.write(slice)
                    } else {
                        writeHttpHeader(out, 200, smallPayload.size.toLong())
                        out.write(smallPayload)
                    }
                }
                serverSlow.handler = { range, out ->
                    if (range?.contains("-65535") != true) {
                        destHitsSlow.set(true)
                    }
                    writeHttpHeader(out, 206, 65536L, "bytes 0-65535/${smallPayload.size}")
                    var off = 0
                    while (off < 65536) {
                        val end = minOf(off + 4096, 65536)
                        out.write(smallPayload, off, end - off)
                        out.flush()
                        off = end
                        Thread.sleep(25)
                    }
                }
                val observedSources = mutableListOf<String>()
                RuntimeOnlineUpdater.downloadArchiveWithRouting(
                    rawUrls = listOf(slowUrl, fastUrl),
                    partFile = outFile,
                    expectedBytes = smallPayload.size.toLong(),
                    policy = policy,
                    urlValidator = { it.startsWith("http://127.0.0.1:") },
                ) { prog ->
                    if (prog.stage == "downloading") observedSources.add(prog.sourceLabel)
                }
                assertFalse("Throttled first URL should not be chosen for full download", destHitsSlow.get())
                assertEquals(smallPayload.toList(), outFile.readBytes().toList())
                assertTrue(observedSources.isNotEmpty())
            } finally {
                tmpDir.deleteRecursively()
            }
        } finally {
            serverSlow.close()
            serverFast.close()
        }
    }

    @Test
    fun runtimeDownloaderSwitchesMidTransferViaRangeWhenPrimaryThrottles() {
        val totalSize = 1024 * 1024 // 1 MiB
        val payload = ByteArray(totalSize) { ((it * 13 + 7) and 0xFF).toByte() }
        val serverAPhraseTwoThrottled = AtomicBoolean(false)
        val serverBRangeRequests = mutableListOf<String>()

        // Server A: initial 64 KiB Range probe is instant (beats B's 60ms probe delay), then throttles past 192 KiB.
        val serverA = TinyHttpServer { range, out ->
            if (range == "bytes=0-65535") {
                writeHttpHeader(out, 206, 65536L, "bytes 0-65535/$totalSize")
                out.write(payload, 0, 65536)
                return@TinyHttpServer
            }
            serverAPhraseTwoThrottled.set(true)
            writeHttpHeader(out, 200, totalSize.toLong())
            var off = 0
            while (off < totalSize) {
                val chunk = if (off < 192 * 1024) 65536 else 4096
                val end = minOf(off + chunk, totalSize)
                out.write(payload, off, end - off)
                out.flush()
                off = end
                if (off > 192 * 1024) {
                    Thread.sleep(60)
                }
            }
        }

        // Server B: initial probe has small 60ms latency so A wins initially, then serves fast Range chunks.
        val serverB = TinyHttpServer { range, out ->
            if (range == "bytes=0-65535") {
                Thread.sleep(60)
                writeHttpHeader(out, 206, 65536L, "bytes 0-65535/$totalSize")
                out.write(payload, 0, 65536)
                return@TinyHttpServer
            }
            val match = range?.let { Regex("^bytes=(\\d+)-$").matchEntire(it.trim()) }
            val start = match?.groupValues?.get(1)?.toInt() ?: 0
            if (range != null) {
                synchronized(serverBRangeRequests) { serverBRangeRequests.add(range) }
            }
            val len = totalSize - start
            writeHttpHeader(out, 206, len.toLong(), "bytes $start-${totalSize - 1}/$totalSize")
            out.write(payload, start, len)
        }

        val tmpDir = createTempDir(prefix = "opl-mid-switch-")
        try {
            val urlA = "http://127.0.0.1:${serverA.port}/runtime.tar.zst"
            val urlB = "http://127.0.0.1:${serverB.port}/runtime.tar.zst"
            val partFile = File(tmpDir, "opl-runtime.tar.zst.part")
            val policy = AdaptiveDownloadPolicy(
                probeBytes = 64L * 1024L,
                probeEarlyFinishGraceMs = 300L,
                probeEarlyFinishMinBps = 200_000L,
                probeOverallBudgetMs = 2_000L,
                sustainedSlowWindowMs = 250L,
                slowSpeedThresholdBps = 200_000L,
                minRemainingBytesForSwitch = 256L * 1024L,
                minSwitchGainRatio = 1.5,
                minAlternateSpeedBps = 300_000L,
                reprobeCooldownMs = 1_000L,
            )
            val labels = mutableListOf<String>()
            val finalSource = RuntimeOnlineUpdater.downloadArchiveWithRouting(
                rawUrls = listOf(urlA, urlB),
                partFile = partFile,
                expectedBytes = totalSize.toLong(),
                policy = policy,
                urlValidator = { it.startsWith("http://127.0.0.1:") },
            ) { prog ->
                if (prog.stage == "downloading") labels.add(prog.sourceLabel)
            }
            assertTrue(serverAPhraseTwoThrottled.get())
            assertTrue("Expected server B to receive HTTP 206 resume Range request, got $serverBRangeRequests", serverBRangeRequests.isNotEmpty())
            assertTrue("Final source label should note automatic switchover: $finalSource", finalSource.contains("自动切源"))
            val expectedSha = MessageDigest.getInstance("SHA-256").digest(payload).joinToString("") { "%02x".format(it) }
            val actualSha = MessageDigest.getInstance("SHA-256").digest(partFile.readBytes()).joinToString("") { "%02x".format(it) }
            assertEquals(expectedSha, actualSha)
        } finally {
            tmpDir.deleteRecursively()
            serverA.close()
            serverB.close()
        }
    }

    @Test
    fun singleFlightPartLockProtectsActiveRuntimePartFromConcurrentCleanup() {
        val staging = createTempDir(prefix = "opl-runtime-singleflight-")
        try {
            val activePart = File(staging, "opl-runtime-active.tar.zst.part")
            val otherKeep = "opl-runtime-other.tar.zst.part"
            val stalePart = File(staging, "opl-runtime-stale.tar.zst.part").apply { writeText("stale") }
            val entered = java.util.concurrent.CountDownLatch(1)
            val proceed = java.util.concurrent.CountDownLatch(1)
            val secondEntered = AtomicBoolean(false)

            val t1 = Thread {
                RuntimeOnlineUpdater.withSingleFlightPartLock(activePart) {
                    activePart.writeText("partial-runtime")
                    entered.countDown()
                    proceed.await(5, java.util.concurrent.TimeUnit.SECONDS)
                }
            }
            val t2 = Thread {
                entered.await(5, java.util.concurrent.TimeUnit.SECONDS)
                RuntimeOnlineUpdater.withSingleFlightPartLock(activePart) {
                    secondEntered.set(true)
                }
            }
            t1.start()
            assertTrue(entered.await(5, java.util.concurrent.TimeUnit.SECONDS))
            t2.start()
            Thread.sleep(50)
            assertFalse(secondEntered.get())

            // Another concurrent download sweeping for otherKeep must NOT delete activePart!
            RuntimeOnlineUpdater.cleanupStalePartFiles(staging, keepName = otherKeep)
            assertFalse(stalePart.exists())
            assertTrue(activePart.isFile)

            proceed.countDown()
            t1.join(5_000)
            t2.join(5_000)
            assertTrue(secondEntered.get())
        } finally {
            staging.deleteRecursively()
        }
    }

    @Test
    fun enforcesChannelEpochMonotonicityAndPreventsFeedOverride() {
        val sha = "e".repeat(64)
        val epoch3 = """
            {
              "schema": "opl_channel_manifest.v1",
              "channel": "stable",
              "channel_epoch": 3,
              "snapshot_id": "s3",
              "android_runtime": {
                "studio_version": "1.0.3",
                "release_tag": "v1.0.3",
                "archive_asset": "opl-studio-android-1.0.3-linux-arm64.tar.zst",
                "archive_sha256": "sha256:$sha",
                "manifest_asset": "opl-studio-android-1.0.3-linux-arm64.tar.zst.json",
                "signature_asset": "opl-studio-android-1.0.3-linux-arm64.tar.zst.json.sig",
                "mirror_base_path": "/app-releases/v1.0.3",
                "prerelease": false
              }
            }
        """.trimIndent().toByteArray(Charsets.UTF_8)
        val legacyNoEpoch = """
            {
              "schema": "opl_channel_manifest.v1",
              "channel": "stable",
              "snapshot_id": "s0",
              "android_runtime": {
                "studio_version": "1.0.0",
                "release_tag": "v1.0.0",
                "archive_asset": "opl-studio-android-1.0.0-linux-arm64.tar.zst",
                "archive_sha256": "sha256:$sha",
                "manifest_asset": "opl-studio-android-1.0.0-linux-arm64.tar.zst.json",
                "signature_asset": "opl-studio-android-1.0.0-linux-arm64.tar.zst.json.sig",
                "mirror_base_path": "/app-releases/v1.0.0",
                "prerelease": false
              }
            }
        """.trimIndent().toByteArray(Charsets.UTF_8)

        assertEquals(3L, OplUpdateChannelStore.parseAndroidRuntimePointer(epoch3, OplUpdateChannel.STABLE, minEpoch = 3L)?.channelEpoch)
        // Stale epoch (< localEpoch=4) must be rejected.
        assertEquals(null, OplUpdateChannelStore.parseAndroidRuntimePointer(epoch3, OplUpdateChannel.STABLE, minEpoch = 4L))
        // Legacy manifest without channel_epoch is allowed before any epoch is observed, rejected afterwards.
        assertTrue(OplUpdateChannelStore.parseAndroidRuntimePointer(legacyNoEpoch, OplUpdateChannel.STABLE, minEpoch = 0L) != null)
        assertEquals(null, OplUpdateChannelStore.parseAndroidRuntimePointer(legacyNoEpoch, OplUpdateChannel.STABLE, minEpoch = 4L))

        val dummyManifest = AndroidRuntimeArtifactVerifier.Manifest(
            artifactName = "a.tar.zst",
            artifactBytes = 10L,
            artifactSha256 = sha,
            rootfsBytes = 20L,
            studioVersion = "1.0.3",
            studioCommit = "0000000",
            appCommit = "0000000",
            frameworkCommit = "0000000",
            codexVersion = "0.0.0",
            entrypoint = "/bin/sh",
        )
        val channelCand = RuntimeOnlineCandidate(
            tag = "v1.0.3",
            manifest = dummyManifest,
            manifestBytes = ByteArray(0),
            signatureBytes = ByteArray(0),
            archiveUrl = "https://dl.medopl.cn/app-releases/v1.0.3/a.tar.zst",
            alreadyInstalled = false,
        )
        val feedCand = channelCand.copy(
            tag = "v9.9.9",
            manifest = dummyManifest.copy(studioVersion = "9.9.9"),
        )
        // Authoritative channel decision must never be overridden by a higher-version Atom/HTML feed candidate.
        assertEquals("1.0.3", RuntimeOnlineUpdater.pickPreferredCandidate(channelCand, feedCand, isChannelRollbackPin = false)?.manifest?.studioVersion)
        assertEquals("9.9.9", RuntimeOnlineUpdater.pickPreferredCandidate(null, feedCand)?.manifest?.studioVersion)
    }
}
