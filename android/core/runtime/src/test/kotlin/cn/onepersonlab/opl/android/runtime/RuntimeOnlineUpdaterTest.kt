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
              <entry><link href="https://github.com/gaofeng21cn/opl-link-android/releases/tag/android-runtime-v0.1.19"/></entry>
            </feed>
        """.trimIndent()
        assertEquals(
            listOf("android-runtime-v0.1.19"),
            RuntimeOnlineUpdater.parseAtomReleaseTags(xml, "gaofeng21cn/opl-link-android"),
        )

        val html = """
            <a href="/gaofeng21cn/opl-link-android/releases/download/android-runtime-v0.1.19/opl-studio-android-0.1.19-linux-arm64.tar.gz">archive</a>
            <a href="/gaofeng21cn/opl-link-android/releases/download/android-runtime-v0.1.19/opl-studio-android-0.1.19-linux-arm64.tar.gz.json">json</a>
            <a href="/gaofeng21cn/opl-link-android/releases/download/android-runtime-v0.1.19/opl-studio-android-0.1.19-linux-arm64.tar.gz.json.sig">sig</a>
        """.trimIndent()
        val names = RuntimeOnlineUpdater.parseExpandedAssetNames(html, "gaofeng21cn/opl-link-android", "android-runtime-v0.1.19")
        assertTrue("opl-studio-android-0.1.19-linux-arm64.tar.gz" in names)
        assertTrue("opl-studio-android-0.1.19-linux-arm64.tar.gz.json" in names)
        assertTrue("opl-studio-android-0.1.19-linux-arm64.tar.gz.json.sig" in names)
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
    fun allowsOfficialGithubAndMirrorHttpsOriginsOnly() {
        assertTrue(RuntimeOnlineUpdater.isAllowlistedUrl("https://github.com/gaofeng21cn/one-person-lab-app/releases/download/android-v1.0.1-beta.3/opl-studio-android-0.1.21-linux-arm64.tar.zst"))
        assertTrue(RuntimeOnlineUpdater.isAllowlistedUrl("https://dl.medopl.com/app-releases/android-v1.0.1-beta.3/opl-studio-android-0.1.21-linux-arm64.tar.zst"))
        assertFalse(RuntimeOnlineUpdater.isAllowlistedUrl("http://dl.medopl.com/android/opl-studio-android-0.1.20-linux-arm64.tar.gz"))
        assertFalse(RuntimeOnlineUpdater.isAllowlistedUrl("https://evil.example.com/runtime.tar.gz"))
    }
}
