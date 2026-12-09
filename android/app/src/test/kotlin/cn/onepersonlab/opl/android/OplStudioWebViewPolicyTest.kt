package cn.onepersonlab.opl.android

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.net.URI

class OplStudioWebViewPolicyTest {
    @Test
    fun allowsOnlySafeExternalHttpsAndMailtoLinks() {
        assertTrue(StudioWebNavigationPolicy.isSafeExternalBrowserUrl("https://github.com/gaofeng21cn/one-person-lab-app"))
        assertTrue(StudioWebNavigationPolicy.isSafeExternalBrowserUrl("https://docs.medopl.com/guide?a=1#section"))
        assertTrue(StudioWebNavigationPolicy.isSafeExternalBrowserUrl("mailto:support@medopl.com"))

        assertFalse(StudioWebNavigationPolicy.isSafeExternalBrowserUrl(null))
        assertFalse(StudioWebNavigationPolicy.isSafeExternalBrowserUrl("   "))
        assertFalse(StudioWebNavigationPolicy.isSafeExternalBrowserUrl("http://example.com"))
        assertFalse(StudioWebNavigationPolicy.isSafeExternalBrowserUrl("javascript:alert(1)"))
        assertFalse(StudioWebNavigationPolicy.isSafeExternalBrowserUrl("file:///etc/passwd"))
        assertFalse(StudioWebNavigationPolicy.isSafeExternalBrowserUrl("content://com.example/item"))
        assertFalse(StudioWebNavigationPolicy.isSafeExternalBrowserUrl("intent://scan/#Intent;end"))
        assertFalse(StudioWebNavigationPolicy.isSafeExternalBrowserUrl("data:text/plain,hello"))
        assertFalse(StudioWebNavigationPolicy.isSafeExternalBrowserUrl("blob:http://127.0.0.1:45335/abc"))
        assertFalse(StudioWebNavigationPolicy.isSafeExternalBrowserUrl("https://user:pass@example.com/"))
        assertFalse(StudioWebNavigationPolicy.isSafeExternalBrowserUrl("https://localhost/admin"))
        assertFalse(StudioWebNavigationPolicy.isSafeExternalBrowserUrl("https://127.0.0.1:45335/"))
        assertFalse(StudioWebNavigationPolicy.isSafeExternalBrowserUrl("https://[::1]/"))
        assertFalse(StudioWebNavigationPolicy.isSafeExternalBrowserUrl("https://sub.localhost/"))
        assertFalse(StudioWebNavigationPolicy.isSafeExternalBrowserUrl("https://0.0.0.0/"))
    }

    @Test
    fun allowsSameOriginFramesAndWorkersInContentSecurityPolicy() {
        val html = "<html><head><script>window.__boot=1;</script></head><body></body></html>".toByteArray(Charsets.UTF_8)
        val policy = studioContentSecurityPolicy("http://127.0.0.1:45335", 45335, html)
        assertTrue(policy.contains("default-src 'none'"))
        assertTrue(policy.contains("frame-src 'self' http://127.0.0.1:45335"))
        assertTrue(policy.contains("worker-src 'self' blob:"))
        assertTrue(policy.contains("media-src 'self' blob: data:"))
        assertTrue(policy.contains("object-src 'none'"))
        assertTrue(policy.contains("frame-ancestors 'none'"))
        assertTrue(policy.contains("'sha256-"))
    }

    @Test
    fun resolvesDownloadFileNamesSafelyFromHeadersUrlAndMime() {
        assertEquals(
            "report v1.md",
            StudioWebDownloadPolicy.resolveFileName(
                rawUrl = "http://127.0.0.1:45335/api/download",
                contentDisposition = "attachment; filename*=UTF-8''report%20v1.md",
                mimeType = "text/markdown",
            ),
        )
        val sanitized = StudioWebDownloadPolicy.resolveFileName(
            rawUrl = "http://127.0.0.1:45335/api/download",
            contentDisposition = "attachment; filename=\"../evil/output.json\"",
            mimeType = "application/json",
        )
        assertFalse(sanitized.contains('/'))
        assertFalse(sanitized.contains('\\'))
        assertTrue(sanitized.endsWith("output.json"))

        assertEquals(
            "summary 2026.csv",
            StudioWebDownloadPolicy.resolveFileName(
                rawUrl = "http://127.0.0.1:45335/api/files/summary%202026.csv?download=1",
                contentDisposition = null,
                mimeType = "text/csv",
            ),
        )
        assertEquals(
            "opl-download.pdf",
            StudioWebDownloadPolicy.resolveFileName(
                rawUrl = "blob:http://127.0.0.1:45335/550e8400-e29b-41d4-a716-446655440000",
                contentDisposition = null,
                mimeType = "application/pdf",
            ),
        )
    }

    @Test
    fun parsesDataUrisAndEnforcesSizeLimit() {
        val base64 = StudioWebDownloadPolicy.parseDataUri("data:text/plain;charset=utf-8;base64,SGVsbG8=")
        assertNotNull(base64)
        assertEquals("text/plain", base64!!.mimeType)
        assertArrayEquals("Hello".toByteArray(Charsets.UTF_8), base64.bytes)

        val plain = StudioWebDownloadPolicy.parseDataUri("data:application/json,%7B%22ok%22%3Atrue%7D")
        assertNotNull(plain)
        assertEquals("application/json", plain!!.mimeType)
        assertArrayEquals("{\"ok\":true}".toByteArray(Charsets.UTF_8), plain.bytes)

        assertNull(StudioWebDownloadPolicy.parseDataUri("data:text/plain;base64,SGVsbG8=", maxBytes = 4))
        assertNull(StudioWebDownloadPolicy.parseDataUri("http://127.0.0.1:45335/not-data"))
    }

    @Test
    fun validatesLocalAndBlobDownloadOrigins() {
        val origin = URI("http://127.0.0.1:45335")
        assertTrue(StudioWebDownloadPolicy.isLocalDownloadUrl("http://127.0.0.1:45335/files/out.png", origin))
        assertFalse(StudioWebDownloadPolicy.isLocalDownloadUrl("http://127.0.0.1:45336/files/out.png", origin))
        assertFalse(StudioWebDownloadPolicy.isLocalDownloadUrl("https://127.0.0.1:45335/files/out.png", origin))

        assertTrue(
            StudioWebDownloadPolicy.isAllowedBlobUrl(
                "blob:http://127.0.0.1:45335/550e8400-e29b-41d4-a716-446655440000",
                "http://127.0.0.1:45335",
            ),
        )
        assertFalse(
            StudioWebDownloadPolicy.isAllowedBlobUrl(
                "blob:https://evil.example/550e8400",
                "http://127.0.0.1:45335",
            ),
        )
    }
}
