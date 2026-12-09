package cn.onepersonlab.opl.android

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test

class OplAppUpdaterTest {
    @Test
    fun parsesAtomTagsAndExpandedAssetsForAndroidRelease() {
        val xml = """
            <feed>
              <entry><link href="https://github.com/gaofeng21cn/one-person-lab-app/releases/tag/v1.0.1"/></entry>
              <entry><link href="https://github.com/gaofeng21cn/one-person-lab-app/releases/tag/android-v1.0.1-beta.2"/></entry>
            </feed>
        """.trimIndent()
        val tags = OplAppUpdater.parseAtomReleaseTags(xml, OplAppUpdater.REPO)
        assertEquals(listOf("v1.0.1", "android-v1.0.1-beta.2"), tags)

        val html = """
            <a href="/gaofeng21cn/one-person-lab-app/releases/download/android-v1.0.1-beta.2/OnePersonLab-Android-arm64.apk">apk</a>
            <a href="/gaofeng21cn/one-person-lab-app/releases/download/android-v1.0.1-beta.2/Android-SHA256SUMS.txt">sums</a>
        """.trimIndent()
        val names = OplAppUpdater.parseExpandedAssetNames(html, OplAppUpdater.REPO, "android-v1.0.1-beta.2")
        assertTrue("OnePersonLab-Android-arm64.apk" in names)
        assertTrue("Android-SHA256SUMS.txt" in names)
    }

    @Test
    fun parsesSemVerIncludingAndroidPrefixAndDetectsNewerBeta() {
        val v1 = OplSemVer.parse("1.0.1-beta.1")
        val v2 = OplSemVer.parse("android-v1.0.1-beta.2")
        val v10 = OplSemVer.parse("android-v1.0.1-beta.10")
        val vRc = OplSemVer.parse("1.0.1-rc.1")
        val vStable = OplSemVer.parse("1.0.1")
        assertNotNull(v1)
        assertNotNull(v2)
        assertNotNull(v10)
        assertNotNull(vRc)
        assertNotNull(vStable)
        assertTrue(v2!! > v1!!)
        assertTrue(v10!! > v2)
        assertTrue(vRc!! > v10)
        assertTrue(vStable!! > vRc)
        assertEquals("1.0.1-beta.10", OplAppUpdater.formatVersion(v10))
        assertTrue(OplAppUpdater.isCandidateNewer(v2, "1.0.1-beta.2", v10, "android-v1.0.1-beta.10"))
        assertFalse(OplAppUpdater.isCandidateNewer(v10, "1.0.1-beta.10", v2, "android-v1.0.1-beta.2"))

        val urls = OplAppUpdater.candidateChecksumUrls(
            downloadBaseUrl = "${OplAppUpdater.MIRROR_BASE_URL}/app-releases",
            fallbackDownloadBaseUrl = "${OplAppUpdater.MIRROR_BASE_URL}/app-releases/download",
            tag = "android-v1.0.1-beta.4",
            checksumFile = "Android-SHA256SUMS.txt",
        )
        assertEquals(2, urls.size)
        assertTrue(urls[0].endsWith("/app-releases/android-v1.0.1-beta.4/Android-SHA256SUMS.txt"))
        assertTrue(urls[1].endsWith("/app-releases/download/android-v1.0.1-beta.4/Android-SHA256SUMS.txt"))
    }

    @Test
    fun parsesChecksumsAndEnforcesHttpsAllowlist() {
        val sha = "a".repeat(64)
        val parsed = OplAppUpdater.parseChecksumFromText("$sha  OnePersonLab-Android-arm64.apk\n", "OnePersonLab-Android-arm64.apk")
        assertEquals(sha, parsed)

        OplAppUpdater.requireAllowlistedHttpsUrl("https://github.com/gaofeng21cn/one-person-lab-app/releases")
        OplAppUpdater.requireAllowlistedHttpsUrl("https://objects.githubusercontent.com/foo")
        OplAppUpdater.requireAllowlistedHttpsUrl("https://dl.medopl.com/app-releases/android-v1.0.1-beta.3/OnePersonLab-Android-arm64.apk")
        assertTrue(
            OplAppUpdater.sourceLabelForUrl("https://dl.medopl.com/app-releases/android-v1.0.1-beta.3/OnePersonLab-Android-arm64.apk")
                .contains("dl.medopl.com"),
        )
        assertEquals(
            "GitHub Releases",
            OplAppUpdater.sourceLabelForUrl("https://github.com/gaofeng21cn/one-person-lab-app/releases/download/android-v1.0.1-beta.3/OnePersonLab-Android-arm64.apk"),
        )
    }

    @Test
    fun cachesDeterministicContentSecurityPolicyPerOriginAndHtmlDigest() {
        val html = "<html><head><script>window.__OPL=1;</script></head><body></body></html>".toByteArray()
        val first = studioContentSecurityPolicy("http://127.0.0.1:46779", 46779, html)
        val second = studioContentSecurityPolicy("http://127.0.0.1:46779", 46779, html)
        assertEquals(first, second)
        assertTrue(first.contains("'sha256-"))
    }

    @Test
    fun parsesCarrierChannelPointerAndSelectsDefaultChannelFromVersion() {
        assertEquals(
            cn.onepersonlab.opl.android.runtime.OplUpdateChannel.CANARY,
            cn.onepersonlab.opl.android.runtime.OplUpdateChannel.defaultForInstalledVersion("1.0.1-beta.4"),
        )
        assertEquals(
            cn.onepersonlab.opl.android.runtime.OplUpdateChannel.STABLE,
            cn.onepersonlab.opl.android.runtime.OplUpdateChannel.defaultForInstalledVersion("1.0.2"),
        )
        val sha = "c".repeat(64)
        val json = """
            {
              "schema": "opl_channel_manifest.v1",
              "channel": "canary",
              "snapshot_id": "2026-12-09T06-00-00Z-canary",
              "android_carrier": {
                "display_version": "1.0.1-beta.5",
                "release_tag": "android-v1.0.1-beta.5",
                "apk_asset": "OnePersonLab-Android-arm64.apk",
                "apk_sha256": "sha256:$sha",
                "mirror_base_path": "/app-releases/android-v1.0.1-beta.5",
                "prerelease": true
              }
            }
        """.trimIndent().toByteArray(Charsets.UTF_8)
        val canary = cn.onepersonlab.opl.android.runtime.OplUpdateChannelStore.parseAndroidCarrierPointer(
            json,
            cn.onepersonlab.opl.android.runtime.OplUpdateChannel.CANARY,
        )
        assertNotNull(canary)
        assertEquals("1.0.1-beta.5", canary?.displayVersion)
        assertEquals(sha, canary?.apkSha256)
        val stableRejected = cn.onepersonlab.opl.android.runtime.OplUpdateChannelStore.parseAndroidCarrierPointer(
            json,
            cn.onepersonlab.opl.android.runtime.OplUpdateChannel.STABLE,
        )
        assertEquals(null, stableRejected)
    }

    @Test
    fun localDefaultBuildConfigVersionAlignsWithRootPackageJsonSemVer() {
        val parsed = OplSemVer.parse(BuildConfig.VERSION_NAME)
        assertNotNull("BuildConfig.VERSION_NAME (${BuildConfig.VERSION_NAME}) must be valid SemVer", parsed)
        if (System.getenv("OPL_ANDROID_VERSION_NAME").isNullOrBlank()) {
            val rootPkg = listOf(java.io.File("../../package.json"), java.io.File("../package.json"))
                .firstOrNull { it.isFile }
            assertNotNull("Root package.json must be readable from :app unit tests", rootPkg)
            val pkgVer = Regex(""""version"\s*:\s*"([^"]+)"""").find(rootPkg!!.readText())?.groupValues?.getOrNull(1)
            assertEquals(pkgVer, BuildConfig.VERSION_NAME)
            assertEquals(1_000_099, BuildConfig.VERSION_CODE)
        }
    }

    @Test
    fun ranksEpoch1AboveLegacyCalendarBacklogAndPrefersNewerMirrorOverLaggingChannel() {
        val vEpoch1Ga = requireNotNull(OplSemVer.parse("v1.0.2"))
        val vEpoch1Beta = requireNotNull(OplSemVer.parse("android-v1.0.1-beta.6"))
        val vLegacyCal = requireNotNull(OplSemVer.parse("v26.12.5"))
        val vEpoch0 = requireNotNull(OplSemVer.parse("v0.5.0"))
        assertTrue("Epoch-1 GA must outrank legacy 26.x calendar release", vEpoch1Ga > vLegacyCal)
        assertTrue("Epoch-1 beta must outrank legacy 26.x calendar release", vEpoch1Beta > vLegacyCal)
        assertTrue("Epoch-1 must outrank 0.x", vEpoch1Ga > vEpoch0)

        val calendarBacklog = (1..10).map { "v26.12.$it" }
        val feedTags = calendarBacklog + listOf("android-v1.0.1-beta.6", "v1.0.2")
        val prioritizedCanary = OplAppUpdater.prioritizeCarrierTags(feedTags, includePrereleases = true)
        assertEquals("v1.0.2", prioritizedCanary[0].second)
        assertEquals("android-v1.0.1-beta.6", prioritizedCanary[1].second)

        val prioritizedStable = OplAppUpdater.prioritizeCarrierTags(feedTags, includePrereleases = false)
        assertEquals("v1.0.2", prioritizedStable[0].second)
        assertFalse(prioritizedStable.any { it.second.contains("beta") })

        val channelLagging = requireNotNull(OplSemVer.parse("1.0.1-beta.4")) to OplAppReleaseInfo(
            tag = "android-v1.0.1-beta.4",
            version = "1.0.1-beta.4",
            assetName = OplAppUpdater.EXPECTED_ASSET,
            downloadUrl = "${OplAppUpdater.MIRROR_BASE_URL}/app-releases/android-v1.0.1-beta.4/${OplAppUpdater.EXPECTED_ASSET}",
            sizeBytes = 0L,
            expectedSha256 = "a".repeat(64),
            notes = "",
            prerelease = true,
        )
        val mirrorNewer = vEpoch1Ga to OplAppReleaseInfo(
            tag = "v1.0.2",
            version = "1.0.2",
            assetName = OplAppUpdater.EXPECTED_ASSET,
            downloadUrl = "${OplAppUpdater.MIRROR_BASE_URL}/app-releases/v1.0.2/${OplAppUpdater.EXPECTED_ASSET}",
            sizeBytes = 0L,
            expectedSha256 = "b".repeat(64),
            notes = "",
            prerelease = false,
        )
        val picked = OplAppUpdater.selectPreferredCarrierCandidate(channelLagging, mirrorNewer, isChannelRollbackPin = false)
        assertEquals("v1.0.2", picked?.second?.tag)

        val pinned = OplAppUpdater.selectPreferredCarrierCandidate(channelLagging, mirrorNewer, isChannelRollbackPin = true)
        assertEquals("android-v1.0.1-beta.4", pinned?.second?.tag)
    }
}
