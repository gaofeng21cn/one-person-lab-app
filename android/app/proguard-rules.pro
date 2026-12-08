# Runtime components & SAF providers
-keep class cn.onepersonlab.opl.android.OplRuntimeForegroundService { *; }
-keep class cn.onepersonlab.opl.android.runtime.WorkspaceActivity { *; }
-keep class cn.onepersonlab.opl.android.runtime.RuntimeImportActivity { *; }
-keep class cn.onepersonlab.opl.android.runtime.WorkspaceDocumentsProvider { *; }
-keepclassmembers class cn.onepersonlab.opl.android.runtime.AndroidRuntimeArtifactVerifier { *; }
-keep class android.system.Os { *; }

# BouncyCastle Ed25519 verification
-keep class org.bouncycastle.crypto.** { *; }
-keep class org.bouncycastle.jcajce.** { *; }
-dontwarn org.bouncycastle.**
