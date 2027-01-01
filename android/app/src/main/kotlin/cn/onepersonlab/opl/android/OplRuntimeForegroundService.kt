package cn.onepersonlab.opl.android

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.wifi.WifiManager
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import cn.onepersonlab.opl.android.runtime.LocalRuntimeOwner
import cn.onepersonlab.opl.android.runtime.LocalRuntimeStatus
import cn.onepersonlab.opl.android.runtime.WorkspaceActivity
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.TimeUnit

/** Keeps the local One Person Lab Linux runtime alive and exposes quick notification shortcuts. */
class OplRuntimeForegroundService : Service() {
    private val worker: ScheduledExecutorService = Executors.newSingleThreadScheduledExecutor { task ->
        Thread(task, "opl-app-runtime-service").apply { isDaemon = true }
    }
    @Volatile private var finishing = false
    @Volatile private var transferActive = false
    @Volatile private var healthCheckStarted = false
    @Volatile private var consecutiveHealthFailures = 0
    @Volatile private var healthyTickCount = 0
    @Volatile private var activeGeneration: Long = 0L
    @Volatile private var latestStartId: Int = 0
    @Volatile private var lastRemoteNotificationText: String? = null
    @Volatile private var lastPostedNotificationText: String? = null
    @Volatile private var lastWakeLockAcquiredElapsedMs: Long = 0L
    private var wakeLock: PowerManager.WakeLock? = null
    private var wifiLock: WifiManager.WifiLock? = null

    override fun onCreate() {
        super.onCreate()
        createNotificationChannel()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (startId > 0) {
            latestStartId = startId
        }
        when (intent?.action) {
            ACTION_STOP -> stopFromNotification(startId)
            ACTION_TRANSFER_START -> {
                activeGeneration = nextSessionGeneration()
                finishing = false
                explicitStopRequested = false
                transferActive = true
                consecutiveHealthFailures = 0
                val text = intent.getStringExtra(EXTRA_TRANSFER_TEXT)?.takeIf { it.isNotBlank() }
                    ?: "正在高速下载并保持后台传输…"
                startForegroundNotification(text)
                acquireLocks()
            }
            ACTION_TRANSFER_PROGRESS -> {
                if (transferActive && !finishing) {
                    val text = intent.getStringExtra(EXTRA_TRANSFER_TEXT)?.takeIf { it.isNotBlank() }
                    if (text != null) updateNotification(text)
                    renewWakeLockIfNeeded()
                }
            }
            ACTION_TRANSFER_FINISH -> {
                transferActive = false
                val runtimeWillBoot = intent.getBooleanExtra(EXTRA_RUNTIME_WILL_BOOT, false)
                val status = LocalRuntimeOwner.manager(this).snapshot().status
                if (shouldFinishAfterTransfer(runtimeWillBoot, status)) {
                    finishForegroundService(startId, activeGeneration)
                } else {
                    acquireLocks()
                    updateNotification(
                        if (status == LocalRuntimeStatus.RUNNING) {
                            resolveRunningNotificationText(lastRemoteNotificationText)
                        } else {
                            "正在启动 One Person Lab 内核…"
                        },
                    )
                }
            }
            ACTION_RUNNING -> {
                activeGeneration = nextSessionGeneration()
                finishing = false
                explicitStopRequested = false
                transferActive = false
                consecutiveHealthFailures = 0
                healthyTickCount = 0
                acquireLocks()
                updateNotification(resolveRunningNotificationText(lastRemoteNotificationText))
            }
            ACTION_FINISH -> finishForegroundService(startId, activeGeneration)
            ACTION_START, null -> {
                activeGeneration = nextSessionGeneration()
                finishing = false
                explicitStopRequested = false
                transferActive = false
                consecutiveHealthFailures = 0
                lastRemoteNotificationText = null
                startForegroundNotification("正在启动 One Person Lab 内核…")
            }
        }
        return START_NOT_STICKY
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onTimeout(startId: Int, foregroundServiceType: Int) {
        val timeoutGen = activeGeneration
        releaseLocks()
        stopRuntimeSynchronously()
        finishForegroundService(startId, timeoutGen)
    }

    override fun onDestroy() {
        val destroyGen = activeGeneration
        worker.shutdownNow()
        releaseLocks()
        val snapshot = LocalRuntimeOwner.manager(this).snapshot()
        if (shouldStopRuntimeOnDestroy(finishing, explicitStopRequested, snapshot.status, destroyGen, currentSessionGeneration())) {
            Thread({
                if (shouldHonorAsyncFinish(destroyGen, currentSessionGeneration())) {
                    stopRuntimeSynchronously()
                }
            }, "opl-app-runtime-cleanup").apply {
                isDaemon = true
                start()
            }
        }
        super.onDestroy()
    }

    private fun startForegroundNotification(initialText: String) {
        lastPostedNotificationText = initialText
        ServiceCompat.startForeground(
            this,
            NOTIFICATION_ID,
            notification(initialText),
            resolveForegroundServiceType(Build.VERSION.SDK_INT),
        )
        if (!healthCheckStarted) {
            healthCheckStarted = true
            worker.scheduleWithFixedDelay(::checkRuntimeHealth, HEALTH_INTERVAL_SECONDS, HEALTH_INTERVAL_SECONDS, TimeUnit.SECONDS)
        }
    }

    private fun updateNotification(message: String) {
        if (!shouldPostNotificationUpdate(lastPostedNotificationText, message)) return
        lastPostedNotificationText = message
        getSystemService(NotificationManager::class.java).notify(NOTIFICATION_ID, notification(message))
    }

    private fun notification(message: String): Notification {
        val openApp = PendingIntent.getActivity(
            this,
            OPEN_REQUEST_CODE,
            Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val openControl = PendingIntent.getActivity(
            this,
            CONTROL_REQUEST_CODE,
            Intent(this, MainActivity::class.java)
                .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP)
                .putExtra(MainActivity.EXTRA_OPEN_CONTROL_SHEET, true),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val openWorkspace = PendingIntent.getActivity(
            this,
            WORKSPACE_REQUEST_CODE,
            Intent(this, WorkspaceActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val stop = PendingIntent.getService(
            this,
            STOP_REQUEST_CODE,
            Intent(this, OplRuntimeForegroundService::class.java).setAction(ACTION_STOP),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_opl_app)
            .setContentTitle("One Person Lab")
            .setContentText(message)
            .setContentIntent(openApp)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .addAction(0, "控制面板", openControl)
            .addAction(0, "工作区", openWorkspace)
            .addAction(0, "停止", stop)
            .build()
    }

    private fun stopFromNotification(startId: Int) {
        val expectedGen = activeGeneration
        worker.execute {
            if (!shouldHonorAsyncFinish(expectedGen, activeGeneration)) return@execute
            stopRuntimeSynchronously()
            runCatching { LocalRuntimeOwner.manager(this).refresh() }
            runOnUiThread { finishForegroundService(startId, expectedGen) }
        }
    }

    private fun checkRuntimeHealth() {
        val expectedGen = activeGeneration
        val expectedStartId = latestStartId
        if (finishing) return
        if (shouldSkipHealthCheckDuringTransfer(transferActive)) {
            consecutiveHealthFailures = 0
            renewWakeLockIfNeeded()
            return
        }
        val manager = LocalRuntimeOwner.manager(this)
        val snapshot = runCatching { manager.health(publishFailure = false) }.getOrNull()
        if (!shouldHonorAsyncFinish(expectedGen, activeGeneration)) return
        if (snapshot?.status == LocalRuntimeStatus.RUNNING) {
            consecutiveHealthFailures = 0
            renewWakeLockIfNeeded()
            val tick = ++healthyTickCount
            var notificationText = resolveRunningNotificationText(lastRemoteNotificationText)
            if (shouldRunRemoteHeartbeat(tick)) {
                val remote = runCatching { manager.remoteAccessStatus() }.getOrNull()
                val reconciled = if (
                    remote?.enabled == true &&
                    remote.status in setOf("error", "reconnecting", "connecting") &&
                    remote.reasonCode != "account_required"
                ) {
                    runCatching { manager.reconnectRemoteAccess() }.getOrNull() ?: remote
                } else {
                    remote
                }
                notificationText = when {
                    reconciled?.enabled != true -> "本机内核正在运行（仅本地全屏工作台）"
                    reconciled.status in setOf("connected", "online", "ready") -> "本机内核运行中 · 跨设备远控在线"
                    reconciled.reasonCode == "account_required" -> "本机内核运行中 · 等待登录 OPL 账号"
                    else -> "本机内核运行中 · 正在保持远控连线…"
                }
                if (shouldHonorAsyncFinish(expectedGen, activeGeneration)) {
                    lastRemoteNotificationText = notificationText
                }
            }
            if (shouldHonorAsyncFinish(expectedGen, activeGeneration)) {
                updateNotification(notificationText)
            }
            return
        }
        if (finishing || shouldSkipHealthCheckDuringTransfer(transferActive) ||
            !shouldHonorAsyncFinish(expectedGen, activeGeneration)
        ) {
            return
        }
        val failures = ++consecutiveHealthFailures
        if (!shouldTerminateAfterHealthFailures(failures)) {
            updateNotification("本机内核响应较慢，正在重试健康检查（$failures/3）…")
            return
        }
        if (!shouldStopAfterHealthFailure(expectedGen, activeGeneration, finishing, transferActive)) return
        val expectedManagerGen = manager.instanceGeneration()
        runCatching { manager.health(publishFailure = true) }
        if (!shouldStopAfterHealthFailure(expectedGen, activeGeneration, finishing, transferActive)) return
        stopRuntimeSynchronously(
            expectedServiceGeneration = expectedGen,
            expectedManagerGeneration = expectedManagerGen,
            requireHealthCheckState = true,
        )
        if (!shouldHonorAsyncFinish(expectedGen, activeGeneration)) return
        runCatching { manager.refresh() }
        runOnUiThread { finishForegroundService(expectedStartId, expectedGen) }
    }

    private fun stopRuntimeSynchronously(
        expectedServiceGeneration: Long? = null,
        expectedManagerGeneration: Long? = null,
        requireHealthCheckState: Boolean = false,
    ) {
        if (!shouldHonorAsyncFinish(expectedServiceGeneration, activeGeneration)) return
        if (requireHealthCheckState && (finishing || transferActive)) return
        releaseLocks()
        runCatching { LocalRuntimeOwner.manager(this).stop(expectedManagerGeneration) }
    }

    @Synchronized
    private fun acquireLocks() {
        if (wakeLock?.isHeld != true) {
            runCatching {
                val pm = getSystemService(PowerManager::class.java)
                wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "opl-app:local-runtime").apply {
                    setReferenceCounted(false)
                    acquire(WAKE_LOCK_LEASE_MS)
                }
                lastWakeLockAcquiredElapsedMs = SystemClock.elapsedRealtime()
            }
        }
        if (wifiLock?.isHeld != true) {
            runCatching {
                val wm = applicationContext.getSystemService(WifiManager::class.java)
                val mode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    WifiManager.WIFI_MODE_FULL_LOW_LATENCY
                } else {
                    @Suppress("DEPRECATION")
                    WifiManager.WIFI_MODE_FULL_HIGH_PERF
                }
                wifiLock = wm.createWifiLock(mode, "opl-app:local-runtime-wifi").apply {
                    setReferenceCounted(false)
                    acquire()
                }
            }
        }
    }

    @Synchronized
    private fun renewWakeLockIfNeeded() {
        val now = SystemClock.elapsedRealtime()
        if (wakeLock?.isHeld != true || shouldRenewWakeLock(lastWakeLockAcquiredElapsedMs, now)) {
            runCatching {
                val lock = wakeLock ?: getSystemService(PowerManager::class.java)
                    .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "opl-app:local-runtime")
                    .apply { setReferenceCounted(false) }
                    .also { wakeLock = it }
                lock.acquire(WAKE_LOCK_LEASE_MS)
                lastWakeLockAcquiredElapsedMs = now
            }
        }
    }

    @Synchronized
    private fun releaseLocks() {
        runCatching { if (wakeLock?.isHeld == true) wakeLock?.release() }
        wakeLock = null
        lastWakeLockAcquiredElapsedMs = 0L
        runCatching { if (wifiLock?.isHeld == true) wifiLock?.release() }
        wifiLock = null
    }

    private fun finishForegroundService(startId: Int, expectedGeneration: Long? = null) {
        if (!shouldHonorAsyncFinish(expectedGeneration, activeGeneration)) return
        finishing = true
        transferActive = false
        lastRemoteNotificationText = null
        lastPostedNotificationText = null
        releaseLocks()
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        val targetStartId = resolveStopStartId(startId, latestStartId)
        if (targetStartId > 0) stopSelfResult(targetStartId) else stopSelf()
    }

    private fun runOnUiThread(action: () -> Unit) {
        Handler(Looper.getMainLooper()).post(action)
    }

    private fun createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(CHANNEL_ID, "One Person Lab 后台内核", NotificationManager.IMPORTANCE_LOW).apply {
                description = "保持本机 Linux 运行环境与远程接入在线"
            }
            getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
        }
    }

    companion object {
        private const val CHANNEL_ID = "opl_app_runtime"
        private const val NOTIFICATION_ID = 4201
        private const val OPEN_REQUEST_CODE = 4202
        private const val CONTROL_REQUEST_CODE = 4203
        private const val WORKSPACE_REQUEST_CODE = 4204
        private const val STOP_REQUEST_CODE = 4205
        private const val HEALTH_INTERVAL_SECONDS = 15L
        private const val WAKE_LOCK_LEASE_MS = 6L * 60 * 60 * 1000L
        internal const val WAKE_LOCK_RENEW_INTERVAL_MS = 4L * 60 * 60 * 1000L
        private const val ACTION_START = "cn.onepersonlab.opl.android.action.RUNTIME_START"
        private const val ACTION_RUNNING = "cn.onepersonlab.opl.android.action.RUNTIME_RUNNING"
        private const val ACTION_STOP = "cn.onepersonlab.opl.android.action.RUNTIME_STOP"
        private const val ACTION_FINISH = "cn.onepersonlab.opl.android.action.RUNTIME_FINISH"
        private const val ACTION_TRANSFER_START = "cn.onepersonlab.opl.android.action.TRANSFER_START"
        private const val ACTION_TRANSFER_PROGRESS = "cn.onepersonlab.opl.android.action.TRANSFER_PROGRESS"
        private const val ACTION_TRANSFER_FINISH = "cn.onepersonlab.opl.android.action.TRANSFER_FINISH"
        private const val EXTRA_TRANSFER_TEXT = "cn.onepersonlab.opl.android.extra.TRANSFER_TEXT"
        private const val EXTRA_RUNTIME_WILL_BOOT = "cn.onepersonlab.opl.android.extra.RUNTIME_WILL_BOOT"
        private val sessionGenerationSequence = java.util.concurrent.atomic.AtomicLong(0L)
        @Volatile private var explicitStopRequested = false

        internal fun nextSessionGeneration(): Long = sessionGenerationSequence.incrementAndGet()

        internal fun currentSessionGeneration(): Long = sessionGenerationSequence.get()

        internal fun shouldHonorAsyncFinish(expectedGeneration: Long?, activeGeneration: Long): Boolean =
            expectedGeneration == null || (expectedGeneration > 0L && expectedGeneration == activeGeneration)

        internal fun shouldStopAfterHealthFailure(
            expectedGeneration: Long,
            activeGeneration: Long,
            finishing: Boolean,
            transferActive: Boolean,
        ): Boolean = !finishing && !transferActive && shouldHonorAsyncFinish(expectedGeneration, activeGeneration)

        internal fun resolveStopStartId(explicitStartId: Int, latestStartId: Int): Int =
            if (explicitStartId > 0) explicitStartId else latestStartId

        internal fun shouldSkipHealthCheckDuringTransfer(transferActive: Boolean): Boolean = transferActive

        internal fun shouldFinishAfterTransfer(runtimeWillBoot: Boolean, status: LocalRuntimeStatus): Boolean =
            !runtimeWillBoot && status != LocalRuntimeStatus.RUNNING

        internal fun shouldPostNotificationUpdate(previousText: String?, nextText: String): Boolean =
            previousText != nextText

        internal fun resolveForegroundServiceType(sdkInt: Int): Int = when {
            sdkInt >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE -> ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE
            sdkInt >= Build.VERSION_CODES.Q -> ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
            else -> 0
        }

        internal fun shouldRenewWakeLock(
            lastAcquiredElapsedMs: Long,
            nowElapsedMs: Long,
            renewIntervalMs: Long = WAKE_LOCK_RENEW_INTERVAL_MS,
        ): Boolean = lastAcquiredElapsedMs <= 0L || (nowElapsedMs - lastAcquiredElapsedMs) >= renewIntervalMs

        internal fun shouldTerminateAfterHealthFailures(consecutiveFailures: Int): Boolean =
            consecutiveFailures >= 3

        internal fun shouldRunRemoteHeartbeat(healthyTickCount: Int): Boolean =
            healthyTickCount > 0 && healthyTickCount % 4 == 0

        internal fun shouldStopRuntimeOnDestroy(
            finishing: Boolean,
            explicitStopRequested: Boolean,
            status: LocalRuntimeStatus,
            serviceGeneration: Long = 1L,
            latestProcessGeneration: Long = serviceGeneration,
        ): Boolean = !finishing && !explicitStopRequested &&
            status == LocalRuntimeStatus.RUNNING &&
            shouldHonorAsyncFinish(serviceGeneration, latestProcessGeneration)

        internal fun resolveRunningNotificationText(lastRemoteText: String?): String =
            lastRemoteText ?: "本机内核正在运行（支持全屏工作台与跨设备远控）"

        fun start(context: Context) {
            explicitStopRequested = false
            val intent = Intent(context, OplRuntimeForegroundService::class.java).setAction(ACTION_START)
            androidx.core.content.ContextCompat.startForegroundService(context, intent)
        }

        fun runtimeStarted(context: Context): android.content.ComponentName? {
            explicitStopRequested = false
            return context.startService(
                Intent(context, OplRuntimeForegroundService::class.java).setAction(ACTION_RUNNING),
            )
        }

        fun transferStarted(context: Context, message: String) {
            explicitStopRequested = false
            val intent = Intent(context, OplRuntimeForegroundService::class.java)
                .setAction(ACTION_TRANSFER_START)
                .putExtra(EXTRA_TRANSFER_TEXT, message)
            androidx.core.content.ContextCompat.startForegroundService(context, intent)
        }

        fun transferProgress(context: Context, message: String) {
            runCatching {
                val intent = Intent(context, OplRuntimeForegroundService::class.java)
                    .setAction(ACTION_TRANSFER_PROGRESS)
                    .putExtra(EXTRA_TRANSFER_TEXT, message)
                context.startService(intent)
            }
        }

        fun transferFinished(context: Context, runtimeWillBoot: Boolean) {
            runCatching {
                val intent = Intent(context, OplRuntimeForegroundService::class.java)
                    .setAction(ACTION_TRANSFER_FINISH)
                    .putExtra(EXTRA_RUNTIME_WILL_BOOT, runtimeWillBoot)
                context.startService(intent)
            }
        }

        fun runtimeStopped(context: Context): Boolean {
            explicitStopRequested = true
            return context.stopService(
                Intent(context, OplRuntimeForegroundService::class.java),
            )
        }
    }
}
