package cn.onepersonlab.opl.android.runtime

import android.content.Context

/** Process-wide owner shared by the UI shell, import flow, and keep-alive service. */
object LocalRuntimeOwner {
    @Volatile
    private var instance: AndroidLocalRuntimeManager? = null

    fun manager(context: Context): AndroidLocalRuntimeManager {
        instance?.let { return it }
        return synchronized(this) {
            instance ?: AndroidLocalRuntimeManager(context.applicationContext).also { instance = it }
        }
    }
}
