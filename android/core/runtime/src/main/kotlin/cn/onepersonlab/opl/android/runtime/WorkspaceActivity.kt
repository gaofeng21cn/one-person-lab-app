package cn.onepersonlab.opl.android.runtime

import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Bundle
import android.provider.DocumentsContract
import android.provider.OpenableColumns
import android.view.Gravity
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import java.io.File
import java.io.FileOutputStream
import java.util.Base64

/** User-selected SAF imports, exports, and shares for private POSIX workspaces. */
class WorkspaceActivity : Activity() {
    private lateinit var status: TextView
    private var pendingFile: File? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.decorView.systemUiVisibility = android.view.View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR
        val rootWorkspace = LocalWorkspace.root(this)
        val fileCount = LocalWorkspace.regularFiles(this).size
        val density = resources.displayMetrics.density
        fun dp(value: Int): Int = (value * density).toInt()

        val scroll = ScrollView(this).apply {
            setBackgroundColor(Color.parseColor("#F3F5FA"))
            isFillViewport = true
        }
        val outer = LinearLayout(this).apply {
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
            text = "本机私有工作区"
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
            text = "隔离 POSIX 沙箱目录已就绪（当前共有 $fileCount 个文件，挂载为本机节点的 /projects）。"
            textSize = 14f
            setTextColor(Color.parseColor("#5E6572"))
            setPadding(0, dp(8), 0, dp(8))
        }
        val pathHint = TextView(this).apply {
            text = "路径：${rootWorkspace.name}/（可通过系统「文件」SAF 安全互通）"
            textSize = 12f
            setTextColor(Color.parseColor("#7D8596"))
            setPadding(0, 0, 0, dp(12))
        }
        card.addView(header)
        card.addView(status)
        card.addView(pathHint)
        card.addView(actionButton("导入文件到工作区", primary = true, dp = ::dp) { chooseImports() })
        card.addView(actionButton("导出工作区文件", primary = false, dp = ::dp) { chooseExport() })
        card.addView(actionButton("系统分享工作区文件", primary = false, dp = ::dp) { chooseShare() })
        card.addView(actionButton("在系统「文件」中浏览", primary = false, dp = ::dp) { browseProvider() })
        outer.addView(card)
        scroll.addView(outer)
        setContentView(scroll)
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

    private fun chooseImports() {
        startActivityForResult(Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = "*/*"
            putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
        }, REQUEST_IMPORT)
    }

    private fun chooseExport() {
        val files = workspaceFiles()
        if (files.isEmpty()) {
            status.text = "工作区还没有文件。"
            return
        }
        AlertDialog.Builder(this).setTitle("选择要导出的文件")
            .setItems(files.map { LocalWorkspace.relative(this, it) }.toTypedArray()) { _, index ->
                pendingFile = files[index]
                startActivityForResult(Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = contentResolver.getType(providerUri(files[index])) ?: "application/octet-stream"
                    putExtra(Intent.EXTRA_TITLE, files[index].name)
                }, REQUEST_EXPORT)
            }.setNegativeButton("取消", null).show()
    }

    private fun chooseShare() {
        val files = workspaceFiles()
        if (files.isEmpty()) {
            status.text = "工作区还没有文件。"
            return
        }
        AlertDialog.Builder(this).setTitle("选择要分享的文件")
            .setItems(files.map { LocalWorkspace.relative(this, it) }.toTypedArray()) { _, index ->
                shareFile(files[index])
            }.setNegativeButton("取消", null).show()
    }

    private fun workspaceFiles(): List<File> = LocalWorkspace.regularFiles(this)

    private fun browseProvider() {
        startActivity(Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).apply {
            putExtra(DocumentsContract.EXTRA_INITIAL_URI,
                DocumentsContract.buildRootUri(packageName + ".workspaces", WorkspaceDocumentsProvider.ROOT_ID))
        })
    }

    @Deprecated("Uses the system SAF selection result.")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (resultCode != RESULT_OK || data == null) return
        try {
            when (requestCode) {
                REQUEST_IMPORT -> status.text = "已导入 " + importUris(data) + " 个文件到本机私有工作区"
                REQUEST_EXPORT -> {
                    export(requireNotNull(pendingFile), requireNotNull(data.data))
                    status.text = "文件已导出"
                }
            }
        } catch (_: Exception) {
            status.text = "文件操作失败，请检查工作区权限和可用空间"
        }
    }

    private fun importUris(result: Intent): Int {
        val imported = buildDir(LocalWorkspace.DIRECTORY, "imported")
        val uris = buildList {
            result.data?.let(::add)
            result.clipData?.let { clip -> for (index in 0 until clip.itemCount) add(clip.getItemAt(index).uri) }
        }.distinct()
        require(uris.isNotEmpty())
        for (uri in uris) {
            val name = LocalWorkspace.safeName(displayName(uri))
            val target = uniqueFile(imported, name)
            val temporary = File.createTempFile("import-", ".tmp", imported)
            try {
                contentResolver.openInputStream(uri).use { input ->
                    requireNotNull(input)
                    FileOutputStream(temporary).use { output ->
                        val buffer = ByteArray(16 * 1024)
                        var copied = 0L
                        while (true) {
                            val count = input.read(buffer)
                            if (count < 0) break
                            copied += count
                            require(copied <= MAX_IMPORT_BYTES)
                            output.write(buffer, 0, count)
                        }
                    }
                }
                require(temporary.renameTo(target))
            } finally {
                temporary.delete()
            }
        }
        return uris.size
    }

    private fun export(source: File, destination: Uri) {
        val root = LocalWorkspace.root(this)
        val canonical = source.canonicalFile
        require(canonical.isFile && canonical.path.startsWith(root.path + File.separator))
        canonical.inputStream().use { input ->
            contentResolver.openOutputStream(destination, "wt").use { output ->
                requireNotNull(output)
                input.copyTo(output)
            }
        }
    }

    private fun shareFile(source: File) {
        val root = LocalWorkspace.root(this)
        val canonical = source.canonicalFile
        require(canonical.isFile && canonical.path.startsWith(root.path + File.separator))
        val uri = providerUri(canonical)
        val type = contentResolver.getType(uri) ?: "application/octet-stream"
        startActivity(Intent.createChooser(Intent(Intent.ACTION_SEND).apply {
            this.type = type
            putExtra(Intent.EXTRA_STREAM, uri)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }, canonical.name))
    }

    private fun providerUri(source: File): Uri {
        val root = LocalWorkspace.root(this)
        val relative = LocalWorkspace.relative(this, source.canonicalFile)
        val docId = Base64.getUrlEncoder().withoutPadding().encodeToString(relative.toByteArray(Charsets.UTF_8))
        return DocumentsContract.buildDocumentUri(packageName + ".workspaces", docId)
    }

    private fun buildDir(parent: String, child: String): File {
        val root = LocalWorkspace.root(this)
        require(parent == LocalWorkspace.DIRECTORY)
        val directory = File(root, child)
        require(directory.mkdirs() || directory.isDirectory)
        return directory
    }

    private fun uniqueFile(directory: File, rawName: String): File {
        val clean = LocalWorkspace.safeName(rawName)
        var candidate = File(directory, clean)
        if (!candidate.exists()) return candidate
        val stem = clean.substringBeforeLast('.', clean)
        val suffix = clean.substringAfterLast('.', "").let { if (it.isEmpty()) "" else ".$it" }
        var index = 1
        while (candidate.exists()) {
            candidate = File(directory, "$stem-$index$suffix")
            index++
        }
        return candidate
    }

    private fun displayName(uri: Uri): String {
        contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
            if (cursor.moveToFirst()) return cursor.getString(0).orEmpty()
        }
        return uri.lastPathSegment?.substringAfterLast('/').orEmpty().ifEmpty { "imported-file" }
    }

    companion object {
        private const val REQUEST_IMPORT = 11
        private const val REQUEST_EXPORT = 12
        private const val MAX_IMPORT_BYTES = 100L * 1024 * 1024
    }
}
