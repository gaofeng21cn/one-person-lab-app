<p align="center">
  <a href="./README.md">English</a> | <strong>中文</strong>
</p>

# One Person Lab 全平台安装与快速上手指南

无需先理解底层发布流水线，按你的使用设备在 30 秒内选对入口，直接开始科研、临床、标书、汇报、专著与医学科普视频工作：

| 使用场景 | 推荐形态 | 获取入口与当前载体 | 图文实战教程 |
| --- | --- | --- | --- |
| **免安装浏览器即开即用** | **OPL Cloud** | 直接访问 [`cloud.medopl.com`](https://cloud.medopl.com)（在线工作空间、统一网关与多端接力） | 在线直达 |
| **Apple Silicon Mac 个人电脑** | **macOS 桌面版** | [`medopl.com/#clients`](https://medopl.com/#clients) 极速镜像、GitHub Latest `.dmg`（首装推荐 **Full**）或 Homebrew | [macOS 图文实战教程](https://gaofeng21cn.github.io/one-person-lab-app/latest/macos-app-install/macos-app-install.html) · [PDF](https://gaofeng21cn.github.io/one-person-lab-app/latest/macos-app-install/macos-app-install-detailed-guide.pdf) · [培训 PPTX](https://gaofeng21cn.github.io/one-person-lab-app/latest/macos-app-install/macos-app-install-slides.pptx) |
| **Windows 11 x64 个人电脑** | **Windows 桌面版** | 免 Docker 原生 `.exe` 安装器（首装推荐附预烤 WSL2 基座的 **Full EXE**，或轻量 **Standard EXE**） | [Windows 11 图文实战教程](https://gaofeng21cn.github.io/one-person-lab-app/latest/windows-app-install/windows-app-install.html) · [PDF](https://gaofeng21cn.github.io/one-person-lab-app/latest/windows-app-install/windows-app-install-detailed-guide.pdf) |
| **Linux x64 桌面或无头主机** | **Linux 桌面 / 内置 WebUI** | 同版本 `.deb` 或免 root `.AppImage`（Standard & Full）+ `opl-install.sh` | 见下方 [Linux x64 章节](#linux-x64) |
| **Android 12+ 平板 / 手机** | **本机全功能版 vs. 远程伴侣** | 本机完整工作台 `OnePersonLab-Android-arm64.apk` + 签名 ARM64 Zstd 运行时；轻量远程伴侣用三端统一 [OPL Link](https://github.com/gaofeng21cn/opl-link)（[`link.medopl.com`](https://link.medopl.com)） | [Android 本机工作台说明](../../../android/README.md) |
| **实验室服务器 / NAS / 隔离容器** | **Docker WebUI** | 独立多架构容器产品线 `ghcr.io/gaofeng21cn/one-person-lab-webui:stable`（`amd64` / `arm64`） | [Docker WebUI 图文实战教程](https://gaofeng21cn.github.io/one-person-lab-app/latest/docker-webui-install/docker-webui-install.html) · [PDF](https://gaofeng21cn.github.io/one-person-lab-app/latest/docker-webui-install/docker-webui-install-detailed-guide.pdf) |
| **仅安装命令行与运行底座** | **Headless Base** | 仅安装 OPL Framework（`opld` + `opl` CLI），不安装图形界面 | [OPL Framework 快速开始](https://github.com/gaofeng21cn/one-person-lab#getting-started) |

## 装好后的 3 步快速体验

1. **首启三项本机自检**：首次打开自动核对「工作目录、本机助手、模型访问」；本机已有 Codex 配置时自动识别并直接共享原生会话。
2. **一号连通 OPL Gateway**：在「设置 → 账户与模型 → 账户与访问」输入 OPL Gateway 邮箱与密码点击登录（自动绑定 `gateway.medopl.com`，无需手填 URL；兼容课题组独立 API Key）。
3. **从软件中心召唤 7 大领域智能体**：左侧「软件中心」一键管理官方领域智能体与能力包；在输入框上方从「日常工作」切换至 **医学科研（Med Auto Science）**、**临床诊疗（Med Auto Practice）**、**医学基金（Med Auto Grant）**、**医学科普视频（Med Auto Cast）**、**汇报展示（OPL SlideForge）**、**书籍写作（OPL Book Forge）** 或 **智能演进（OPL Meta Agent）**，挂载脱敏材料即可按阶段持续推进到可审阅成果。

## Standard 与 Full 安装包怎么选？

`Standard` 与 `Full` 是桌面安装包的**离线载荷密度**，而不是两个更新频道：

- **首次安装优先选 `Full`**：macOS arm64（`Full` DMG）、Windows x64（`Full` EXE + 预烤 `opl-wsl-base-x64.tar.zst` WSL2 基座）与 Linux x64（`Full` AppImage）均支持同 tag 挂载 Full 首次安装包，预置运行底座与官方能力种子，大幅降低首启模块下载对网络的依赖（登录账户、调用在线模型与后续更新仍需联网）。
- **升级或高速网络选 `Standard`**：体积更轻，首启在线补齐所需模块；无论首次安装选 Full 还是 Standard，安装后均共享同一套四层模块化热更与「软件中心 → 更新」桌面升级路径。Docker WebUI 则使用独立版本号与 GHCR `:stable` 指针。

在 macOS arm64 上，Standard 与 Full 默认打包并启用同一套 Studio 原生 DeepSeek Harness Computer Use（`@deepseek-ai/dsh-cua-mcp` + `@deepseek-ai/dsh-cua-macos`），不再额外下载外部归档。两者的 Codex 动态注入（`dsh_cua`，`required=false`，默认按应用 `elicit` 确认并提供切到无人值守 `allow` 的设置开关）与 macOS 辅助功能 / 屏幕录制（TCC）权限模型完全一致；未授予 TCC 权限前仅影响桌面操控就绪状态，不影响日常科研与智能体使用。

## 当前 Stable 发布产物清单

每个 Stable 版本对应唯一的 GitHub Release 与 `v<version>` 标签。公开下载入口与安装器默认优先经 `dl.medopl.com` 香港边缘镜像加速下载，遇到网络异常时无缝回退 GitHub Releases，并强制执行完全一致的字节大小与 SHA-256 摘要校验：

- **macOS arm64**：`One-Person-Lab-<version>-mac-arm64.dmg`（Standard）与 `One-Person-Lab-Full-<version>-mac-arm64.dmg`（Full）；
- **Linux x64**：`One-Person-Lab-<version>-linux-x64.deb`、`One-Person-Lab-<version>-linux-x64.AppImage` 与 `One-Person-Lab-Full-<version>-linux-x64.AppImage`；
- **Windows x64**：`One-Person-Lab-<version>-win-x64.exe`、`One-Person-Lab-Full-<version>-win-x64.exe` 与 `opl-wsl-base-x64.tar.zst`；
- **Android 12+ ARM64**：`OnePersonLab-Android-arm64.apk` 与 `opl-studio-android-<version>-linux-arm64.tar.zst`（附 `.json` 与 `.json.sig` 签名清单）；
- **校验与更新清单**：`opl-install.sh`、component manifest、Desktop platform manifest 与各端自动更新元数据。

[打开 MedOPL 极速下载中心](https://medopl.com/#clients) · [打开 GitHub Latest Release](https://github.com/gaofeng21cn/one-person-lab-app/releases/latest)

> **证据边界说明**：Release 页面存在公开资产，证明分发载体包含经摘要锁定的精确字节；具体设备是否已完成安装、首次启动、WSL2/Framework 运行与真实模型访问，仍以目标机器的实际运行回读为准。

## macOS arm64

首次安装推荐下载同 tag 的 `One-Person-Lab-Full-<version>-mac-arm64.dmg`（新版本刚发布时若 Full 仍在后台追加上传，稍候刷新即可）。

已安装 Homebrew 且网络通畅时，终端两行即可装好 Standard 桌面版：

```bash
brew install --cask gaofeng21cn/one-person-lab/one-person-lab
open -a "One Person Lab"
```

如需通过 Homebrew 安装内置完整离线的 Full 版（`one-person-lab-full`，约 1 GB），默认单流 `curl` 在弱网下可能慢速或触发 `curl: (18) Transferred a partial file`；可优先前往 [`medopl.com/#clients`](https://medopl.com/#clients)（`dl.medopl.com` 边缘镜像，同摘要）下载，或先用 `aria2c` 多流预拉取至 Homebrew 缓存后再安装（Homebrew 仍强制校验 Cask SHA-256）：

```bash
CACHE="$(brew --cache --cask gaofeng21cn/one-person-lab/one-person-lab-full)"
URL="https://github.com/gaofeng21cn/one-person-lab-app/releases/download/v<version>/One-Person-Lab-Full-<version>-mac-arm64.dmg"
aria2c -c -x 8 -s 8 -d "$(dirname "$CACHE")" -o "$(basename "$CACHE")" "$URL"
brew install --cask gaofeng21cn/one-person-lab/one-person-lab-full
```

完整的拖入安装、首次准备、登录 OPL Gateway 与七大智能体实战演示，请直接阅读：

- [macOS 安装与实战图文教程（在线网页版）](https://gaofeng21cn.github.io/one-person-lab-app/latest/macos-app-install/macos-app-install.html)
- [macOS 详细图文手册（PDF）](https://gaofeng21cn.github.io/one-person-lab-app/latest/macos-app-install/macos-app-install-detailed-guide.pdf) · [科室培训幻灯片（16:9 PPTX）](https://gaofeng21cn.github.io/one-person-lab-app/latest/macos-app-install/macos-app-install-slides.pptx)

直接通过安装器读取 GitHub Release API 时，若匿名请求遭遇 HTTP 403 限流，仅当本机已安装 `gh` 且 `gh auth` 已登录 `github.com` 时才会复用 `gh api` 解析同一 `latest` 或精确标签（绝不跨版本回退或跳过摘要校验；无有效认证时在下载和修改目标 App 前安全中止）。

## Linux x64

Linux 使用同一 Stable 标签下的 `.deb` 或 `.AppImage` 配合已校验的 `opl-install.sh`（支持 `--linux-format auto|appimage|deb`）：

```bash
# Debian / Ubuntu（默认优先 .deb，无 dpkg 环境自动切换免 root AppImage）
./opl-install.sh --desktop --standard --no-open

# 免 root 安装 Standard AppImage（适用于 Fedora / Arch / openSUSE 等任意 x86_64 发行版）
./opl-install.sh --desktop --standard --linux-format appimage --no-open

# 安装内置离线种子的 Linux x64 Full AppImage
./opl-install.sh --desktop --full --no-open
```

需要在无桌面服务器（headless host）上通过浏览器使用同一套 Desktop 内置 WebUI 时：

```bash
./opl-install.sh --webui --standard --no-open
```

Linux 桌面端首次启动还会自动在 `systemd --user` 下配置并拉起常驻 `opl-link-host.service` 守护进程，合盖或关闭主窗口后仍可通过 OPL Link 随时远程唤醒与接力。

## Windows 11 x64

Windows 11 桌面版无需安装 Docker Desktop —— 从 [`medopl.com/#clients`](https://medopl.com/#clients) 或同一 Stable Release 下载 `One-Person-Lab-Full-<version>-win-x64.exe`（首次安装推荐）或 `One-Person-Lab-<version>-win-x64.exe`，核对官方公布 digest 后双击安装即可：

- [Windows 11 x64 安装与实战图文教程（在线网页版）](https://gaofeng21cn.github.io/one-person-lab-app/latest/windows-app-install/windows-app-install.html)
- [Windows 11 详细图文手册（PDF）](https://gaofeng21cn.github.io/one-person-lab-app/latest/windows-app-install/windows-app-install-detailed-guide.pdf)

## Docker WebUI

实验室工作站、NAS、云主机或需要容器隔离环境时，使用独立多架构容器产品线 `ghcr.io/gaofeng21cn/one-person-lab-webui:stable`（`:latest` 仅供显式 Preview 选择，不会被普通安装或每日自动更新静默采用）：

- [Docker WebUI 安装与实战图文教程（在线网页版）](https://gaofeng21cn.github.io/one-person-lab-app/latest/docker-webui-install/docker-webui-install.html)
- [Docker WebUI 详细图文手册（PDF）](https://gaofeng21cn.github.io/one-person-lab-app/latest/docker-webui-install/docker-webui-install-detailed-guide.pdf)

## Latest 公共安装器

macOS 与 Linux 终端安装应从当前 Latest Release 获取并校验 `opl-install.sh`（严禁将可变 `main` 分支脚本直接通过管道交给 shell 执行；仓库根目录的 `install.sh` 仅用于已审阅源码检出的开发与恢复）：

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

公开安装器会从 Latest 锁定的 exact Release manifest 解析平台资产、字节大小与 SHA-256（Container WebUI 子安装器也会在校验通过后写入身份绑定的本地缓存，支持网络抖动时重验大小与摘要安全复用；任何摘要不一致均立即拒绝新字节，绝不回退 `main` 或未校验链接）。

## Headless 与更新责任划分

`--headless` 仅安装 OPL Framework Base/CLI，不安装图形工作台；无头自动化请参阅 [OPL Framework 安装说明](https://github.com/gaofeng21cn/one-person-lab#getting-started)。

| 已安装形态 | 更新通道与责任方 |
| --- | --- |
| **Desktop App（macOS / Windows / Linux）** | 所选桌面安装载体与「软件中心 → 更新」；Full 首装后共享同一 Standard 更新路径 |
| **Docker WebUI** | 宿主机更新器或管理员，默认跟随 `ghcr.io/gaofeng21cn/one-person-lab-webui:stable`（支持每日 03:00 健康自动更新与异常回退） |
| **One Person Lab Android** | 独立签名 APK（`OnePersonLab-Android-arm64.apk`）+ Linux ARM64 Full 齐平 Zstd 运行时双通道在线 OTA（控制面板支持 `Stable` / `Canary` 切换；优先经 `dl.medopl.com` 边缘加速并支持多源自适应竞速、HTTP `Range` 断点续传与 GitHub Releases 无缝回退；内置可写 `OPL Base` 热更槽位、Codex + 原生 `agy` L1 + 8 个官方能力包，强制 SHA-256 / 证书指纹 / Ed25519 SSHSIG 校验与原子回滚，详见 [`android/README.md`](../../../android/README.md)） |
| **OPL Base / Packages** | OPL Framework 守护进程与各能力包独立分发源 |

## Android 本机工作台与远程伴侣提示

- **本机全功能版 vs. 远程伴侣端**：需要在 Android 平板或手机本机直接运行完整 OPL 运行时与领域智能体时，安装 `OnePersonLab-Android-arm64.apk`（包名 `cn.onepersonlab.opl`）；仅需随时远程查看与操控办公室/家里电脑工作台时，使用三端统一的轻量伴侣 [OPL Link](https://github.com/gaofeng21cn/opl-link)（包名 `cn.onepersonlab.opl.link` 或网页 `link.medopl.com`）。
- **升级权限与后台保活**：首次应用内升级 APK 时按系统提示开启「允许安装未知应用」；在控制面板「自动更新与回滚」可随时切换 `Stable` / `Canary` 通道，并通过「后台保活白名单」关闭电池优化，确保锁屏或切后台时本机核心与远程链路稳定在线。

维护侧完整产品与分发契约见 [`distribution-and-install-ssot.md`](../distribution-and-install-ssot.md)。
