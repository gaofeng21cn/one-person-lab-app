package cn.onepersonlab.opl.android.runtime

import java.io.DataInputStream
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.IOException
import java.nio.file.FileVisitResult
import java.nio.file.Files
import java.nio.file.LinkOption.NOFOLLOW_LINKS
import java.nio.file.Path
import java.nio.file.SimpleFileVisitor
import java.nio.file.StandardCopyOption
import java.nio.file.attribute.BasicFileAttributes
import java.util.UUID

/** Owns the verified runtime installation and its atomic active-version pointer. */
class RuntimeInstallStore(private val directory: File) {
    data class InstalledRuntime(
        val manifest: AndroidRuntimeArtifactVerifier.Manifest,
        val rootfs: File,
    )

    fun install(
        manifest: ByteArray,
        signature: ByteArray,
        sourceArchive: File,
        moveSource: Boolean = false,
    ): InstalledRuntime = synchronized(lock) {
        val parsed = AndroidRuntimeArtifactVerifier.verifySignedManifest(manifest, signature)
        require(sourceArchive.isFile) { "Runtime artifact is not a file" }
        Files.createDirectories(directory.toPath())
        requireStoreDirectory()
        clearFailedStaging()
        val id = UUID.randomUUID()
        val staging = Files.createDirectory(File(directory, ".staging-$id").toPath()).toFile()
        val version = "runtime-${parsed.studioVersion}-${parsed.artifactSha256}"
        val target = File(directory, "$version@$id")
        val previousActiveName = readValidActiveName()
        try {
            val archive = File(staging, parsed.artifactName)
            if (moveSource) {
                moveOrCopyBounded(sourceArchive, archive, parsed.artifactBytes)
            } else {
                copyBounded(sourceArchive, archive, parsed.artifactBytes)
            }
            AndroidRuntimeArtifactVerifier.verifyAndExtract(manifest, signature, archive, File(staging, "rootfs"))
            Files.deleteIfExists(archive.toPath())
            writeDurableBytes(File(staging, "manifest.json"), manifest)
            writeDurableBytes(File(staging, "manifest.json.sig"), signature)

            // Keep the serving directory intact until the complete new copy has its own pointer.
            Files.move(staging.toPath(), target.toPath(), StandardCopyOption.ATOMIC_MOVE)
            val priorPointers = readPointers()
            val priorPreviousName = priorPointers.previous
            val shouldRecordPrevious = previousActiveName != null &&
                previousActiveName != target.name &&
                !previousActiveName.startsWith("$version@")
            val nextPreviousName = if (shouldRecordPrevious) previousActiveName else priorPreviousName?.takeIf { it != target.name }
            try {
                beforeActivePointerSwitchHook?.invoke(target.name)
                writePointers(active = target.name, previous = nextPreviousName)
            } catch (error: Throwable) {
                val afterError = runCatching { readPointers() }.getOrNull()
                if (afterError == null || afterError.active != target.name) {
                    if (afterError == null || afterError.active != previousActiveName || afterError.previous != priorPreviousName) {
                        runCatching {
                            if (previousActiveName != null || priorPreviousName != null) {
                                writePointers(active = previousActiveName, previous = priorPreviousName)
                            } else {
                                deletePointerFiles()
                            }
                        }
                    }
                    // Only delete target when we have positively verified neither pointer references it.
                    val verified = runCatching { readPointers() }.getOrNull()
                    if (verified != null && verified.active != target.name && verified.previous != target.name) {
                        deleteRuntimeTree(target.toPath())
                    }
                }
                throw error
            }
        } finally {
            deleteRuntimeTree(staging.toPath())
        }

        // Reap duplicate copies of this release and any older versions beyond active + previous.
        try {
            val committedPointers = readPointers()
            val activeName = committedPointers.active ?: target.name
            val previousName = committedPointers.previous
            val legacyName = "runtime-${parsed.studioVersion}-${parsed.artifactSha256.take(16)}"
            for (file in entries()) {
                if (file == target) continue
                val sameRelease = file.name.startsWith("$version@") && VERSION.matches(file.name)
                val sameLegacyRelease = file.name == legacyName && Files.isDirectory(file.toPath(), NOFOLLOW_LINKS) &&
                    runCatching { readMetadata(File(file, "manifest.json"), MANIFEST_LIMIT).contentEquals(manifest) }
                        .getOrDefault(false)
                val staleSuperseded = VERSION.matches(file.name) && file.name != activeName && file.name != previousName &&
                    previousName != null
                if (sameRelease || sameLegacyRelease || staleSuperseded) deleteRuntimeTree(file.toPath())
            }
        } catch (_: IOException) {
            // A subsequent import or uninstall also removes these retired copies.
        }
        InstalledRuntime(
            parsed,
            File(target, "rootfs"),
        )
    }

    fun active(): InstalledRuntime? = synchronized(lock) {
        if (!requireStoreDirectory()) return null
        val version = readPointers().active ?: return null
        return loadRuntime(version, "Runtime active pointer is invalid")
    }

    fun previousVersion(): String? = synchronized(lock) {
        if (!requireStoreDirectory()) return null
        val version = readPointers().previous ?: return null
        return runCatching { loadRuntime(version, "Runtime previous pointer is invalid").manifest.studioVersion }.getOrNull()
    }

    fun rollback(): InstalledRuntime? = synchronized(lock) {
        if (!requireStoreDirectory()) return null
        val currentPointers = readPointers()
        val currentName = currentPointers.active
        val prevName = currentPointers.previous ?: return null
        val previousRuntime = loadRuntime(prevName, "Runtime previous pointer is invalid")
        val nextPrevious = currentName?.takeIf { it != prevName && VERSION.matches(it) }
        writePointers(active = prevName, previous = nextPrevious)
        return previousRuntime
    }

    fun uninstall() = synchronized(lock) {
        if (!requireStoreDirectory()) return
        val owned = entries().filter { VERSION.matches(it.name) || TEMPORARY.matches(it.name) }
        deletePointerFiles()
        for (file in owned) deleteRuntimeTree(file.toPath())
    }

    fun clearFailedStaging() = synchronized(lock) {
        if (!requireStoreDirectory()) return
        for (file in entries()) {
            if (TEMPORARY.matches(file.name)) deleteRuntimeTree(file.toPath())
        }
    }

    private fun requireStoreDirectory(): Boolean {
        if (!Files.exists(directory.toPath(), NOFOLLOW_LINKS)) return false
        require(Files.isDirectory(directory.toPath(), NOFOLLOW_LINKS)) { "Runtime install directory is unavailable" }
        return true
    }

    private fun entries(): List<File> =
        Files.newDirectoryStream(directory.toPath()).use { paths -> paths.map { it.toFile() } }

    private fun readMetadata(file: File, limit: Int): ByteArray {
        require(Files.isRegularFile(file.toPath(), NOFOLLOW_LINKS)) { "Missing runtime metadata: ${file.name}" }
        val length = Files.size(file.toPath())
        require(length in 1..limit.toLong()) { "Runtime metadata size is invalid: ${file.name}" }
        return DataInputStream(Files.newInputStream(file.toPath(), NOFOLLOW_LINKS)).use { input ->
            ByteArray(length.toInt()).also {
                input.readFully(it)
                require(input.read() == -1) { "Runtime metadata changed while reading" }
            }
        }
    }

    private fun readPointer(pointerName: String): String? {
        val pointer = File(directory, pointerName)
        if (!Files.exists(pointer.toPath(), NOFOLLOW_LINKS)) return null
        return readMetadata(pointer, POINTER_LIMIT).toString(Charsets.US_ASCII).removeSuffix("\n")
    }

    private data class RuntimePointers(
        val active: String?,
        val previous: String?,
    )

    private fun readPointers(): RuntimePointers {
        val jsonPointer = File(directory, POINTERS_FILE)
        if (Files.exists(jsonPointer.toPath(), NOFOLLOW_LINKS)) {
            val raw = readMetadata(jsonPointer, POINTERS_JSON_LIMIT)
            val obj = JsonCodec.decode(raw, POINTERS_JSON_LIMIT)
            val active = obj["active"]?.string?.takeIf { it.isNotBlank() }
            val previous = obj["previous"]?.string?.takeIf { it.isNotBlank() && it != active }
            return RuntimePointers(active = active, previous = previous)
        }
        val active = readPointer(ACTIVE_POINTER)
        val previous = readPointer(PREVIOUS_POINTER)?.takeIf { it != active }
        return RuntimePointers(active = active, previous = previous)
    }

    private fun readValidActiveName(): String? {
        val name = readPointers().active ?: return null
        if (!VERSION.matches(name)) return null
        val target = File(directory, name)
        return name.takeIf { Files.isDirectory(target.toPath(), NOFOLLOW_LINKS) }
    }

    private fun loadRuntime(version: String, errorLabel: String): InstalledRuntime {
        val match = requireNotNull(VERSION.matchEntire(version)) { errorLabel }
        val target = File(directory, version)
        require(Files.isDirectory(target.toPath(), NOFOLLOW_LINKS)) { "Active runtime directory is missing" }
        val manifest = readMetadata(File(target, "manifest.json"), MANIFEST_LIMIT)
        val signature = readMetadata(File(target, "manifest.json.sig"), SIGNATURE_LIMIT)
        val parsed = AndroidRuntimeArtifactVerifier.verifySignedManifest(manifest, signature)
        val storedDigest = match.groupValues[2].ifEmpty { match.groupValues[3] }
        require(match.groupValues[1] == parsed.studioVersion && parsed.artifactSha256.startsWith(storedDigest)) {
            "Runtime directory does not match its signed identity"
        }
        val rootfs = File(target, "rootfs")
        require(Files.isDirectory(rootfs.toPath(), NOFOLLOW_LINKS)) { "Active runtime rootfs is missing" }
        val entrypoint = File(rootfs, parsed.entrypoint.removePrefix("/"))
        require(Files.isRegularFile(entrypoint.toPath(), NOFOLLOW_LINKS)) { "Active runtime entrypoint is missing" }
        return InstalledRuntime(parsed, rootfs)
    }

    private fun writeDurableBytes(file: File, bytes: ByteArray) {
        FileOutputStream(file).use { output ->
            output.write(bytes)
            output.fd.sync()
        }
    }

    private fun escapeJsonString(raw: String): String =
        raw.replace("\\", "\\\\").replace("\"", "\\\"")

    private fun writePointers(active: String?, previous: String?) {
        val normalizedPrevious = previous?.takeIf { it != active }
        val fields = buildList {
            add("\"schema\":\"opl_runtime_pointers.v1\"")
            if (active != null) add("\"active\":\"${escapeJsonString(active)}\"")
            if (normalizedPrevious != null) add("\"previous\":\"${escapeJsonString(normalizedPrevious)}\"")
        }
        val payload = "{${fields.joinToString(",")}}\n".toByteArray(Charsets.UTF_8)
        val temporary = File(directory, ".pointers-${UUID.randomUUID()}")
        try {
            FileOutputStream(temporary).use {
                it.write(payload)
                it.fd.sync()
            }
            Files.move(
                temporary.toPath(),
                File(directory, POINTERS_FILE).toPath(),
                StandardCopyOption.ATOMIC_MOVE,
                StandardCopyOption.REPLACE_EXISTING,
            )
            fsyncDirectory(directory.toPath())
        } finally {
            Files.deleteIfExists(temporary.toPath())
        }
        // Best-effort mirror to legacy single-pointer files for older readers; pointers.json is authoritative.
        runCatching {
            if (active != null) writePointer(ACTIVE_POINTER, active)
            else Files.deleteIfExists(File(directory, ACTIVE_POINTER).toPath())
        }
        runCatching {
            if (normalizedPrevious != null) writePointer(PREVIOUS_POINTER, normalizedPrevious)
            else Files.deleteIfExists(File(directory, PREVIOUS_POINTER).toPath())
        }
    }

    private fun deletePointerFiles() {
        Files.deleteIfExists(File(directory, POINTERS_FILE).toPath())
        Files.deleteIfExists(File(directory, ACTIVE_POINTER).toPath())
        Files.deleteIfExists(File(directory, PREVIOUS_POINTER).toPath())
        runCatching { fsyncDirectory(directory.toPath()) }
    }

    private fun fsyncDirectory(dir: Path) {
        runCatching {
            java.nio.channels.FileChannel.open(dir, java.nio.file.StandardOpenOption.READ).use { channel ->
                channel.force(true)
            }
        }
    }

    private fun writePointer(pointerName: String, version: String) {
        val temporary = File(directory, ".active-${UUID.randomUUID()}")
        try {
            FileOutputStream(temporary).use {
                it.write("$version\n".toByteArray(Charsets.US_ASCII))
                it.fd.sync()
            }
            Files.move(temporary.toPath(), File(directory, pointerName).toPath(),
                StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING)
        } finally {
            Files.deleteIfExists(temporary.toPath())
        }
    }

    @Volatile
    internal var beforeActivePointerSwitchHook: ((String) -> Unit)? = null

    private fun moveOrCopyBounded(source: File, target: File, expectedBytes: Long) {
        require(!Files.isSymbolicLink(source.toPath())) { "Runtime artifact cannot be a symbolic link" }
        require(source.length() == expectedBytes) { "Runtime artifact length does not match its manifest" }
        try {
            Files.move(source.toPath(), target.toPath(), StandardCopyOption.REPLACE_EXISTING)
            require(target.length() == expectedBytes) { "Runtime artifact length mismatch after move" }
        } catch (_: IOException) {
            copyBounded(source, target, expectedBytes)
        }
    }

    private fun copyBounded(source: File, target: File, expectedBytes: Long) {
        require(source.length() == expectedBytes) { "Runtime artifact length does not match its manifest" }
        FileInputStream(source).use { input ->
            FileOutputStream(target).use { output ->
                val buffer = ByteArray(128 * 1024)
                var total = 0L
                while (true) {
                    val count = input.read(buffer)
                    if (count < 0) break
                    total += count
                    require(total <= expectedBytes) { "Runtime artifact grew during import" }
                    output.write(buffer, 0, count)
                }
                output.fd.sync()
                require(total == expectedBytes) { "Runtime artifact was truncated during import" }
            }
        }
    }

    private companion object {
        // The import activity and the service share a process and construct separate stores.
        val lock = Any()
        const val POINTERS_FILE = "pointers.json"
        const val ACTIVE_POINTER = "active"
        const val PREVIOUS_POINTER = "previous"
        const val MANIFEST_LIMIT = 64 * 1024
        const val SIGNATURE_LIMIT = 16 * 1024
        const val POINTER_LIMIT = 256
        const val POINTERS_JSON_LIMIT = 1024
        const val UUID_PATTERN = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"
        val VERSION = Regex("runtime-([0-9]+\\.[0-9]+\\.[0-9]+(?:-[0-9A-Za-z.-]+)?)-(?:([0-9a-f]{16})|([0-9a-f]{64})@$UUID_PATTERN)")
        val TEMPORARY = Regex("\\.(?:active|pointers|staging)-$UUID_PATTERN")
    }
}

/** Guest absolute symlinks are relative to the guest namespace. Never traverse them on the host. */
internal fun deleteRuntimeTree(path: Path) {
    if (!Files.exists(path, NOFOLLOW_LINKS)) return
    Files.walkFileTree(path, object : SimpleFileVisitor<Path>() {
        override fun visitFile(file: Path, attrs: BasicFileAttributes): FileVisitResult {
            Files.delete(file)
            return FileVisitResult.CONTINUE
        }

        override fun postVisitDirectory(dir: Path, exception: IOException?): FileVisitResult {
            if (exception != null) throw exception
            Files.delete(dir)
            return FileVisitResult.CONTINUE
        }
    })
}
