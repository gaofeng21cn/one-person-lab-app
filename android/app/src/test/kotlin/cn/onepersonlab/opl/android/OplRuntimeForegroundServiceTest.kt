package cn.onepersonlab.opl.android

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class OplRuntimeForegroundServiceTest {
    @Test
    fun requiresThreeConsecutiveHealthFailuresBeforeStoppingRuntime() {
        assertFalse(OplRuntimeForegroundService.shouldTerminateAfterHealthFailures(0))
        assertFalse(OplRuntimeForegroundService.shouldTerminateAfterHealthFailures(1))
        assertFalse(OplRuntimeForegroundService.shouldTerminateAfterHealthFailures(2))
        assertTrue(OplRuntimeForegroundService.shouldTerminateAfterHealthFailures(3))
        assertTrue(OplRuntimeForegroundService.shouldTerminateAfterHealthFailures(4))
    }

    @Test
    fun triggersRemoteHeartbeatEveryFourthHealthyTick() {
        assertFalse(OplRuntimeForegroundService.shouldRunRemoteHeartbeat(0))
        assertFalse(OplRuntimeForegroundService.shouldRunRemoteHeartbeat(1))
        assertFalse(OplRuntimeForegroundService.shouldRunRemoteHeartbeat(3))
        assertTrue(OplRuntimeForegroundService.shouldRunRemoteHeartbeat(4))
        assertTrue(OplRuntimeForegroundService.shouldRunRemoteHeartbeat(8))
    }
}
