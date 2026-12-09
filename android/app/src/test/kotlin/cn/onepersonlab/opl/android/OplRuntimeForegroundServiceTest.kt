package cn.onepersonlab.opl.android

import cn.onepersonlab.opl.android.runtime.LocalRuntimeStatus
import org.junit.Assert.assertEquals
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

    @Test
    fun stopsRuntimeOnDestroyOnlyWhenNotExplicitOrFinishing() {
        assertTrue(
            OplRuntimeForegroundService.shouldStopRuntimeOnDestroy(
                finishing = false,
                explicitStopRequested = false,
                status = LocalRuntimeStatus.RUNNING,
            ),
        )
        assertFalse(
            OplRuntimeForegroundService.shouldStopRuntimeOnDestroy(
                finishing = true,
                explicitStopRequested = false,
                status = LocalRuntimeStatus.RUNNING,
            ),
        )
        assertFalse(
            OplRuntimeForegroundService.shouldStopRuntimeOnDestroy(
                finishing = false,
                explicitStopRequested = true,
                status = LocalRuntimeStatus.RUNNING,
            ),
        )
        assertFalse(
            OplRuntimeForegroundService.shouldStopRuntimeOnDestroy(
                finishing = false,
                explicitStopRequested = false,
                status = LocalRuntimeStatus.VERIFIED,
            ),
        )
    }

    @Test
    fun retainsRemoteStatusNotificationTextBetweenHeartbeats() {
        assertEquals(
            "本机内核正在运行（支持全屏工作台与跨设备远控）",
            OplRuntimeForegroundService.resolveRunningNotificationText(null),
        )
        assertEquals(
            "本机内核运行中 · 跨设备远控在线",
            OplRuntimeForegroundService.resolveRunningNotificationText("本机内核运行中 · 跨设备远控在线"),
        )
    }
}
