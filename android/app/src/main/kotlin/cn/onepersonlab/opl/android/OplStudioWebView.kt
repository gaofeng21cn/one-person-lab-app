package cn.onepersonlab.opl.android

import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.DocumentsContract
import android.view.KeyEvent
import android.view.View
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.GeolocationPermissions
import android.webkit.PermissionRequest
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebStorage
import android.webkit.WebView
import android.webkit.WebViewClient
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
import java.io.ByteArrayInputStream
import java.net.HttpURLConnection
import java.net.Proxy
import java.net.URI
import java.net.URL
import java.security.MessageDigest
import java.util.Base64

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

    init {
        layoutParams = ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
        setLayerType(View.LAYER_TYPE_HARDWARE, null)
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

        webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean =
                !StudioWebNavigationPolicy.allowsMainFrame(
                    request.url, origin, request.method, request.isForMainFrame, active(),
                )

            override fun onPageFinished(view: WebView?, url: String?) {
                super.onPageFinished(view, url)
                if (active()) {
                    view?.evaluateJavascript("window.__OPL_ANDROID_HOST__ = true;", null)
                }
            }

            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
                if (!active() || !StudioWebNavigationPolicy.isLocal(request.url, origin)) return denied()
                if (!request.isForMainFrame) return null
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
        stopLoading()
        cookies.setCookie(session.origin, "opl-studio-session=; Path=/; Max-Age=0; HttpOnly; SameSite=Strict")
        WebStorage.getInstance().deleteOrigin(session.origin)
        clearHistory()
        destroy()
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
        "media-src 'self' blob:; object-src 'none'; frame-src 'none'; worker-src 'none'; " +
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
}
