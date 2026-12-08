package cn.onepersonlab.opl.android

import android.app.Application
import androidx.core.content.FileProvider
import cn.onepersonlab.opl.android.runtime.AndroidLocalRuntimeManager
import cn.onepersonlab.opl.android.runtime.LocalRuntimeOwner

/** Keeps the runtime owner and self-updater process-scoped across activities and notifications. */
class OplApplication : Application() {
    val runtimeManager: AndroidLocalRuntimeManager by lazy(LazyThreadSafetyMode.SYNCHRONIZED) {
        LocalRuntimeOwner.manager(applicationContext)
    }

    val appUpdater: OplAppUpdater by lazy(LazyThreadSafetyMode.SYNCHRONIZED) {
        OplAppUpdater(
            context = applicationContext,
            currentVersionName = BuildConfig.VERSION_NAME,
            currentVersionCode = BuildConfig.VERSION_CODE.toLong(),
            debugBuild = BuildConfig.DEBUG,
            apkUriProvider = { apk ->
                FileProvider.getUriForFile(applicationContext, "${BuildConfig.APPLICATION_ID}.files", apk)
            },
        ).also { updater ->
            Thread({ runCatching { updater.cleanupCache() } }, "opl-app-updater-cleanup").apply {
                isDaemon = true
                start()
            }
        }
    }
}
