<p align="center">
  <a href="./README.md">English</a> | <strong>中文</strong>
</p>

# One Person Lab 安装指南

先选择运行位置，不需要先理解发布流水线：

| 需求 | 安装路径 | 当前载体 |
| --- | --- | --- |
| 在个人电脑上使用 One Person Lab | Desktop | macOS arm64 DMG/Homebrew、Linux x64 DEB/AppImage（Standard & Full）、Windows x64 EXE（Standard & Full） |
| 在 Android 平板或手机上本机离线/在线运行 | Android 本机工作台 | 签名 `OnePersonLab-Android-arm64.apk` + 已签名 Linux ARM64 Zstd 运行时（Stable / Canary 双通道） |
| 在 macOS 或 Linux 的浏览器中使用同一个 Desktop | Desktop 内置 WebUI | 同一 Desktop 安装包，启动时选择浏览器模式 |
| 部署到服务器、NAS 或隔离环境 | Docker WebUI | 独立 GHCR 多架构容器产品线（`amd64` / `arm64`） |
| 只安装命令行和运行基础 | Headless | OPL Framework Base，不安装 App |

`Standard` 与 `Full` 是 Desktop 安装包的载荷密度，不是两个更新频道。当前 macOS arm64、
Linux x64（`Full` AppImage）和 Windows x64（`Full` EXE + 预烤 WSL2 基座）均支持同 tag
追加 Full 首次安装包；日常更新统一走同一四层模块化热更与桌面载体更新路径。Docker WebUI
使用独立版本和 GHCR 指针，不从 Desktop Stable 继承版本、资格或更新状态。

在 macOS arm64 上，Standard 与 Full 都会默认打包并启用同一套 Studio 原生 DeepSeek
Harness Computer Use（`@deepseek-ai/dsh-cua-mcp` + `@deepseek-ai/dsh-cua-macos`），
不再下载外部 KimiCU 归档或随 Full 携带离线 seed。两者的 Codex 动态注入（`dsh_cua`，
`required=false`，默认按应用 `elicit` 确认并提供切到无人值守 `allow` 的设置开关）、
MCP 工具与 TCC 权限模型完全一致；macOS 仍要求用户授予 Accessibility 和 Screen
Recording，授权前只影响 Computer Use 就绪状态，不影响普通 OPL/Codex 使用。

## 当前 Stable Desktop artifact

每个 Stable 版本只有一个 GitHub Release 和一个 `v<version>` tag。Stable 发布集支持同 tag
挂载各端 Standard 与 Full 产物，公开安装器默认优先通过 `dl.medopl.com` 边缘缓存加速下载，
失败时自动无缝回退 GitHub Releases 并执行同一严格 SHA-256 与文件大小校验：

- `One-Person-Lab-<version>-mac-arm64.dmg` 与 `One-Person-Lab-Full-<version>-mac-arm64.dmg`：macOS Standard / Full；
- `One-Person-Lab-<version>-linux-x64.deb`、`One-Person-Lab-<version>-linux-x64.AppImage` 与 `One-Person-Lab-Full-<version>-linux-x64.AppImage`：Linux x64 Standard / Full；
- `One-Person-Lab-<version>-win-x64.exe`、`One-Person-Lab-Full-<version>-win-x64.exe` 与 `opl-wsl-base-x64.tar.zst`：Windows x64 Standard / Full 及预烤 WSL2 基座；
- `OnePersonLab-Android-arm64.apk` 与 `opl-studio-android-<version>-linux-arm64.tar.zst`（含 `.json` 与 `.json.sig`）：Android 12+ ARM64 客户端与已签名运行时；
- `opl-install.sh`、component manifest、Desktop platform manifest 和平台更新元数据。

[打开当前 Latest Release](https://github.com/gaofeng21cn/one-person-lab-app/releases/latest)

Release 上存在文件，只能证明公开载体具有这些精确字节。是否已在某台电脑完成安装、
首次启动、WSL2/Framework 运行和真实模型访问，仍需该电脑的实际回读。

## macOS arm64

macOS 首次安装推荐同 tag 的 Full DMG。它预置 Base 与 Package seeds，可减少首启在线下载；刚发布时如果 Assets 里还没有 Full，说明追加仍在进行，请等待完成后再下载。

已安装 Homebrew 且网络环境很好时，Standard 是最短的联网路径：

```bash
brew install --cask gaofeng21cn/one-person-lab/one-person-lab
open -a "One Person Lab"
```

Standard 会在托管安装和首次检查过程中下载 Base、Packages 和其他模块，需要稳定访问
GitHub、Homebrew/模块来源以及所选模型服务；例如使用 OpenAI 时，需要能够直连 OpenAI。
出现安装、首次检查或模型访问异常时，先排查网络、代理、DNS 和目标服务连通性。
Full 仍需要联网完成账户登录、模型访问和更新，但能显著降低首次安装对模块下载网络的依赖。
Full 不创建独立 Release，也不进入 Standard updater metadata。

[macOS 首次安装图文教程](https://gaofeng21cn.github.io/one-person-lab-app/latest/macos-app-install/macos-app-install.html)

macOS 直接安装时会先匿名读取 GitHub Release API。如果请求失败，包括 API 限流导致的
HTTP 403，只有本机已安装 `gh`，且 `gh auth` 已登录 `github.com`，安装器才会改用
`gh api` 读取同一个 `latest` 或指定标签。这个备用通道不会切换版本，也不会跳过摘要校验。
如果 GitHub CLI 不存在或登录无效，安装会在下载文件和修改目标 App 之前明确停止。

## Linux x64

Linux 使用同一 Stable tag 的 `.deb` 或 `.AppImage` 与 `opl-install.sh`（支持 `--linux-format auto|appimage|deb`）。从 Release 下载并校验脚本后：

```bash
# Debian / Ubuntu（默认优先 .deb，无 dpkg 环境自动切换免 root AppImage）
./opl-install.sh --desktop --standard --no-open

# 免 root 安装 Standard AppImage（适用于 Fedora / Arch / openSUSE 等任意发行版）
./opl-install.sh --desktop --standard --linux-format appimage --no-open

# 安装包含离线种子的 Linux x64 Full AppImage
./opl-install.sh --desktop --full --no-open
```

需要在 headless host 上通过浏览器访问同一个 Desktop 时：

```bash
./opl-install.sh --webui --standard --no-open
```

这里的 `--webui` 启动的是 Desktop 安装包自带的浏览器模式，不是已退役的独立 Native
WebUI tarball，也不会改用 Docker。Linux 桌面端首次启动还会自动在 `systemd --user` 下配置并拉起常驻 `opl-link-host.service` 守护进程，使合盖或关闭主窗口后远端 OPL Link 仍可随时唤醒工作台。

## Windows 11 x64

Windows 从同一 Stable Release 下载 `One-Person-Lab-<version>-win-x64.exe`，并使用
Release 公布的 digest 校验文件。Windows Desktop 不要求 Docker Desktop；Docker 只在
用户明确选择独立 Container WebUI 时需要。

[Windows x64 安装与配置教程](https://gaofeng21cn.github.io/one-person-lab-app/latest/windows-app-install/windows-app-install.html)

Windows 资产公开不等于 WSL2 runtime acceptance、installed behavior、代码签名或完整
平台支持已经得到证明。教程会显示当前精确版本、SHA-256 和签名状态。

## Docker WebUI

服务器、NAS、云主机或需要容器隔离时，使用独立 Docker WebUI。普通安装默认跟随
`ghcr.io/gaofeng21cn/one-person-lab-webui:stable`；`:latest` 是显式 Preview 选择，
不会被普通安装或自动更新静默采用。

[Docker WebUI 图文安装教程](https://gaofeng21cn.github.io/one-person-lab-app/latest/docker-webui-install/docker-webui-install.html)

## Latest 公共安装器

macOS 与 Linux 可以使用当前 Latest Release 的 `opl-install.sh`。不要把可变 `main`
分支中的脚本直接通过管道交给 shell 执行；安装器会先把 Latest 解析为一个精确
Release，再选择平台资产：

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

公开安装器会从 Latest 选中的 exact Release manifest 解析平台资产、大小和 digest。缺少、重复或
身份不一致时必须停止，不能改用另一个 tag、历史文件或未经绑定的下载地址。

仓库中的 `install.sh` 只是在已审阅 source checkout 中使用的开发/恢复入口，不是公开
分发 authority。Container WebUI 由已验证的公开 `opl-install.sh` 从同一 exact Release
record 获取 Docker/WebUI installer，并保存绑定身份的本地缓存。元数据或网络中断时可以在
重新校验缓存大小/SHA-256 后继续；明确 mismatch 只拒绝本次新字节，不回退到 `main` 或未
校验的 Latest 下载。通过必需 exact Release 身份校验的字节不依赖可选 attestation 在线可用。

## Headless 与更新责任

`--headless` 只安装 OPL Framework Base/CLI，不安装 App。Headless 自动化应使用
[OPL Framework 安装说明](https://github.com/gaofeng21cn/one-person-lab#getting-started)，
而不是 Desktop 或 Docker WebUI 教程。

| 安装内容 | 更新责任方 |
| --- | --- |
| Desktop App | 所选 Desktop 载体；Full 仍使用 Standard 更新路径 |
| Docker WebUI | Docker WebUI host installer/管理员，默认跟随 `:stable` |
| One Person Lab Android | 独立签名 APK（`OnePersonLab-Android-arm64.apk`）+ Linux ARM64 Full 齐平 Zstd 运行时双通道在线 OTA（控制面板支持 `Stable` / `Canary` 更新通道切换；优先经 `dl.medopl.com` 香港边缘加速并支持 HTTP `Range` 断点续传，自动回退 GitHub Releases；内置可写 `OPL Base` 热更槽位、Codex + 原生 `agy` L1 + 8 个官方能力包（7 个领域智能体 + 媒体目录）与工具链，强制 SHA-256 / 证书指纹 / Ed25519 SSHSIG 校验与原子回滚，见 [`android/README.md`](../../../android/README.md)） |
| OPL Base / Packages | Framework 与各 Package carrier |

## Android 安装与保活提示

- **安装与双端分离**：完整本机运行环境版见 `OnePersonLab-Android-arm64.apk`（包名 `cn.onepersonlab.opl`）；纯远程控制伴侣端见三端统一的 [OPL Link](https://github.com/gaofeng21cn/opl-link)（包名 `cn.onepersonlab.opl.link`）。
- **权限与通道建议**：首次应用内升级 APK 时按提示开启「允许安装未知应用」；在控制面板「自动更新与回滚」中可随时切换 `稳定通道 Stable` 或 `预览通道 Canary`，并通过「后台保活白名单」关闭电池优化，确保平板锁屏或切后台后本机核心与 `link.medopl.com` 远程链路不被系统冻结。

维护侧产品边界见
[`distribution-and-install-ssot.md`](../distribution-and-install-ssot.md)。
