package cn.onepersonlab.opl.android.runtime

import android.content.Context
import java.io.File

/** The APK installer owns the executable directory for the PRoot launcher. */
object LocalNativeRuntimeFiles {
    fun ensure(context: Context): File {
        val directory = File(context.applicationInfo.nativeLibraryDir)
        for (name in listOf("libproot.so", "libloader.so", "libtalloc.so", "libandroid-shmem.so")) {
            require(File(directory, name).isFile) { "APK 缺少原生启动组件：$name" }
        }
        return directory
    }
}
