import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.android)
    alias(libs.plugins.kotlin.compose)
}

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
        versionCode = 2
        versionName = "1.0.1-beta.2"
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
