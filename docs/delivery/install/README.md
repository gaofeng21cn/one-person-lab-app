<p align="center">
  <strong>English</strong> | <a href="./README.zh-CN.md">中文</a>
</p>

# One Person Lab Installation &amp; Quick-Start Guide

Pick where you want to work in 30 seconds—no need to learn the release pipeline before launching your first research, clinical, grant, presentation, book, or science-video project:

| Scenario | Recommended surface | Carrier &amp; download entry | Visual tutorial &amp; deck |
| --- | --- | --- | --- |
| **Zero-install browser workspace** | **OPL Cloud** | Launch directly at [`cloud.medopl.com`](https://cloud.medopl.com) (online workspaces, unified Gateway &amp; cross-device continuation) | Instant web entry |
| **Apple Silicon Mac (`arm64`)** | **macOS Desktop** | Edge-accelerated `.dmg` via [`medopl.com/#clients`](https://medopl.com/#clients), GitHub Latest (**Full** recommended for first install), or Homebrew cask | [macOS Illustrated Tutorial](https://gaofeng21cn.github.io/one-person-lab-app/latest/macos-app-install/macos-app-install.html) · [PDF](https://gaofeng21cn.github.io/one-person-lab-app/latest/macos-app-install/macos-app-install-detailed-guide.pdf) · [16:9 Slides PPTX](https://gaofeng21cn.github.io/one-person-lab-app/latest/macos-app-install/macos-app-install-slides.pptx) |
| **Windows 11 (`x64`) PC** | **Windows Desktop** | Docker-free native `.exe` installer (**Full EXE** with pre-baked WSL2 base recommended for first install, or **Standard EXE**) | [Windows 11 Illustrated Tutorial](https://gaofeng21cn.github.io/one-person-lab-app/latest/windows-app-install/windows-app-install.html) · [PDF](https://gaofeng21cn.github.io/one-person-lab-app/latest/windows-app-install/windows-app-install-detailed-guide.pdf) |
| **Linux (`x64`) desktop or headless host** | **Linux Desktop / Built-in WebUI** | Same-tag `.deb` or rootless `.AppImage` (Standard &amp; Full) + `opl-install.sh` | See [Linux x64](#linux-x64) below |
| **Android 12+ (`arm64`) tablet / phone** | **On-Device Workbench vs. Remote Companion** | Full on-device runtime `OnePersonLab-Android-arm64.apk` + signed ARM64 Zstd runtime; or lightweight tri-platform [OPL Link](https://github.com/gaofeng21cn/opl-link) ([`link.medopl.com`](https://link.medopl.com)) | [Android Workbench Guide](../../../android/README.md) |
| **Lab server, NAS, or isolated container** | **Docker WebUI** | Independent multi-arch GHCR container line `ghcr.io/gaofeng21cn/one-person-lab-webui:stable` (`amd64` / `arm64`) | [Docker WebUI Illustrated Tutorial](https://gaofeng21cn.github.io/one-person-lab-app/latest/docker-webui-install/docker-webui-install.html) · [PDF](https://gaofeng21cn.github.io/one-person-lab-app/latest/docker-webui-install/docker-webui-install-detailed-guide.pdf) |
| **CLI &amp; runtime daemon only** | **Headless Base** | OPL Framework Base (`opld` + `opl` CLI) without the GUI App | [OPL Framework Getting Started](https://github.com/gaofeng21cn/one-person-lab#getting-started) |

## Your First 3 Minutes After Launch

1. **Automatic 3-item readiness check**: On first launch, OPL checks your working directory, local assistant, and model access read-only—reusing any existing local Codex configuration and native thread history automatically.
2. **One-login OPL Gateway**: Open **Settings → Account &amp; Models → Account &amp; Access** and sign in with your OPL Gateway email and password (bound automatically to `gateway.medopl.com`, with optional standalone API Key mode).
3. **Switch among 7 Specialist Foundry Agents**: Open **Software Center** in the primary sidebar to manage official Foundry Agents and capability packages, then switch the composer pill from **Daily Work** to **Med Auto Science**, **Med Auto Practice**, **Med Auto Grant**, **Med Auto Cast**, **OPL SlideForge**, **OPL Book Forge**, or **OPL Meta Agent** to drive de-identified materials into human-auditable deliverables.

## Choosing `Full` vs. `Standard`

`Standard` and `Full` are Desktop **offline payload densities**, not separate update channels:

- **Prefer `Full` for a first install**: macOS arm64 (`Full` DMG), Windows x64 (`Full` EXE + pre-baked `opl-wsl-base-x64.tar.zst` WSL2 base), and Linux x64 (`Full` AppImage) embed Base and official Package seeds on the same release tag, dramatically cutting first-launch online downloads (sign-in, online models, and updates still use network access).
- **Use `Standard` for fast links or upgrades**: Smaller download that fetches modules on first run; both `Full` and `Standard` share the exact same 4-layer modular OTA and **Software Center → Updates** path afterward. Docker WebUI maintains independent versions and GHCR `:stable` pointers.

On macOS arm64, both Standard and Full bundle the identical Studio-native DeepSeek Harness Computer Use integration (`@deepseek-ai/dsh-cua-mcp` and `@deepseek-ai/dsh-cua-macos`) without any separate external archive download, exposing identical dynamic Codex injection (`dsh_cua` with `required=false`, defaulting to per-app `elicit` consent with an optional unattended `allow` toggle) and macOS Accessibility / Screen Recording TCC controls.

## Current Stable Release Artifacts

Each Stable version maps to one GitHub Release and one `v<version>` tag. Public download portals and installers prioritize the `dl.medopl.com` Hong Kong edge mirror and fall back seamlessly to GitHub Releases while enforcing identical byte-size and SHA-256 verification:

- **macOS arm64**: `One-Person-Lab-<version>-mac-arm64.dmg` (Standard) and `One-Person-Lab-Full-<version>-mac-arm64.dmg` (Full);
- **Linux x64**: `One-Person-Lab-<version>-linux-x64.deb`, `One-Person-Lab-<version>-linux-x64.AppImage`, and `One-Person-Lab-Full-<version>-linux-x64.AppImage`;
- **Windows x64**: `One-Person-Lab-<version>-win-x64.exe`, `One-Person-Lab-Full-<version>-win-x64.exe`, and `opl-wsl-base-x64.tar.zst`;
- **Android 12+ ARM64**: `OnePersonLab-Android-arm64.apk` and `opl-studio-android-<version>-linux-arm64.tar.zst` (with `.json` and `.json.sig` manifests);
- **Verification &amp; updater manifests**: `opl-install.sh`, component and Desktop platform manifests, and platform updater metadata.

[Open MedOPL Mirror Downloads](https://medopl.com/#clients) · [Open GitHub Latest Release](https://github.com/gaofeng21cn/one-person-lab-app/releases/latest)

> **Evidence boundary**: Presence of an asset on the Release proves that the public carrier contains those exact digest-locked bytes; installation, first launch, WSL2/Framework runtime readiness, and live model connectivity require readback from the target machine.

## macOS arm64

For a first macOS install, download `One-Person-Lab-Full-<version>-mac-arm64.dmg` from [`medopl.com/#clients`](https://medopl.com/#clients) or the Latest Release (if Full is still appending right after a new tag cut, refresh shortly).

Homebrew users on a fast connection can install Standard in two lines:

```bash
brew install --cask gaofeng21cn/one-person-lab/one-person-lab
open -a "One Person Lab"
```

When installing the ~1 GB Full cask (`one-person-lab-full`), Homebrew's single-stream `curl` may stall or drop with `curl: (18) Transferred a partial file`. Prefer [`medopl.com/#clients`](https://medopl.com/#clients) (`dl.medopl.com` edge mirror, identical SHA-256), or pre-fetch into Homebrew's cache with `aria2c` before running `brew install` (Homebrew still enforces the exact Cask SHA-256):

```bash
CACHE="$(brew --cache --cask gaofeng21cn/one-person-lab/one-person-lab-full)"
URL="https://github.com/gaofeng21cn/one-person-lab-app/releases/download/v<version>/One-Person-Lab-Full-<version>-mac-arm64.dmg"
aria2c -c -x 8 -s 8 -d "$(dirname "$CACHE")" -o "$(basename "$CACHE")" "$URL"
brew install --cask gaofeng21cn/one-person-lab/one-person-lab-full
```

Follow the visual step-by-step walkthrough and training deck:

- [macOS Illustrated Tutorial (Web)](https://gaofeng21cn.github.io/one-person-lab-app/latest/macos-app-install/macos-app-install.html)
- [Detailed PDF Manual](https://gaofeng21cn.github.io/one-person-lab-app/latest/macos-app-install/macos-app-install-detailed-guide.pdf) · [16:9 Training Slides (PPTX)](https://gaofeng21cn.github.io/one-person-lab-app/latest/macos-app-install/macos-app-install-slides.pptx)

Direct macOS Release installation queries the GitHub Release API anonymously first; if rate-limited (HTTP 403), it falls back to `gh api` only when a local authenticated `gh` CLI session exists for `github.com`, never switching tags or skipping digest verification.

## Linux x64

Linux uses the `.deb` or `.AppImage` and verified `opl-install.sh` from the same Stable tag (`--linux-format auto|appimage|deb`):

```bash
# Debian / Ubuntu (prefers .deb, automatically selects rootless AppImage when dpkg is absent)
./opl-install.sh --desktop --standard --no-open

# Rootless Standard AppImage on any Linux x86_64 distribution (Fedora, Arch, openSUSE, etc.)
./opl-install.sh --desktop --standard --linux-format appimage --no-open

# Linux x64 Full AppImage with embedded offline seeds
./opl-install.sh --desktop --full --no-open
```

To serve the same Desktop through its built-in browser mode on a headless host:

```bash
./opl-install.sh --webui --standard --no-open
```

On first launch, Linux Desktop also provisions the user-level `systemd --user` `opl-link-host.service` daemon so OPL Link stays reachable when the desktop window is closed.

## Windows 11 x64

Windows Desktop requires **no** Docker Desktop. Download `One-Person-Lab-Full-<version>-win-x64.exe` (recommended first install) or `One-Person-Lab-<version>-win-x64.exe` from [`medopl.com/#clients`](https://medopl.com/#clients) or the Latest Release and verify against the published digest:

- [Windows 11 x64 Illustrated Tutorial (Web)](https://gaofeng21cn.github.io/one-person-lab-app/latest/windows-app-install/windows-app-install.html)
- [Windows 11 Detailed PDF Manual](https://gaofeng21cn.github.io/one-person-lab-app/latest/windows-app-install/windows-app-install-detailed-guide.pdf)

## Docker WebUI

For lab workstations, NAS appliances, cloud VMs, or container isolation, use `ghcr.io/gaofeng21cn/one-person-lab-webui:stable` (`:latest` is an explicit Preview choice and is never selected silently by ordinary installs or scheduled auto-updates):

- [Docker WebUI Illustrated Tutorial (Web)](https://gaofeng21cn.github.io/one-person-lab-app/latest/docker-webui-install/docker-webui-install.html)
- [Docker WebUI Detailed PDF Manual](https://gaofeng21cn.github.io/one-person-lab-app/latest/docker-webui-install/docker-webui-install-detailed-guide.pdf)

## Latest Public Installer

On macOS and Linux terminals, fetch and verify `opl-install.sh` from the exact Release resolved by Latest (never pipe a mutable `main` branch script directly into a shell; repository `install.sh` is solely for reviewed source-checkout development/recovery):

```bash
REPO="gaofeng21cn/one-person-lab-app"
RELEASE_JSON="$(mktemp)"
trap 'rm -f "$RELEASE_JSON"' EXIT
curl -fsSL "https://api.github.com/repos/$REPO/releases/latest" -o "$RELEASE_JSON"
TAG="$(jq -er 'if .draft or .prerelease or (.tag_name | test("^v[0-9A-Za-z._-]+$") | not) then error("Latest is not an eligible exact Release") else .tag_name end' "$RELEASE_JSON")"
BASE="https://github.com/$REPO/releases/download/$TAG"

curl -fLO "${BASE}/opl-install.sh"
curl -fLO "${BASE}/opl-app-component-manifest.json"

EXPECTED="$(
  jq -r '.artifacts[] | select(.name == "opl-install.sh") | .digest | sub("^sha256:"; "")' \
    opl-app-component-manifest.json
)"
if command -v shasum >/dev/null 2>&1; then
  ACTUAL="$(shasum -a 256 opl-install.sh | awk '{print $1}')"
else
  ACTUAL="$(sha256sum opl-install.sh | awk '{print $1}')"
fi
test -n "$EXPECTED" && test "$ACTUAL" = "$EXPECTED"
chmod 0755 opl-install.sh
```

The public installer resolves platform assets, byte sizes, and SHA-256 digests from the exact Release manifest (and caches verified Docker/WebUI sub-installers locally with strict size/SHA-256 revalidation on retry, failing closed on any mismatch).

## Headless And Update Ownership

`--headless` installs OPL Framework Base/CLI only; see [OPL Framework installation instructions](https://github.com/gaofeng21cn/one-person-lab#getting-started).

| Installed surface | Update channel &amp; owner |
| --- | --- |
| **Desktop App (macOS / Windows / Linux)** | Selected Desktop carrier &amp; **Software Center → Updates**; Full continues on the Standard update path |
| **Docker WebUI** | Host updater or administrator following `ghcr.io/gaofeng21cn/one-person-lab-webui:stable` (with optional daily 03:00 health-checked auto-update &amp; rollback) |
| **One Person Lab Android** | Signed APK (`OnePersonLab-Android-arm64.apk`) + Linux ARM64 Full-parity Zstd runtime dual OTA channels (`Stable` / `Canary` switch in Control Sheet; `dl.medopl.com` edge racing + HTTP `Range` resume + automatic GitHub Releases fallback; writable `OPL Base` hot-update slot, bundled Codex + native `agy` L1 + 8 official capability packages, enforced SHA-256 / certificate / Ed25519 SSHSIG verification and atomic rollback; see [`android/README.md`](../../../android/README.md)) |
| **OPL Base / Packages** | OPL Framework daemon and each configured Package carrier |

## Android Installation And Keep-Alive Notes

- **On-Device Workbench vs. Remote Companion**: Install `OnePersonLab-Android-arm64.apk` (`cn.onepersonlab.opl`) for the standalone on-device AI workbench; install unified tri-platform [OPL Link](https://github.com/gaofeng21cn/opl-link) (`cn.onepersonlab.opl.link` or web `link.medopl.com`) for lightweight remote control of your desktop/server OPL hosts.
- **Channel &amp; Keep-Alive Controls**: Grant **Install unknown apps** when prompted during the first in-app APK upgrade, switch between `Stable` and `Canary` anytime in **Control Sheet → Auto-Update &amp; Rollback**, and disable battery optimization via the keep-alive shortcut so background runs stay active when the screen locks.

For maintainer-facing distribution contracts, see [`distribution-and-install-ssot.md`](../distribution-and-install-ssot.md).
