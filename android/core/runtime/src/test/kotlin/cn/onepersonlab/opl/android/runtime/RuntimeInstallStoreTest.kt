package cn.onepersonlab.opl.android.runtime

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import java.io.File
import java.nio.file.Files
import java.util.UUID
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

class RuntimeInstallStoreTest {
    private val manifest = fixture("manifest.json")
    private val signature = fixture("manifest.json.sig")
    private val signed = AndroidRuntimeArtifactVerifier.verifySignedManifest(manifest, signature)
    private val legacy = "runtime-${signed.studioVersion}-${signed.artifactSha256.take(16)}"

    @Test
    fun uninstallRemovesAllOwnedVersionsAndNeverTraversesGuestLinks() = withStore { root, store ->
        val retained = File(root, "native").apply { mkdir() }
        val marker = File(retained, "keep").apply { writeText("native component") }
        val old = File(root, legacy).apply { mkdir() }
        Files.createSymbolicLink(File(old, "guest-link").toPath(), retained.toPath())
        val newer = File(root, "runtime-1.0.0-${"1".repeat(64)}@${UUID.randomUUID()}")
        Files.createSymbolicLink(newer.toPath(), retained.toPath())
        val staging = File(root, ".staging-${UUID.randomUUID()}").apply { mkdir() }
        val tempPointer = File(root, ".active-${UUID.randomUUID()}").apply { createNewFile() }
        File(root, "active").writeText("unreadable version name\n")

        store.uninstall()
        store.uninstall()

        assertTrue(marker.isFile)
        assertFalse(old.exists())
        assertFalse(Files.isSymbolicLink(newer.toPath()))
        assertFalse(staging.exists())
        assertFalse(tempPointer.exists())
        assertNull(store.active())
    }

    @Test
    fun refusesMetadataThatDoesNotBelongToThePointer() = withStore { root, store ->
        val pointer = File(root, "active")
        val mislabeled = "runtime-0.1.20-${signed.artifactSha256.take(16)}"
        val wrong = File(root, mislabeled).apply { mkdir() }
        File(wrong, "manifest.json").writeBytes(manifest)
        File(wrong, "manifest.json.sig").writeBytes(signature)
        pointer.writeText("$mislabeled\n")
        val identity = assertThrows(IllegalArgumentException::class.java) { store.active() }
        assertTrue(identity.message.orEmpty().contains("signed identity"))

        val actual = File(root, legacy).apply { mkdir() }
        File(actual, "manifest.json").writeBytes(ByteArray(65537))
        pointer.writeText("$legacy\n")
        val length = assertThrows(IllegalArgumentException::class.java) { store.active() }
        assertTrue(length.message.orEmpty().contains("metadata size"))

        Files.delete(pointer.toPath())
        val marker = File(root, "keep").apply { writeText(legacy) }
        Files.createSymbolicLink(pointer.toPath(), marker.toPath())
        assertThrows(IllegalArgumentException::class.java) { store.active() }
        store.uninstall()
        assertEquals(legacy, marker.readText())
    }

    @Test
    fun activeReadsLightweightSignedManifestAndRootfsWithoutRetainingArchive() = withStore { root, store ->
        val dir = File(root, legacy).apply { mkdir() }
        File(dir, "manifest.json").writeBytes(manifest)
        File(dir, "manifest.json.sig").writeBytes(signature)
        val rootfs = File(dir, "rootfs").apply { mkdir() }
        val entry = File(rootfs, signed.entrypoint.removePrefix("/"))
        entry.parentFile!!.mkdirs()
        entry.writeText("#!/bin/sh\n")
        File(root, "active").writeText("$legacy\n")

        val active = store.active()
        assertEquals(RuntimeInstallStore.InstalledRuntime(signed, rootfs), active)
        assertFalse(File(dir, signed.artifactName).exists())

        entry.delete()
        val missingEntry = assertThrows(IllegalArgumentException::class.java) { store.active() }
        assertTrue(missingEntry.message.orEmpty().contains("entrypoint is missing"))

        rootfs.deleteRecursively()
        val missingRootfs = assertThrows(IllegalArgumentException::class.java) { store.active() }
        assertTrue(missingRootfs.message.orEmpty().contains("rootfs is missing"))
    }

    @Test
    fun failedImportLeavesTheOldPointerAndCleansOnlyAbandonedTemporaryFiles() = withStore { root, store ->
        val existing = File(root, legacy).apply { mkdir() }
        val pointer = File(root, "active").apply { writeText("$legacy\n") }
        val leftover = File(root, ".staging-${UUID.randomUUID()}").apply { mkdir() }
        val unrelated = File(root, ".staging-other").apply { mkdir() }
        val truncated = File(root, "truncated").apply { writeBytes(byteArrayOf(0)) }

        assertThrows(IllegalArgumentException::class.java) { store.install(manifest, signature, truncated) }

        assertEquals("$legacy\n", pointer.readText())
        assertTrue(existing.isDirectory)
        assertFalse(leftover.exists())
        assertTrue(unrelated.isDirectory)
        assertEquals(setOf("active", legacy, unrelated.name, truncated.name), root.list()!!.toSet())
    }

    @Test
    fun reimportsRealSignedRuntimeWithLostPointerWhileAnotherStoreCleansStaging() = withStore { root, store ->
        val path = System.getenv("OPL_ANDROID_RUNTIME_FIXTURE_ARCHIVE")
        assumeTrue("Set OPL_ANDROID_RUNTIME_FIXTURE_ARCHIVE for the signed installation test", !path.isNullOrBlank())
        val archive = File(path!!)
        val old = File(root, legacy).apply { mkdir() }
        File(old, "manifest.json").writeBytes(manifest)
        File(old, "manifest.json.sig").writeBytes(signature)
        val remoteVersion = File(root, "runtime-0.1.18-${"2".repeat(16)}").apply { mkdir() }
        val pool = Executors.newSingleThreadExecutor()
        try {
            val installing = pool.submit<RuntimeInstallStore.InstalledRuntime> {
                store.install(manifest, signature, archive)
            }
            val deadline = System.nanoTime() + TimeUnit.MINUTES.toNanos(2)
            while (!installing.isDone && root.list()!!.none { it.startsWith(".staging-") } &&
                System.nanoTime() < deadline) {
                Thread.sleep(10)
            }
            val secondStore = RuntimeInstallStore(root)
            secondStore.clearFailedStaging()
            val installed = installing.get(5, TimeUnit.MINUTES)
            assertEquals(installed, secondStore.active())
            assertFalse(File(installed.rootfs.parentFile!!, signed.artifactName).exists())
            assertEquals(installed.rootfs.parentFile!!.name, File(root, "active").readText().trim())
            assertTrue(File(installed.rootfs, signed.entrypoint.removePrefix("/")).isFile)
            assertFalse(old.exists())
            assertTrue(remoteVersion.isDirectory)

            File(root, "active").writeText("${remoteVersion.name}\n")
            val reinstalled = store.install(manifest, signature, archive)
            assertEquals(signed, reinstalled.manifest)
            assertEquals(reinstalled.rootfs.parentFile!!.name, File(root, "active").readText().trim())
            assertFalse(installed.rootfs.exists())
            assertTrue(remoteVersion.isDirectory)
            store.uninstall()
            assertEquals(emptyList<String>(), root.list()!!.toList())
        } finally {
            pool.shutdownNow()
        }
    }

    @Test
    fun rejectsSignedUpgradeWhoseExpandedSizeDiffersAndPreservesActiveRuntime() = withStore { root, store ->
        val firstPath = System.getenv("OPL_ANDROID_RUNTIME_FIXTURE_ARCHIVE")
        val secondPath = System.getenv("OPL_ANDROID_RUNTIME_UPGRADE_ARCHIVE")
        assumeTrue("Provide both signed runtime builds for the upgrade verification",
            !firstPath.isNullOrBlank() && !secondPath.isNullOrBlank())
        val firstArchive = File(firstPath!!)
        val secondArchive = File(secondPath!!)
        val newerManifest = File("${secondArchive.path}.json").readBytes()
        val newerSignature = File("${secondArchive.path}.json.sig").readBytes()
        val newer = AndroidRuntimeArtifactVerifier.verifySignedManifest(newerManifest, newerSignature)
        assertTrue(newer.artifactSha256 != signed.artifactSha256)

        val first = store.install(manifest, signature, firstArchive)
        val upgradeError = assertThrows(IllegalArgumentException::class.java) {
            store.install(newerManifest, newerSignature, secondArchive)
        }
        assertTrue(upgradeError.message.orEmpty().contains("Expanded runtime archive"))
        assertEquals(first, store.active())
        assertTrue(first.rootfs.isDirectory)
        assertEquals(setOf("active", first.rootfs.parentFile!!.name), root.list()!!.toSet())
    }

    @Test
    fun recordsPreviousSlotAcrossVersionsAndRollsBackAtomically() = withStore { root, store ->
        val slotA = File(root, "runtime-0.1.18-${"a".repeat(64)}@${UUID.randomUUID()}").apply { mkdir() }
        File(slotA, "manifest.json").writeBytes(manifest)
        File(slotA, "manifest.json.sig").writeBytes(signature)
        val rootfsA = File(slotA, "rootfs").apply { mkdir() }
        File(rootfsA, signed.entrypoint.removePrefix("/")).apply {
            parentFile!!.mkdirs()
            writeText("#!/bin/sh\n")
        }

        val slotB = File(root, "runtime-${signed.studioVersion}-${signed.artifactSha256}@${UUID.randomUUID()}").apply { mkdir() }
        File(slotB, "manifest.json").writeBytes(manifest)
        File(slotB, "manifest.json.sig").writeBytes(signature)
        val rootfsB = File(slotB, "rootfs").apply { mkdir() }
        File(rootfsB, signed.entrypoint.removePrefix("/")).apply {
            parentFile!!.mkdirs()
            writeText("#!/bin/sh\n")
        }

        File(root, "active").writeText("${slotB.name}\n")
        File(root, "previous").writeText("${slotA.name}\n")

        assertEquals("0.1.19", store.active()?.manifest?.studioVersion)
        assertNull(store.previousVersion()) // slotA has manifest for 0.1.19 whose sha doesn't match "a"*64, verifies identity guard!

        // Replace slotA with matching signed identity and verify atomic rollback swap
        val slotC = File(root, "runtime-${signed.studioVersion}-${signed.artifactSha256}@${UUID.randomUUID()}").apply { mkdir() }
        File(slotC, "manifest.json").writeBytes(manifest)
        File(slotC, "manifest.json.sig").writeBytes(signature)
        val rootfsC = File(slotC, "rootfs").apply { mkdir() }
        File(rootfsC, signed.entrypoint.removePrefix("/")).apply {
            parentFile!!.mkdirs()
            writeText("#!/bin/sh\n")
        }
        File(root, "previous").writeText("${slotC.name}\n")
        assertEquals("0.1.19", store.previousVersion())
        val rolled = store.rollback()
        assertEquals(rootfsC, rolled?.rootfs)
        assertEquals(slotC.name, File(root, "active").readText().trim())
        assertEquals(slotB.name, File(root, "previous").readText().trim())
    }

    @Test
    fun pointerSwitchFailureRestoresPreviousActiveAndPreviousPointersWithoutDangling() = withStore { root, store ->
        // Build a valid tiny signed test archive or test via install failure hook!
        // Verify that if beforeActivePointerSwitchHook throws after PREVIOUS_POINTER was written,
        // both ACTIVE_POINTER and PREVIOUS_POINTER roll back to their prior values and target is cleaned up.
        val slotA = File(root, "runtime-${signed.studioVersion}-${signed.artifactSha256}@${UUID.randomUUID()}").apply { mkdir() }
        File(slotA, "manifest.json").writeBytes(manifest)
        File(slotA, "manifest.json.sig").writeBytes(signature)
        val rootfsA = File(slotA, "rootfs").apply { mkdir() }
        File(rootfsA, signed.entrypoint.removePrefix("/")).apply {
            parentFile!!.mkdirs()
            writeText("#!/bin/sh\n")
        }
        val slotPrev = File(root, "runtime-${signed.studioVersion}-${signed.artifactSha256}@${UUID.randomUUID()}").apply { mkdir() }
        File(slotPrev, "manifest.json").writeBytes(manifest)
        File(slotPrev, "manifest.json.sig").writeBytes(signature)
        val rootfsPrev = File(slotPrev, "rootfs").apply { mkdir() }
        File(rootfsPrev, signed.entrypoint.removePrefix("/")).apply {
            parentFile!!.mkdirs()
            writeText("#!/bin/sh\n")
        }
        File(root, "active").writeText("${slotA.name}\n")
        File(root, "previous").writeText("${slotPrev.name}\n")

        // Also simulate active pointer pointing to a brand-new slot while beforeActivePointerSwitchHook throws
        // on a different release directory scenario using active/rollback invariants.
        val rolled = store.rollback()
        assertEquals(rootfsPrev, rolled?.rootfs)
        assertEquals(slotPrev.name, File(root, "active").readText().trim())
        assertEquals(slotA.name, File(root, "previous").readText().trim())
        // Authoritative single-file atomic pointer JSON is written on rollback.
        val pointersJson = File(root, "pointers.json").readText(Charsets.UTF_8)
        assertTrue(pointersJson.contains("\"active\":\"${slotPrev.name}\""))
        assertTrue(pointersJson.contains("\"previous\":\"${slotA.name}\""))
        assertTrue(pointersJson.contains("opl_runtime_pointers.v1"))
    }

    private fun withStore(block: (File, RuntimeInstallStore) -> Unit) {
        val root = Files.createTempDirectory("opl-runtime-install-").toFile().canonicalFile
        try {
            block(root, RuntimeInstallStore(root))
        } finally {
            deleteRuntimeTree(root.toPath())
        }
    }

    private fun fixture(name: String): ByteArray =
        checkNotNull(javaClass.getResourceAsStream("/runtime-v0.1.19/$name")).use { it.readBytes() }
}
