package cn.onepersonlab.opl.android.runtime

import android.app.Activity
import android.content.Intent
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Bundle
import android.view.Gravity
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import java.io.File
import java.io.FileOutputStream
import java.util.concurrent.Executors

/** Imports the owner-signed manifest, signature and ARM64 runtime archive through SAF. */
class RuntimeImportActivity : Activity() {
    private lateinit var status: TextView
    private var archiveUri: Uri? = null
    private var manifestUri: Uri? = null
    private var signatureUri: Uri? = null
    private val executor = Executors.newSingleThreadExecutor()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.decorView.systemUiVisibility = android.view.View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR
        val density = resources.displayMetrics.density
        fun dp(value: Int): Int = (value * density).toInt()

        val root = ScrollView(this).apply {
            setBackgroundColor(Color.parseColor("#F3F5FA"))
            isFillViewport = true
        }
        val container = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setPadding(dp(24), dp(48), dp(24), dp(32))
        }
        val card = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            background = GradientDrawable().apply {
                setColor(Color.WHITE)
                cornerRadius = dp(20).toFloat()
                setStroke(dp(1), Color.parseColor("#DCE2EE"))
            }
            setPadding(dp(24), dp(24), dp(24), dp(24))
            layoutParams = LinearLayout.LayoutParams(dp(560).coerceAtMost(resources.displayMetrics.widthPixels - dp(32)), -2)
        }
        val header = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        header.addView(TextView(this).apply {
            text = "离线导入 Linux ARM64 运行时"
            textSize = 20f
            typeface = Typeface.DEFAULT_BOLD
            setTextColor(Color.parseColor("#181A20"))
            layoutParams = LinearLayout.LayoutParams(0, -2, 1f)
        })
        header.addView(Button(this).apply {
            text = "返回"
            textSize = 14f
            setTextColor(Color.parseColor("#4C65AD"))
            background = null
            setOnClickListener { finish() }
        })
        status = TextView(this).apply {
            textSize = 14f
            setTextColor(Color.parseColor("#5E6572"))
            text = "请依次选取维护者签名的 .tar.zst 或 .tar.gz 运行时、.json 清单与 .sig 签名文件。"
            setPadding(0, dp(8), 0, dp(16))
        }
        card.addView(header)
        card.addView(status)
        card.addView(actionButton("1. 选择 runtime (.tar.zst / .tar.gz)", primary = false, dp = ::dp) { choose(REQUEST_ARCHIVE, "*/*") })
        card.addView(actionButton("2. 选择 manifest.json", primary = false, dp = ::dp) { choose(REQUEST_MANIFEST, "application/json") })
        card.addView(actionButton("3. 选择 manifest.json.sig", primary = false, dp = ::dp) { choose(REQUEST_SIGNATURE, "*/*") })
        card.addView(actionButton("校验 SSHSIG 并安装", primary = true, dp = ::dp) { install() })
        container.addView(card)
        root.addView(container)
        setContentView(root)
    }

    private fun actionButton(label: String, primary: Boolean, dp: (Int) -> Int, action: () -> Unit) = Button(this).apply {
        text = label
        isAllCaps = false
        textSize = 15f
        setTextColor(if (primary) Color.WHITE else Color.parseColor("#1E2533"))
        background = GradientDrawable().apply {
            setColor(if (primary) Color.parseColor("#4C65AD") else Color.parseColor("#E9EDF4"))
            cornerRadius = dp(12).toFloat()
        }
        setPadding(dp(16), dp(12), dp(16), dp(12))
        setOnClickListener { action() }
        layoutParams = LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(10) }
    }

    private fun choose(request: Int, type: String) {
        startActivityForResult(Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            this.type = type
        }, request)
    }

    @Deprecated("Uses the system SAF selection result.")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (resultCode != RESULT_OK) return
        when (requestCode) {
            REQUEST_ARCHIVE -> archiveUri = data?.data
            REQUEST_MANIFEST -> manifestUri = data?.data
            REQUEST_SIGNATURE -> signatureUri = data?.data
        }
        status.text = "已选进度：归档 ${if (archiveUri != null) "✓" else "○"} · manifest ${if (manifestUri != null) "✓" else "○"} · 签名 ${if (signatureUri != null) "✓" else "○"}"
    }

    private fun install() {
        val archive = archiveUri
        val manifest = manifestUri
        val signature = signatureUri
        if (archive == null || manifest == null || signature == null) {
            status.text = "请先选齐归档、manifest 和签名文件。"
            return
        }
        status.text = "正在单遍流式校验 SHA-256 与 Ed25519 SSHSIG 并解包安装，请稍候…"
        executor.execute {
            try {
                val manifestBytes = contentResolver.openInputStream(manifest).use { requireNotNull(it).readBounded(MAX_MANIFEST_BYTES) }
                val signatureBytes = contentResolver.openInputStream(signature).use { requireNotNull(it).readBounded(MAX_SIGNATURE_BYTES) }
                val parsed = AndroidRuntimeArtifactVerifier.parseManifest(manifestBytes)
                val suffix = if (parsed.artifactName.endsWith(".tar.zst")) ".tar.zst" else ".tar.gz"
                val temporary = File.createTempFile("opl-runtime-", suffix, cacheDir)
                try {
                    contentResolver.openInputStream(archive).use { input ->
                        requireNotNull(input)
                        FileOutputStream(temporary).use { output ->
                            val buffer = ByteArray(128 * 1024)
                            var total = 0L
                            while (true) {
                                val count = input.read(buffer)
                                if (count < 0) break
                                total += count
                                require(total <= parsed.artifactBytes) { "运行时归档超过 manifest 声明长度" }
                                output.write(buffer, 0, count)
                            }
                            output.fd.sync()
                            require(total == parsed.artifactBytes) { "运行时归档长度不匹配" }
                        }
                    }
                    val result = LocalRuntimeOwner.manager(this).install(manifestBytes, signatureBytes, temporary)
                    runOnUiThread {
                        status.text = if (result.status == LocalRuntimeStatus.VERIFIED) {
                            "运行时 v${result.version.orEmpty()} 已安装并验签通过，可点击右上角「返回」启动。"
                        } else result.detail
                    }
                } finally {
                    temporary.delete()
                }
            } catch (error: Throwable) {
                runOnUiThread { status.text = "安装失败：${error.message ?: error::class.java.simpleName}" }
            }
        }
    }

    override fun onDestroy() {
        executor.shutdownNow()
        super.onDestroy()
    }

    private fun java.io.InputStream.readBounded(limit: Int): ByteArray {
        val output = java.io.ByteArrayOutputStream()
        val buffer = ByteArray(8 * 1024)
        var total = 0
        while (true) {
            val count = read(buffer)
            if (count < 0) break
            total += count
            require(total <= limit) { "文件超过大小限制" }
            output.write(buffer, 0, count)
        }
        return output.toByteArray()
    }

    companion object {
        private const val REQUEST_ARCHIVE = 1
        private const val REQUEST_MANIFEST = 2
        private const val REQUEST_SIGNATURE = 3
        private const val MAX_MANIFEST_BYTES = 64 * 1024
        private const val MAX_SIGNATURE_BYTES = 16 * 1024
    }
}
