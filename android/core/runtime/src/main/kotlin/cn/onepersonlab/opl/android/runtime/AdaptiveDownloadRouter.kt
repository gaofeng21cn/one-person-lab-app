package cn.onepersonlab.opl.android.runtime

import java.io.IOException
import java.net.HttpURLConnection
import java.util.Collections
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.atomic.AtomicReference

data class AdaptiveDownloadPolicy(
    val probeBytes: Long = 512L * 1024L,
    val probeConnectTimeoutMs: Int = 2_500,
    val probeReadTimeoutMs: Int = 3_500,
    val probeOverallBudgetMs: Long = 4_500L,
    val probeEarlyFinishGraceMs: Long = 800L,
    val probeEarlyFinishMinBps: Long = 2_000_000L,
    val minValidProbeBytes: Long = 16L * 1024L,
    val referencePayloadBytes: Long = 50L * 1024L * 1024L,
    val sustainedSlowWindowMs: Long = 15_000L,
    val slowSpeedThresholdBps: Long = 1_500_000L,
    val minRemainingBytesForSwitch: Long = 30L * 1024L * 1024L,
    val minSwitchGainRatio: Double = 1.8,
    val minAlternateSpeedBps: Long = 2_000_000L,
    val reprobeCooldownMs: Long = 60_000L,
    val maxMidTransferSwitches: Int = 3,
)

data class SourceProbeSample(
    val url: String,
    val bytesRead: Long,
    val ttfbNs: Long,
    val bodyElapsedNs: Long,
    val totalElapsedNs: Long,
    val effectiveBps: Long,
    val completed: Boolean,
    val error: Throwable? = null,
)

class SwitchSourceException(
    val targetUrl: String,
    val targetBps: Long,
    val previousBps: Long,
) : IOException("Switching download source to $targetUrl ($targetBps B/s vs $previousBps B/s)")

object AdaptiveDownloadRouter {
    fun computeEffectiveScoreBps(
        bytesRead: Long,
        ttfbNs: Long,
        bodyElapsedNs: Long,
        totalElapsedNs: Long,
        expectedTotalBytes: Long,
        policy: AdaptiveDownloadPolicy,
    ): Long {
        if (bytesRead <= 0L) return 0L
        val refBytes = if (expectedTotalBytes > 0L) expectedTotalBytes else policy.referencePayloadBytes
        val safeBodyNs = bodyElapsedNs.coerceAtLeast(1_000_000L)
        val bodyBps = (bytesRead.toDouble() * 1_000_000_000.0) / safeBodyNs.toDouble()
        val effectiveTtfbNs = if (ttfbNs > 0L) ttfbNs else (totalElapsedNs - bodyElapsedNs).coerceAtLeast(0L)
        val ttfbSec = effectiveTtfbNs.toDouble() / 1_000_000_000.0
        val estTotalSec = ttfbSec + (refBytes.toDouble() / bodyBps.coerceAtLeast(1.0))
        return (refBytes.toDouble() / estTotalSec.coerceAtLeast(0.001)).toLong().coerceAtLeast(1L)
    }

    fun rankSources(
        urls: List<String>,
        expectedTotalBytes: Long,
        policy: AdaptiveDownloadPolicy = AdaptiveDownloadPolicy(),
        openProbe: (
            url: String,
            headers: Map<String, String>,
            connectTimeoutMs: Int,
            readTimeoutMs: Int,
            onOpen: (HttpURLConnection) -> Unit,
            block: (HttpURLConnection) -> SourceProbeSample,
        ) -> SourceProbeSample,
    ): List<SourceProbeSample> {
        val unique = urls.distinct().take(3)
        if (unique.isEmpty()) return emptyList()
        if (unique.size == 1) {
            return listOf(
                SourceProbeSample(
                    url = unique.first(),
                    bytesRead = 0L,
                    ttfbNs = 0L,
                    bodyElapsedNs = 0L,
                    totalElapsedNs = 0L,
                    effectiveBps = 0L,
                    completed = false,
                ),
            )
        }
        return probeSources(unique, expectedTotalBytes, policy, openProbe = openProbe)
    }

    fun probeSources(
        urls: List<String>,
        expectedTotalBytes: Long,
        policy: AdaptiveDownloadPolicy = AdaptiveDownloadPolicy(),
        externalCancel: AtomicBoolean? = null,
        openProbe: (
            url: String,
            headers: Map<String, String>,
            connectTimeoutMs: Int,
            readTimeoutMs: Int,
            onOpen: (HttpURLConnection) -> Unit,
            block: (HttpURLConnection) -> SourceProbeSample,
        ) -> SourceProbeSample,
    ): List<SourceProbeSample> {
        val unique = urls.distinct().take(3)
        if (unique.isEmpty()) return emptyList()

        val targetProbeBytes = if (expectedTotalBytes > 0L) {
            minOf(policy.probeBytes, expectedTotalBytes).coerceAtLeast(1L)
        } else {
            policy.probeBytes.coerceAtLeast(1L)
        }
        val minRequiredBytes = minOf(policy.minValidProbeBytes, targetProbeBytes).coerceAtLeast(1L)
        val headers = mapOf(
            "Accept-Encoding" to "identity",
            "Range" to "bytes=0-${targetProbeBytes - 1L}",
        )

        val cancelled = AtomicBoolean(externalCancel?.get() == true)
        val isCancelled = { cancelled.get() || externalCancel?.get() == true }
        val activeConnections = Collections.synchronizedSet(mutableSetOf<HttpURLConnection>())
        val results = arrayOfNulls<SourceProbeSample>(unique.size)
        val allDone = CountDownLatch(unique.size)
        val fastFinish = CountDownLatch(1)
        val fastFinishTriggered = AtomicBoolean(false)

        unique.forEachIndexed { idx, url ->
            Thread({
                val startedNs = System.nanoTime()
                var openedConn: HttpURLConnection? = null
                val sample = runCatching {
                    openProbe(
                        url,
                        headers,
                        policy.probeConnectTimeoutMs,
                        policy.probeReadTimeoutMs,
                        { conn ->
                            openedConn = conn
                            activeConnections.add(conn)
                            if (isCancelled()) {
                                runCatching { conn.disconnect() }
                            }
                        },
                    ) { conn ->
                        val code = conn.responseCode
                        if (code != 200 && code != 206) {
                            throw IOException("Probe HTTP $code")
                        }
                        val buffer = ByteArray(64 * 1024)
                        var bytesRead = 0L
                        var firstByteNs = 0L
                        conn.inputStream.use { input ->
                            while (!isCancelled() && bytesRead < targetProbeBytes) {
                                val remaining = (targetProbeBytes - bytesRead).toInt().coerceAtMost(buffer.size)
                                val read = input.read(buffer, 0, remaining)
                                if (read < 0) break
                                if (read == 0) continue
                                if (firstByteNs == 0L) {
                                    firstByteNs = System.nanoTime()
                                }
                                bytesRead += read
                            }
                        }
                        val doneNs = System.nanoTime()
                        val effectiveFirstNs = if (firstByteNs > 0L) firstByteNs else doneNs
                        val ttfbNs = (effectiveFirstNs - startedNs).coerceAtLeast(0L)
                        val bodyElapsedNs = (doneNs - effectiveFirstNs).coerceAtLeast(1_000_000L)
                        val totalElapsedNs = (doneNs - startedNs).coerceAtLeast(1_000_000L)
                        val contentLen = conn.contentLengthLong
                        val reachedFullTarget = bytesRead >= targetProbeBytes ||
                            (code == 200 && contentLen in 1L..targetProbeBytes && bytesRead >= contentLen)
                        val validSample = (reachedFullTarget || bytesRead >= minRequiredBytes) && !isCancelled()
                        val effectiveBps = if (validSample) {
                            computeEffectiveScoreBps(
                                bytesRead = bytesRead,
                                ttfbNs = ttfbNs,
                                bodyElapsedNs = bodyElapsedNs,
                                totalElapsedNs = totalElapsedNs,
                                expectedTotalBytes = expectedTotalBytes,
                                policy = policy,
                            )
                        } else {
                            0L
                        }
                        SourceProbeSample(
                            url = url,
                            bytesRead = bytesRead,
                            ttfbNs = ttfbNs,
                            bodyElapsedNs = bodyElapsedNs,
                            totalElapsedNs = totalElapsedNs,
                            effectiveBps = effectiveBps,
                            completed = validSample,
                        )
                    }
                }.getOrElse { err ->
                    val doneNs = System.nanoTime()
                    SourceProbeSample(
                        url = url,
                        bytesRead = 0L,
                        ttfbNs = 0L,
                        bodyElapsedNs = 0L,
                        totalElapsedNs = (doneNs - startedNs).coerceAtLeast(0L),
                        effectiveBps = 0L,
                        completed = false,
                        error = err,
                    )
                }
                openedConn?.let { activeConnections.remove(it) }
                results[idx] = sample
                if (sample.completed && (unique.size == 1 || sample.effectiveBps >= policy.probeEarlyFinishMinBps)) {
                    if (fastFinishTriggered.compareAndSet(false, true)) {
                        fastFinish.countDown()
                    }
                }
                allDone.countDown()
            }, "opl-probe-${idx + 1}").apply {
                isDaemon = true
                start()
            }
        }

        val deadlineNs = System.nanoTime() + policy.probeOverallBudgetMs * 1_000_000L
        if (allDone.count > 0L) {
            val remainingBeforeFastNs = (deadlineNs - System.nanoTime()).coerceAtLeast(0L)
            if (fastFinish.await(remainingBeforeFastNs, TimeUnit.NANOSECONDS)) {
                val graceNs = minOf(
                    policy.probeEarlyFinishGraceMs * 1_000_000L,
                    (deadlineNs - System.nanoTime()).coerceAtLeast(0L),
                )
                if (graceNs > 0L && allDone.count > 0L) {
                    allDone.await(graceNs, TimeUnit.NANOSECONDS)
                }
            }
        }
        cancelled.set(true)
        synchronized(activeConnections) {
            activeConnections.forEach { conn -> runCatching { conn.disconnect() } }
        }
        allDone.await(150L, TimeUnit.MILLISECONDS)

        val indexed = unique.mapIndexed { idx, url ->
            idx to (results[idx] ?: SourceProbeSample(
                url = url,
                bytesRead = 0L,
                ttfbNs = 0L,
                bodyElapsedNs = 0L,
                totalElapsedNs = policy.probeOverallBudgetMs * 1_000_000L,
                effectiveBps = 0L,
                completed = false,
            ))
        }
        return indexed.sortedWith(
            compareByDescending<Pair<Int, SourceProbeSample>> { it.second.completed && it.second.effectiveBps > 0L }
                .thenByDescending { it.second.effectiveBps }
                .thenBy { it.first },
        ).map { it.second }
    }

    class SlidingSpeedTracker(
        private val windowNs: Long,
        private val minSampleIntervalNs: Long = 100_000_000L,
    ) {
        private data class Point(val tsNs: Long, val totalBytes: Long)

        private val points = ArrayDeque<Point>()
        private var startNs = -1L
        private var initialized = false

        fun reset(nowNs: Long, initialBytes: Long) {
            points.clear()
            startNs = nowNs
            initialized = true
            points.addLast(Point(nowNs, initialBytes))
        }

        fun record(nowNs: Long, totalBytes: Long) {
            if (!initialized) {
                reset(nowNs, totalBytes)
                return
            }
            val last = points.lastOrNull()
            if (last == null || nowNs - last.tsNs >= minSampleIntervalNs) {
                points.addLast(Point(nowNs, totalBytes))
            }
            prune(nowNs)
        }

        fun sustainedBps(nowNs: Long, totalBytes: Long): Long? {
            if (!initialized || nowNs - startNs < windowNs) return null
            prune(nowNs)
            val anchor = points.firstOrNull() ?: return null
            val elapsedNs = (nowNs - anchor.tsNs).coerceAtLeast(1_000_000L)
            if (elapsedNs < (windowNs * 8L) / 10L) return null
            val delta = (totalBytes - anchor.totalBytes).coerceAtLeast(0L)
            return (delta * 1_000_000_000L) / elapsedNs
        }

        private fun prune(nowNs: Long) {
            val cutoffNs = nowNs - windowNs
            while (points.size > 1 && points[1].tsNs <= cutoffNs) {
                points.removeFirst()
            }
        }
    }

    class MidTransferFailoverMonitor(
        private val alternateUrls: List<String>,
        private val expectedTotalBytes: Long,
        private val policy: AdaptiveDownloadPolicy,
        private val probeAlternates: (AtomicBoolean) -> List<SourceProbeSample>,
    ) {
        private val cancelled = AtomicBoolean(false)
        private val probing = AtomicBoolean(false)
        private val pendingSwitch = AtomicReference<SwitchSourceException?>(null)
        private val hasProbed = AtomicBoolean(false)
        private val lastProbeNs = AtomicLong(0L)

        fun onSample(nowNs: Long, downloadedBytes: Long, sustainedBps: Long?) {
            if (cancelled.get() || alternateUrls.isEmpty() || sustainedBps == null) return
            if (pendingSwitch.get() != null) return
            if (expectedTotalBytes > 0L && (expectedTotalBytes - downloadedBytes) < policy.minRemainingBytesForSwitch) {
                return
            }
            if (sustainedBps >= policy.slowSpeedThresholdBps) return
            if (hasProbed.get() && (nowNs - lastProbeNs.get()) < policy.reprobeCooldownMs * 1_000_000L) return
            if (!probing.compareAndSet(false, true)) return
            hasProbed.set(true)
            lastProbeNs.set(nowNs)

            Thread({
                try {
                    if (cancelled.get()) return@Thread
                    val ranked = probeAlternates(cancelled)
                    if (cancelled.get()) return@Thread
                    val best = ranked.firstOrNull { it.completed && it.effectiveBps > 0L } ?: return@Thread
                    val thresholdBps = (sustainedBps.coerceAtLeast(1L).toDouble() * policy.minSwitchGainRatio).toLong()
                    if (best.effectiveBps >= policy.minAlternateSpeedBps && best.effectiveBps >= thresholdBps) {
                        pendingSwitch.compareAndSet(
                            null,
                            SwitchSourceException(
                                targetUrl = best.url,
                                targetBps = best.effectiveBps,
                                previousBps = sustainedBps,
                            ),
                        )
                    }
                } finally {
                    probing.set(false)
                }
            }, "opl-mid-reprobe").apply {
                isDaemon = true
                start()
            }
        }

        fun consumePendingSwitch(): SwitchSourceException? = pendingSwitch.getAndSet(null)

        fun cancel() {
            cancelled.set(true)
        }
    }
}
