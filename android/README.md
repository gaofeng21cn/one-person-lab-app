# One Person Lab Android

Standalone fullscreen Android edition of [One Person Lab](https://github.com/gaofeng21cn/one-person-lab-app) (`cn.onepersonlab.opl`), running the signed Linux ARM64 OPL App Core (`opl-studio`) locally inside Android's app sandbox.

## Capabilities

- **100% Fullscreen Studio WebUI**: Automatically boots the verified local runtime and enters the fullscreen `opl-studio` workbench with proper edge-to-edge safe-area & soft-keyboard insets.
- **Unobtrusive Native Control Sheet**: Draggable edge pill and notification actions provide kernel restart/stop, 1-tap APK + runtime dual OTA updates with atomic rollback, SAF `/projects` workspace import/export, unified OPL Link pairing with per-harness (`Codex` + `Antigravity`) remote switches and paired-device revocation, and sanitized runtime logs.
- **On-Device Engine Stack & Unified Link Host**: PRoot with cached `seccomp-bpf` hardware acceleration, `--link2symlink` emulation, live DNS synchronization, `NODE_COMPILE_CACHE`, foreground keep-alive (`WAKE_LOCK` + `WIFI_MODE_FULL_LOW_LATENCY`), dual backends (**Codex** + **native `agy` CLI (OPL Gateway L1)** with automatic `embedded_gemini_l2` fallback), bundled Full-parity seed (8 official capability packages: 7 Domain Agents + media catalog, `officecli`, `rtk`, `uv`, `rg`, `fd`, `jq`), and in-process `@one-person-lab/opl-link-host` embedding (`OPL_LINK_HOST_PLATFORM=android`) matching Desktop OPL Fleet Bridge and Cloud WebUI capabilities.
- **Companion Separation**: Pure remote-control companion duties live in the sibling [OPL Link](https://github.com/gaofeng21cn/opl-link) repository (consolidating Android companion `cn.onepersonlab.opl.link`), which can remotely control this Android device or desktop hosts via `link.medopl.com`.

## Installation & OTA Channels

- **Distribution**: Signed release APKs (`OnePersonLab-Android-arm64.apk`) and signed Linux ARM64 Zstd runtimes (`opl-studio-android-<version>-linux-arm64.tar.zst{,.json,.json.sig}`, backward-compatible with legacy `.tar.gz`) are distributed via **`https://dl.medopl.com` Hong Kong edge cache first (with HTTP `Range` resumable downloads)** and automatic **GitHub Releases (`android-v*`)** fallback.
- **Android Sideload Checklist**:
  1. Enable **Install unknown apps** when prompted by the in-app OTA installer (`REQUEST_INSTALL_PACKAGES`).
  2. Disable **Battery optimization** for `One Person Lab` (via Control Sheet -> 后台保活白名单) so background local tasks and `link.medopl.com` remote access stay alive.
  3. Grant **Notifications** if desired for foreground status indicator.
- **OTA Verification**: APK downloads enforce HTTPS allowlists, HTTP `Range` resume integrity, `Android-SHA256SUMS.txt`, and pinned signing-certificate SHA-256; Linux ARM64 runtime downloads enforce single-pass Zstd/Gzip SHA-256 + pinned Ed25519 SSHSIG verification and atomic rollback (`active` / `previous` pointers).

## Local Build & Test

```bash
export JAVA_HOME=/opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home
export ANDROID_HOME=/opt/homebrew/share/android-commandlinetools

cd android
./gradlew :core:runtime:testDebugUnitTest :app:testDebugUnitTest :app:assembleDebug
python3 scripts/check-apk.py app/build/outputs/apk/debug/app-debug.apk
```
