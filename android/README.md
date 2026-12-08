# One Person Lab Android

Standalone fullscreen Android edition of [One Person Lab](https://github.com/gaofeng21cn/one-person-lab-app) (`cn.onepersonlab.opl`), running the signed Linux ARM64 OPL App Core (`opl-studio`) locally inside Android's app sandbox.

## Capabilities

- **100% Fullscreen Studio WebUI**: Automatically boots the verified local runtime and enters the fullscreen `opl-studio` workbench with proper edge-to-edge safe-area & soft-keyboard insets.
- **Unobtrusive Native Control Sheet**: Draggable edge pill and notification actions provide kernel restart/stop, APK + runtime dual OTA updates with atomic rollback, SAF `/projects` workspace import/export, OPL Link remote pairing, and sanitized runtime logs.
- **On-Device Engine Stack**: PRoot with `seccomp-bpf` hardware acceleration, `--link2symlink` emulation, live DNS synchronization, `NODE_COMPILE_CACHE`, foreground keep-alive (`WAKE_LOCK` + `WIFI_MODE_FULL_LOW_LATENCY`), and dual backends (**Codex** + **Antigravity / `agy`**).
- **Companion Separation**: Pure remote-control companion duties live in the sibling [OPL Link Android](https://github.com/gaofeng21cn/opl-link-android) (`cn.onepersonlab.opl.link`) repository, which can remotely control this Android device or desktop hosts via `link.medopl.com`.

## Local Build & Test

```bash
export JAVA_HOME=/opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home
export ANDROID_HOME=/opt/homebrew/share/android-commandlinetools

cd android
./gradlew :core:runtime:testDebugUnitTest :app:testDebugUnitTest :app:assembleDebug
python3 scripts/check-apk.py app/build/outputs/apk/debug/app-debug.apk
```
