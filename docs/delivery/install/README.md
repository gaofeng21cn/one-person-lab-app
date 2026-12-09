<p align="center">
  <strong>English</strong> | <a href="./README.zh-CN.md">中文</a>
</p>

# One Person Lab Installation Guide

Choose where One Person Lab will run. You do not need to understand the release
pipeline first:

| Need | Install path | Current carrier |
| --- | --- | --- |
| Use One Person Lab on a personal computer | Desktop | macOS arm64 DMG/Homebrew, Linux x64 DEB/AppImage (Standard & Full), or Windows x64 EXE (Standard & Full) |
| Run the full AI workbench natively on an Android tablet or phone | Android Local Workbench | Signed `OnePersonLab-Android-arm64.apk` + signed Linux ARM64 Zstd runtime (Stable / Canary channels) |
| Use the same Desktop in a browser on macOS or Linux | Built-in Desktop WebUI | The same Desktop package started in browser mode |
| Deploy to a server, NAS, or isolated environment | Docker WebUI | Independent multi-arch GHCR container product line (`amd64` / `arm64`) |
| Install only the command line and runtime foundation | Headless | OPL Framework Base without the App |

`Standard` and `Full` are Desktop payload densities, not update channels. macOS
arm64, Linux x64 (`Full` AppImage), and Windows x64 (`Full` EXE + pre-baked WSL2
base) all support same-tag Full first-install assets while sharing the exact same
4-layer modular OTA and carrier update path afterward. Docker WebUI has
independent versions and GHCR pointers; it does not inherit version,
qualification, or update state from Desktop Stable.

On macOS arm64, both Standard and Full bundle the identical Studio-native
DeepSeek Harness Computer Use integration (`@deepseek-ai/dsh-cua-mcp` and
`@deepseek-ai/dsh-cua-macos`) without any separate archive download or Full
offline seed. Standard and Full expose the exact same dynamic Codex injection
(`dsh_cua` with `required=false`, defaulting to per-app `elicit` consent with an
optional unattended `allow` setting) and macOS Accessibility / Screen Recording
TCC controls; before TCC permissions are granted, Computer Use reports permission
required while the rest of OPL remains usable.

## Current Stable Desktop artifact

Each Stable version has one GitHub Release and one `v<version>` tag. The public
installer prioritizes the `dl.medopl.com` Hong Kong edge cache for asset
downloads and falls back seamlessly to GitHub Releases while enforcing identical
SHA-256 and byte-size checks:

- `One-Person-Lab-<version>-mac-arm64.dmg` and `One-Person-Lab-Full-<version>-mac-arm64.dmg`: macOS Standard / Full;
- `One-Person-Lab-<version>-linux-x64.deb`, `One-Person-Lab-<version>-linux-x64.AppImage`, and `One-Person-Lab-Full-<version>-linux-x64.AppImage`: Linux x64 Standard / Full;
- `One-Person-Lab-<version>-win-x64.exe`, `One-Person-Lab-Full-<version>-win-x64.exe`, and `opl-wsl-base-x64.tar.zst`: Windows x64 Standard / Full and pre-baked WSL2 base;
- `OnePersonLab-Android-arm64.apk` and `opl-studio-android-<version>-linux-arm64.tar.zst` (with `.json` and `.json.sig`): Android 12+ ARM64 carrier and signed runtime;
- `opl-install.sh`, component and Desktop platform manifests, and platform updater metadata.

[Open the current Latest Release](https://github.com/gaofeng21cn/one-person-lab-app/releases/latest)

An asset on the Release proves only that the public carrier contains those exact
bytes. Installation, first launch, WSL2/Framework runtime, and real model access
still require readback from the target machine.

## macOS arm64

For a first macOS install, use the same-tag Full DMG. It preloads Base and Package
seeds, reducing first-launch downloads. If Full is not yet visible immediately after a
release, wait for its same-tag append to finish before downloading.

For Homebrew users with a strong network path, Standard is the shortest online path:

```bash
brew install --cask gaofeng21cn/one-person-lab/one-person-lab
open -a "One Person Lab"
```

Standard downloads Base, Packages, and other modules during managed setup and
first-run checks. It requires reliable access to GitHub, Homebrew/module sources,
and the selected model provider; using OpenAI, for example, requires direct
OpenAI connectivity. Diagnose the network, proxy, DNS, and target-service path
first when installation, first-run checks, or model access fail. Full still
needs network access for sign-in, online models, and updates, but substantially
reduces the first install's dependence on module downloads. Full creates no
separate Release and never enters Standard updater metadata.

[macOS first-install guide](https://gaofeng21cn.github.io/one-person-lab-app/latest/macos-app-install/macos-app-install.html)

Direct macOS Release installation first reads the GitHub Release API
anonymously. If that request fails, including an HTTP 403 rate-limit response,
the installer may use `gh api` only when the local `gh` command exists and
`gh auth` already has an authenticated `github.com` session. The fallback reads
the same requested `latest` or exact tag; it never changes versions or skips
digest verification. Without the GitHub CLI or valid authentication, the
installer fails closed before any download or target App change.

## Linux x64

Linux uses the `.deb` or `.AppImage` and `opl-install.sh` from the same Stable
tag (`--linux-format auto|appimage|deb`). After downloading and verifying the
Release installer:

```bash
# Debian / Ubuntu (prefers .deb, automatically selects rootless AppImage when dpkg is absent)
./opl-install.sh --desktop --standard --no-open

# Rootless Standard AppImage on any Linux x86_64 distribution (Fedora, Arch, openSUSE, etc.)
./opl-install.sh --desktop --standard --linux-format appimage --no-open

# Linux x64 Full AppImage with embedded offline seeds
./opl-install.sh --desktop --full --no-open
```

To expose that same Desktop from a headless host through its built-in WebUI:

```bash
./opl-install.sh --webui --standard --no-open
```

Here `--webui` starts the WebUI packaged in the Desktop bytes. It is not the
retired standalone Native WebUI tarball and does not switch to Docker. On first
launch, Linux Desktop also automatically provisions and starts the user-level
`systemd --user` `opl-link-host.service` daemon so OPL Link remains reachable
when the desktop window is closed.

## Windows 11 x64

Download `One-Person-Lab-<version>-win-x64.exe` from the same Stable Release and
verify it against the published digest. Windows Desktop does not require Docker
Desktop; Docker is needed only when the user explicitly chooses Container WebUI.

[Windows x64 install and configuration guide](https://gaofeng21cn.github.io/one-person-lab-app/latest/windows-app-install/windows-app-install.html)

Publication of the Windows asset does not prove WSL2 runtime acceptance,
installed behavior, code signing, or completed platform support. The guide
shows the current exact version, SHA-256, and signing status.

## Docker WebUI

Use the independent Docker WebUI for a server, NAS, cloud VM, or container
isolation. Ordinary installation follows
`ghcr.io/gaofeng21cn/one-person-lab-webui:stable`; `:latest` is an explicit
Preview choice and is never selected silently by ordinary install or automatic
updates.

[Docker WebUI install guide](https://gaofeng21cn.github.io/one-person-lab-app/latest/docker-webui-install/docker-webui-install.html)

## Latest Public Installer

macOS and Linux can use `opl-install.sh` from the current Latest Release. Do not
pipe a mutable `main` branch script directly into a shell. The installer resolves
Latest to one exact Release before it selects platform assets:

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

The public installer resolves platform assets, sizes, and digests from the exact
Release selected by Latest. Missing, duplicate, or mismatched identities must
stop installation instead of selecting another tag, historical file, or
unbound download URL.

Repository `install.sh` is the reviewed source-checkout development/recovery
entrypoint; it is not the public distribution authority. Container WebUI uses
the verified public `opl-install.sh`, which acquires the Docker/WebUI installer
from the same exact Release record and stores an identity-bound local cache.
Metadata or network outage may reuse that cache after size/SHA-256 revalidation;
an explicit mismatch rejects only the new bytes and never falls back to `main`
or an unverified Latest download. Optional attestation availability is not a
prerequisite for bytes that pass the required exact Release identity checks.

## Headless And Update Ownership

`--headless` installs OPL Framework Base/CLI only. Headless automation should
use the [OPL Framework installation instructions](https://github.com/gaofeng21cn/one-person-lab#getting-started),
not a Desktop or Docker WebUI guide.

| Installed object | Update owner |
| --- | --- |
| Desktop App | The selected Desktop carrier; Full continues on the Standard update path |
| Docker WebUI | The Docker WebUI host installer or administrator, following `:stable` by default |
| One Person Lab Android | Signed APK (`OnePersonLab-Android-arm64.apk`) + Linux ARM64 Full-parity Zstd runtime dual OTA channels (`Stable` / `Canary` channel switch in Control Sheet; `dl.medopl.com` Hong Kong edge cache first with HTTP `Range` resumable downloads and automatic GitHub Releases fallback; writable `OPL Base` hot-update slot, bundled Codex + native `agy` L1 + 8 official capability packages (7 Domain Agents + media catalog) and CLI tools; enforced SHA-256 / signing-certificate / Ed25519 SSHSIG verification and atomic rollback; see [`android/README.md`](../../../android/README.md)) |
| OPL Base / Packages | Framework and each configured Package carrier |

## Android Installation And Keep-Alive Notes

- **Standalone vs. Pure Remote Companion**: For the full on-device runtime edition, install `OnePersonLab-Android-arm64.apk` (`cn.onepersonlab.opl`); for the lightweight store-compliant remote-control companion, use the unified tri-platform [OPL Link](https://github.com/gaofeng21cn/opl-link) (`cn.onepersonlab.opl.link`).
- **Channel & Keep-Alive Controls**: Grant **Install unknown apps** when prompted during the first in-app APK upgrade, switch between `Stable` and `Canary` anytime in Control Sheet -> **Auto-Update & Rollback**, and disable battery optimization via the keep-alive shortcut so background tasks and `link.medopl.com` remote access stay active when the screen locks.

For maintainer-facing product boundaries, see
[`distribution-and-install-ssot.md`](../distribution-and-install-ssot.md).
