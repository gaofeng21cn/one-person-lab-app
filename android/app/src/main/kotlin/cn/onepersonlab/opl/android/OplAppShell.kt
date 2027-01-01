package cn.onepersonlab.opl.android

import android.content.Intent
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.LifecycleOwner
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import cn.onepersonlab.opl.android.runtime.AndroidLocalRuntimeManager
import cn.onepersonlab.opl.android.runtime.LocalRemoteAccessStatus
import cn.onepersonlab.opl.android.runtime.LocalRemotePairing
import cn.onepersonlab.opl.android.runtime.LocalRuntimeSnapshot
import cn.onepersonlab.opl.android.runtime.LocalRuntimeStatus
import cn.onepersonlab.opl.android.runtime.OplUpdateChannel
import cn.onepersonlab.opl.android.runtime.OplUpdateChannelStore
import cn.onepersonlab.opl.android.runtime.RuntimeImportActivity
import cn.onepersonlab.opl.android.runtime.RuntimeOnlineCandidate
import cn.onepersonlab.opl.android.runtime.RuntimeOnlineUpdater
import cn.onepersonlab.opl.android.runtime.StudioWebSession
import cn.onepersonlab.opl.android.runtime.WorkspaceActivity
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlin.math.roundToInt

internal data class OplAppUpdateUiState(
    val checking: Boolean = false,
    val availableRelease: OplAppReleaseInfo? = null,
    val statusText: String? = null,
    val downloadProgress: Float? = null,
)

@Composable
internal fun OplAppTheme(content: @Composable () -> Unit) {
    val dark = isSystemInDarkTheme()
    val colors = if (dark) {
        darkColorScheme(
            primary = Color(0xFF0284C7),
            onPrimary = Color(0xFFFFFFFF),
            primaryContainer = Color(0xFF112333),
            onPrimaryContainer = Color(0xFF38BDF8),
            secondary = Color(0xFFFBBF24),
            secondaryContainer = Color(0xFF142233),
            onSecondaryContainer = Color(0xFFF3F4F6),
            background = Color(0xFF0C0D10),
            surface = Color(0xFF161921),
            surfaceVariant = Color(0xFF1C202B),
            onBackground = Color(0xFFF3F4F6),
            onSurface = Color(0xFFF3F4F6),
            onSurfaceVariant = Color(0xFF8B93A6),
            outline = Color(0xFF343B4A),
            outlineVariant = Color(0xFF262B36),
            error = Color(0xFFF87171),
        )
    } else {
        lightColorScheme(
            primary = Color(0xFF0369A1),
            onPrimary = Color(0xFFFFFFFF),
            primaryContainer = Color(0xFFF0F9FF),
            onPrimaryContainer = Color(0xFF075985),
            secondary = Color(0xFFB45309),
            secondaryContainer = Color(0xFFEAF5FC),
            onSecondaryContainer = Color(0xFF171717),
            background = Color(0xFFF6F7F9),
            surface = Color(0xFFFFFFFF),
            surfaceVariant = Color(0xFFF0F0F0),
            onBackground = Color(0xFF171717),
            onSurface = Color(0xFF171717),
            onSurfaceVariant = Color(0xFF575757),
            outline = Color(0xFFD4D4D4),
            outlineVariant = Color(0xFFE5E5E5),
            error = Color(0xFFB91C1C),
        )
    }
    MaterialTheme(colorScheme = colors, content = content)
}

@Composable
internal fun OplAppShell(
    runtimeManager: AndroidLocalRuntimeManager,
    appUpdater: OplAppUpdater,
    openControlSheetTrigger: Int,
    onMoveToBackground: () -> Unit,
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val webViewController = remember { OplWebViewController() }

    var snapshot by remember { mutableStateOf(runtimeManager.snapshot()) }
    var session by remember { mutableStateOf<StudioWebSession?>(null) }
    var starting by remember { mutableStateOf(false) }
    var autoOpeningSession by remember { mutableStateOf(false) }
    var bootAttempted by remember { mutableStateOf(false) }
    var remoteStatus by remember { mutableStateOf<LocalRemoteAccessStatus?>(null) }
    var updateChannel by remember {
        mutableStateOf(OplUpdateChannelStore.read(context, BuildConfig.VERSION_NAME))
    }

    var runtimeCandidate by remember { mutableStateOf<RuntimeOnlineCandidate?>(null) }
    var runtimeProgress by remember { mutableStateOf<Float?>(null) }
    var runtimeMessage by remember { mutableStateOf<String?>(null) }

    var appUpdateState by remember { mutableStateOf(OplAppUpdateUiState()) }
    var showAppDialog by remember { mutableStateOf(false) }
    var showControlSheet by remember { mutableStateOf(false) }
    var pairingResult by remember { mutableStateOf<LocalRemotePairing?>(null) }
    var pairingBusy by remember { mutableStateOf(false) }
    var recentLogs by remember { mutableStateOf<List<String>>(emptyList()) }
    var handleOffsetY by remember { mutableFloatStateOf(0f) }

    val view = LocalView.current
    val transferActive = runtimeProgress != null || appUpdateState.downloadProgress != null
    val keepScreenAwake = transferActive || starting
    val latestTransferActive by rememberUpdatedState(transferActive)
    DisposableEffect(view, keepScreenAwake) {
        if (keepScreenAwake) view.keepScreenOn = true
        onDispose { view.keepScreenOn = false }
    }

    LaunchedEffect(openControlSheetTrigger) {
        if (openControlSheetTrigger > 0) {
            recentLogs = runtimeManager.readRecentOutput()
            showControlSheet = true
        }
    }

    fun clearStaleRemoteMessageIfOnline(status: LocalRemoteAccessStatus?) {
        if (status?.status in setOf("connected", "online", "ready") &&
            runtimeMessage?.let { it.startsWith("已触发远控重连") || it.startsWith("远控重连失败") } == true
        ) {
            runtimeMessage = null
        }
    }

    suspend fun bootRuntimeAndOpenSession() {
        if (starting) return
        starting = true
        try {
            OplRuntimeForegroundService.start(context)
            val started = withContext(Dispatchers.IO) { runtimeManager.start() }
            snapshot = started
            if (started.status == LocalRuntimeStatus.RUNNING) {
                OplRuntimeForegroundService.runtimeStarted(context)
                val opened = withContext(Dispatchers.IO) { runtimeManager.openWorkbenchSession() }
                session = opened
                runtimeMessage = null
                remoteStatus = withContext(Dispatchers.IO) {
                    runCatching { runtimeManager.remoteAccessStatus() }.getOrNull()
                }
            } else {
                OplRuntimeForegroundService.runtimeStopped(context)
            }
        } catch (err: Throwable) {
            runtimeMessage = err.message ?: err::class.java.simpleName
            OplRuntimeForegroundService.runtimeStopped(context)
        } finally {
            starting = false
        }
    }

    suspend fun checkAppUpdates(silentIfCurrent: Boolean, channelOverride: OplUpdateChannel = updateChannel) {
        appUpdateState = appUpdateState.copy(checking = true)
        val result = withContext(Dispatchers.IO) { runCatching { appUpdater.checkForUpdate(channelOverride) } }
        result.fold(
            onSuccess = { check ->
                when (check) {
                    is OplAppUpdateCheckResult.UpdateAvailable -> {
                        appUpdateState = appUpdateState.copy(
                            checking = false,
                            availableRelease = check.release,
                            statusText = "发现新版本 v${check.release.version}（${check.release.sourceLabel}）",
                        )
                        showAppDialog = true
                    }
                    is OplAppUpdateCheckResult.UpToDate -> {
                        appUpdateState = appUpdateState.copy(
                            checking = false,
                            availableRelease = null,
                            statusText = if (silentIfCurrent) null else "当前已是${channelOverride.titleZh}最新版本（v${check.currentVersion}）。",
                        )
                    }
                }
            },
            onFailure = { err ->
                appUpdateState = appUpdateState.copy(
                    checking = false,
                    statusText = if (silentIfCurrent) null else "检查更新失败：${err.message ?: err::class.java.simpleName}",
                )
            },
        )
    }

    suspend fun checkRuntimeUpdates(silentIfCurrent: Boolean, channelOverride: OplUpdateChannel = updateChannel) {
        runtimeMessage = if (silentIfCurrent) null else "正在按${channelOverride.titleZh}检查运行环境更新…"
        val found = withContext(Dispatchers.IO) {
            val minEpoch = OplUpdateChannelStore.readEpoch(context, channelOverride)
            runCatching {
                RuntimeOnlineUpdater.checkLatest(
                    runtimeManager.activeManifest(),
                    channelOverride,
                    minChannelEpoch = minEpoch,
                    onChannelEpochObserved = { epoch -> OplUpdateChannelStore.recordEpoch(context, channelOverride, epoch) },
                )
            }.getOrNull()
        }
        runtimeCandidate = found
        val activeRuntimeVer = runtimeManager.activeManifest()?.studioVersion
        runtimeMessage = when {
            found == null -> if (silentIfCurrent) null else "暂未获取到${channelOverride.titleZh}已签名 Linux ARM64 运行环境。"
            found.alreadyInstalled -> if (silentIfCurrent) null else "当前运行环境（v${activeRuntimeVer ?: found.manifest.studioVersion}）已是最新已签名版本。"
            else -> "发现新版运行环境 v${found.manifest.studioVersion}（${found.manifest.artifactBytes / (1024 * 1024)} MB · ${found.sourceLabel}）。"
        }
    }

    suspend fun installOnlineRuntime() {
        if (runtimeProgress != null || starting) return
        val candidate = runtimeCandidate ?: withContext(Dispatchers.IO) {
            val minEpoch = OplUpdateChannelStore.readEpoch(context, updateChannel)
            runCatching {
                RuntimeOnlineUpdater.checkLatest(
                    runtimeManager.activeManifest(),
                    updateChannel,
                    minChannelEpoch = minEpoch,
                    onChannelEpochObserved = { epoch -> OplUpdateChannelStore.recordEpoch(context, updateChannel, epoch) },
                )
            }.getOrNull()
        }.also { runtimeCandidate = it }
        if (candidate == null) {
            runtimeMessage = "未能获取已签名运行环境，请检查网络或使用本地导入。"
            return
        }
        if (candidate.alreadyInstalled && (snapshot.status == LocalRuntimeStatus.VERIFIED || snapshot.status == LocalRuntimeStatus.RUNNING)) {
            if (snapshot.status == LocalRuntimeStatus.VERIFIED) bootRuntimeAndOpenSession()
            return
        }
        val wasRunning = snapshot.status == LocalRuntimeStatus.RUNNING
        runtimeProgress = 0f
        runtimeMessage = "正在准备下载 v${candidate.manifest.studioVersion}…"
        var willBootAfterInstall = false
        var transferStarted = false
        try {
            OplRuntimeForegroundService.transferStarted(context, "正在准备下载运行环境 v${candidate.manifest.studioVersion}…")
            transferStarted = true
            if (wasRunning) {
                session = null
                withContext(Dispatchers.IO) { runtimeManager.stop() }
            }
            var lastServiceNoticeMs = 0L
            var lastServiceStage = ""
            val result = withContext(Dispatchers.IO) {
                runCatching {
                    RuntimeOnlineUpdater.downloadAndInstallWithTelemetry(runtimeManager, context.cacheDir, candidate) { progress ->
                        val ratio = if (progress.totalBytes > 0L) {
                            (progress.downloadedBytes.toFloat() / progress.totalBytes.toFloat()).coerceIn(0f, 1f)
                        } else 0f
                        runtimeProgress = ratio
                        val displayMsg = when (progress.stage) {
                            "probing" -> "正在并行测速选择最快下载通道（边缘镜像 / GitHub）…"
                            "verifying" -> "正在单遍流式验签与 Zstd 解包（${progress.sourceLabel}）…"
                            else -> {
                                val doneMb = progress.downloadedBytes / (1024 * 1024)
                                val totalMb = progress.totalBytes / (1024 * 1024)
                                val speedSuffix = if (progress.bytesPerSecond > 0L) {
                                    " · ${"%.1f".format(progress.bytesPerSecond / (1024f * 1024f))} MB/s"
                                } else ""
                                val resumeTag = if (progress.resumed) " · 断点续传" else ""
                                "正在下载运行环境：$doneMb / $totalMb MB$speedSuffix · ${progress.sourceLabel}$resumeTag"
                            }
                        }
                        runtimeMessage = displayMsg
                        val nowMs = android.os.SystemClock.elapsedRealtime()
                        if (progress.stage != lastServiceStage || nowMs - lastServiceNoticeMs >= 2_000L) {
                            lastServiceStage = progress.stage
                            lastServiceNoticeMs = nowMs
                            OplRuntimeForegroundService.transferProgress(context, displayMsg)
                        }
                    }
                }
            }
            runtimeProgress = null
            result.fold(
                onSuccess = { installed ->
                    runtimeCandidate = null
                    snapshot = installed
                    runtimeMessage = if (installed.status == LocalRuntimeStatus.VERIFIED) {
                        "运行环境 v${installed.version} 安装并验签完成，正在启动…"
                    } else installed.detail
                    if (installed.status == LocalRuntimeStatus.VERIFIED) {
                        willBootAfterInstall = true
                        OplRuntimeForegroundService.transferFinished(context, runtimeWillBoot = true)
                        transferStarted = false
                        bootRuntimeAndOpenSession()
                        if (session != null) showControlSheet = false
                    }
                },
                onFailure = { err ->
                    snapshot = withContext(Dispatchers.IO) { runtimeManager.refresh() }
                    runtimeMessage = "在线下载安装失败：${err.message ?: err::class.java.simpleName}"
                },
            )
        } finally {
            runtimeProgress = null
            if (transferStarted && !willBootAfterInstall) {
                OplRuntimeForegroundService.transferFinished(context, runtimeWillBoot = false)
            }
        }
    }

    fun startAppUpdateDownload() {
        val release = appUpdateState.availableRelease ?: return
        if (appUpdateState.downloadProgress != null) return
        scope.launch {
            appUpdateState = appUpdateState.copy(downloadProgress = 0f, statusText = "正在并行测速并下载安装包…")
            OplRuntimeForegroundService.transferStarted(context, "正在下载安装包 v${release.version}…")
            var currentSource = release.sourceLabel
            var lastServiceNoticeMs = 0L
            val apkResult = try {
                withContext(Dispatchers.IO) {
                    runCatching {
                        appUpdater.downloadAndVerifyWithSource(
                            release = release,
                            onSourceChanged = { source ->
                                currentSource = source
                                val text = "正在下载安装包（$source）…"
                                appUpdateState = appUpdateState.copy(statusText = text)
                                OplRuntimeForegroundService.transferProgress(context, text)
                            },
                        ) { done, total ->
                            if (total > 0L) {
                                val pct = ((done * 100L) / total).coerceIn(0L, 100L)
                                val text = "正在下载安装包：$pct%（$currentSource）"
                                appUpdateState = appUpdateState.copy(
                                    downloadProgress = (done.toFloat() / total.toFloat()).coerceIn(0f, 1f),
                                    statusText = text,
                                )
                                val nowMs = android.os.SystemClock.elapsedRealtime()
                                if (nowMs - lastServiceNoticeMs >= 2_000L || done == total) {
                                    lastServiceNoticeMs = nowMs
                                    OplRuntimeForegroundService.transferProgress(context, text)
                                }
                            }
                        }
                    }
                }
            } finally {
                appUpdateState = appUpdateState.copy(downloadProgress = null)
                OplRuntimeForegroundService.transferFinished(
                    context,
                    runtimeWillBoot = snapshot.status == LocalRuntimeStatus.RUNNING,
                )
            }
            apkResult.fold(
                onSuccess = { apk ->
                    when (val launch = appUpdater.launchInstaller(apk)) {
                        is OplInstallLaunchResult.LaunchedInstaller ->
                            appUpdateState = appUpdateState.copy(statusText = "正在调起系统安装器升级 v${release.version}…")
                        is OplInstallLaunchResult.NeedsInstallPermission -> {
                            appUpdateState = appUpdateState.copy(statusText = "请先允许安装未知应用以完成升级。")
                            context.startActivity(launch.settingsIntent)
                        }
                    }
                },
                onFailure = { err ->
                    appUpdateState = appUpdateState.copy(statusText = "升级失败：${err.message ?: err::class.java.simpleName}")
                },
            )
        }
    }

    // Startup bootstrap: auto-start verified runtime and launch silent update checks once running.
    LaunchedEffect(runtimeManager) {
        val current = withContext(Dispatchers.IO) { runtimeManager.refresh() }
        snapshot = current
        if (current.status == LocalRuntimeStatus.RUNNING) {
            val existing = withContext(Dispatchers.IO) { runCatching { runtimeManager.openWorkbenchSession() }.getOrNull() }
            session = existing
            remoteStatus = withContext(Dispatchers.IO) { runCatching { runtimeManager.remoteAccessStatus() }.getOrNull() }
        } else if (current.status == LocalRuntimeStatus.VERIFIED && !bootAttempted) {
            bootAttempted = true
            bootRuntimeAndOpenSession()
        }
        launch { checkAppUpdates(silentIfCurrent = true) }
        launch { checkRuntimeUpdates(silentIfCurrent = true) }
    }

    // Event-driven monitoring via runtime snapshot callbacks and lifecycle ON_RESUME health verification.
    DisposableEffect(runtimeManager, context) {
        val unsubscribe = runtimeManager.addSnapshotListener { updated ->
            scope.launch(Dispatchers.Main.immediate) {
                snapshot = updated
                if (updated.status != LocalRuntimeStatus.RUNNING && !starting && !latestTransferActive) {
                    session = null
                    OplRuntimeForegroundService.runtimeStopped(context)
                } else if (session == null && !starting && !latestTransferActive && !autoOpeningSession) {
                    autoOpeningSession = true
                    try {
                        OplRuntimeForegroundService.runtimeStarted(context)
                        val reopened = withContext(Dispatchers.IO) {
                            runCatching { runtimeManager.openWorkbenchSession() }.getOrNull()
                        }
                        if (reopened != null) {
                            session = reopened
                            remoteStatus = withContext(Dispatchers.IO) {
                                runCatching { runtimeManager.remoteAccessStatus() }.getOrNull()
                            }
                        }
                    } finally {
                        autoOpeningSession = false
                    }
                }
            }
        }
        val lifecycleOwner = context as? LifecycleOwner
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME) {
                val activeSession = session ?: return@LifecycleEventObserver
                scope.launch(Dispatchers.IO) {
                    if (!runtimeManager.isWorkbenchActive(activeSession)) {
                        val refreshed = runtimeManager.refresh()
                        withContext(Dispatchers.Main.immediate) {
                            session = null
                            snapshot = refreshed
                            OplRuntimeForegroundService.runtimeStopped(context)
                        }
                    } else {
                        val currentRemote = runCatching { runtimeManager.remoteAccessStatus() }.getOrNull()
                        val reconciledRemote = if (
                            currentRemote?.enabled == true &&
                            currentRemote.status !in setOf("connected", "online", "ready") &&
                            currentRemote.reasonCode != "account_required"
                        ) {
                            runCatching { runtimeManager.reconnectRemoteAccess() }.getOrNull() ?: currentRemote
                        } else {
                            currentRemote
                        }
                        if (reconciledRemote != null) {
                            withContext(Dispatchers.Main.immediate) {
                                remoteStatus = reconciledRemote
                                clearStaleRemoteMessageIfOnline(reconciledRemote)
                            }
                        }
                    }
                }
            }
        }
        lifecycleOwner?.lifecycle?.addObserver(observer)
        onDispose {
            lifecycleOwner?.lifecycle?.removeObserver(observer)
            unsubscribe()
        }
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(MaterialTheme.colorScheme.background)
            .windowInsetsPadding(WindowInsets.safeDrawing),
    ) {
        val activeSession = session
        if (activeSession != null && snapshot.status == LocalRuntimeStatus.RUNNING) {
            OplStudioWebView(
                session = activeSession,
                isActive = { runtimeManager.isWorkbenchActive(activeSession) },
                onSessionExpired = onMoveToBackground,
                controller = webViewController,
                modifier = Modifier.fillMaxSize(),
            )
        } else {
            MinimalRuntimeBootstrapScreen(
                snapshot = snapshot,
                starting = starting,
                runtimeCandidate = runtimeCandidate,
                runtimeProgress = runtimeProgress,
                runtimeMessage = runtimeMessage,
                appUpdateState = appUpdateState,
                onBoot = { scope.launch { bootRuntimeAndOpenSession() } },
                onInstallOnline = { scope.launch { installOnlineRuntime() } },
                onImportLocal = {
                    context.startActivity(Intent(context, RuntimeImportActivity::class.java))
                },
                onOpenWorkspace = {
                    context.startActivity(Intent(context, WorkspaceActivity::class.java))
                },
                onCheckAppUpdate = { scope.launch { checkAppUpdates(silentIfCurrent = false) } },
            )
        }

        // Unobtrusive native floating pill for OTA updates, remote pairing, /projects SAF & diagnostics
        val hasPendingUpdate = appUpdateState.availableRelease != null ||
            (runtimeCandidate != null && runtimeCandidate?.alreadyInstalled == false)
        Surface(
            shape = RoundedCornerShape(999.dp),
            color = MaterialTheme.colorScheme.surface.copy(alpha = 0.90f),
            shadowElevation = 6.dp,
            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.8f)),
            modifier = Modifier
                .align(Alignment.BottomEnd)
                .padding(end = 12.dp, bottom = 78.dp)
                .offset { IntOffset(0, handleOffsetY.roundToInt()) }
                .pointerInput(Unit) {
                    detectDragGestures { change, dragAmount ->
                        change.consume()
                        handleOffsetY = (handleOffsetY + dragAmount.y).coerceIn(-600f, 120f)
                    }
                }
                .semantics { contentDescription = "打开控制面板" }
                .clickable {
                    recentLogs = runtimeManager.readRecentOutput()
                    scope.launch {
                        remoteStatus = withContext(Dispatchers.IO) {
                            runCatching { runtimeManager.remoteAccessStatus() }.getOrNull()
                        }.also { clearStaleRemoteMessageIfOnline(it) }
                    }
                    showControlSheet = true
                },
        ) {
            Row(
                modifier = Modifier.padding(horizontal = 12.dp, vertical = 7.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Box(
                    Modifier
                        .size(8.dp)
                        .background(
                            if (hasPendingUpdate) MaterialTheme.colorScheme.secondary else MaterialTheme.colorScheme.primary,
                            CircleShape,
                        ),
                )
                Text(
                    if (hasPendingUpdate) "更新" else "控制",
                    style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.onSurface,
                )
            }
        }
    }

    if (showControlSheet) {
        OplControlSheet(
            snapshot = snapshot,
            remoteStatus = remoteStatus,
            runtimeAvailableVersion = runtimeCandidate?.takeIf { !it.alreadyInstalled }?.manifest?.studioVersion,
            runtimeProgress = runtimeProgress,
            runtimeMessage = runtimeMessage,
            appUpdateState = appUpdateState,
            recentLogs = recentLogs,
            onDismiss = { showControlSheet = false },
            onReloadWebView = { webViewController.reload() },
            onRestartRuntime = {
                scope.launch {
                    session = null
                    withContext(Dispatchers.IO) { runtimeManager.stop() }
                    OplRuntimeForegroundService.runtimeStopped(context)
                    bootRuntimeAndOpenSession()
                }
            },
            onStopRuntime = {
                scope.launch {
                    session = null
                    snapshot = withContext(Dispatchers.IO) { runtimeManager.stop() }
                    OplRuntimeForegroundService.runtimeStopped(context)
                }
            },
            onRefreshRemote = {
                scope.launch {
                    remoteStatus = withContext(Dispatchers.IO) {
                        runCatching { runtimeManager.remoteAccessStatus() }.getOrNull()
                    }.also { clearStaleRemoteMessageIfOnline(it) }
                }
            },
            onReconnectRemote = {
                scope.launch {
                    runtimeMessage = "正在重连跨设备远控服务…"
                    runCatching { withContext(Dispatchers.IO) { runtimeManager.reconnectRemoteAccess() } }
                        .onSuccess {
                            remoteStatus = it
                            runtimeMessage = if (it.status in setOf("connected", "online", "ready")) {
                                "跨设备远控已重新连线。"
                            } else {
                                "已触发远控重连，当前状态：${it.status}。"
                            }
                        }
                        .onFailure {
                            runtimeMessage = "远控重连失败：${it.message ?: it::class.java.simpleName}"
                        }
                }
            },
            onToggleRemote = { enable ->
                scope.launch {
                    runCatching { withContext(Dispatchers.IO) { runtimeManager.setRemoteAccess(enable) } }
                        .onSuccess {
                            remoteStatus = it
                            clearStaleRemoteMessageIfOnline(it)
                        }
                        .onFailure { runtimeMessage = it.message }
                }
            },
            onToggleRemoteHarness = { toggleIds, enable ->
                scope.launch {
                    val targetSet = toggleIds.toSet()
                    val currentHarnesses = remoteStatus?.harnesses.orEmpty()
                    val nextIds = currentHarnesses
                        .filter { if (it.id in targetSet) enable else it.enabled }
                        .map { it.id }
                    runCatching { withContext(Dispatchers.IO) { runtimeManager.setRemoteHarnesses(nextIds) } }
                        .onSuccess { remoteStatus = it }
                        .onFailure { runtimeMessage = it.message }
                }
            },
            onSetRemoteApprovalMode = { mode ->
                scope.launch {
                    runCatching { withContext(Dispatchers.IO) { runtimeManager.setRemoteApprovalMode(mode) } }
                        .onSuccess { remoteStatus = it }
                        .onFailure { runtimeMessage = it.message }
                }
            },
            onRevokeRemoteDevice = { deviceId ->
                scope.launch {
                    runCatching { withContext(Dispatchers.IO) { runtimeManager.revokeRemoteDevice(deviceId) } }
                        .onSuccess { remoteStatus = it }
                        .onFailure { runtimeMessage = it.message }
                }
            },
            pairingResult = pairingResult,
            pairingBusy = pairingBusy,
            onDismissPairing = { pairingResult = null },
            onCreatePairing = {
                if (pairingBusy) return@OplControlSheet
                scope.launch {
                    pairingBusy = true
                    val res = withContext(Dispatchers.IO) { runCatching { runtimeManager.createRemotePairing() } }
                    pairingBusy = false
                    res.onSuccess { pairingResult = it }
                        .onFailure { runtimeMessage = "生成配对码失败：${it.message ?: it::class.java.simpleName}" }
                }
            },
            onQuickGatewayLogin = { email, password ->
                scope.launch {
                    runtimeMessage = "正在登录 OPL Cloud 并激活 Codex / Antigravity…"
                    val res = withContext(Dispatchers.IO) { runCatching { runtimeManager.loginGatewayAccount(email, password) } }
                    res.fold(
                        onSuccess = { next ->
                            remoteStatus = next
                            runtimeMessage = "本机 OPL Cloud 账号已同步并激活多工具与跨设备远控。"
                            webViewController.reload()
                        },
                        onFailure = { err ->
                            runtimeMessage = err.message ?: "账号同步失败。"
                        },
                    )
                }
            },
            updateChannel = updateChannel,
            onSelectUpdateChannel = { nextChannel ->
                if (nextChannel != updateChannel) {
                    OplUpdateChannelStore.write(context, nextChannel)
                    updateChannel = nextChannel
                    runtimeCandidate = null
                    appUpdateState = appUpdateState.copy(availableRelease = null, statusText = null)
                    scope.launch { checkAppUpdates(silentIfCurrent = false, channelOverride = nextChannel) }
                    scope.launch { checkRuntimeUpdates(silentIfCurrent = false, channelOverride = nextChannel) }
                }
            },
            onCheckRuntimeUpdate = { scope.launch { checkRuntimeUpdates(silentIfCurrent = false) } },
            onInstallRuntimeUpdate = { scope.launch { installOnlineRuntime() } },
            onRollbackRuntime = {
                scope.launch {
                    session = null
                    withContext(Dispatchers.IO) { runtimeManager.stop() }
                    OplRuntimeForegroundService.runtimeStopped(context)
                    snapshot = withContext(Dispatchers.IO) { runtimeManager.rollback() }
                    if (snapshot.status == LocalRuntimeStatus.VERIFIED) {
                        bootRuntimeAndOpenSession()
                    }
                }
            },
            onCheckAppUpdate = { scope.launch { checkAppUpdates(silentIfCurrent = false) } },
            onDownloadAndInstallApp = { startAppUpdateDownload() },
        )
    }

    if (showAppDialog) {
        val release = appUpdateState.availableRelease
        if (release != null) {
            val sizeLabel = if (release.sizeBytes > 0L) "（${release.sizeBytes / (1024 * 1024)} MB）" else ""
            AlertDialog(
                onDismissRequest = { showAppDialog = false },
                title = { Text("发现新版 One Person Lab v${release.version}") },
                text = { Text("已从 ${release.sourceLabel} 获取签名安装包$sizeLabel（支持断点续传），将自动校验 SHA-256 与签名证书后安装。") },
                confirmButton = {
                    Button(onClick = {
                        showAppDialog = false
                        recentLogs = runtimeManager.readRecentOutput()
                        showControlSheet = true
                        startAppUpdateDownload()
                    }) { Text("立即下载并升级") }
                },
                dismissButton = {
                    TextButton(onClick = { showAppDialog = false }) { Text("稍后") }
                },
            )
        }
    }
}

@Composable
private fun MinimalRuntimeBootstrapScreen(
    snapshot: LocalRuntimeSnapshot,
    starting: Boolean,
    runtimeCandidate: RuntimeOnlineCandidate?,
    runtimeProgress: Float?,
    runtimeMessage: String?,
    appUpdateState: OplAppUpdateUiState,
    onBoot: () -> Unit,
    onInstallOnline: () -> Unit,
    onImportLocal: () -> Unit,
    onOpenWorkspace: () -> Unit,
    onCheckAppUpdate: () -> Unit,
) {
    Box(
        modifier = Modifier.fillMaxSize().padding(24.dp),
        contentAlignment = Alignment.Center,
    ) {
        Surface(
            modifier = Modifier.widthIn(max = 520.dp).fillMaxWidth(),
            shape = RoundedCornerShape(24.dp),
            color = MaterialTheme.colorScheme.surface,
            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.7f)),
        ) {
            Column(
                modifier = Modifier.padding(28.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    Surface(
                        shape = RoundedCornerShape(14.dp),
                        color = MaterialTheme.colorScheme.primaryContainer,
                        modifier = Modifier.size(44.dp),
                    ) {
                        Box(contentAlignment = Alignment.Center) {
                            Text("OPL", style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold, color = MaterialTheme.colorScheme.onPrimaryContainer)
                        }
                    }
                    Column {
                        Text("One Person Lab", style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.SemiBold)
                        Text(
                            "Android 全屏桌面级工作台 · v${BuildConfig.VERSION_NAME}",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }

                Spacer(Modifier.height(2.dp))
                Text(
                    when {
                        starting -> "正在启动本机 Linux ARM64 内核，启动后将自动全屏进入 OPL 工作台…"
                        snapshot.status == LocalRuntimeStatus.VERIFIED ->
                            "已安装已验签运行环境 v${snapshot.version}，准备启动全屏工作台。"
                        snapshot.status == LocalRuntimeStatus.FAILED -> snapshot.detail
                        else -> "首次使用将自动并发测速并从最快节点（dl.medopl.cn / dl.medopl.com 或 GitHub Releases）下载已签名完整运行环境（内置 OPL App Core、Codex、原生 Antigravity、8 个官方能力包（7 个领域智能体 + 媒体目录）、rtk / uv / officecli），Zstd 压缩、支持断点续传与慢速自动切源，开箱即用。"
                    },
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )

                Surface(
                    shape = RoundedCornerShape(10.dp),
                    color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.65f),
                ) {
                    Text(
                        text = if (runtimeCandidate != null) {
                            "多源测速：${runtimeCandidate.sourceLabel} / GitHub 自动择优 · 慢速切换 · Zstd 流式验签"
                        } else {
                            "通道策略：dl.medopl.cn / dl.medopl.com 与 GitHub Releases 并行测速择优 · 限速自动切源"
                        },
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
                    )
                }

                runtimeMessage?.let { msg ->
                    Text(msg, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.primary)
                }
                runtimeProgress?.let { progress ->
                    LinearProgressIndicator(progress = { progress }, modifier = Modifier.fillMaxWidth())
                }
                if (starting && runtimeProgress == null) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        CircularProgressIndicator(modifier = Modifier.size(18.dp), strokeWidth = 2.dp)
                        Text("本地运行环境启动中…", style = MaterialTheme.typography.labelMedium)
                    }
                }

                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    when {
                        starting || runtimeProgress != null -> Unit
                        snapshot.status == LocalRuntimeStatus.VERIFIED -> {
                            Button(onClick = onBoot, modifier = Modifier.weight(1f)) { Text("进入工作台") }
                            OutlinedButton(onClick = onOpenWorkspace) { Text("工作区") }
                        }
                        else -> {
                            Button(onClick = onInstallOnline, modifier = Modifier.weight(1f)) {
                                val candidateLabel = runtimeCandidate?.let {
                                    "下载完整运行环境 v${it.manifest.studioVersion} (${it.manifest.artifactBytes / (1024 * 1024)} MB)"
                                } ?: "在线下载并安装运行环境"
                                Text(candidateLabel)
                            }
                            OutlinedButton(onClick = onImportLocal) { Text("本地导入") }
                        }
                    }
                }

                if (!starting && runtimeProgress == null) {
                    Row(horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
                        TextButton(onClick = onCheckAppUpdate) { Text("检查应用更新") }
                        if (snapshot.status != LocalRuntimeStatus.VERIFIED) {
                            TextButton(onClick = onOpenWorkspace) { Text("本机工作区") }
                        }
                        appUpdateState.statusText?.let { status ->
                            Text(status, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                    }
                }
            }
        }
    }
}
