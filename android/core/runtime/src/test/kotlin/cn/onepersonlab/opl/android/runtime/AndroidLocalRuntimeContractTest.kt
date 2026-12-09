package cn.onepersonlab.opl.android.runtime

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AndroidLocalRuntimeContractTest {
    @Test
    fun gracefulRestartMatchesHeadlessExit75Contract() {
        assertEquals(75, AndroidLocalRuntimeManager.GRACEFUL_RESTART_EXIT_CODE)
        assertTrue(AndroidLocalRuntimeManager.isGracefulRestartExit(75, stoppingByUser = false))
        assertFalse(AndroidLocalRuntimeManager.isGracefulRestartExit(75, stoppingByUser = true))
        assertFalse(AndroidLocalRuntimeManager.isGracefulRestartExit(0, stoppingByUser = false))
        assertFalse(AndroidLocalRuntimeManager.isGracefulRestartExit(1, stoppingByUser = false))
        assertFalse(AndroidLocalRuntimeManager.isGracefulRestartExit(null, stoppingByUser = false))
    }

    @Test
    fun supervisorRedirectsWatchdogIoAndPropagatesStudioExitCode() {
        val script = AndroidLocalRuntimeManager.STUDIO_SUPERVISOR
        assertTrue(script.contains("</dev/null >/dev/null 2>&1 &"))
        assertTrue(script.contains("watchdog_pid=$!"))
        assertTrue(script.contains("rc=$?"))
        assertTrue(script.contains("exit \"\${rc}\"") || script.contains("exit \"\$rc\""))
    }

    @Test
    fun exportsUnifiedFourWayXdgAndDshGuestDirectoryContract() {
        val env = AndroidLocalRuntimeManager.buildGuestDirectoryEnvironment("/data")
        assertEquals("/data", env["HOME"])
        assertEquals("/data/.config", env["XDG_CONFIG_HOME"])
        assertEquals("/data/.local/share", env["XDG_DATA_HOME"])
        assertEquals("/data/.local/state", env["XDG_STATE_HOME"])
        assertEquals("/data/.cache", env["XDG_CACHE_HOME"])
        assertEquals("/data/.dsh", env["DSH_HOME"])
        assertEquals("/data/.local/state/opl/runtime", env["OPL_RUNTIME_ROOT"])
        assertEquals("/data/.local/state/opl/runtime/current/opl", env["OPL_FRAMEWORK_UPDATE_TARGET_ROOT"])
        assertTrue(".config" in AndroidLocalRuntimeManager.GUEST_XDG_SUBDIRS)
        assertTrue(".local/share" in AndroidLocalRuntimeManager.GUEST_XDG_SUBDIRS)
        assertTrue(".local/state/opl/runtime" in AndroidLocalRuntimeManager.GUEST_XDG_SUBDIRS)
        assertTrue(".cache" in AndroidLocalRuntimeManager.GUEST_XDG_SUBDIRS)
        assertTrue(".dsh" in AndroidLocalRuntimeManager.GUEST_XDG_SUBDIRS)
    }

    @Test
    fun debouncesAutomaticRemoteReconnectOnNetworkHandover() {
        assertTrue(AndroidLocalRuntimeManager.shouldTriggerDebouncedReconnect(10_000L, 0L))
        assertFalse(AndroidLocalRuntimeManager.shouldTriggerDebouncedReconnect(12_000L, 10_000L))
        assertFalse(AndroidLocalRuntimeManager.shouldTriggerDebouncedReconnect(14_999L, 10_000L))
        assertTrue(AndroidLocalRuntimeManager.shouldTriggerDebouncedReconnect(15_000L, 10_000L))
    }
}
