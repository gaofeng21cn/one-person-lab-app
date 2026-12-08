package cn.onepersonlab.opl.android.runtime

import android.database.Cursor
import android.database.MatrixCursor
import android.os.CancellationSignal
import android.os.ParcelFileDescriptor
import android.provider.DocumentsContract
import android.provider.DocumentsProvider
import android.webkit.MimeTypeMap
import java.io.File
import java.io.FileNotFoundException
import java.nio.ByteBuffer
import java.nio.charset.CodingErrorAction
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.util.Base64

/** Exposes only workspace documents under filesDir/workspaces, never runtime files or credentials. */
class WorkspaceDocumentsProvider : DocumentsProvider() {
    override fun attachInfo(context: android.content.Context, info: android.content.pm.ProviderInfo) {
        super.attachInfo(context, info)
        require(info.exported && info.grantUriPermissions)
        require(info.readPermission == "android.permission.MANAGE_DOCUMENTS")
    }

    override fun onCreate(): Boolean = true

    override fun queryRoots(projection: Array<out String>?): Cursor {
        val columns = projection ?: DEFAULT_ROOT_COLUMNS
        return MatrixCursor(columns).apply {
            newRow().apply {
                add(DocumentsContract.Root.COLUMN_ROOT_ID, ROOT_ID)
                add(DocumentsContract.Root.COLUMN_DOCUMENT_ID, ROOT_DOCUMENT_ID)
                add(DocumentsContract.Root.COLUMN_TITLE, "One Person Lab 工作区")
                add(DocumentsContract.Root.COLUMN_SUMMARY, "本机 /projects 私有工作区")
                add(DocumentsContract.Root.COLUMN_FLAGS,
                    DocumentsContract.Root.FLAG_SUPPORTS_CREATE or DocumentsContract.Root.FLAG_SUPPORTS_IS_CHILD)
                add(DocumentsContract.Root.COLUMN_MIME_TYPES, "*/*")
                add(DocumentsContract.Root.COLUMN_AVAILABLE_BYTES, LocalWorkspace.root(providerContext()).usableSpace)
                add(DocumentsContract.Root.COLUMN_ICON, android.R.drawable.ic_menu_save)
            }
        }
    }

    override fun queryDocument(documentId: String, projection: Array<out String>?): Cursor {
        val columns = projection ?: DEFAULT_DOCUMENT_COLUMNS
        return MatrixCursor(columns).apply { addRow(documentRow(fileFor(documentId), columns)) }
    }

    override fun queryChildDocuments(parentDocumentId: String, projection: Array<out String>?, sortOrder: String?): Cursor {
        val parent = fileFor(parentDocumentId)
        if (!parent.isDirectory) throw FileNotFoundException("Workspace directory not found")
        val columns = projection ?: DEFAULT_DOCUMENT_COLUMNS
        val cursor = MatrixCursor(columns)
        parent.listFiles()?.filterNot { Files.isSymbolicLink(it.toPath()) }
            ?.sortedWith(compareBy<File> { !it.isDirectory }.thenBy { it.name.lowercase() })
            ?.forEach { child ->
                val canonical = child.canonicalFile
                if (canonical.toPath().startsWith(LocalWorkspace.root(providerContext()).toPath())) {
                    cursor.addRow(documentRow(canonical, columns))
                }
            }
        return cursor
    }

    override fun openDocument(documentId: String, mode: String, signal: CancellationSignal?): ParcelFileDescriptor {
        val file = fileFor(documentId)
        if (file.isDirectory) throw FileNotFoundException("Cannot open a directory")
        val flags = when (mode) {
            "r" -> ParcelFileDescriptor.MODE_READ_ONLY
            "w", "wt" -> ParcelFileDescriptor.MODE_WRITE_ONLY or ParcelFileDescriptor.MODE_CREATE or ParcelFileDescriptor.MODE_TRUNCATE
            "wa" -> ParcelFileDescriptor.MODE_WRITE_ONLY or ParcelFileDescriptor.MODE_CREATE or ParcelFileDescriptor.MODE_APPEND
            "rw" -> ParcelFileDescriptor.MODE_READ_WRITE or ParcelFileDescriptor.MODE_CREATE
            "rwt" -> ParcelFileDescriptor.MODE_READ_WRITE or ParcelFileDescriptor.MODE_CREATE or ParcelFileDescriptor.MODE_TRUNCATE
            else -> throw FileNotFoundException("Unsupported workspace access mode")
        }
        if (!file.exists() && flags and ParcelFileDescriptor.MODE_CREATE != 0 && !file.createNewFile()) {
            throw FileNotFoundException("Cannot create workspace file")
        }
        return ParcelFileDescriptor.open(file, flags)
    }

    override fun createDocument(parentDocumentId: String, mimeType: String, displayName: String): String {
        val parent = fileFor(parentDocumentId)
        if (!parent.isDirectory) throw FileNotFoundException("Workspace directory not found")
        val name = LocalWorkspace.safeName(displayName)
        val target = LocalWorkspace.resolve(providerContext(), join(parent, name))
        if (target.exists()) throw FileNotFoundException("An item with this name already exists")
        val created = if (mimeType == DocumentsContract.Document.MIME_TYPE_DIR) target.mkdir() else target.createNewFile()
        if (!created) throw FileNotFoundException("Cannot create workspace item")
        return documentId(target)
    }

    override fun deleteDocument(documentId: String) {
        val target = fileFor(documentId)
        if (target == LocalWorkspace.root(providerContext())) throw FileNotFoundException("Cannot delete the workspace root")
        try {
            Files.walk(target.toPath()).use { paths ->
                paths.sorted(Comparator.reverseOrder()).forEach { Files.delete(it) }
            }
        } catch (_: java.io.IOException) {
            throw FileNotFoundException("Cannot delete workspace item")
        }
    }

    override fun renameDocument(documentId: String, displayName: String): String {
        val source = fileFor(documentId)
        if (source == LocalWorkspace.root(providerContext())) throw FileNotFoundException("Cannot rename the workspace root")
        val parent = source.parentFile ?: throw FileNotFoundException("Workspace item has no parent")
        val target = LocalWorkspace.resolve(providerContext(), join(parent, LocalWorkspace.safeName(displayName)))
        if (target.exists()) throw FileNotFoundException("An item with this name already exists")
        Files.move(source.toPath(), target.toPath(), StandardCopyOption.ATOMIC_MOVE)
        return documentId(target)
    }

    override fun isChildDocument(parentDocumentId: String, documentId: String): Boolean {
        val parent = fileFor(parentDocumentId).toPath()
        val child = fileFor(documentId).toPath()
        return child != parent && child.startsWith(parent)
    }

    private fun documentRow(file: File, columns: Array<out String>): Array<Any?> {
        val flags = if (file.isDirectory) {
            DocumentsContract.Document.FLAG_DIR_SUPPORTS_CREATE or
                DocumentsContract.Document.FLAG_SUPPORTS_DELETE or DocumentsContract.Document.FLAG_SUPPORTS_RENAME
        } else {
            DocumentsContract.Document.FLAG_SUPPORTS_DELETE or DocumentsContract.Document.FLAG_SUPPORTS_RENAME or
                DocumentsContract.Document.FLAG_SUPPORTS_WRITE
        }
        val values = mapOf(
            DocumentsContract.Document.COLUMN_DOCUMENT_ID to documentId(file),
            DocumentsContract.Document.COLUMN_DISPLAY_NAME to file.name.ifEmpty { "工作区" },
            DocumentsContract.Document.COLUMN_MIME_TYPE to if (file.isDirectory) DocumentsContract.Document.MIME_TYPE_DIR else mimeType(file),
            DocumentsContract.Document.COLUMN_FLAGS to flags,
            DocumentsContract.Document.COLUMN_SIZE to if (file.isDirectory) null else file.length(),
            DocumentsContract.Document.COLUMN_LAST_MODIFIED to file.lastModified(),
        )
        return columns.map { values[it] }.toTypedArray()
    }

    private fun fileFor(id: String): File {
        if (id == ROOT_DOCUMENT_ID) return LocalWorkspace.root(providerContext())
        try {
            if (id.isEmpty() || id.any { it !in DOCUMENT_ID_CHARACTERS }) {
                throw IllegalArgumentException("Invalid workspace document ID")
            }
            val encoded = Base64.getUrlDecoder().decode(id)
            if (Base64.getUrlEncoder().withoutPadding().encodeToString(encoded) != id) {
                throw IllegalArgumentException("Non-canonical workspace document ID")
            }
            val relativePath = Charsets.UTF_8.newDecoder()
                .onMalformedInput(CodingErrorAction.REPORT)
                .onUnmappableCharacter(CodingErrorAction.REPORT)
                .decode(ByteBuffer.wrap(encoded))
                .toString()
            val file = LocalWorkspace.resolve(providerContext(), relativePath)
            if (!file.exists() || Files.isSymbolicLink(file.toPath())) {
                throw FileNotFoundException("Workspace item not found")
            }
            return file
        } catch (exception: IllegalArgumentException) {
            throw FileNotFoundException("Invalid workspace document ID").apply { initCause(exception) }
        } catch (exception: java.nio.charset.CharacterCodingException) {
            throw FileNotFoundException("Invalid workspace document ID").apply { initCause(exception) }
        }
    }

    private fun documentId(file: File): String =
        if (file == LocalWorkspace.root(providerContext())) ROOT_DOCUMENT_ID else
            Base64.getUrlEncoder().withoutPadding().encodeToString(
                LocalWorkspace.relative(providerContext(), file).toByteArray(Charsets.UTF_8))

    private fun join(parent: File, name: String) =
        if (parent == LocalWorkspace.root(providerContext())) name else LocalWorkspace.relative(providerContext(), parent) + "/" + name

    private fun mimeType(file: File): String =
        MimeTypeMap.getSingleton().getMimeTypeFromExtension(file.extension.lowercase()) ?: "application/octet-stream"

    private fun providerContext() = context ?: error("Provider is not attached")

    override fun queryRecentDocuments(rootId: String, projection: Array<out String>?): Cursor {
        require(rootId == ROOT_ID)
        val columns = projection ?: DEFAULT_DOCUMENT_COLUMNS
        return MatrixCursor(columns).also { cursor ->
            LocalWorkspace.regularFiles(providerContext())
                .sortedByDescending(File::lastModified)
                .take(MAX_SEARCH_RESULTS)
                .forEach { cursor.addRow(documentRow(it, columns)) }
        }
    }

    override fun querySearchDocuments(rootId: String, query: String, projection: Array<out String>?): Cursor {
        require(rootId == ROOT_ID)
        val columns = projection ?: DEFAULT_DOCUMENT_COLUMNS
        return MatrixCursor(columns).also { cursor ->
            val safeQuery = query.take(MAX_QUERY_LENGTH)
            LocalWorkspace.regularFiles(providerContext())
                .filter { it.name.contains(safeQuery, ignoreCase = true) }
                .take(MAX_SEARCH_RESULTS)
                .forEach { cursor.addRow(documentRow(it, columns)) }
        }
    }

    companion object {
        const val ROOT_ID = "opl-app-workspaces"
        private const val ROOT_DOCUMENT_ID = "root"
        private const val DOCUMENT_ID_CHARACTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-"
        private const val MAX_QUERY_LENGTH = 256
        private const val MAX_SEARCH_RESULTS = 40
        private val DEFAULT_ROOT_COLUMNS = arrayOf(
            DocumentsContract.Root.COLUMN_ROOT_ID, DocumentsContract.Root.COLUMN_DOCUMENT_ID,
            DocumentsContract.Root.COLUMN_TITLE, DocumentsContract.Root.COLUMN_SUMMARY,
            DocumentsContract.Root.COLUMN_FLAGS, DocumentsContract.Root.COLUMN_MIME_TYPES,
            DocumentsContract.Root.COLUMN_AVAILABLE_BYTES, DocumentsContract.Root.COLUMN_ICON,
        )
        private val DEFAULT_DOCUMENT_COLUMNS = arrayOf(
            DocumentsContract.Document.COLUMN_DOCUMENT_ID, DocumentsContract.Document.COLUMN_DISPLAY_NAME,
            DocumentsContract.Document.COLUMN_MIME_TYPE, DocumentsContract.Document.COLUMN_FLAGS,
            DocumentsContract.Document.COLUMN_SIZE, DocumentsContract.Document.COLUMN_LAST_MODIFIED,
        )
    }
}
