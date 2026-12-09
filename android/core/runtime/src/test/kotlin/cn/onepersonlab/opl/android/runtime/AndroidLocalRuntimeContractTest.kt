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
}
