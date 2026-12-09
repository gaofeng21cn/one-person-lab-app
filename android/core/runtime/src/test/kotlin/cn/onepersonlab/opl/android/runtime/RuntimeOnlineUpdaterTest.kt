package cn.onepersonlab.opl.android.runtime

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class RuntimeOnlineUpdaterTest {
    @Test
    fun parsesRuntimeTagsAndExpandedAssetsFromAtomFallback() {
        val xml = """
            <feed>
              <entry><link href="https://github.com/gaofeng21cn/one-person-lab-app/releases/tag/v1.0.1"/></entry>
              <entry><link href="https://github.com/gaofeng21cn/one-person-lab-app/releases/tag/android-v1.0.1-beta.5"/></entry>
            </feed>
        """.trimIndent()
        assertEquals(
            listOf("v1.0.1", "android-v1.0.1-beta.5"),
            RuntimeOnlineUpdater.parseAtomReleaseTags(xml, RuntimeOnlineUpdater.PRIMARY_REPO),
        )
        assertFalse("gaofeng21cn/opl-link-android" in RuntimeOnlineUpdater.REPOS)

        val html = """
            <a href="/gaofeng21cn/one-person-lab-app/releases/download/android-v1.0.1-beta.5/opl-studio-android-0.1.23-linux-arm64.tar.zst">archive</a>
            <a href="/gaofeng21cn/one-person-lab-app/releases/download/android-v1.0.1-beta.5/opl-studio-android-0.1.23-linux-arm64.tar.zst.json">json</a>
            <a href="/gaofeng21cn/one-person-lab-app/releases/download/android-v1.0.1-beta.5/opl-studio-android-0.1.23-linux-arm64.tar.zst.json.sig">sig</a>
        """.trimIndent()
        val names = RuntimeOnlineUpdater.parseExpandedAssetNames(html, RuntimeOnlineUpdater.PRIMARY_REPO, "android-v1.0.1-beta.5")
        assertTrue("opl-studio-android-0.1.23-linux-arm64.tar.zst" in names)
        assertTrue("opl-studio-android-0.1.23-linux-arm64.tar.zst.json" in names)
        assertTrue("opl-studio-android-0.1.23-linux-arm64.tar.zst.json.sig" in names)
    }

    @Test
    fun comparesStudioSemVerProperly() {
        assertTrue(RuntimeOnlineUpdater.compareStudioVersion("0.1.20", "0.1.19") > 0)
        assertTrue(RuntimeOnlineUpdater.compareStudioVersion("0.1.21-beta.10", "0.1.21-beta.2") > 0)
        assertTrue(RuntimeOnlineUpdater.compareStudioVersion("0.1.21-beta.2", "0.1.21-beta.10") < 0)
        assertTrue(RuntimeOnlineUpdater.compareStudioVersion("0.1.21", "0.1.21-beta.10") > 0)
        assertTrue(RuntimeOnlineUpdater.compareStudioVersion("0.1.21-rc.1", "0.1.21-beta.10") > 0)
        assertEquals(0, RuntimeOnlineUpdater.compareStudioVersion("0.1.19", "0.1.19"))
    }

    @Test
    fun prefersZstdArchiveAndValidatesContentRangeAndMirrorLabels() {
        assertEquals(
            "opl-studio-android-0.1.21-linux-arm64.tar.zst",
            RuntimeOnlineUpdater.selectPreferredArchiveName(
                listOf(
                    "opl-studio-android-0.1.21-linux-arm64.tar.gz",
                    "opl-studio-android-0.1.21-linux-arm64.tar.zst",
                ),
            ),
        )
        assertEquals(
            "opl-studio-android-0.1.20-linux-arm64.tar.gz",
            RuntimeOnlineUpdater.selectPreferredArchiveName(
                listOf("opl-studio-android-0.1.20-linux-arm64.tar.gz"),
            ),
        )

        assertTrue(RuntimeOnlineUpdater.isValidContentRangeStart("bytes 1024-2047/2048", 1024L, 2048L))
        assertTrue(RuntimeOnlineUpdater.isValidContentRangeStart("bytes 1024-2047/*", 1024L, 2048L))
        assertFalse(RuntimeOnlineUpdater.isValidContentRangeStart("bytes 512-2047/2048", 1024L, 2048L))
        assertFalse(RuntimeOnlineUpdater.isValidContentRangeStart("bytes 1024-2047/4096", 1024L, 2048L))
        assertFalse(RuntimeOnlineUpdater.isValidContentRangeStart(null, 1024L, 2048L))

        assertTrue(
            RuntimeOnlineUpdater.sourceLabelForUrl("https://dl.medopl.com/app-releases/android-v1.0.1-beta.3/opl-studio-android-0.1.21-linux-arm64.tar.zst")
                .contains("dl.medopl.com"),
        )
        assertEquals(
            "GitHub Releases",
            RuntimeOnlineUpdater.sourceLabelForUrl("https://github.com/gaofeng21cn/one-person-lab-app/releases/download/android-v1.0.1-beta.3/opl-studio-android-0.1.21-linux-arm64.tar.zst"),
        )
    }

    @Test
    fun prioritizesUnifiedLatestTagsAheadOfLargeBacklogOfBetaTags() {
        val tags = listOf("v1.0.2", "v1.0.1") + (10 downTo 1).map { "android-v1.0.1-beta.$it" }
        val prioritized = RuntimeOnlineUpdater.prioritizeFeedTags(tags)
        assertEquals("v1.0.2", prioritized.first())
        assertTrue("v1.0.2" in prioritized)
        assertTrue("v1.0.1" in prioritized)
        assertTrue("android-v1.0.1-beta.10" in prioritized)
    }

    @Test
    fun allowsOfficialGithubAndMirrorHttpsOriginsOnly() {
        assertTrue(RuntimeOnlineUpdater.isAllowlistedUrl("https://github.com/gaofeng21cn/one-person-lab-app/releases/download/android-v1.0.1-beta.3/opl-studio-android-0.1.21-linux-arm64.tar.zst"))
        assertTrue(RuntimeOnlineUpdater.isAllowlistedUrl("https://dl.medopl.com/app-releases/android-v1.0.1-beta.3/opl-studio-android-0.1.21-linux-arm64.tar.zst"))
        assertFalse(RuntimeOnlineUpdater.isAllowlistedUrl("http://dl.medopl.com/android/opl-studio-android-0.1.20-linux-arm64.tar.gz"))
        assertFalse(RuntimeOnlineUpdater.isAllowlistedUrl("https://evil.example.com/runtime.tar.gz"))
    }

    @Test
    fun parsesChannelRuntimePointerAndEnforcesStablePrereleaseGate() {
        val sha = "b".repeat(64)
        val canaryJson = """
            {
              "schema": "opl_channel_manifest.v1",
              "channel": "canary",
              "snapshot_id": "2026-12-09T06-00-00Z-canary",
              "android_runtime": {
                "studio_version": "0.1.22-beta.1",
                "release_tag": "android-v1.0.1-beta.5",
                "archive_asset": "opl-studio-android-0.1.22-beta.1-linux-arm64.tar.zst",
                "archive_sha256": "sha256:$sha",
                "manifest_asset": "opl-studio-android-0.1.22-beta.1-linux-arm64.tar.zst.json",
                "signature_asset": "opl-studio-android-0.1.22-beta.1-linux-arm64.tar.zst.json.sig",
                "signature_namespace": "opl-studio-android-runtime-v1",
                "mirror_base_path": "/app-releases/android-v1.0.1-beta.5",
                "prerelease": true
              }
            }
        """.trimIndent().toByteArray(Charsets.UTF_8)

        val canaryPointer = OplUpdateChannelStore.parseAndroidRuntimePointer(canaryJson, OplUpdateChannel.CANARY)
        assertEquals("0.1.22-beta.1", canaryPointer?.studioVersion)
        assertEquals(sha, canaryPointer?.archiveSha256)
        assertEquals("/app-releases/android-v1.0.1-beta.5", canaryPointer?.mirrorBasePath)
        assertEquals(null, OplUpdateChannelStore.parseAndroidRuntimePointer(canaryJson, OplUpdateChannel.STABLE))

        val stableJson = """
            {
              "schema": "opl_channel_manifest.v1",
              "channel": "stable",
              "snapshot_id": "2026-12-09T06-00-00Z-stable",
              "android_runtime": {
                "studio_version": "1.0.2",
                "release_tag": "v1.0.2",
                "archive_asset": "opl-studio-android-1.0.2-linux-arm64.tar.zst",
                "archive_sha256": "sha256:$sha",
                "manifest_asset": "opl-studio-android-1.0.2-linux-arm64.tar.zst.json",
                "signature_asset": "opl-studio-android-1.0.2-linux-arm64.tar.zst.json.sig",
                "mirror_base_path": "/app-releases/v1.0.2",
                "prerelease": false
              }
            }
        """.trimIndent().toByteArray(Charsets.UTF_8)
        val stablePointer = OplUpdateChannelStore.parseAndroidRuntimePointer(stableJson, OplUpdateChannel.STABLE)
        assertEquals("1.0.2", stablePointer?.studioVersion)
        assertEquals("opl-studio-android-runtime-v1", stablePointer?.signatureNamespace)

        assertFalse(RuntimeOnlineUpdater.isPrereleaseVersionOrTag("v1.0.2"))
        assertFalse(RuntimeOnlineUpdater.isPrereleaseVersionOrTag("android-runtime-v0.1.19"))
        assertTrue(RuntimeOnlineUpdater.isPrereleaseVersionOrTag("android-v1.0.1-beta.4"))
        assertTrue(RuntimeOnlineUpdater.isPrereleaseVersionOrTag("0.1.22-rc.1"))
    }

    @Test
    fun preventsRuntimeVersionDowngradeAndHonorsRollbackPins() {
        assertTrue(RuntimeOnlineUpdater.compareStudioVersion("1.0.2", "0.1.22") > 0)
        assertTrue(RuntimeOnlineUpdater.compareStudioVersion("1.0.0", "26.12.5") > 0)
        assertFalse(
            RuntimeOnlineUpdater.isAlreadyInstalledOrNotNewer(
                installedSha256 = "a".repeat(64),
                installedVersion = "0.1.22",
                candidateSha256 = "b".repeat(64),
                candidateVersion = "1.0.2",
            ),
        )
        // Downgrade candidate (0.1.22 when 1.0.2 is already active) must be marked alreadyInstalled=true
        assertTrue(
            RuntimeOnlineUpdater.isAlreadyInstalledOrNotNewer(
                installedSha256 = "b".repeat(64),
                installedVersion = "1.0.2",
                candidateSha256 = "a".repeat(64),
                candidateVersion = "0.1.22",
            ),
        )
        // Same version with different SHA (hotfix rebuild) remains upgradable
        assertFalse(
            RuntimeOnlineUpdater.isAlreadyInstalledOrNotNewer(
                installedSha256 = "a".repeat(64),
                installedVersion = "1.0.2",
                candidateSha256 = "c".repeat(64),
                candidateVersion = "1.0.2",
            ),
        )

        val sha = "d".repeat(64)
        val rolledJson = """
            {
              "schema": "opl_channel_manifest.v1",
              "channel": "stable",
              "snapshot_id": "2026-12-09T05-00-00Z-s1",
              "rolled_back_from": "2026-12-09T08-00-00Z-s2",
              "android_runtime": {
                "studio_version": "1.0.1",
                "release_tag": "v1.0.1",
                "archive_asset": "opl-studio-android-1.0.1-linux-arm64.tar.zst",
                "archive_sha256": "sha256:$sha",
                "manifest_asset": "opl-studio-android-1.0.1-linux-arm64.tar.zst.json",
                "signature_asset": "opl-studio-android-1.0.1-linux-arm64.tar.zst.json.sig",
                "signature_namespace": "opl-studio-android-runtime-v1",
                "mirror_base_path": "/app-releases/v1.0.1",
                "prerelease": false
              }
            }
        """.trimIndent().toByteArray(Charsets.UTF_8)
        val rolledPointer = OplUpdateChannelStore.parseAndroidRuntimePointer(rolledJson, OplUpdateChannel.STABLE)
        assertTrue(rolledPointer?.isRollbackPin == true)
    }
}
