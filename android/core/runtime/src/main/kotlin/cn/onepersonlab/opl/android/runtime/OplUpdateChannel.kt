package cn.onepersonlab.opl.android.runtime

import android.content.Context
import java.util.Locale

enum class OplUpdateChannel(
    val id: String,
    val titleZh: String,
    val includePrereleases: Boolean,
) {
    STABLE(
        id = "stable",
        titleZh = "稳定通道 (Stable)",
        includePrereleases = false,
    ),
    CANARY(
        id = "canary",
        titleZh = "预览通道 (Canary)",
        includePrereleases = true,
    );

    companion object {
        fun fromId(raw: String?, fallback: OplUpdateChannel = STABLE): OplUpdateChannel =
            when (raw?.trim()?.lowercase(Locale.ROOT)) {
                "canary", "preview", "beta", "nightly" -> CANARY
                "stable", "ga", "release" -> STABLE
                else -> fallback
            }

        fun defaultForInstalledVersion(versionName: String): OplUpdateChannel =
            if (versionName.trim().contains('-')) CANARY else STABLE
    }
}

data class AndroidCarrierChannelPointer(
    val channel: OplUpdateChannel,
    val snapshotId: String,
    val displayVersion: String,
    val releaseTag: String,
    val apkAsset: String,
    val apkSha256: String,
    val mirrorBasePath: String,
    val prerelease: Boolean,
    val isRollbackPin: Boolean = false,
)

data class AndroidRuntimeChannelPointer(
    val channel: OplUpdateChannel,
    val snapshotId: String,
    val studioVersion: String,
    val releaseTag: String,
    val archiveAsset: String,
    val archiveSha256: String,
    val manifestAsset: String,
    val signatureAsset: String,
    val signatureNamespace: String,
    val mirrorBasePath: String,
    val prerelease: Boolean,
    val isRollbackPin: Boolean = false,
)

object OplUpdateChannelStore {
    private const val PREFS_NAME = "opl_update_prefs"
    private const val KEY_CHANNEL = "update_channel"
    private const val MANIFEST_SCHEMA = "opl_channel_manifest.v1"
    private const val MAX_CHANNEL_MANIFEST_BYTES = 256 * 1024
    private val HEX64_RE = Regex("^[0-9a-f]{64}$")

    fun read(context: Context, currentVersionName: String): OplUpdateChannel {
        val defaultChannel = OplUpdateChannel.defaultForInstalledVersion(currentVersionName)
        val stored = runCatching {
            context.applicationContext
                .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                .getString(KEY_CHANNEL, null)
        }.getOrNull()
        return OplUpdateChannel.fromId(stored, fallback = defaultChannel)
    }

    fun write(context: Context, channel: OplUpdateChannel) {
        runCatching {
            context.applicationContext
                .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                .edit()
                .putString(KEY_CHANNEL, channel.id)
                .apply()
        }
    }

    fun normalizeSha256Hex(raw: String?): String? {
        val trimmed = raw?.trim()?.lowercase(Locale.ROOT) ?: return null
        val hex = trimmed.removePrefix("sha256:")
        return hex.takeIf { HEX64_RE.matches(it) }
    }

    fun parseAndroidCarrierPointer(
        manifestBytes: ByteArray,
        requestedChannel: OplUpdateChannel,
    ): AndroidCarrierChannelPointer? = runCatching {
        val root = JsonCodec.decode(manifestBytes, MAX_CHANNEL_MANIFEST_BYTES)
        if (root["schema"]?.string != MANIFEST_SCHEMA) return null
        val snapshotId = root["snapshot_id"]?.string?.trim()?.takeIf { it.isNotEmpty() } ?: return null
        val isRollbackPin = !root["rolled_back_from"]?.string?.trim().isNullOrEmpty()
        val carrier = root["android_carrier"] as? JsonValue.Object ?: return null
        val displayVersion = carrier["display_version"]?.string?.trim()?.takeIf { it.isNotEmpty() } ?: return null
        val releaseTag = carrier["release_tag"]?.string?.trim()?.takeIf { it.isNotEmpty() } ?: return null
        val apkAsset = carrier["apk_asset"]?.string?.trim()?.takeIf { it.isNotEmpty() } ?: return null
        val apkSha256 = normalizeSha256Hex(carrier["apk_sha256"]?.string) ?: return null
        val mirrorBasePath = carrier["mirror_base_path"]?.string?.trim()?.takeIf { it.startsWith("/") } ?: return null
        val prerelease = carrier["prerelease"]?.boolean ?: displayVersion.contains('-')
        if (!requestedChannel.includePrereleases && prerelease) return null
        AndroidCarrierChannelPointer(
            channel = requestedChannel,
            snapshotId = snapshotId,
            displayVersion = displayVersion,
            releaseTag = releaseTag,
            apkAsset = apkAsset,
            apkSha256 = apkSha256,
            mirrorBasePath = mirrorBasePath.trimEnd('/'),
            prerelease = prerelease,
            isRollbackPin = isRollbackPin,
        )
    }.getOrNull()

    fun parseAndroidRuntimePointer(
        manifestBytes: ByteArray,
        requestedChannel: OplUpdateChannel,
    ): AndroidRuntimeChannelPointer? = runCatching {
        val root = JsonCodec.decode(manifestBytes, MAX_CHANNEL_MANIFEST_BYTES)
        if (root["schema"]?.string != MANIFEST_SCHEMA) return null
        val snapshotId = root["snapshot_id"]?.string?.trim()?.takeIf { it.isNotEmpty() } ?: return null
        val isRollbackPin = !root["rolled_back_from"]?.string?.trim().isNullOrEmpty()
        val runtime = root["android_runtime"] as? JsonValue.Object ?: return null
        val studioVersion = runtime["studio_version"]?.string?.trim()?.takeIf { it.isNotEmpty() } ?: return null
        val releaseTag = runtime["release_tag"]?.string?.trim()?.takeIf { it.isNotEmpty() } ?: return null
        val archiveAsset = runtime["archive_asset"]?.string?.trim()?.takeIf { it.isNotEmpty() } ?: return null
        val archiveSha256 = normalizeSha256Hex(runtime["archive_sha256"]?.string) ?: return null
        val manifestAsset = runtime["manifest_asset"]?.string?.trim()?.takeIf { it.isNotEmpty() } ?: return null
        val signatureAsset = runtime["signature_asset"]?.string?.trim()?.takeIf { it.isNotEmpty() } ?: return null
        val signatureNamespace = runtime["signature_namespace"]?.string?.trim()?.takeIf { it.isNotEmpty() }
            ?: "opl-studio-android-runtime-v1"
        val mirrorBasePath = runtime["mirror_base_path"]?.string?.trim()?.takeIf { it.startsWith("/") } ?: return null
        val prerelease = runtime["prerelease"]?.boolean
            ?: (studioVersion.contains('-') || releaseTag.contains('-'))
        if (!requestedChannel.includePrereleases && prerelease) return null
        AndroidRuntimeChannelPointer(
            channel = requestedChannel,
            snapshotId = snapshotId,
            studioVersion = studioVersion,
            releaseTag = releaseTag,
            archiveAsset = archiveAsset,
            archiveSha256 = archiveSha256,
            manifestAsset = manifestAsset,
            signatureAsset = signatureAsset,
            signatureNamespace = signatureNamespace,
            mirrorBasePath = mirrorBasePath.trimEnd('/'),
            prerelease = prerelease,
            isRollbackPin = isRollbackPin,
        )
    }.getOrNull()
}
