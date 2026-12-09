package cn.onepersonlab.opl.android

import android.annotation.SuppressLint
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.os.Message
import android.provider.DocumentsContract
import android.provider.MediaStore
import android.view.KeyEvent
import android.view.View
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.GeolocationPermissions
import android.webkit.JavascriptInterface
import android.webkit.MimeTypeMap
import android.webkit.PermissionRequest
import android.webkit.URLUtil
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebStorage
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Toast
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.viewinterop.AndroidView
import cn.onepersonlab.opl.android.runtime.StudioWebSession
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.net.HttpURLConnection
import java.net.Proxy
import java.net.URI
import java.net.URL
import java.net.URLDecoder
import java.security.MessageDigest
import java.util.Base64
import java.util.Locale
import java.util.concurrent.Executors

internal class OplWebViewController {
    internal var reloadAction: (() -> Unit)? = null
    fun reload() {
        reloadAction?.invoke()
    }
}

@Composable
internal fun OplStudioWebView(
    session: StudioWebSession,
    isActive: () -> Boolean,
    onSessionExpired: () -> Unit,
    controller: OplWebViewController,
    modifier: Modifier = Modifier,
) {
    var browser by remember(session) { mutableStateOf<OplStudioBrowser?>(null) }
    var picker by remember(session) { mutableStateOf<ValueCallback<Array<Uri>>?>(null) }
    val launcher = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        val pending = picker
        picker = null
        val selected = if (result.resultCode == android.app.Activity.RESULT_OK && browser?.active() == true) {
            val data = result.data
            buildList {
                data?.data?.let(::add)
                data?.clipData?.let { items -> for (i in 0 until items.itemCount) items.getItemAt(i).uri?.let(::add) }
            }.distinct().takeIf { uris -> uris.isNotEmpty() && uris.all { browser?.isUserDocument(it) == true } }
                ?.toTypedArray()
        } else null
        pending?.onReceiveValue(selected)
    }
    val close by rememberUpdatedState(onSessionExpired)
    DisposableEffect(controller, browser) {
        controller.reloadAction = { browser?.reload() }
        onDispose { controller.reloadAction = null }
    }
    BackHandler { browser?.goBackOrClose { close() } ?: close() }
    AndroidView(
        modifier = modifier.fillMaxSize(),
        factory = { context ->
            OplStudioBrowser(context, session, isActive) { intent, callback ->
                if (picker != null) callback.onReceiveValue(null)
                else {
                    picker = callback
                    try { launcher.launch(intent) }
                    catch (_: android.content.ActivityNotFoundException) { picker = null; callback.onReceiveValue(null) }
                }
            }.also { browser = it }
        },
        onRelease = { view ->
            picker?.onReceiveValue(null)
            picker = null
            browser = null
            view.dispose()
        },
    )
}

@SuppressLint("SetJavaScriptEnabled")
internal class OplStudioBrowser(
    context: Context,
    private val session: StudioWebSession,
    private val running: () -> Boolean,
    choose: (Intent, ValueCallback<Array<Uri>>) -> Unit,
) : WebView(context) {
    @Volatile private var disposed = false
    private val origin = URI(session.origin)
    private val cookies = CookieManager.getInstance()
    private val mainHandler = Handler(Looper.getMainLooper())
    private val downloadExecutor = Executors.newSingleThreadExecutor { task ->
        Thread(task, "opl-webview-download").apply { isDaemon = true }
    }

    init {
        layoutParams = ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
        isFocusable = true
        isFocusableInTouchMode = true
        overScrollMode = View.OVER_SCROLL_IF_CONTENT_SCROLLS
        require(origin.scheme == "http" && origin.host == "127.0.0.1" && origin.port in 1..65535 &&
            origin.rawAuthority == "127.0.0.1:${origin.port}" && origin.rawPath.isEmpty() &&
            origin.rawQuery == null && origin.rawFragment == null)
        settings.javaScriptEnabled = true
        settings.domStorageEnabled = true
        settings.databaseEnabled = true
        settings.useWideViewPort = true
        settings.loadWithOverviewMode = false
        settings.allowFileAccess = false
        settings.allowContentAccess = false
        settings.setGeolocationEnabled(false)
        settings.javaScriptCanOpenWindowsAutomatically = false
        settings.setSupportMultipleWindows(true)
        settings.mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
        settings.cacheMode = WebSettings.LOAD_DEFAULT
        settings.offscreenPreRaster = true
        val baseUa = settings.userAgentString.orEmpty()
        if (!baseUa.contains("OPLAndroidHost/")) {
            settings.userAgentString = if (baseUa.isBlank()) "OPLAndroidHost/1" else "$baseUa OPLAndroidHost/1"
        }
        setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false)
        cookies.setAcceptThirdPartyCookies(this, false)
        addJavascriptInterface(DownloadBridge(), DOWNLOAD_BRIDGE_NAME)
        setDownloadListener { url, _, contentDisposition, mimeType, _ ->
            handleDownload(url, contentDisposition, mimeType)
        }

        webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                if (StudioWebNavigationPolicy.allowsMainFrame(
                        request.url, origin, request.method, request.isForMainFrame, active(),
                    )
                ) {
                    return false
                }
                if (request.isForMainFrame && request.hasGesture()) {
                    openExternalBrowser(request.url.toString())
                }
                return true
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                super.onPageFinished(view, url)
                if (active()) {
                    view?.evaluateJavascript("window.__OPL_ANDROID_HOST__ = true;", null)
                }
            }

            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
                if (!active()) return denied()
                val rawScheme = request.url.scheme?.lowercase(Locale.ROOT)
                if (!request.isForMainFrame) {
                    if (rawScheme == "data") return null
                    if (rawScheme == "blob" && StudioWebDownloadPolicy.isAllowedBlobUrl(request.url.toString(), session.origin)) {
                        return null
                    }
                    return if (StudioWebNavigationPolicy.isLocal(request.url, origin)) null else denied()
                }
                if (!StudioWebNavigationPolicy.isLocal(request.url, origin)) return denied()
                if (!StudioWebNavigationPolicy.allowsMainFrame(request.url, origin, request.method, true, active())) {
                    return denied()
                }
                return runCatching { entryPage(request.url) }.getOrElse { denied() }
            }
        }
        webChromeClient = object : WebChromeClient() {
            override fun onPermissionRequest(request: PermissionRequest) = request.deny()
            override fun onGeolocationPermissionsShowPrompt(origin: String?, callback: GeolocationPermissions.Callback) =
                callback.invoke(origin, false, false)

            override fun onCreateWindow(
                view: WebView,
                isDialog: Boolean,
                isUserGesture: Boolean,
                resultMsg: Message?,
            ): Boolean {
                if (!active() || !isUserGesture || resultMsg == null) return false
                val hit = view.hitTestResult
                val hitExtra = hit.extra
                if ((hit.type == HitTestResult.SRC_ANCHOR_TYPE || hit.type == HitTestResult.SRC_IMAGE_ANCHOR_TYPE) &&
                    StudioWebNavigationPolicy.isSafeExternalBrowserUrl(hitExtra)
                ) {
                    openExternalBrowser(hitExtra!!)
                    return false
                }
                val transport = resultMsg.obj as? WebView.WebViewTransport ?: return false
                val popup = WebView(context).apply {
                    settings.javaScriptEnabled = false
                    settings.allowFileAccess = false
                    settings.allowContentAccess = false
                    settings.setGeolocationEnabled(false)
                }
                var cleanedUp = false
                fun cleanupPopup() {
                    if (cleanedUp) return
                    cleanedUp = true
                    popup.stopLoading()
                    popup.destroy()
                }
                mainHandler.postDelayed({ cleanupPopup() }, 5_000L)
                popup.webViewClient = object : WebViewClient() {
                    override fun shouldOverrideUrlLoading(popupView: WebView, request: WebResourceRequest): Boolean {
                        openExternalBrowser(request.url.toString())
                        cleanupPopup()
                        return true
                    }
                }
                transport.webView = popup
                resultMsg.sendToTarget()
                return true
            }

            override fun onShowFileChooser(view: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
                if (!active() || view.url?.let {
                        StudioWebNavigationPolicy.allowsMainFrame(Uri.parse(it), origin, "GET", true, active())
                    } != true || params.mode !in setOf(FileChooserParams.MODE_OPEN, FileChooserParams.MODE_OPEN_MULTIPLE)) {
                    callback.onReceiveValue(null)
                    return true
                }
                val types = params.acceptTypes.flatMap { it.split(',') }.map(String::trim)
                    .filter { it.matches(Regex("[A-Za-z0-9.+-]+/([A-Za-z0-9.+*-]+)")) }.distinct()
                choose(Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = types.singleOrNull() ?: "*/*"
                    if (types.size > 1) putExtra(Intent.EXTRA_MIME_TYPES, types.toTypedArray())
                    putExtra(Intent.EXTRA_ALLOW_MULTIPLE, params.mode == FileChooserParams.MODE_OPEN_MULTIPLE)
                }, callback)
                return true
            }
        }
        cookies.setCookie(session.origin, "${session.cookie}; Path=/; HttpOnly; SameSite=Strict") { accepted ->
            if (accepted && active()) loadUrl("${session.origin}/")
        }
    }

    fun active(): Boolean = !disposed && running()

    fun isUserDocument(uri: Uri): Boolean = uri.scheme == "content" &&
        DocumentsContract.isDocumentUri(context, uri) && context.checkUriPermission(uri,
            android.os.Process.myPid(), android.os.Process.myUid(), Intent.FLAG_GRANT_READ_URI_PERMISSION) ==
        android.content.pm.PackageManager.PERMISSION_GRANTED

    private fun denied() = WebResourceResponse("text/plain", "UTF-8", 403, "Forbidden", emptyMap(), ByteArrayInputStream(byteArrayOf()))

    private fun entryPage(uri: Uri): WebResourceResponse {
        val query = uri.encodedQuery?.let { "?$it" }.orEmpty()
        require(query.length <= 2048)
        val path = uri.encodedPath?.ifEmpty { "/" } ?: "/"
        val request = (URL("${session.origin}$path$query").openConnection(Proxy.NO_PROXY) as HttpURLConnection).apply {
            instanceFollowRedirects = false
            connectTimeout = 3000
            readTimeout = 10000
            setRequestProperty("Cookie", session.cookie)
            setRequestProperty("Accept", "text/html")
        }
        try {
            if (request.responseCode != 200 || request.contentType?.substringBefore(';') != "text/html") return denied()
            val bytes = request.inputStream.use { it.readNBytes(2 * 1024 * 1024 + 1) }
            if (bytes.size > 2 * 1024 * 1024 || !active()) return denied()
            val policy = studioContentSecurityPolicy(session.origin, origin.port, bytes)
            return WebResourceResponse("text/html", "UTF-8", 200, "OK", mapOf(
                "Content-Security-Policy" to policy,
                "Cache-Control" to "no-store",
                "Referrer-Policy" to "no-referrer",
            ), ByteArrayInputStream(bytes))
        } finally {
            request.disconnect()
        }
    }

    fun goBackOrClose(close: () -> Unit) {
        if (!active()) { close(); return }
        evaluateJavascript("!!document.querySelector('dialog[open], [role=dialog], [role=menu], [role=listbox]')") { overlay ->
            if (!active()) return@evaluateJavascript
            if (overlay == "true") {
                dispatchKeyEvent(KeyEvent(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_ESCAPE))
                dispatchKeyEvent(KeyEvent(KeyEvent.ACTION_UP, KeyEvent.KEYCODE_ESCAPE))
            } else if (canGoBack()) {
                goBack()
            } else {
                close()
            }
        }
    }

    fun dispose() {
        disposed = true
        mainHandler.removeCallbacksAndMessages(null)
        downloadExecutor.shutdownNow()
        removeJavascriptInterface(DOWNLOAD_BRIDGE_NAME)
        stopLoading()
        cookies.setCookie(session.origin, "opl-studio-session=; Path=/; Max-Age=0; HttpOnly; SameSite=Strict")
        WebStorage.getInstance().deleteOrigin(session.origin)
        clearHistory()
        destroy()
    }

    private fun openExternalBrowser(rawUrl: String) {
        if (!active() || !StudioWebNavigationPolicy.isSafeExternalBrowserUrl(rawUrl)) return
        runCatching {
            val intent = Intent(Intent.ACTION_VIEW, Uri.parse(rawUrl))
                .addCategory(Intent.CATEGORY_BROWSABLE)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            context.startActivity(intent)
        }
    }

    private fun handleDownload(url: String?, contentDisposition: String?, mimeType: String?) {
        if (!active() || url.isNullOrBlank()) return
        val targetUrl = url.trim()
        val resolvedName = StudioWebDownloadPolicy.resolveFileName(targetUrl, contentDisposition, mimeType)
        val safeMime = StudioWebDownloadPolicy.normalizeMimeType(mimeType)
        when {
            StudioWebDownloadPolicy.isAllowedBlobUrl(targetUrl, session.origin) -> {
                val js = """
                    (() => {
                      const bridge = window.$DOWNLOAD_BRIDGE_NAME;
                      if (!bridge) return;
                      fetch(${JSONObject.quote(targetUrl)})
                        .then((r) => r.blob())
                        .then((blob) => new Promise((resolve, reject) => {
                          if (blob.size > $MAX_INLINE_DOWNLOAD_BYTES) {
                            reject(new Error('文件超过 32 MB 限制'));
                            return;
                          }
                          const reader = new FileReader();
                          reader.onload = () => {
                            const out = String(reader.result || '');
                            const comma = out.indexOf(',');
                            resolve(comma >= 0 ? out.slice(comma + 1) : out);
                          };
                          reader.onerror = () => reject(reader.error || new Error('读取失败'));
                          reader.readAsDataURL(blob);
                        }))
                        .then((b64) => bridge.saveBase64(${JSONObject.quote(resolvedName)}, ${JSONObject.quote(safeMime)}, b64))
                        .catch(() => {});
                    })();
                """.trimIndent()
                evaluateJavascript(js, null)
            }
            targetUrl.startsWith("data:", ignoreCase = true) -> {
                downloadExecutor.execute {
                    runCatching {
                        val parsed = StudioWebDownloadPolicy.parseDataUri(targetUrl, MAX_INLINE_DOWNLOAD_BYTES)
                            ?: error("无效或超过 32 MB 限制的下载数据")
                        val fileName = StudioWebDownloadPolicy.resolveFileName(
                            targetUrl,
                            contentDisposition,
                            parsed.mimeType ?: safeMime,
                        )
                        saveBytesToDownloads(fileName, parsed.mimeType ?: safeMime, parsed.bytes)
                    }.onSuccess { savedName ->
                        showToastOnMain("已保存到下载/OnePersonLab：$savedName")
                    }.onFailure { err ->
                        showToastOnMain("保存下载失败：${err.message ?: "未知错误"}")
                    }
                }
            }
            StudioWebDownloadPolicy.isLocalDownloadUrl(targetUrl, origin) -> {
                downloadExecutor.execute {
                    runCatching { downloadLocalUrlToDownloads(targetUrl, resolvedName, safeMime) }
                        .onSuccess { savedName -> showToastOnMain("已保存到下载/OnePersonLab：$savedName") }
                        .onFailure { err -> showToastOnMain("下载失败：${err.message ?: "未知错误"}") }
                }
            }
            StudioWebNavigationPolicy.isSafeExternalBrowserUrl(targetUrl) -> openExternalBrowser(targetUrl)
            else -> showToastOnMain("已拦截不安全的下载来源。")
        }
    }

    private fun downloadLocalUrlToDownloads(url: String, defaultName: String, fallbackMime: String): String {
        val conn = (URL(url).openConnection(Proxy.NO_PROXY) as HttpURLConnection).apply {
            instanceFollowRedirects = false
            connectTimeout = 5_000
            readTimeout = 30_000
            setRequestProperty("Cookie", session.cookie)
        }
        try {
            val code = conn.responseCode
            require(code in 200..299) { "HTTP $code" }
            val contentLength = conn.contentLengthLong
            require(contentLength <= MAX_LOOPBACK_DOWNLOAD_BYTES) { "下载文件超过 256 MB 限制" }
            val resolvedMime = StudioWebDownloadPolicy.normalizeMimeType(conn.contentType ?: fallbackMime)
            val resolvedName = StudioWebDownloadPolicy.resolveFileName(
                url,
                conn.getHeaderField("Content-Disposition"),
                resolvedMime,
            ).ifBlank { defaultName }
            return saveStreamToDownloads(resolvedName, resolvedMime) { output ->
                conn.inputStream.use { input ->
                    val buf = ByteArray(64 * 1024)
                    var total = 0L
                    while (true) {
                        val read = input.read(buf)
                        if (read < 0) break
                        total += read
                        require(total <= MAX_LOOPBACK_DOWNLOAD_BYTES) { "下载文件超过 256 MB 限制" }
                        output.write(buf, 0, read)
                    }
                }
            }
        } finally {
            conn.disconnect()
        }
    }

    private fun saveBytesToDownloads(fileName: String, mimeType: String, bytes: ByteArray): String =
        saveStreamToDownloads(fileName, mimeType) { output -> output.write(bytes) }

    private fun saveStreamToDownloads(
        fileName: String,
        mimeType: String,
        writer: (java.io.OutputStream) -> Unit,
    ): String {
        val safeName = StudioWebDownloadPolicy.sanitizeFileName(fileName)
        val resolver = context.applicationContext.contentResolver
        val values = ContentValues().apply {
            put(MediaStore.MediaColumns.DISPLAY_NAME, safeName)
            put(MediaStore.MediaColumns.MIME_TYPE, mimeType)
            put(MediaStore.MediaColumns.RELATIVE_PATH, "${Environment.DIRECTORY_DOWNLOADS}/OnePersonLab")
            put(MediaStore.MediaColumns.IS_PENDING, 1)
        }
        val itemUri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
            ?: error("无法创建下载文件")
        try {
            resolver.openOutputStream(itemUri, "w")?.use(writer) ?: error("无法写入下载文件")
            val ready = ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) }
            resolver.update(itemUri, ready, null, null)
            return safeName
        } catch (err: Throwable) {
            runCatching { resolver.delete(itemUri, null, null) }
            throw err
        }
    }

    private fun showToastOnMain(text: String) {
        mainHandler.post {
            runCatching { Toast.makeText(context.applicationContext, text, Toast.LENGTH_SHORT).show() }
        }
    }

    private inner class DownloadBridge {
        @JavascriptInterface
        fun saveBase64(fileName: String?, mimeType: String?, base64Payload: String?) {
            if (!active() || base64Payload == null) return
            if (base64Payload.length > MAX_INLINE_BASE64_CHARS) {
                showToastOnMain("下载文件超过 32 MB 限制，请改用工作区导出。")
                return
            }
            downloadExecutor.execute {
                runCatching {
                    val bytes = Base64.getDecoder().decode(base64Payload)
                    require(bytes.size <= MAX_INLINE_DOWNLOAD_BYTES) { "下载文件超过 32 MB 限制" }
                    val safeMime = StudioWebDownloadPolicy.normalizeMimeType(mimeType)
                    val safeName = StudioWebDownloadPolicy.sanitizeFileName(
                        fileName?.takeIf { it.isNotBlank() } ?: StudioWebDownloadPolicy.defaultFileName(safeMime),
                    )
                    saveBytesToDownloads(safeName, safeMime, bytes)
                }.onSuccess { savedName ->
                    showToastOnMain("已保存到下载/OnePersonLab：$savedName")
                }.onFailure { err ->
                    showToastOnMain("保存下载失败：${err.message ?: "未知错误"}")
                }
            }
        }
    }

    private companion object {
        const val DOWNLOAD_BRIDGE_NAME = "__oplDownloadBridge"
        const val MAX_INLINE_DOWNLOAD_BYTES = 32 * 1024 * 1024
        const val MAX_INLINE_BASE64_CHARS = 45 * 1024 * 1024
        const val MAX_LOOPBACK_DOWNLOAD_BYTES = 256L * 1024 * 1024
    }
}

private val cspCache = object : LinkedHashMap<String, String>(16, 0.75f, true) {
    override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, String>?): Boolean = size > 16
}

internal fun studioContentSecurityPolicy(origin: String, port: Int, html: ByteArray): String {
    val htmlHash = Base64.getEncoder().encodeToString(MessageDigest.getInstance("SHA-256").digest(html))
    val cacheKey = "$origin|$port|$htmlHash"
    synchronized(cspCache) {
        cspCache[cacheKey]?.let { return it }
    }
    val inlineHashes = INLINE_SCRIPT_TAG.findAll(html.toString(Charsets.UTF_8))
        .mapNotNull { match ->
            val attributes = match.groupValues[1]
            if (SCRIPT_SOURCE_ATTRIBUTE.containsMatchIn(attributes)) return@mapNotNull null
            val source = match.groupValues[2].replace("\r\n", "\n").replace('\r', '\n')
            if (source.isEmpty()) return@mapNotNull null
            val digest = MessageDigest.getInstance("SHA-256").digest(source.toByteArray(Charsets.UTF_8))
            "'sha256-${Base64.getEncoder().encodeToString(digest)}'"
        }
        .distinct()
        .joinToString(" ")
    val scripts = listOf("'self'", "'unsafe-eval'", inlineHashes).filter(String::isNotEmpty).joinToString(" ")
    val policy = "default-src 'none'; script-src $scripts; style-src 'self' 'unsafe-inline'; " +
        "img-src 'self' data: blob:; font-src 'self' data:; connect-src $origin ws://127.0.0.1:$port; " +
        "media-src 'self' blob: data:; object-src 'none'; frame-src 'self' $origin; worker-src 'self' blob:; " +
        "base-uri $origin; form-action 'none'; frame-ancestors 'none'"
    synchronized(cspCache) {
        cspCache[cacheKey] = policy
    }
    return policy
}

private val INLINE_SCRIPT_TAG = Regex("<script\\b([^>]*)>([\\s\\S]*?)</script\\s*>", RegexOption.IGNORE_CASE)
private val SCRIPT_SOURCE_ATTRIBUTE = Regex("(?:^|\\s)src\\s*=", RegexOption.IGNORE_CASE)

internal object StudioWebNavigationPolicy {
    val MAIN_FRAME_PATHS = setOf("", "/", "/index.html", "/guid", "/first-run", "/startup-gate")

    fun isLocal(uri: Uri, origin: URI): Boolean =
        uri.scheme == origin.scheme && uri.encodedAuthority == origin.rawAuthority

    fun allowsMainFrame(
        uri: Uri,
        origin: URI,
        method: String,
        isForMainFrame: Boolean,
        active: Boolean,
    ): Boolean {
        if (!active || !isForMainFrame || method != "GET" || !isLocal(uri, origin)) return false
        val path = uri.encodedPath.orEmpty()
        if (path !in MAIN_FRAME_PATHS || uri.encodedFragment != null) return false
        val query = uri.encodedQuery ?: return true
        return path in setOf("", "/", "/index.html") && query == "postLoginSetupCheck=1"
    }

    fun isSafeExternalBrowserUrl(rawUrl: String?): Boolean {
        val raw = rawUrl?.trim()?.takeIf { it.isNotEmpty() && it.none(Char::isISOControl) } ?: return false
        val uri = runCatching { URI(raw) }.getOrNull() ?: return false
        val scheme = uri.scheme?.lowercase(Locale.ROOT) ?: return false
        if (scheme == "mailto") {
            return uri.schemeSpecificPart?.trim()?.isNotEmpty() == true && !raw.contains('#')
        }
        if (scheme != "https") return false
        if (uri.rawUserInfo != null) return false
        val host = uri.host?.lowercase(Locale.ROOT)?.takeIf { it.isNotEmpty() } ?: return false
        if (host in setOf("localhost", "127.0.0.1", "::1", "[::1]", "0.0.0.0") || host.endsWith(".localhost")) {
            return false
        }
        return true
    }
}

internal object StudioWebDownloadPolicy {
    data class ParsedDataUri(val mimeType: String?, val bytes: ByteArray)

    private val SAFE_EXTENSION_MAP = mapOf(
        "application/json" to "json",
        "text/plain" to "txt",
        "text/markdown" to "md",
        "text/csv" to "csv",
        "text/html" to "html",
        "application/pdf" to "pdf",
        "image/png" to "png",
        "image/jpeg" to "jpg",
        "image/webp" to "webp",
        "image/svg+xml" to "svg",
        "application/zip" to "zip",
    )

    fun isLocalDownloadUrl(rawUrl: String, origin: URI): Boolean = runCatching {
        val uri = URI(rawUrl)
        uri.scheme == origin.scheme && uri.rawAuthority == origin.rawAuthority
    }.getOrDefault(false)

    fun isAllowedBlobUrl(rawUrl: String, originPrefix: String): Boolean {
        val normalizedOrigin = originPrefix.trimEnd('/')
        return rawUrl.startsWith("blob:$normalizedOrigin/", ignoreCase = true)
    }

    fun normalizeMimeType(rawMime: String?): String =
        rawMime?.substringBefore(';')?.trim()?.lowercase(Locale.ROOT)
            ?.takeIf { it.matches(Regex("^[a-z0-9.+-]+/[a-z0-9.+-]+$")) }
            ?: "application/octet-stream"

    fun sanitizeFileName(rawName: String): String {
        val cleaned = rawName.trim()
            .replace('/', '_')
            .replace('\\', '_')
            .replace("\u0000", "")
            .trim('.')
            .ifEmpty { "opl-download" }
        val bounded = if (cleaned.toByteArray(Charsets.UTF_8).size > 180) {
            val ext = cleaned.substringAfterLast('.', "").take(16)
            val stem = cleaned.take(150)
            if (ext.isNotEmpty() && '.' in cleaned) "$stem.$ext" else stem
        } else {
            cleaned
        }
        return if (bounded in setOf("", ".", "..")) "opl-download" else bounded
    }

    fun defaultFileName(mimeType: String?): String {
        val normalized = normalizeMimeType(mimeType)
        val ext = SAFE_EXTENSION_MAP[normalized]
            ?: runCatching { MimeTypeMap.getSingleton().getExtensionFromMimeType(normalized) }.getOrNull()
        return if (ext.isNullOrBlank()) "opl-download.bin" else "opl-download.$ext"
    }

    fun resolveFileName(rawUrl: String, contentDisposition: String?, mimeType: String?): String {
        val fromDisposition = parseContentDispositionFileName(contentDisposition)
        if (!fromDisposition.isNullOrBlank()) return sanitizeFileName(fromDisposition)
        if (!rawUrl.startsWith("data:", ignoreCase = true) && !rawUrl.startsWith("blob:", ignoreCase = true)) {
            val fromPath = runCatching {
                val path = URI(rawUrl).path.orEmpty().substringAfterLast('/')
                URLDecoder.decode(path, "UTF-8").trim().takeIf { it.isNotEmpty() }
            }.getOrNull()
            if (!fromPath.isNullOrBlank()) return sanitizeFileName(fromPath)
            val guessed = runCatching { URLUtil.guessFileName(rawUrl, contentDisposition, mimeType) }.getOrNull()
            if (!guessed.isNullOrBlank()) return sanitizeFileName(guessed)
        }
        return sanitizeFileName(defaultFileName(mimeType))
    }

    fun parseDataUri(rawUrl: String, maxBytes: Int = 32 * 1024 * 1024): ParsedDataUri? {
        if (!rawUrl.startsWith("data:", ignoreCase = true)) return null
        val commaIndex = rawUrl.indexOf(',')
        if (commaIndex < 5) return null
        val header = rawUrl.substring(5, commaIndex)
        val payload = rawUrl.substring(commaIndex + 1)
        val parts = header.split(';').map { it.trim() }.filter { it.isNotEmpty() }
        val isBase64 = parts.lastOrNull()?.equals("base64", ignoreCase = true) == true
        val mimeCandidate = parts.firstOrNull()?.takeIf { !it.equals("base64", ignoreCase = true) && '/' in it }
        val mimeType = mimeCandidate?.let(::normalizeMimeType)
        val bytes = runCatching {
            if (isBase64) {
                if (payload.length.toLong() * 3L / 4L > maxBytes.toLong() + 1024L) return null
                Base64.getDecoder().decode(payload)
            } else {
                val decoded = URLDecoder.decode(payload, "UTF-8").toByteArray(Charsets.UTF_8)
                decoded
            }
        }.getOrNull() ?: return null
        if (bytes.size > maxBytes) return null
        return ParsedDataUri(mimeType = mimeType, bytes = bytes)
    }

    private fun parseContentDispositionFileName(header: String?): String? {
        if (header.isNullOrBlank()) return null
        val extMatch = Regex("filename\\*\\s*=\\s*(?:UTF-8''|utf-8'')([^;\\r\\n]+)").find(header)
        if (extMatch != null) {
            val decoded = runCatching {
                URLDecoder.decode(extMatch.groupValues[1].trim().trim('"'), "UTF-8")
            }.getOrNull()
            if (!decoded.isNullOrBlank()) return decoded
        }
        val plainMatch = Regex("filename\\s*=\\s*\"?([^\";\\r\\n]+)\"?", RegexOption.IGNORE_CASE).find(header)
        return plainMatch?.groupValues?.getOrNull(1)?.trim()?.takeIf { it.isNotEmpty() }
    }
}
