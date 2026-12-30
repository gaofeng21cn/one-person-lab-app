package cn.onepersonlab.opl.android.runtime

import com.github.luben.zstd.ZstdOutputStream
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assume.assumeTrue
import org.junit.Test
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.security.MessageDigest
import java.util.zip.GZIPOutputStream

class AndroidRuntimeArtifactVerifierTest {
    private val manifestBytes = fixture("manifest.json")
    private val signatureBytes = fixture("manifest.json.sig")

    @Test
    fun verifiesTheOwnerSignedRuntimeManifest() {
        val manifest = AndroidRuntimeArtifactVerifier.verifySignedManifest(manifestBytes, signatureBytes)

        assertEquals("opl-studio-android-0.1.19-linux-arm64.tar.gz", manifest.artifactName)
        assertEquals(834_893_034L, manifest.artifactBytes)
        assertEquals("0.1.19", manifest.studioVersion)
        assertEquals("0.172.0", manifest.codexVersion)

        val ciSignedManifest = AndroidRuntimeArtifactVerifier.verifySignedManifest(
            manifestBytes,
            fixture("manifest-ci.json.sig"),
        )
        assertEquals(manifest, ciSignedManifest)
        assertEquals(2, AndroidRuntimeArtifactVerifier.trustedSignerKeys.size)

        val untrustedError = assertThrows(IllegalArgumentException::class.java) {
            AndroidRuntimeArtifactVerifier.verifySignedManifest(
                manifestBytes,
                fixture("manifest-untrusted.json.sig"),
            )
        }
        assertEquals("Runtime signer does not match any pinned Ed25519 key", untrustedError.message)
    }

    @Test
    fun rejectsManifestAndSignatureTampering() {
        val changedManifest = manifestBytes.copyOf().apply {
            val text = String(this, Charsets.UTF_8)
            val index = text.indexOf("\"0.1.19\"")
            this[index + 1] = '9'.code.toByte()
        }
        assertThrows(IllegalArgumentException::class.java) {
            AndroidRuntimeArtifactVerifier.verifySignedManifest(changedManifest, signatureBytes)
        }

        val changedSignature = signatureBytes.copyOf().apply {
            val text = String(this, Charsets.UTF_8)
            val payloadStart = text.indexOf('\n') + 1
            val payloadEnd = text.lastIndexOf("\n-----END SSH SIGNATURE")
            val index = payloadStart + (payloadEnd - payloadStart) / 2
            this[index] = if (this[index] == 'A'.code.toByte()) 'B'.code.toByte() else 'A'.code.toByte()
        }
        assertThrows(IllegalArgumentException::class.java) {
            AndroidRuntimeArtifactVerifier.verifySignedManifest(manifestBytes, changedSignature)
        }
    }

    @Test
    fun verifiesRequiredRuntimeFilesAndDirectoryNamesWithTrailingSlashes() {
        val archive = gzipTar(
            entry("usr/", DIRECTORY),
            entry("usr/local/bin/", DIRECTORY),
            entry("usr/local/bin/opl-android-studio", REGULAR_FILE),
            entry("usr/local/bin/node", 0),
            entry("opt/codex/bin/codex", REGULAR_FILE),
        )

        AndroidRuntimeArtifactVerifier.verifyTarGzip(ByteArrayInputStream(archive.bytes), testManifest(archive.expandedBytes))
    }

    @Test
    fun appliesPaxPathAndLinkTargetOverrides() {
        val extendedLinkTarget = "lib/" + "x".repeat(110)
        val archive = gzipTar(
            entry("././@PaxHeader", PAX_LOCAL, paxRecord("path", "usr/local/bin/opl-android-studio")),
            entry("short-name", REGULAR_FILE),
            entry("usr/local/bin/node", REGULAR_FILE),
            entry("opt/codex/bin/codex", REGULAR_FILE),
            entry("././@PaxHeader", PAX_LOCAL, paxRecord("linkpath", extendedLinkTarget)),
            entry("usr/local/bin/link", SYMBOLIC_LINK, linkTarget = "short-target"),
        )

        AndroidRuntimeArtifactVerifier.verifyTarGzip(ByteArrayInputStream(archive.bytes), testManifest(archive.expandedBytes))
    }

    @Test
    fun rejectsArchivePathTraversal() {
        val archive = gzipTar(
            entry("usr/local/bin/opl-android-studio", REGULAR_FILE),
            entry("usr/local/bin/node", REGULAR_FILE),
            entry("opt/codex/bin/codex", REGULAR_FILE),
            entry("../outside", REGULAR_FILE),
        )

        assertThrows(IllegalArgumentException::class.java) {
            AndroidRuntimeArtifactVerifier.verifyTarGzip(ByteArrayInputStream(archive.bytes), testManifest(archive.expandedBytes))
        }
    }

    @Test
    fun rejectsExpandedLengthThatDiffersFromTheManifest() {
        val archive = gzipTar(
            entry("usr/local/bin/opl-android-studio", REGULAR_FILE),
            entry("usr/local/bin/node", REGULAR_FILE),
            entry("opt/codex/bin/codex", REGULAR_FILE),
        )

        assertThrows(IllegalArgumentException::class.java) {
            AndroidRuntimeArtifactVerifier.verifyTarGzip(
                ByteArrayInputStream(archive.bytes),
                testManifest(archive.expandedBytes + 512),
            )
        }
    }

    @Test
    fun rejectsPaxPathTraversal() {
        val archive = gzipTar(
            entry("././@PaxHeader", PAX_LOCAL, paxRecord("path", "../outside")),
            entry("short-name", REGULAR_FILE),
        )

        assertThrows(IllegalArgumentException::class.java) {
            AndroidRuntimeArtifactVerifier.verifyTarGzip(ByteArrayInputStream(archive.bytes), testManifest(archive.expandedBytes))
        }
    }

    @Test
    fun rejectsSymlinkEscapeAndUnsupportedEntryTypes() {
        val escapingSymlink = gzipTar(
            entry("usr/local/bin/opl-android-studio", REGULAR_FILE),
            entry("usr/local/bin/node", REGULAR_FILE),
            entry("opt/codex/bin/codex", REGULAR_FILE),
            entry("usr/local/bin/escape", SYMBOLIC_LINK, linkTarget = "../../../../outside"),
        )
        assertThrows(IllegalArgumentException::class.java) {
            AndroidRuntimeArtifactVerifier.verifyTarGzip(
                ByteArrayInputStream(escapingSymlink.bytes),
                testManifest(escapingSymlink.expandedBytes),
            )
        }

        val hardLink = gzipTar(
            entry("usr/local/bin/opl-android-studio", REGULAR_FILE),
            entry("usr/local/bin/node", REGULAR_FILE),
            entry("opt/codex/bin/codex", REGULAR_FILE),
            entry("usr/local/bin/hard-link", '1'.code),
        )
        assertThrows(IllegalArgumentException::class.java) {
            AndroidRuntimeArtifactVerifier.verifyTarGzip(ByteArrayInputStream(hardLink.bytes), testManifest(hardLink.expandedBytes))
        }
    }

    @Test
    fun extractsVerifiedArchiveWithoutFollowingSymlinks() {
        val archive = gzipTar(
            entry("usr/", DIRECTORY),
            entry("usr/local/", DIRECTORY),
            entry("usr/local/bin/", DIRECTORY),
            entry("usr/local/bin/opl-android-studio", REGULAR_FILE, "studio".toByteArray()),
            entry("usr/local/bin/node", REGULAR_FILE, "node".toByteArray()),
            entry("opt/", DIRECTORY),
            entry("opt/codex/", DIRECTORY),
            entry("opt/codex/bin/", DIRECTORY),
            entry("opt/codex/bin/codex", REGULAR_FILE, "codex".toByteArray()),
            entry("usr/local/bin/studio-link", SYMBOLIC_LINK, linkTarget = "opl-android-studio"),
        )
        val temp = createTempFile("runtime-", ".tar.gz")
        val destination = File.createTempFile("runtime-root-", "").apply { delete() }
        try {
            temp.writeBytes(archive.bytes)
            val verified = AndroidRuntimeArtifactVerifier.VerifiedRuntime(testManifest(archive.expandedBytes), temp)
            AndroidRuntimeArtifactVerifier.extract(verified, destination)
            assertEquals("studio", File(destination, "usr/local/bin/opl-android-studio").readText())
            assertEquals("opl-android-studio", java.nio.file.Files.readSymbolicLink(
                File(destination, "usr/local/bin/studio-link").toPath(),
            ).toString())
        } finally {
            temp.delete()
            destination.deleteRecursively()
        }
    }

    @Test
    fun verifiesTheFullSignedRuntimeArchiveWhenProvided() {
        val archivePath = System.getenv("OPL_ANDROID_RUNTIME_FIXTURE_ARCHIVE")
            ?: System.getProperty("opl.android.runtime.archive")
        assumeTrue("Set OPL_ANDROID_RUNTIME_FIXTURE_ARCHIVE to run the full archive check", !archivePath.isNullOrBlank())

        val verified = AndroidRuntimeArtifactVerifier.verify(manifestBytes, signatureBytes, File(archivePath!!))

        assertEquals("0.1.19", verified.manifest.studioVersion)
        assertEquals(834_893_034L, verified.archive.length())
    }

    @Test
    fun singlePassVerifyAndExtractMatchesExpectedBehaviorOnRealArchiveWhenProvided() {
        val archivePath = System.getenv("OPL_ANDROID_RUNTIME_FIXTURE_ARCHIVE")
            ?: System.getProperty("opl.android.runtime.archive")
        assumeTrue("Set OPL_ANDROID_RUNTIME_FIXTURE_ARCHIVE to run the single-pass archive check", !archivePath.isNullOrBlank())

        val destination = File.createTempFile("runtime-singlepass-", "").apply { delete() }
        try {
            val extracted = AndroidRuntimeArtifactVerifier.verifyAndExtract(
                manifestBytes, signatureBytes, File(archivePath!!), destination,
            )
            assertEquals("0.1.19", extracted.studioVersion)
            assertEquals(true, File(destination, "usr/local/bin/node").exists())
        } finally {
            destination.deleteRecursively()
        }
    }

    @Test
    fun singlePassVerifyAndExtractVerifiesDigestAndCleansUpOnMismatch() {
        val archive = gzipTar(
            entry("usr/", DIRECTORY),
            entry("usr/local/", DIRECTORY),
            entry("usr/local/bin/", DIRECTORY),
            entry("usr/local/bin/opl-android-studio", REGULAR_FILE, "studio".toByteArray()),
            entry("usr/local/bin/node", REGULAR_FILE, "node".toByteArray()),
            entry("opt/", DIRECTORY),
            entry("opt/codex/", DIRECTORY),
            entry("opt/codex/bin/", DIRECTORY),
            entry("opt/codex/bin/codex", REGULAR_FILE, "codex".toByteArray()),
            entry("usr/local/bin/studio-link", SYMBOLIC_LINK, linkTarget = "opl-android-studio"),
        )
        val sha256 = MessageDigest.getInstance("SHA-256").digest(archive.bytes)
            .joinToString("") { "%02x".format(it.toInt() and 0xff) }
        val validManifest = testManifest(archive.expandedBytes).copy(
            artifactBytes = archive.bytes.size.toLong(),
            artifactSha256 = sha256,
        )
        val wrongDigestManifest = validManifest.copy(artifactSha256 = "f".repeat(64))
        val archiveFile = File.createTempFile("runtime-singlepass-", ".tar.gz")
        val destination = File.createTempFile("runtime-singlepass-out-", "").apply { delete() }
        val badDestination = File.createTempFile("runtime-singlepass-bad-", "").apply { delete() }
        try {
            archiveFile.writeBytes(archive.bytes)
            val result = AndroidRuntimeArtifactVerifier.verifyAndExtractManifest(
                validManifest,
                archiveFile,
                destination,
            )
            assertEquals(validManifest, result)
            assertEquals("studio", File(destination, "usr/local/bin/opl-android-studio").readText())
            assertEquals("node", File(destination, "usr/local/bin/node").readText())
            assertEquals(
                "opl-android-studio",
                java.nio.file.Files.readSymbolicLink(File(destination, "usr/local/bin/studio-link").toPath()).toString(),
            )

            val mismatch = assertThrows(IllegalArgumentException::class.java) {
                AndroidRuntimeArtifactVerifier.verifyAndExtractManifest(
                    wrongDigestManifest,
                    archiveFile,
                    badDestination,
                )
            }
            assertEquals("Runtime artifact digest does not match its signed manifest", mismatch.message)
            assertFalse(badDestination.exists())
        } finally {
            archiveFile.delete()
            destination.deleteRecursively()
            badDestination.deleteRecursively()
        }
    }

    @Test
    fun singlePassVerifyAndExtractSupportsZstdTarArchives() {
        val archive = zstdTar(
            entry("usr/", DIRECTORY),
            entry("usr/local/", DIRECTORY),
            entry("usr/local/bin/", DIRECTORY),
            entry("usr/local/bin/opl-android-studio", REGULAR_FILE, "studio-zst".toByteArray()),
            entry("usr/local/bin/node", REGULAR_FILE, "node-zst".toByteArray()),
            entry("opt/", DIRECTORY),
            entry("opt/codex/", DIRECTORY),
            entry("opt/codex/bin/", DIRECTORY),
            entry("opt/codex/bin/codex", REGULAR_FILE, "codex-zst".toByteArray()),
            entry("usr/local/bin/studio-link", SYMBOLIC_LINK, linkTarget = "opl-android-studio"),
        )
        val sha256 = MessageDigest.getInstance("SHA-256").digest(archive.bytes)
            .joinToString("") { "%02x".format(it.toInt() and 0xff) }
        val validManifest = testManifest(archive.expandedBytes).copy(
            artifactName = "opl-studio-android-0.1.21-linux-arm64.tar.zst",
            artifactBytes = archive.bytes.size.toLong(),
            artifactSha256 = sha256,
        )
        val archiveFile = File.createTempFile("runtime-singlepass-", ".tar.zst")
        val destination = File.createTempFile("runtime-zstd-out-", "").apply { delete() }
        val extractDest = File.createTempFile("runtime-zstd-extract-", "").apply { delete() }
        try {
            archiveFile.writeBytes(archive.bytes)
            val result = AndroidRuntimeArtifactVerifier.verifyAndExtractManifest(
                validManifest,
                archiveFile,
                destination,
            )
            assertEquals(validManifest, result)
            assertEquals("studio-zst", File(destination, "usr/local/bin/opl-android-studio").readText())
            assertEquals("codex-zst", File(destination, "opt/codex/bin/codex").readText())
            assertEquals(
                "opl-android-studio",
                java.nio.file.Files.readSymbolicLink(File(destination, "usr/local/bin/studio-link").toPath()).toString(),
            )

            val verified = AndroidRuntimeArtifactVerifier.VerifiedRuntime(validManifest, archiveFile)
            AndroidRuntimeArtifactVerifier.extract(verified, extractDest)
            assertEquals("node-zst", File(extractDest, "usr/local/bin/node").readText())
        } finally {
            archiveFile.delete()
            destination.deleteRecursively()
            extractDest.deleteRecursively()
        }
    }

    @Test
    fun singlePassVerifyAndExtractSupportsLongDistanceZstdLevel19Window27Archives() {
        val repeatedPayload = ("opl-android-headless-runtime-long-window-27-block\n".repeat(4096)).toByteArray()
        val entries = arrayOf(
            entry("usr/", DIRECTORY),
            entry("usr/local/", DIRECTORY),
            entry("usr/local/bin/", DIRECTORY),
            entry("usr/local/bin/opl-android-studio", REGULAR_FILE, repeatedPayload),
            entry("usr/local/bin/node", REGULAR_FILE, repeatedPayload),
            entry("opt/", DIRECTORY),
            entry("opt/codex/", DIRECTORY),
            entry("opt/codex/bin/", DIRECTORY),
            entry("opt/codex/bin/codex", REGULAR_FILE, "codex-l19-w27".toByteArray()),
        )
        val uncompressed = buildTarBytes(*entries)
        val compressedOut = ByteArrayOutputStream()
        ZstdOutputStream(compressedOut).apply {
            setLevel(19)
            setLong(27)
        }.use { it.write(uncompressed) }
        val compressedBytes = compressedOut.toByteArray()
        val sha256 = MessageDigest.getInstance("SHA-256").digest(compressedBytes)
            .joinToString("") { "%02x".format(it.toInt() and 0xff) }
        val validManifest = testManifest(uncompressed.size.toLong()).copy(
            artifactName = "opl-studio-android-1.0.12-linux-arm64.tar.zst",
            artifactBytes = compressedBytes.size.toLong(),
            artifactSha256 = sha256,
        )
        val archiveFile = File.createTempFile("runtime-l19-w27-", ".tar.zst")
        val destination = File.createTempFile("runtime-l19-w27-out-", "").apply { delete() }
        try {
            archiveFile.writeBytes(compressedBytes)
            val result = AndroidRuntimeArtifactVerifier.verifyAndExtractManifest(
                validManifest,
                archiveFile,
                destination,
            )
            assertEquals(validManifest, result)
            assertEquals(repeatedPayload.size, File(destination, "usr/local/bin/opl-android-studio").readBytes().size)
            assertEquals("codex-l19-w27", File(destination, "opt/codex/bin/codex").readText())
        } finally {
            archiveFile.delete()
            destination.deleteRecursively()
        }
    }

    private fun fixture(name: String): ByteArray =
        javaClass.getResourceAsStream("/runtime-v0.1.19/$name")!!.use { it.readBytes() }

    private fun testManifest(rootfsBytes: Long) = AndroidRuntimeArtifactVerifier.Manifest(
        artifactName = "test-runtime.tar.gz",
        artifactBytes = 1,
        artifactSha256 = "0".repeat(64),
        rootfsBytes = rootfsBytes,
        studioVersion = "0.1.0",
        studioCommit = "0".repeat(40),
        appCommit = "0".repeat(40),
        frameworkCommit = "0".repeat(40),
        codexVersion = "0.1.0",
        entrypoint = "/usr/local/bin/opl-android-studio",
    )

    private data class TarEntry(
        val path: String,
        val type: Int,
        val data: ByteArray = byteArrayOf(),
        val linkTarget: String = "",
    )

    private data class GzipTar(val bytes: ByteArray, val expandedBytes: Long)

    private fun entry(
        path: String,
        type: Int,
        data: ByteArray = byteArrayOf(),
        linkTarget: String = "",
    ) = TarEntry(path, type, data, linkTarget)

    private fun paxRecord(key: String, value: String): ByteArray {
        val body = "$key=$value\n".toByteArray(Charsets.UTF_8)
        var length = body.size + 2
        while (true) {
            val updatedLength = length.toString().length + 1 + body.size
            if (updatedLength == length) break
            length = updatedLength
        }
        return "$length ".toByteArray(Charsets.US_ASCII) + body
    }

    private fun gzipTar(vararg entries: TarEntry): GzipTar {
        val uncompressed = buildTarBytes(*entries)
        val compressed = ByteArrayOutputStream()
        GZIPOutputStream(compressed).use { it.write(uncompressed) }
        return GzipTar(compressed.toByteArray(), uncompressed.size.toLong())
    }

    private fun zstdTar(vararg entries: TarEntry): GzipTar {
        val uncompressed = buildTarBytes(*entries)
        val compressed = ByteArrayOutputStream()
        ZstdOutputStream(compressed).use { it.write(uncompressed) }
        return GzipTar(compressed.toByteArray(), uncompressed.size.toLong())
    }

    private fun buildTarBytes(vararg entries: TarEntry): ByteArray {
        val tar = ByteArrayOutputStream()
        entries.forEach { entry ->
            val header = ByteArray(512)
            putText(header, 0, 100, entry.path)
            putOctal(header, 100, 8, 0b110100100)
            putOctal(header, 108, 8, 0)
            putOctal(header, 116, 8, 0)
            putOctal(header, 124, 12, entry.data.size.toLong())
            putOctal(header, 136, 12, 0)
            for (index in 148..155) header[index] = ' '.code.toByte()
            header[156] = entry.type.toByte()
            putText(header, 157, 100, entry.linkTarget)
            putText(header, 257, 6, "ustar\u0000")
            putText(header, 263, 2, "00")
            val checksum = header.sumOf { it.toInt() and 0xff }
            val checksumField = "%06o\u0000 ".format(checksum)
            putText(header, 148, 8, checksumField)
            tar.write(header)
            tar.write(entry.data)
            val padding = (512 - entry.data.size % 512) % 512
            repeat(padding) { tar.write(0) }
        }
        repeat(1024) { tar.write(0) }
        return tar.toByteArray()
    }

    private fun putText(buffer: ByteArray, offset: Int, length: Int, value: String) {
        val bytes = value.toByteArray(Charsets.UTF_8)
        require(bytes.size <= length)
        bytes.copyInto(buffer, offset)
    }

    private fun putOctal(buffer: ByteArray, offset: Int, length: Int, value: Long) {
        val digits = "%0${length - 1}o".format(value)
        putText(buffer, offset, length, "$digits\u0000")
    }

    private companion object {
        const val REGULAR_FILE = '0'.code
        const val SYMBOLIC_LINK = '2'.code
        const val DIRECTORY = '5'.code
        const val PAX_LOCAL = 'x'.code
    }
}
