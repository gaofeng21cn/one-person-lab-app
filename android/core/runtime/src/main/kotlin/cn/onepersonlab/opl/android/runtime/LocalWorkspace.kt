package cn.onepersonlab.opl.android.runtime

import android.content.Context
import java.io.File
import java.nio.file.Files
import java.nio.file.LinkOption
import java.nio.file.Path
import java.util.stream.Collectors

/** Private POSIX workspace storage shared by Studio (/projects) and SAF. */
object LocalWorkspace {
    const val DIRECTORY = "workspaces"

    fun root(context: Context): File {
        val root = File(context.filesDir, DIRECTORY)
        if (!root.exists() && !root.mkdirs()) error("Cannot create private workspace directory")
        return root.canonicalFile
    }

    fun resolve(context: Context, relativePath: String): File {
        val root = root(context).toPath()
        require(relativePath.isNotEmpty() && !relativePath.startsWith('/') && '\\' !in relativePath && '\u0000' !in relativePath)
        val relative = Path.of(relativePath)
        require(!relative.isAbsolute && relative.none { it.toString() in setOf("", ".", "..") })
        val path = root.resolve(relative).normalize()
        require(path.startsWith(root) && path != root)
        var current = root
        for (part in relative) {
            current = current.resolve(part)
            require(!Files.isSymbolicLink(current))
            if (Files.exists(current, LinkOption.NOFOLLOW_LINKS)) {
                require(current.toRealPath().startsWith(root))
            }
        }
        return path.toFile()
    }

    fun relative(context: Context, file: File): String {
        val root = root(context).toPath()
        val path = file.canonicalFile.toPath()
        require(path.startsWith(root) && path != root)
        val relative = root.relativize(path).toString().replace(File.separatorChar, '/')
        resolve(context, relative)
        return relative
    }

    fun regularFiles(context: Context): List<File> {
        val rootPath = root(context).toPath()
        return Files.walk(rootPath).use { paths ->
            paths.filter { path ->
                path != rootPath && Files.isRegularFile(path, LinkOption.NOFOLLOW_LINKS)
            }.map { it.toFile() }.collect(Collectors.toList())
        }
    }

    fun safeName(value: String): String {
        val name = value.trim()
        require(name.isNotEmpty() && name !in setOf(".", "..") && '/' !in name && '\\' !in name && '\u0000' !in name)
        require(name.toByteArray(Charsets.UTF_8).size <= 255)
        return name
    }
}
