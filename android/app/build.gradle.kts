import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.android)
    alias(libs.plugins.kotlin.compose)
}

fun computeAndroidVersionCode(versionName: String, fallback: Int): Int {
    val match = Regex("^v?(\\d+)\\.(\\d+)\\.(\\d+)(?:-([0-9A-Za-z.-]+))?$")
        .matchEntire(versionName.trim()) ?: return fallback
    val major = match.groupValues[1].toIntOrNull() ?: return fallback
    val minor = match.groupValues[2].toIntOrNull() ?: return fallback
    val patch = match.groupValues[3].toIntOrNull() ?: return fallback
    val preRaw = match.groupValues[4]
    val preOffset = if (preRaw.isEmpty()) {
        99
    } else {
        val parts = preRaw.lowercase().split('.')
        val num = parts.getOrNull(1)?.toIntOrNull() ?: 0
        when (parts.first()) {
            "alpha" -> 10 + num.coerceIn(0, 19)
            "beta" -> 30 + num.coerceIn(0, 39)
            "rc" -> 70 + num.coerceIn(0, 28)
            else -> 50
        }
    }
    return major * 1_000_000 + minor * 10_000 + patch * 100 + preOffset
}

fun parsePackageJsonSemver(rawJson: String?): String? {
    if (rawJson.isNullOrBlank()) return null
    val raw = Regex(""""version"\s*:\s*"([^"]+)"""").find(rawJson)?.groupValues?.getOrNull(1)?.trim()
    return raw?.takeIf { Regex("""^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$""").matches(it) }
}

val packageJsonSemver = parsePackageJsonSemver(
    providers.fileContents(rootProject.layout.projectDirectory.file("../package.json")).asText.orNull,
) ?: "1.0.0"
val envAndroidVersionName = providers.environmentVariable("OPL_ANDROID_VERSION_NAME").orNull?.trim()?.takeIf { it.isNotEmpty() }
val resolvedVersionName = envAndroidVersionName ?: packageJsonSemver
val defaultFallbackVersionCode = computeAndroidVersionCode(packageJsonSemver, 1_000_099)
val envAndroidVersionCode = providers.environmentVariable("OPL_ANDROID_VERSION_CODE").orNull?.trim()?.toIntOrNull()
val resolvedVersionCode = envAndroidVersionCode ?: computeAndroidVersionCode(resolvedVersionName, defaultFallbackVersionCode)

val signingStore = providers.environmentVariable("OPL_ANDROID_RELEASE_KEYSTORE").orNull?.let(::file)
val signingPassword = providers.environmentVariable("OPL_ANDROID_RELEASE_STORE_PASSWORD").orNull
val signingAlias = providers.environmentVariable("OPL_ANDROID_RELEASE_KEY_ALIAS").orNull
val signingKeyPassword = providers.environmentVariable("OPL_ANDROID_RELEASE_KEY_PASSWORD").orNull
val releaseSigningReady = signingStore?.isFile == true && !signingPassword.isNullOrEmpty() &&
    !signingAlias.isNullOrEmpty() && !signingKeyPassword.isNullOrEmpty()

android {
    namespace = "cn.onepersonlab.opl.android"
    compileSdk = 35

    defaultConfig {
        applicationId = "cn.onepersonlab.opl"
        minSdk = 29
        targetSdk = 35
        versionCode = resolvedVersionCode
        versionName = resolvedVersionName
        ndk.abiFilters += "arm64-v8a"
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }

    signingConfigs {
        if (releaseSigningReady) {
            create("release") {
                storeFile = signingStore
                storePassword = signingPassword
                keyAlias = signingAlias
                keyPassword = signingKeyPassword
            }
        }
    }

    buildTypes {
        getByName("release") {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro",
            )
            if (releaseSigningReady) signingConfig = signingConfigs.getByName("release")
        }
    }

    packaging {
        jniLibs.useLegacyPackaging = true
    }

    buildFeatures {
        buildConfig = true
        compose = true
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_11
        targetCompatibility = JavaVersion.VERSION_11
    }
}

kotlin {
    compilerOptions.jvmTarget.set(JvmTarget.JVM_11)
}

dependencies {
    implementation(project(":core:runtime"))
    implementation(libs.androidx.activity.compose)
    implementation(libs.androidx.material3)
    implementation("androidx.core:core-ktx:1.13.1")
    implementation(libs.zxing.core)
    testImplementation(libs.junit)
}
