package cn.onepersonlab.opl.android

import android.content.Intent
import android.graphics.Bitmap
import android.provider.Settings
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import cn.onepersonlab.opl.android.runtime.LocalRemoteAccessStatus
import cn.onepersonlab.opl.android.runtime.LocalRemoteDevice
import cn.onepersonlab.opl.android.runtime.LocalRemoteHarness
import cn.onepersonlab.opl.android.runtime.LocalRemotePairing
import cn.onepersonlab.opl.android.runtime.LocalRuntimeSnapshot
import cn.onepersonlab.opl.android.runtime.LocalRuntimeStatus
import cn.onepersonlab.opl.android.runtime.OplUpdateChannel
import cn.onepersonlab.opl.android.runtime.WorkspaceActivity
import com.google.zxing.BarcodeFormat
import com.google.zxing.EncodeHintType
import com.google.zxing.qrcode.QRCodeWriter
import kotlinx.coroutines.delay

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun OplControlSheet(
    snapshot: LocalRuntimeSnapshot,
    remoteStatus: LocalRemoteAccessStatus?,
    runtimeAvailableVersion: String?,
    runtimeProgress: Float?,
    runtimeMessage: String?,
    appUpdateState: OplAppUpdateUiState,
    recentLogs: List<String>,
    onDismiss: () -> Unit,
    onReloadWebView: () -> Unit,
    onRestartRuntime: () -> Unit,
    onStopRuntime: () -> Unit,
    onRefreshRemote: () -> Unit,
    onReconnectRemote: () -> Unit = {},
    onToggleRemote: (Boolean) -> Unit,
    onToggleRemoteHarness: (harnessIds: List<String>, enabled: Boolean) -> Unit = { _, _ -> },
    onSetRemoteApprovalMode: (String) -> Unit = {},
    onRevokeRemoteDevice: (deviceId: String) -> Unit = {},
    pairingResult: LocalRemotePairing?,
    pairingBusy: Boolean,
    onDismissPairing: () -> Unit,
    onCreatePairing: () -> Unit,
    onQuickGatewayLogin: (email: String, password: String) -> Unit,
    updateChannel: OplUpdateChannel = OplUpdateChannel.STABLE,
    onSelectUpdateChannel: (OplUpdateChannel) -> Unit = {},
    onCheckRuntimeUpdate: () -> Unit,
    onInstallRuntimeUpdate: () -> Unit,
    onRollbackRuntime: () -> Unit,
    onCheckAppUpdate: () -> Unit,
    onDownloadAndInstallApp: () -> Unit,
) {
    val context = LocalContext.current
    val clipboard = LocalClipboardManager.current
    var showSyncForm by remember { mutableStateOf(false) }
    var syncEmail by remember { mutableStateOf("") }
    var syncPassword by remember { mutableStateOf("") }
    var showLogs by remember { mutableStateOf(false) }

    ModalBottomSheet(
        onDismissRequest = onDismiss,
        containerColor = MaterialTheme.colorScheme.surface,
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 20.dp)
                .padding(bottom = 28.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text("One Person Lab · 设备控制", style = MaterialTheme.typography.titleLarge)
                    Text(
                        "本地工作台 · v${snapshot.version ?: "--"}",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                TextButton(onClick = onDismiss) { Text("完成") }
            }

            // 1. Kernel & WebView section
            Surface(
                shape = RoundedCornerShape(16.dp),
                color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.45f),
                border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.55f)),
            ) {
                Column(Modifier.fillMaxWidth().padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Text("本机运行环境", style = MaterialTheme.typography.titleSmall)
                    Text(snapshot.detail, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        if (snapshot.status == LocalRuntimeStatus.RUNNING) {
                            Button(onClick = { onReloadWebView(); onDismiss() }) { Text("刷新工作台") }
                            OutlinedButton(onClick = onRestartRuntime) { Text("重启内核") }
                            TextButton(onClick = { onStopRuntime(); onDismiss() }) { Text("停止") }
                        } else {
                            Button(onClick = onRestartRuntime) { Text("启动本机内核") }
                        }
                    }
                }
            }

            // 2. Remote Link access section (for controlling this tablet from OPL Link iOS / Android / Web)
            Surface(
                shape = RoundedCornerShape(16.dp),
                color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.45f),
                border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.55f)),
            ) {
                Column(Modifier.fillMaxWidth().padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                        Text("跨设备远控接入（OPL Link）", Modifier.weight(1f), style = MaterialTheme.typography.titleSmall)
                        TextButton(onClick = onRefreshRemote) { Text("刷新") }
                    }
                    Text(
                        describeRemoteAccess(remoteStatus),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    if (snapshot.status == LocalRuntimeStatus.RUNNING) {
                        Row(
                            modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            val enabled = remoteStatus?.enabled == true
                            val ready = enabled && remoteStatus?.status in setOf("connected", "online", "ready")
                            OutlinedButton(onClick = { onToggleRemote(!enabled) }) {
                                Text(if (enabled) "关闭远控接入" else "开启远控接入")
                            }
                            if (enabled && !ready) {
                                OutlinedButton(onClick = onReconnectRemote) {
                                    Text("立即重连")
                                }
                            }
                            OutlinedButton(enabled = !pairingBusy && ready, onClick = onCreatePairing) {
                                Text(if (pairingBusy) "生成中…" else "生成配对码")
                            }
                            TextButton(onClick = { showSyncForm = !showSyncForm }) { Text("OPL Cloud 登录") }
                        }
                        if (showSyncForm) {
                            OutlinedTextField(
                                value = syncEmail,
                                onValueChange = { syncEmail = it },
                                singleLine = true,
                                label = { Text("OPL Cloud 账号邮箱") },
                                modifier = Modifier.fillMaxWidth(),
                            )
                            OutlinedTextField(
                                value = syncPassword,
                                onValueChange = { syncPassword = it },
                                singleLine = true,
                                visualTransformation = PasswordVisualTransformation(),
                                label = { Text("密码") },
                                modifier = Modifier.fillMaxWidth(),
                            )
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                Button(
                                    enabled = syncEmail.isNotBlank() && syncPassword.isNotEmpty(),
                                    onClick = {
                                        val pw = syncPassword
                                        syncPassword = ""
                                        showSyncForm = false
                                        onQuickGatewayLogin(syncEmail.trim(), pw)
                                    },
                                ) { Text("登录并激活双模型") }
                                TextButton(onClick = { syncPassword = ""; showSyncForm = false }) { Text("取消") }
                            }
                        }
                        val approvalMode = remoteStatus?.approvalMode ?: "auto"
                        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            Text("远程执行审批策略", style = MaterialTheme.typography.labelLarge)
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                if (approvalMode == "auto") {
                                    Button(enabled = remoteStatus != null, onClick = {}) { Text("自动执行") }
                                    OutlinedButton(enabled = remoteStatus != null, onClick = { onSetRemoteApprovalMode("manual") }) {
                                        Text("OPL Link 确认")
                                    }
                                } else {
                                    OutlinedButton(enabled = remoteStatus != null, onClick = { onSetRemoteApprovalMode("auto") }) {
                                        Text("自动执行")
                                    }
                                    Button(enabled = remoteStatus != null, onClick = {}) { Text("OPL Link 确认") }
                                }
                            }
                            Text(
                                if (approvalMode == "manual") {
                                    "从 OPL Link 手机端或网页端发起的工具调用将等待远端手动确认。"
                                } else {
                                    "从 OPL Link 发起的任务默认按安全规则自动执行工具；已恢复的历史会话保持原有策略。"
                                },
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                        val harnessGroups = groupRemoteHarnesses(remoteStatus?.harnesses.orEmpty())
                        if (harnessGroups.isNotEmpty()) {
                            HorizontalDivider()
                            Text("可远程访问的工具", style = MaterialTheme.typography.labelLarge)
                            harnessGroups.forEach { group ->
                                Row(
                                    Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Column(Modifier.weight(1f)) {
                                        Text(group.title, style = MaterialTheme.typography.bodyMedium)
                                        Text(
                                            group.detail,
                                            style = MaterialTheme.typography.bodySmall,
                                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                                        )
                                    }
                                    Switch(
                                        checked = group.enabled,
                                        onCheckedChange = { checked ->
                                            onToggleRemoteHarness(group.harnessIds, checked)
                                        },
                                    )
                                }
                            }
                        }
                        val devices = remoteStatus?.devices.orEmpty()
                        if (devices.isNotEmpty()) {
                            HorizontalDivider()
                            Text("已授权远控设备", style = MaterialTheme.typography.labelLarge)
                            devices.forEach { device ->
                                RemoteDeviceRow(
                                    device = device,
                                    onRevoke = {
                                        if (device.id.isNotBlank()) onRevokeRemoteDevice(device.id)
                                    },
                                )
                            }
                        }
                    }
                }
            }

            // 3. Dual OTA updates (Android APK + Linux ARM64 runtime + rollback)
            Surface(
                shape = RoundedCornerShape(16.dp),
                color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.45f),
                border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.55f)),
            ) {
                Column(Modifier.fillMaxWidth().padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Text("自动更新与回滚", style = MaterialTheme.typography.titleSmall)
                    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Text("更新通道", style = MaterialTheme.typography.labelLarge)
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            val busy = appUpdateState.checking || appUpdateState.downloadProgress != null || runtimeProgress != null
                            if (updateChannel == OplUpdateChannel.STABLE) {
                                Button(enabled = !busy, onClick = {}) { Text("稳定通道 Stable") }
                                OutlinedButton(enabled = !busy, onClick = { onSelectUpdateChannel(OplUpdateChannel.CANARY) }) {
                                    Text("预览通道 Canary")
                                }
                            } else {
                                OutlinedButton(enabled = !busy, onClick = { onSelectUpdateChannel(OplUpdateChannel.STABLE) }) {
                                    Text("稳定通道 Stable")
                                }
                                Button(enabled = !busy, onClick = {}) { Text("预览通道 Canary") }
                            }
                        }
                        Text(
                            if (updateChannel == OplUpdateChannel.STABLE) {
                                "稳定通道：仅接收通过验收的正式版安装包与已签名底包（channels/stable）。"
                            } else {
                                "预览通道：优先获取最新 Canary / Beta 预览安装包与已签名底包（channels/canary）。"
                            },
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    HorizontalDivider()
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                        Column(Modifier.weight(1f)) {
                            Text("安卓客户端 v${BuildConfig.VERSION_NAME}", style = MaterialTheme.typography.bodyMedium)
                            appUpdateState.statusText?.let {
                                Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            }
                        }
                        if (appUpdateState.availableRelease != null && appUpdateState.downloadProgress == null) {
                            Button(onClick = onDownloadAndInstallApp) { Text("升级 v${appUpdateState.availableRelease.version}") }
                        } else {
                            OutlinedButton(enabled = !appUpdateState.checking && appUpdateState.downloadProgress == null, onClick = onCheckAppUpdate) {
                                Text(if (appUpdateState.checking) "检查中…" else "检查应用更新")
                            }
                        }
                    }
                    appUpdateState.downloadProgress?.let { progress ->
                        LinearProgressIndicator(progress = { progress }, modifier = Modifier.fillMaxWidth())
                    }

                    HorizontalDivider()

                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                        Column(Modifier.weight(1f)) {
                            Text("Linux ARM64 运行环境 v${snapshot.version ?: "--"}", style = MaterialTheme.typography.bodyMedium)
                            Text(
                                "内置 Codex + 原生 AGY L1、8 个官方能力包（7 个领域智能体 + 媒体目录）与工具链；DSH 界面插件、OPL 底座、Codex/AGY 引擎及智能体均在工作台「软件与更新」按模块热更，此处仅用于底包环境升级或回滚。",
                                style = MaterialTheme.typography.labelSmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                            runtimeMessage?.let {
                                Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.primary)
                            }
                        }
                        if (runtimeAvailableVersion != null) {
                            Button(enabled = runtimeProgress == null, onClick = onInstallRuntimeUpdate) {
                                Text("升级 v$runtimeAvailableVersion")
                            }
                        } else {
                            OutlinedButton(enabled = runtimeProgress == null, onClick = onCheckRuntimeUpdate) { Text("检查内核更新") }
                        }
                    }
                    runtimeProgress?.let { progress ->
                        LinearProgressIndicator(progress = { progress }, modifier = Modifier.fillMaxWidth())
                    }
                    snapshot.previousVersion?.let { prev ->
                        TextButton(enabled = runtimeProgress == null, onClick = onRollbackRuntime) {
                            Text("回滚到上一版本 v$prev")
                        }
                    }
                }
            }

            // 4. Workspace & System Keep-Alive & Logs
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedButton(
                    modifier = Modifier.weight(1f),
                    onClick = { context.startActivity(Intent(context, WorkspaceActivity::class.java)) },
                ) { Text("工作区 (/projects)") }
                OutlinedButton(
                    modifier = Modifier.weight(1f),
                    onClick = {
                        runCatching { context.startActivity(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)) }
                    },
                ) { Text("后台保活白名单") }
            }

            TextButton(onClick = { showLogs = !showLogs }) {
                Text(if (showLogs) "收起最近内核日志" else "查看最近内核日志（${recentLogs.size} 行）")
            }
            if (showLogs) {
                Surface(
                    shape = RoundedCornerShape(12.dp),
                    color = MaterialTheme.colorScheme.surfaceVariant,
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Text(
                        text = if (recentLogs.isEmpty()) "暂无输出日志。" else recentLogs.takeLast(35).joinToString("\n"),
                        style = MaterialTheme.typography.labelSmall.copy(fontFamily = FontFamily.Monospace),
                        modifier = Modifier.padding(12.dp),
                    )
                }
            }
            Spacer(Modifier.height(4.dp))
        }
    }

    pairingResult?.let { pairing ->
        val deadline = remember(pairing.link) {
            if (pairing.expiresAtMillis > 0L) pairing.expiresAtMillis else System.currentTimeMillis() + 120_000L
        }
        var nowMillis by remember(pairing.link) { mutableLongStateOf(System.currentTimeMillis()) }
        LaunchedEffect(pairing.link) {
            while (true) {
                delay(1_000L)
                nowMillis = System.currentTimeMillis()
            }
        }
        val remainingSec = ((deadline - nowMillis) / 1_000L).coerceAtLeast(0L)
        val qrBitmap = remember(pairing.link) { renderQrBitmap(pairing.link, 512) }
        var copied by remember(pairing.link) { mutableStateOf(false) }
        AlertDialog(
            onDismissRequest = onDismissPairing,
            title = {
                Text(
                    if (remainingSec > 0L) "扫码配对（${remainingSec}s 内有效）" else "扫码配对（已过期，请刷新）",
                )
            },
            text = {
                Column(
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    if (qrBitmap != null) {
                        Box(
                            modifier = Modifier
                                .background(Color.White, RoundedCornerShape(14.dp))
                                .padding(12.dp),
                        ) {
                            Image(
                                bitmap = qrBitmap,
                                contentDescription = "OPL Link 跨设备配对二维码",
                                modifier = Modifier.size(188.dp),
                            )
                        }
                    }
                    Text(
                        "用手机、平板或网页版 OPL Link 扫码，或点击下方按钮复制一次性配对链接前往客户端绑定：",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    if (pairing.fingerprint.isNotBlank()) {
                        Text(
                            "核对设备公钥指纹：${pairing.fingerprint}",
                            style = MaterialTheme.typography.labelSmall.copy(fontFamily = FontFamily.Monospace),
                            modifier = Modifier.fillMaxWidth(),
                        )
                    }
                    if (copied) {
                        Text(
                            "已复制配对链接到剪贴板，请前往 OPL Link 客户端粘贴绑定。",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.primary,
                            modifier = Modifier.fillMaxWidth(),
                        )
                    }
                }
            },
            confirmButton = {
                Button(onClick = {
                    clipboard.setText(AnnotatedString(pairing.link))
                    copied = true
                }) { Text(if (copied) "已复制链接" else "复制配对链接") }
            },
            dismissButton = {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    TextButton(enabled = !pairingBusy, onClick = onCreatePairing) {
                        Text(if (pairingBusy) "刷新中…" else "刷新")
                    }
                    TextButton(onClick = onDismissPairing) { Text("关闭") }
                }
            },
        )
    }
}

private fun renderQrBitmap(content: String, sizePx: Int): ImageBitmap? = runCatching {
    val hints = mapOf(
        EncodeHintType.MARGIN to 1,
        EncodeHintType.CHARACTER_SET to "UTF-8",
    )
    val matrix = QRCodeWriter().encode(content, BarcodeFormat.QR_CODE, sizePx, sizePx, hints)
    val pixels = IntArray(matrix.width * matrix.height)
    for (y in 0 until matrix.height) {
        val rowOffset = y * matrix.width
        for (x in 0 until matrix.width) {
            pixels[rowOffset + x] = if (matrix.get(x, y)) android.graphics.Color.BLACK else android.graphics.Color.WHITE
        }
    }
    Bitmap.createBitmap(pixels, matrix.width, matrix.height, Bitmap.Config.ARGB_8888).asImageBitmap()
}.getOrNull()

internal fun describeRemoteAccess(status: LocalRemoteAccessStatus?): String {
    if (status == null) return "远程状态同步中…在工作台内登录 OPL Cloud 账号后即可被其他设备发现与连接。"
    val reason = status.reasonCode
    return when {
        status.status == "account_required" || reason == "account_required" ->
            "需在工作台或上方登录 OPL Cloud 账号后才能开启跨设备远控。"
        status.status in setOf("connected", "online", "ready") && status.enabled ->
            "远控在线 · 跨设备可达（link.medopl.com，已授权设备 ${status.deviceCount} 台）"
        status.status in setOf("connecting", "reconnecting") && status.enabled ->
            "正在连接 OPL Link 云端安全中继…"
        !status.enabled || status.status in setOf("disabled", "off") ->
            "远控接入已关闭，点击「开启远控接入」可由手机、平板或网页版 OPL Link 远程连接这台设备。"
        else -> "当前状态：${status.status}" + (reason?.let { "（$it）" } ?: "")
    }
}

private data class RemoteHarnessGroupUi(
    val key: String,
    val title: String,
    val detail: String,
    val enabled: Boolean,
    val harnessIds: List<String>,
)

private fun groupRemoteHarnesses(harnesses: List<LocalRemoteHarness>): List<RemoteHarnessGroupUi> {
    if (harnesses.isEmpty()) return emptyList()
    val grouped = LinkedHashMap<String, MutableList<LocalRemoteHarness>>()
    for (item in harnesses) {
        val key = if (item.id == "antigravity-cli" || item.id == "antigravity-desktop" || item.kind == "antigravity") {
            "antigravity"
        } else {
            item.id
        }
        grouped.getOrPut(key) { mutableListOf() }.add(item)
    }
    return grouped.entries.map { (key, items) ->
        val first = items.first()
        val enabledItems = items.filter { it.enabled }
        val enabled = enabledItems.isNotEmpty()
        val online = enabledItems.any { it.online }
        val readOnly = online && enabledItems.filter { it.online }.all { it.mode == "readonly" }
        val title = when (key) {
            "codex" -> "Codex"
            "antigravity" -> "Antigravity"
            "dsh" -> "协作工作台"
            else -> first.name
        }
        val detail = when {
            !enabled -> "已关闭，未向 OPL Link 开放"
            readOnly -> "在线 · 实时只读监控中"
            online -> "在线 · 可远程发起与继续对话"
            else -> first.statusDetail ?: "未检测到可用运行态"
        }
        RemoteHarnessGroupUi(
            key = key,
            title = title,
            detail = detail,
            enabled = enabled,
            harnessIds = items.map { it.id },
        )
    }
}

@Composable
private fun RemoteDeviceRow(
    device: LocalRemoteDevice,
    onRevoke: () -> Unit,
) {
    val statusText = when (device.connected) {
        true -> "在线"
        false -> "离线"
        null -> null
    }
    val timeText = formatDeviceLastSeen(device.lastSeenAtMillis)
    val subtitle = listOfNotNull(statusText, timeText).joinToString(" · ")
    Row(
        Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (device.connected != null) {
            Box(
                modifier = Modifier
                    .size(8.dp)
                    .background(
                        color = if (device.connected == true) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outlineVariant,
                        shape = RoundedCornerShape(50),
                    ),
            )
        }
        Column(Modifier.weight(1f)) {
            Text(device.name.ifBlank { "已授权设备" }, style = MaterialTheme.typography.bodyMedium)
            if (subtitle.isNotEmpty()) {
                Text(subtitle, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
        if (device.id.isNotBlank()) {
            TextButton(onClick = onRevoke) { Text("断开") }
        }
    }
}

private fun formatDeviceLastSeen(lastSeenAtMillis: Long): String? {
    if (lastSeenAtMillis <= 0L) return null
    val elapsedMs = System.currentTimeMillis() - lastSeenAtMillis
    return when {
        elapsedMs < 60_000L -> "刚刚活跃"
        elapsedMs < 3_600_000L -> "${elapsedMs / 60_000L} 分钟前"
        elapsedMs < 86_400_000L -> "${elapsedMs / 3_600_000L} 小时前"
        else -> runCatching {
            java.time.Instant.ofEpochMilli(lastSeenAtMillis)
                .atZone(java.time.ZoneId.systemDefault())
                .format(java.time.format.DateTimeFormatter.ofPattern("M月d日 HH:mm"))
        }.getOrNull()
    }
}
