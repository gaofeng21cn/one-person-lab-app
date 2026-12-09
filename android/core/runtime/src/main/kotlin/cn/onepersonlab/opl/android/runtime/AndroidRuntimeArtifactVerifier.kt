package cn.onepersonlab.opl.android.runtime

import com.github.luben.zstd.ZstdInputStream
import org.bouncycastle.crypto.params.Ed25519PublicKeyParameters
import org.bouncycastle.crypto.signers.Ed25519Signer
import java.io.BufferedInputStream
import java.io.FilterInputStream
import java.io.File
import java.io.FileInputStream
import java.io.InputStream
import java.io.OutputStream
import java.lang.reflect.Method
import java.nio.ByteBuffer
import java.nio.charset.CodingErrorAction
import java.security.DigestInputStream
import java.security.MessageDigest
import java.util.Base64
import java.util.zip.GZIPInputStream

/** Authenticates the owner-signed runtime manifest before inspecting or installing its archive. */
object AndroidRuntimeArtifactVerifier {
    private const val SIGNATURE_NAMESPACE = "opl-studio-android-runtime-v1"
    private const val MANIFEST_LIMIT = 64 * 1024
    private const val SIGNATURE_LIMIT = 16 * 1024
    private const val ARTIFACT_LIMIT = 4L * 1024 * 1024 * 1024
    private const val ROOTFS_LIMIT = 8L * 1024 * 1024 * 1024
    private const val MAX_ENTRIES = 200_000
    private const val MAX_PATH_BYTES = 4096
    private const val MAX_PAX_HEADER_BYTES = 16 * 1024

    internal val trustedSignerKeys: List<ByteArray> = listOf(
        // Legacy personal owner Ed25519 key (retained during transition to dedicated CI runtime signing key).
        Base64.getDecoder().decode(
            "AAAAC3NzaC1lZDI1NTE5AAAAIJmVHoVORamPHEt9wkflSyh5aY9N3SAvbQ1vPdjrMU8/",
        ),
        // Dedicated non-login CI runtime signing key (opl-android-runtime-ci@onepersonlab.cn).
        Base64.getDecoder().decode(
            "AAAAC3NzaC1lZDI1NTE5AAAAIHQ8+e4nqlc04kolY0j7/UDhd/Ebk/xibOHJl9NRD+Le",
        ),
    )

    private val osChmodMethod: Method? by lazy {
        runCatching {
            Class.forName("android.system.Os")
                .getMethod("chmod", String::class.java, Int::class.javaPrimitiveType)
        }.getOrNull()
    }

    data class Manifest(
        val artifactName: String,
        val artifactBytes: Long,
        val artifactSha256: String,
        val rootfsBytes: Long,
        val studioVersion: String,
        val studioCommit: String,
        val appCommit: String,
        val frameworkCommit: String,
        val codexVersion: String,
        val entrypoint: String,
    )

    data class VerifiedRuntime(val manifest: Manifest, val archive: File)

    /** Verifies exact signed bytes, pinned SSHSIG identity, artifact digest, and tar safety. */
    fun verify(manifestBytes: ByteArray, signatureBytes: ByteArray, archive: File): VerifiedRuntime {
        val manifest = verifySignedManifest(manifestBytes, signatureBytes)
        require(archive.isFile && archive.length() == manifest.artifactBytes) {
            "Runtime artifact length does not match its signed manifest"
        }
        require(archive.length() <= ARTIFACT_LIMIT) { "Runtime artifact exceeds the size limit" }
        require(sha256(archive) == manifest.artifactSha256) {
            "Runtime artifact digest does not match its signed manifest"
        }
        archive.inputStream().use { input -> verifyTarArchive(input, manifest) }
        return VerifiedRuntime(manifest, archive.canonicalFile)
    }

    /**
     * Single-pass verification + extraction into a private staging [destination].
     * Computes SHA-256 and total byte count over the exact stream read while unpacking,
     * validates all tar headers, paths, symlinks, required entrypoints, expanded length,
     * and artifact length/digest before returning, deleting [destination] on any failure.
     */
    fun verifyAndExtract(
        manifestBytes: ByteArray,
        signatureBytes: ByteArray,
        archive: File,
        destination: File,
    ): Manifest = verifyAndExtractManifest(
        verifySignedManifest(manifestBytes, signatureBytes),
        archive,
        destination,
    )

    internal fun verifyAndExtractManifest(
        manifest: Manifest,
        archive: File,
        destination: File,
    ): Manifest {
        require(archive.isFile && archive.length() == manifest.artifactBytes) {
            "Runtime artifact length does not match its signed manifest"
        }
        require(archive.length() <= ARTIFACT_LIMIT) { "Runtime artifact exceeds the size limit" }
        require(!destination.exists()) { "Runtime destination already exists" }
        require(destination.mkdirs() && destination.isDirectory) { "Cannot create runtime destination" }
        try {
            val digest = MessageDigest.getInstance("SHA-256")
            var compressedRead = 0L
            archive.inputStream().buffered(256 * 1024).use { raw ->
                val counting = object : FilterInputStream(raw) {
                    override fun read(): Int {
                        val value = super.read()
                        if (value >= 0) compressedRead++
                        return value
                    }

                    override fun read(b: ByteArray, off: Int, len: Int): Int {
                        val count = super.read(b, off, len)
                        if (count > 0) compressedRead += count
                        return count
                    }
                }
                val digesting = DigestInputStream(counting, digest)
                val nonClosing = object : FilterInputStream(digesting) {
                    override fun close() {
                        // Keep digesting open so trailing gzip bytes can be drained into SHA-256.
                    }
                }
                openDecompressedStream(nonClosing, manifest.artifactName).use { decompressed ->
                    extractVerifiedTarStream(decompressed, manifest, destination)
                }
                // Drain any trailing bytes (compression frame trailer/padding) so SHA-256 covers the full file.
                val tail = ByteArray(4096)
                while (digesting.read(tail) >= 0) {
                    require(compressedRead <= ARTIFACT_LIMIT) { "Runtime artifact exceeds the size limit" }
                }
            }
            require(compressedRead == manifest.artifactBytes) {
                "Runtime artifact length does not match its signed manifest"
            }
            val actualSha = digest.digest().joinToString("") { "%02x".format(it.toInt() and 0xff) }
            require(actualSha == manifest.artifactSha256) {
                "Runtime artifact digest does not match its signed manifest"
            }
            return manifest
        } catch (error: Throwable) {
            deleteRuntimeTree(destination.toPath())
            throw error
        }
    }

    /**
     * Extracts an archive that has already passed [verify] into a new private directory.
     * The archive is parsed again while writing so a caller cannot substitute a different
     * file between verification and installation. Every parent is checked for symlinks.
     */
    fun extract(verified: VerifiedRuntime, destination: File) {
        require(!destination.exists()) { "Runtime destination already exists" }
        require(destination.mkdirs() && destination.isDirectory) { "Cannot create runtime destination" }
        try {
            verified.archive.inputStream().buffered(256 * 1024).use { input ->
                openDecompressedStream(input, verified.manifest.artifactName).use { decompressed ->
                    extractVerifiedTarStream(decompressed, verified.manifest, destination)
                }
            }
        } catch (error: Throwable) {
            deleteRuntimeTree(destination.toPath())
            throw error
        }
    }

    private fun extractVerifiedTarStream(gzip: InputStream, manifest: Manifest, destination: File) {
        val tar = TarReader(gzip, manifest.rootfsBytes)
        val entries = HashSet<String>()
        val required = setOf(
            manifest.entrypoint.removePrefix("/"),
            "usr/local/bin/node",
            "opt/codex/bin/codex",
        )
        val found = HashSet<String>()
        var pendingPax: PaxOverrides? = null
        while (true) {
            val block = tar.readBlockOrEnd() ?: break
            val header = parseHeader(block, pendingPax)
            if (header.type == PAX_LOCAL) {
                require(pendingPax == null) { "Consecutive runtime PAX headers are unsupported" }
                pendingPax = parsePaxOverrides(tar.readEntry(header.size))
                tar.skipPadding(header.size)
                continue
            }
            val path = normalizeTarPath(pendingPax?.path ?: header.path, header.type)
            val linkTarget = pendingPax?.linkTarget ?: header.linkTarget
            require(pendingPax?.linkTarget == null || header.type == SYMBOLIC_LINK) {
                "Runtime PAX link target is attached to a non-symlink entry"
            }
            require(entries.size < MAX_ENTRIES) { "Runtime archive has too many entries" }
            require(entries.add(path)) { "Duplicate runtime archive entry" }
            val output = safeOutput(destination, path)
            when (header.type) {
                REGULAR_FILE -> {
                    require(output.parentFile?.let(::ensureDirectory) == true)
                    output.outputStream().buffered(64 * 1024).use { tar.copyEntry(header.size, it) }
                    applyArchiveMode(output, header.mode)
                    if (path in required) found.add(path)
                }
                DIRECTORY -> {
                    require(header.size == 0L) { "Runtime directory entry has file data" }
                    require(ensureDirectory(output))
                    applyArchiveMode(output, header.mode)
                }
                SYMBOLIC_LINK -> {
                    require(header.size == 0L) { "Runtime symlink entry has file data" }
                    validateSymlinkTarget(path, linkTarget)
                    require(output.parentFile?.let(::ensureDirectory) == true)
                    require(!output.exists() && !java.nio.file.Files.isSymbolicLink(output.toPath())) {
                        "Runtime extraction target already exists"
                    }
                    java.nio.file.Files.createSymbolicLink(output.toPath(), java.nio.file.Path.of(linkTarget))
                    if (path in required) found.add(path)
                }
                else -> throw JsonWireException("Unsupported runtime archive entry type")
            }
            tar.skipPadding(header.size)
            pendingPax = null
        }
        require(pendingPax == null) { "Runtime tar ends after a PAX header" }
        require(found.containsAll(required)) { "Runtime archive is missing required entrypoints" }
        require(tar.expandedBytes == manifest.rootfsBytes) {
            "Expanded runtime archive length does not match its signed manifest"
        }
    }

    private fun safeOutput(root: File, path: String): File {
        val relative = java.nio.file.Path.of(path)
        require(!relative.isAbsolute && relative.none { it.toString() in setOf("", ".", "..") })
        val output = root.toPath().resolve(relative).normalize().toFile()
        require(output.toPath().startsWith(root.toPath()) && output != root)
        return output
    }

    private fun ensureDirectory(directory: File): Boolean {
        if (directory.exists()) return directory.isDirectory && !java.nio.file.Files.isSymbolicLink(directory.toPath())
        val parent = directory.parentFile ?: return false
        if (!ensureDirectory(parent)) return false
        return directory.mkdir()
    }

    internal fun verifySignedManifest(manifestBytes: ByteArray, signatureBytes: ByteArray): Manifest {
        require(manifestBytes.size <= MANIFEST_LIMIT) { "Runtime manifest exceeds the size limit" }
        require(signatureBytes.size <= SIGNATURE_LIMIT) { "Runtime signature exceeds the size limit" }
        verifySshSignature(manifestBytes, signatureBytes)
        return parseManifest(manifestBytes)
    }

    private fun openDecompressedStream(input: InputStream, artifactName: String): InputStream =
        if (artifactName.endsWith(".tar.zst")) {
            BufferedInputStream(ZstdInputStream(input), 256 * 1024)
        } else {
            GZIPInputStream(input, 256 * 1024)
        }

    internal fun verifyTarGzip(input: InputStream, manifest: Manifest) = verifyTarArchive(input, manifest)

    internal fun verifyTarArchive(input: InputStream, manifest: Manifest) {
        openDecompressedStream(input.buffered(256 * 1024), manifest.artifactName).use { decompressed ->
            val tar = TarReader(decompressed, manifest.rootfsBytes)
            val entries = HashSet<String>()
            val required = setOf(
                manifest.entrypoint.removePrefix("/"),
                "usr/local/bin/node",
                "opt/codex/bin/codex",
            )
            val found = HashSet<String>()
            var pendingPax: PaxOverrides? = null
            while (true) {
                val block = tar.readBlockOrEnd() ?: break
                val header = parseHeader(block, pendingPax)
                if (header.type == PAX_LOCAL) {
                    require(pendingPax == null) { "Consecutive runtime PAX headers are unsupported" }
                    pendingPax = parsePaxOverrides(tar.readEntry(header.size))
                    tar.skipPadding(header.size)
                    continue
                }
                val path = normalizeTarPath(pendingPax?.path ?: header.path, header.type)
                val linkTarget = pendingPax?.linkTarget ?: header.linkTarget
                require(pendingPax?.linkTarget == null || header.type == SYMBOLIC_LINK) {
                    "Runtime PAX link target is attached to a non-symlink entry"
                }
                require(entries.size < MAX_ENTRIES) { "Runtime archive has too many entries" }
                require(entries.add(path)) { "Duplicate runtime archive entry" }
                when (header.type) {
                    REGULAR_FILE -> {
                        if (path in required) found.add(path)
                        tar.skipEntry(header.size)
                    }
                    DIRECTORY -> {
                        require(header.size == 0L) { "Runtime directory entry has file data" }
                    }
                    SYMBOLIC_LINK -> {
                        require(header.size == 0L) { "Runtime symlink entry has file data" }
                        validateSymlinkTarget(path, linkTarget)
                        if (path in required) found.add(path)
                    }
                    else -> throw JsonWireException("Unsupported runtime archive entry type")
                }
                tar.skipPadding(header.size)
                pendingPax = null
            }
            require(pendingPax == null) { "Runtime tar ends after a PAX header" }
            require(found.containsAll(required)) { "Runtime archive is missing required entrypoints" }
            require(tar.expandedBytes == manifest.rootfsBytes) {
                "Expanded runtime archive length does not match its signed manifest"
            }
        }
    }

    internal fun parseManifest(bytes: ByteArray): Manifest {
        val root = JsonCodec.decode(bytes, MANIFEST_LIMIT)
        require(root.text("schema") == "opl_studio_android_runtime.v1")
        require(root.text("platform") == "linux/arm64")
        val artifact = root["artifact"] ?: throw JsonWireException("Missing runtime artifact metadata")
        val artifactName = artifact.text("name")
        require(artifactName.matches(Regex("opl-studio-android-[0-9A-Za-z.+-]+-linux-arm64\\.tar\\.(?:zst|gz)")))
        val artifactBytes = JsonCodec.integer(artifact["bytes"], 1, ARTIFACT_LIMIT)
        val digest = artifact.text("sha256")
        require(digest.matches(Regex("[0-9a-f]{64}")))
        val rootfsBytes = JsonCodec.integer(root["rootfsBytes"], 1, ROOTFS_LIMIT)
        val studioVersion = root.text("studioVersion")
        require(studioVersion.matches(Regex("[0-9]+\\.[0-9]+\\.[0-9]+(?:-[0-9A-Za-z.-]+)?")))
        val studioCommit = commit(root.text("studioCommit"))
        val appCommit = commit(root.text("appCommit"))
        val frameworkCommit = commit(root.text("frameworkCommit"))
        val codexVersion = root.text("codexVersion")
        require(codexVersion.matches(Regex("[0-9]+\\.[0-9]+\\.[0-9]+")))
        val entrypoint = root.text("entrypoint")
        require(entrypoint.startsWith("/") && safeGuestPath(entrypoint.removePrefix("/")))

        val bindings = root["hostBindings"] ?: throw JsonWireException("Missing runtime host bindings")
        require(bindings.text("data") == "/data" && bindings.text("projects") == "/projects")
        val loopback = root["loopback"] ?: throw JsonWireException("Missing runtime loopback policy")
        require(loopback.text("host") == "127.0.0.1")
        require(JsonCodec.integer(loopback["configuredPort"], 0, 0) == 0L)
        require(loopback["webuiPasswordRequired"]?.boolean == true)
        require(loopback["sessionSecretRequired"]?.boolean == true)

        return Manifest(artifactName, artifactBytes, digest, rootfsBytes, studioVersion, studioCommit,
            appCommit, frameworkCommit, codexVersion, entrypoint)
    }

    private fun verifySshSignature(manifest: ByteArray, armored: ByteArray) {
        val text = strictUtf8(armored)
        val prefix = "-----BEGIN SSH SIGNATURE-----\n"
        val suffix = "\n-----END SSH SIGNATURE-----\n"
        require(text.startsWith(prefix) && text.endsWith(suffix)) { "Invalid OpenSSH signature armor" }
        val payloadText = text.substring(prefix.length, text.length - suffix.length)
        require(payloadText.isNotEmpty() && payloadText.all {
            it in 'A'..'Z' || it in 'a'..'z' || it in '0'..'9' || it == '+' || it == '/' ||
                it == '=' || it == '\n' || it == '\r'
        })
        val compactPayload = payloadText.replace("\n", "").replace("\r", "")
        val signature = try {
            Base64.getDecoder().decode(compactPayload)
        } catch (_: IllegalArgumentException) {
            throw JsonWireException("Invalid OpenSSH signature encoding")
        }
        require(Base64.getEncoder().encodeToString(signature) == compactPayload) {
            "OpenSSH signature encoding is not canonical"
        }
        val reader = SshReader(signature)
        require(reader.readBytes(6).contentEquals("SSHSIG".toByteArray(Charsets.US_ASCII)))
        require(reader.readUInt32() == 1L) { "Unsupported OpenSSH signature version" }
        val publicKeyBlob = reader.readString()
        val namespace = reader.readUtf8String()
        val reserved = reader.readString()
        val hashAlgorithm = reader.readUtf8String()
        val signatureBlob = reader.readString()
        reader.requireEnd()
        require(namespace == SIGNATURE_NAMESPACE && reserved.isEmpty() && hashAlgorithm == "sha512") {
            "OpenSSH signature namespace or hash algorithm is invalid"
        }

        val publicKey = SshReader(publicKeyBlob)
        require(publicKey.readUtf8String() == "ssh-ed25519")
        val rawKey = publicKey.readString()
        publicKey.requireEnd()
        require(trustedSignerKeys.any { publicKeyBlob.contentEquals(it) } && rawKey.size == Ed25519PublicKeyParameters.KEY_SIZE) {
            "Runtime signer does not match any pinned Ed25519 key"
        }

        val detached = SshReader(signatureBlob)
        require(detached.readUtf8String() == "ssh-ed25519")
        val rawSignature = detached.readString()
        detached.requireEnd()
        require(rawSignature.size == 64)

        val digest = MessageDigest.getInstance("SHA-512").digest(manifest)
        val signedMessage = ByteArrayOutputStreamWithSshStrings().apply {
            write("SSHSIG".toByteArray(Charsets.US_ASCII))
            writeSshString(namespace.toByteArray(Charsets.UTF_8))
            writeSshString(reserved)
            writeSshString(hashAlgorithm.toByteArray(Charsets.UTF_8))
            writeSshString(digest)
        }.toByteArray()
        val verifier = Ed25519Signer()
        verifier.init(false, Ed25519PublicKeyParameters(rawKey, 0))
        verifier.update(signedMessage, 0, signedMessage.size)
        require(verifier.verifySignature(rawSignature)) { "Runtime manifest SSHSIG is invalid" }
    }

    private data class TarHeader(
        val path: String,
        val type: Int,
        val size: Long,
        val mode: Long,
        val linkTarget: String,
    )
    private data class PaxOverrides(val path: String?, val linkTarget: String?)

    private fun parseHeader(block: ByteArray, pendingPax: PaxOverrides?): TarHeader {
        val expectedChecksum = octal(block, 148, 8)
        var checksum = 0L
        block.forEachIndexed { index, byte -> checksum += if (index in 148..155) 32 else byte.toInt() and 0xff }
        require(checksum == expectedChecksum) { "Runtime tar header checksum is invalid" }
        val rawType = block[156].toInt() and 0xff
        val type = if (rawType == 0) REGULAR_FILE else rawType
        val path = if (type == PAX_LOCAL || pendingPax?.path != null) {
            ""
        } else {
            val name = tarText(block, 0, 100)
            val prefix = tarText(block, 345, 155)
            normalizeTarPath(if (prefix.isEmpty()) name else "$prefix/$name", type)
        }
        val mode = octal(block, 100, 8)
        val size = octal(block, 124, 12)
        require(size >= 0 && size <= ROOTFS_LIMIT) { "Runtime tar member exceeds the size limit" }
        val target = if (type == SYMBOLIC_LINK && pendingPax?.linkTarget == null) tarText(block, 157, 100) else ""
        return TarHeader(path, type, size, mode, target)
    }

    private fun normalizeTarPath(path: String, type: Int): String {
        val normalized = if (type == DIRECTORY && path.endsWith('/')) path.dropLast(1) else path
        require(normalized.toByteArray(Charsets.UTF_8).size <= MAX_PATH_BYTES && safeGuestPath(normalized)) {
            "Runtime archive path is invalid"
        }
        return normalized
    }

    private fun parsePaxOverrides(bytes: ByteArray): PaxOverrides {
        require(bytes.isNotEmpty() && bytes.size <= MAX_PAX_HEADER_BYTES) {
            "Runtime PAX header exceeds the size limit"
        }
        var offset = 0
        var path: String? = null
        var linkTarget: String? = null
        while (offset < bytes.size) {
            var separator = offset
            while (separator < bytes.size && bytes[separator] != ' '.code.toByte()) separator++
            require(separator > offset && separator < bytes.size) { "Runtime PAX record has no length separator" }
            var recordLength = 0
            for (index in offset until separator) {
                val digit = bytes[index].toInt() - '0'.code
                require(digit in 0..9 && recordLength <= (MAX_PAX_HEADER_BYTES - digit) / 10) {
                    "Runtime PAX record length is invalid"
                }
                recordLength = recordLength * 10 + digit
            }
            val recordEnd = offset + recordLength
            require(recordLength > separator - offset + 2 && recordEnd <= bytes.size &&
                bytes[recordEnd - 1] == '\n'.code.toByte()) { "Runtime PAX record is truncated" }
            val record = strictUtf8(bytes.copyOfRange(separator + 1, recordEnd - 1))
            val equals = record.indexOf('=')
            require(equals > 0) { "Runtime PAX record has no key/value separator" }
            val value = record.substring(equals + 1)
            require(value.isNotEmpty() && '\u0000' !in value && '\\' !in value &&
                '\n' !in value && '\r' !in value && value.toByteArray(Charsets.UTF_8).size <= MAX_PATH_BYTES) {
                "Runtime PAX path value is invalid"
            }
            when (record.substring(0, equals)) {
                "path" -> {
                    require(path == null) { "Duplicate runtime PAX path" }
                    path = value
                }
                "linkpath" -> {
                    require(linkTarget == null) { "Duplicate runtime PAX link target" }
                    linkTarget = value
                }
                else -> throw JsonWireException("Unsupported runtime PAX field")
            }
            offset = recordEnd
        }
        require(path != null || linkTarget != null) { "Runtime PAX header has no supported fields" }
        return PaxOverrides(path, linkTarget)
    }

    private fun validateSymlinkTarget(path: String, target: String) {
        require(target.isNotEmpty() && '\\' !in target && '\u0000' !in target &&
            target.toByteArray(Charsets.UTF_8).size <= MAX_PATH_BYTES) { "Runtime symlink target is invalid" }
        val resolved = if (target.startsWith('/')) mutableListOf() else path.substringBeforeLast('/', "").split('/').filter(String::isNotEmpty).toMutableList()
        for (part in target.removePrefix("/").split('/')) {
            when (part) {
                "", "." -> Unit
                ".." -> {
                    require(resolved.isNotEmpty()) { "Runtime symlink escapes the guest root" }
                    resolved.removeAt(resolved.lastIndex)
                }
                else -> resolved.add(part)
            }
        }
    }

    private fun safeGuestPath(path: String): Boolean {
        if (path.isEmpty() || path.startsWith('/') || '\\' in path || '\u0000' in path) return false
        return path.split('/').all { it.isNotEmpty() && it != "." && it != ".." }
    }

    private fun applyArchiveMode(file: File, mode: Long) {
        val permissions = (mode and 0x1ff).toInt()
        val chmod = runCatching {
            osChmodMethod?.invoke(null, file.absolutePath, permissions)
                ?: error("Os.chmod unavailable")
        }
        if (chmod.isFailure) {
            if ((mode and EXECUTE_MODE_MASK) != 0L) {
                require(file.setExecutable(true, false)) { "Cannot set runtime file executable permission" }
            }
        }
    }

    private fun tarText(block: ByteArray, offset: Int, length: Int): String {
        var end = offset
        while (end < offset + length && block[end] != 0.toByte()) end++
        return strictUtf8(block.copyOfRange(offset, end))
    }

    private fun octal(block: ByteArray, offset: Int, length: Int): Long {
        var start = offset
        val end = offset + length
        while (start < end && (block[start] == 0.toByte() || block[start] == ' '.code.toByte())) start++
        var stop = start
        while (stop < end && block[stop] != 0.toByte() && block[stop] != ' '.code.toByte()) stop++
        if (start == stop) return 0
        var value = 0L
        for (index in start until stop) {
            val digit = block[index].toInt() - '0'.code
            require(digit in 0..7 && value <= (Long.MAX_VALUE - digit) / 8) { "Invalid tar numeric field" }
            value = value * 8 + digit
        }
        return value
    }

    private fun commit(value: String): String {
        require(value.matches(Regex("[0-9a-f]{40}"))) { "Runtime source commit is invalid" }
        return value
    }

    private fun sha256(file: File): String {
        val digest = MessageDigest.getInstance("SHA-256")
        FileInputStream(file).use { input ->
            val buffer = ByteArray(128 * 1024)
            while (true) {
                val read = input.read(buffer)
                if (read < 0) break
                digest.update(buffer, 0, read)
            }
        }
        return digest.digest().joinToString("") { "%02x".format(it.toInt() and 0xff) }
    }

    private fun strictUtf8(bytes: ByteArray): String = Charsets.UTF_8.newDecoder()
        .onMalformedInput(CodingErrorAction.REPORT)
        .onUnmappableCharacter(CodingErrorAction.REPORT)
        .decode(ByteBuffer.wrap(bytes)).toString()

    private fun JsonValue.text(name: String): String =
        this[name]?.string ?: throw JsonWireException("Missing runtime manifest field $name")

    private class SshReader(private val bytes: ByteArray) {
        private var offset = 0

        fun readUInt32(): Long {
            val value = readBytes(4)
            return ((value[0].toLong() and 0xff) shl 24) or
                ((value[1].toLong() and 0xff) shl 16) or
                ((value[2].toLong() and 0xff) shl 8) or (value[3].toLong() and 0xff)
        }

        fun readString(): ByteArray {
            val length = readUInt32()
            require(length <= Int.MAX_VALUE && length <= bytes.size - offset) { "Truncated SSH signature field" }
            return readBytes(length.toInt())
        }

        fun readUtf8String(): String = strictUtf8(readString())

        fun readBytes(length: Int): ByteArray {
            require(length >= 0 && length <= bytes.size - offset) { "Truncated SSH signature" }
            return bytes.copyOfRange(offset, offset + length).also { offset += length }
        }

        fun requireEnd() = require(offset == bytes.size) { "Trailing SSH signature data" }
    }

    private class ByteArrayOutputStreamWithSshStrings : java.io.ByteArrayOutputStream() {
        fun writeSshString(value: ByteArray) {
            require(value.size <= Int.MAX_VALUE)
            write(ByteBuffer.allocate(4).putInt(value.size).array())
            write(value)
        }
    }

    private class TarReader(private val input: InputStream, private val maxExpandedBytes: Long) {
        private var expanded = 0L
        private var ended = false
        private val ioBuffer = ByteArray(256 * 1024)
        private val headerBlock = ByteArray(512)
        private val zeroBlock = ByteArray(512)

        val expandedBytes: Long get() = expanded

        fun readBlockOrEnd(): ByteArray? {
            if (ended) return null
            val first = input.read()
            if (first < 0) throw JsonWireException("Runtime tar has no end marker")
            headerBlock[0] = first.toByte()
            readFully(headerBlock, 1, 511)
            addExpanded(512)
            if (headerBlock.all { it == 0.toByte() }) {
                ended = true
                validateTrailingZeroes()
                return null
            }
            return headerBlock
        }

        private fun validateTrailingZeroes() {
            while (true) {
                val first = input.read()
                if (first < 0) return
                zeroBlock[0] = first.toByte()
                var position = 1
                while (position < zeroBlock.size) {
                    val count = input.read(zeroBlock, position, zeroBlock.size - position)
                    if (count < 0) {
                        require(zeroBlock.copyOfRange(0, position).all { it == 0.toByte() }) {
                            "Runtime tar has non-zero data after its end marker"
                        }
                        addExpanded(position.toLong())
                        return
                    }
                    position += count
                }
                require(zeroBlock.all { it == 0.toByte() }) {
                    "Runtime tar has non-zero data after its end marker"
                }
                addExpanded(zeroBlock.size.toLong())
            }
        }

        fun skipEntry(size: Long) {
            var remaining = size
            while (remaining > 0) {
                val count = minOf(ioBuffer.size.toLong(), remaining).toInt()
                readFully(ioBuffer, 0, count)
                remaining -= count
                addExpanded(count.toLong())
            }
        }

        fun copyEntry(size: Long, output: OutputStream) {
            var remaining = size
            while (remaining > 0) {
                val count = minOf(ioBuffer.size.toLong(), remaining).toInt()
                readFully(ioBuffer, 0, count)
                output.write(ioBuffer, 0, count)
                remaining -= count
                addExpanded(count.toLong())
            }
        }

        fun readEntry(size: Long): ByteArray {
            require(size in 1..MAX_PAX_HEADER_BYTES.toLong()) { "Runtime PAX header exceeds the size limit" }
            val bytes = ByteArray(size.toInt())
            readFully(bytes, 0, bytes.size)
            addExpanded(size)
            return bytes
        }

        fun skipPadding(size: Long) {
            val padding = ((512 - size % 512) % 512).toInt()
            if (padding == 0) return
            val bytes = ByteArray(padding)
            readFully(bytes, 0, padding)
            addExpanded(padding.toLong())
        }

        private fun readFully(buffer: ByteArray, offset: Int, length: Int) {
            var position = offset
            while (position < offset + length) {
                val count = input.read(buffer, position, offset + length - position)
                if (count < 0) throw JsonWireException("Truncated runtime tar")
                position += count
            }
        }

        private fun addExpanded(amount: Long) {
            expanded += amount
            require(expanded <= maxExpandedBytes) { "Expanded runtime archive exceeds the size limit" }
        }
    }

    private const val REGULAR_FILE = '0'.code
    private const val SYMBOLIC_LINK = '2'.code
    private const val DIRECTORY = '5'.code
    private const val PAX_LOCAL = 'x'.code
    private const val EXECUTE_MODE_MASK = 0b001_001_001L
}
