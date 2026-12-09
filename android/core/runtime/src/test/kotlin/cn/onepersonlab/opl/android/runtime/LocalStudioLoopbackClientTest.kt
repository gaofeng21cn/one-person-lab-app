package cn.onepersonlab.opl.android.runtime

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class LocalStudioLoopbackClientTest {
    @Test
    fun parsesUnifiedEmbeddedLinkPayloadWithHarnessesAndDevices() {
        val raw = """
            {
              "hostMode": "embedded",
              "internet": {
                "status": "ready",
                "enabled": true
              },
              "harnesses": [
                {
                  "id": "codex",
                  "kind": "codex",
                  "name": "Codex",
                  "mode": "readwrite",
                  "online": true,
                  "enabled": true
                },
                {
                  "id": "antigravity-cli",
                  "kind": "antigravity",
                  "name": "Antigravity",
                  "mode": "readwrite",
                  "online": true,
                  "enabled": false,
                  "statusDetail": "disabled_by_user"
                }
              ],
              "devices": [
                {
                  "id": "dev-ios-1",
                  "name": "iPhone 16 Pro",
                  "lastSeenAt": "2026-12-09T00:00:00Z"
                }
              ]
            }
        """.trimIndent().toByteArray(Charsets.UTF_8)

        val parsed = LocalStudioLoopbackClient.parseRemoteDevices(JsonCodec.decode(raw))

        assertEquals("ready", parsed.status)
        assertTrue(parsed.enabled)
        assertEquals("embedded", parsed.hostMode)
        assertEquals(1, parsed.deviceCount)
        assertEquals(2, parsed.harnesses.size)
        assertEquals("codex", parsed.harnesses[0].id)
        assertTrue(parsed.harnesses[0].online)
        assertTrue(parsed.harnesses[0].enabled)
        assertEquals("antigravity-cli", parsed.harnesses[1].id)
        assertEquals("antigravity", parsed.harnesses[1].kind)
        assertFalse(parsed.harnesses[1].enabled)
        assertEquals("disabled_by_user", parsed.harnesses[1].statusDetail)
        assertEquals(1, parsed.devices.size)
        assertEquals("dev-ios-1", parsed.devices[0].id)
        assertEquals("iPhone 16 Pro", parsed.devices[0].name)
        assertTrue(parsed.devices[0].lastSeenAtMillis > 0L)
        assertNull(parsed.devices[0].connected)
        assertEquals("auto", parsed.approvalMode)
    }

    @Test
    fun parsesApprovalModeAndDeviceConnectedStatus() {
        val raw = """
            {
              "hostMode": "embedded",
              "approvalMode": "manual",
              "internet": {
                "status": "ready",
                "enabled": true
              },
              "devices": [
                {
                  "id": "dev-web-1",
                  "name": "Chrome on macOS",
                  "connected": true,
                  "lastSeenAt": "2026-12-09T01:00:00Z"
                }
              ]
            }
        """.trimIndent().toByteArray(Charsets.UTF_8)

        val parsed = LocalStudioLoopbackClient.parseRemoteDevices(JsonCodec.decode(raw))

        assertEquals("manual", parsed.approvalMode)
        assertEquals(1, parsed.devices.size)
        assertEquals(true, parsed.devices[0].connected)
    }

    @Test
    fun parsesLegacyLinkPayloadWithoutHarnessesOrDetailedDevices() {
        val raw = """
            {
              "internet": {
                "status": "account_required",
                "enabled": false,
                "reasonCode": "account_required"
              },
              "devices": []
            }
        """.trimIndent().toByteArray(Charsets.UTF_8)

        val parsed = LocalStudioLoopbackClient.parseRemoteDevices(JsonCodec.decode(raw))

        assertEquals("account_required", parsed.status)
        assertFalse(parsed.enabled)
        assertEquals("account_required", parsed.reasonCode)
        assertNull(parsed.hostMode)
        assertEquals(0, parsed.deviceCount)
        assertTrue(parsed.harnesses.isEmpty())
        assertTrue(parsed.devices.isEmpty())
    }
}
