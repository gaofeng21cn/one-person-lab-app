<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/branding/opl-app-logo-dark.webp" />
    <source media="(prefers-color-scheme: light)" srcset="assets/branding/opl-app-logo.webp" />
    <img src="assets/branding/opl-app-logo.webp" alt="One Person Lab App logo" width="132" decoding="async" />
  </picture>
</p>

<p align="center"><strong>English</strong> | <a href="README.zh-CN.md">中文</a></p>

# One Person Lab App

A local-first AI workbench for complex knowledge work: start or continue Codex
tasks, enter professional work exposed by installed Packages, inspect progress
and open deliverables.

<!--
Owner: one-person-lab-app
Purpose: public_product_and_installation_entry
State: active_public_entry
Machine boundary: Current contracts, source and exact release/installed evidence.
-->

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/branding/opl-app-user-journey-v2-dark.webp" />
    <source media="(prefers-color-scheme: light)" srcset="assets/branding/opl-app-user-journey-v2.webp" />
    <img src="assets/branding/opl-app-user-journey-v2.webp" alt="One Person Lab App user journey" width="100%" decoding="async" loading="lazy" />
  </picture>
</p>

## Download And Install

Start with the [installation guide](docs/delivery/install/README.md) for platform
selection, trusted download, digest verification, first launch and updates.
Current desktop assets are on the
[Latest Release](https://github.com/gaofeng21cn/one-person-lab-app/releases/latest).
The exact platform manifest identifies available files and their digests.

For a new macOS arm64 installation, prefer the Full DMG when available on that
release. It includes offline seed bytes; Standard is suitable for upgrades or
well-connected installations. Full and Standard use the same Official Profile.
Model service access still requires the selected account/provider connection.

The official Stable macOS arm64 [shell installer](install.sh) also downloads and verifies the pinned [OPL Fleet Bridge](https://github.com/gaofeng21cn/opl-fleet-bridge) release and installs it alongside One Person Lab to provide the OPL Link computer-side host. The desktop updater bridges legacy `26.*` calendar versions to the `v1.0.0` SemVer epoch.

| Platform or deployment | Install carrier | Guide |
| --- | --- | --- |
| macOS arm64 desktop | Full / Standard `.dmg`, or Homebrew cask | [Illustrated installation](https://gaofeng21cn.github.io/one-person-lab-app/latest/macos-app-install/macos-app-install.html) |
| Windows x64 desktop | Full / Standard `.exe` installer (with pre-baked WSL2 base) | [Download, verification and WSL2 boundary](https://gaofeng21cn.github.io/one-person-lab-app/latest/windows-app-install/windows-app-install.html) |
| Linux x64 desktop / built-in browser mode | Standard `.deb` / `.AppImage`, Full `.AppImage` + `opl-install.sh` | [Installation guide](docs/delivery/install/README.md) |
| Android 12+ (`arm64-v8a` tablet / phone) | Signed `OnePersonLab-Android-arm64.apk` + signed ARM64 Zstd runtime (Stable / Canary channels) | [Android guide](android/README.md) · [Installation guide](docs/delivery/install/README.md#android-installation-and-keep-alive-notes) |
| Docker on a server, NAS or isolated host | `ghcr.io/gaofeng21cn/one-person-lab-webui:stable` (`amd64` / `arm64`) | [Container installation](https://gaofeng21cn.github.io/one-person-lab-app/latest/docker-webui-install/docker-webui-install.html) |

Homebrew users can install the Standard desktop carrier:

```bash
brew install --cask gaofeng21cn/one-person-lab/one-person-lab
open -a "One Person Lab"
```

Update with the carrier that installed the App. Full seed contents are not a
parallel update channel. Base, App and Packages keep separate lifecycle owners;
user data and artifacts are a separate storage boundary. Product support and
public asset presence do not by themselves prove installed runtime acceptance.
The [distribution reference](docs/delivery/distribution-and-install-ssot.md)
owns the precise platform and delivery model.

## Workbench

The App brings conversation, project context, files, long-running work and
professional entry points into one workspace. Home entries come dynamically
from Framework projections of installed Agent Packages. Each Package keeps its
own domain judgment, task lifecycle and deliverable authority.

Codex owns conversations and execution. A project is optional context and
organization metadata; ordinary work can start without selecting a directory.
Runtime presents owner-projected business progress and execution state, while
Settings handles software, connections and maintenance.

Studio probes upstream gateway model availability and intersects it with the Codex catalog when gateway access is configured. Auto falls back to Gemini when Codex has no usable access and AGY models are available.

The desktop product supports Standard and Full payload densities. macOS/Linux
Desktop also exposes its built-in browser mode, including on headless hosts.
Docker WebUI is an independently published container product. Cloud capabilities
appear through their actual owner projections; availability is determined by
the selected deployment and its evidence.

## Privacy And Trust

Read the [privacy policy](docs/security/privacy-policy.md) and
[code-signing policy](docs/security/code-signing-policy.md). Windows Authenticode
is an optional trust enhancement. An approved integration may use
[SignPath.io](https://about.signpath.io/) and
[SignPath Foundation](https://signpath.org/), or another verified provider.
Every artifact must state its actual signing status and pass its download and
release-integrity checks.

## Project

This repository owns App product behavior, packaging and release qualification.
[One Person Lab Framework](https://github.com/gaofeng21cn/one-person-lab) owns
runtime and Package projections; domain Packages own professional decisions and
artifacts. **One Person Lab App** uses the same DSH/Cordis implementation
with native Codex conversations across Desktop and Docker WebUI.
`Stable` and `Nightly` are desktop release channels. `Standard` and `Full`
are installation choices. The Docker release is
qualified independently on native amd64 and arm64 runners.

The weekly release train promotes the same qualified Canary digest to Stable. Desktop Stable qualification includes a clean-VM first run and the seven-surface UI Walkthrough. [Stable release SOP](docs/delivery/release/stable-release-sop.md)

The [App whitepaper](https://gaofeng21cn.github.io/one-person-lab/latest/whitepapers/opl-app-whitepaper.html)
explains the product rationale. Maintainers start at the
[documentation index](docs/README.md), then the
[command reference](scripts/README.md) or [testing guide](docs/testing/README.md).
Current source/evidence routing is in [status](docs/status.md), and authorized
release operations are documented in the [release guide](docs/delivery/release/README.md).
