# OPL App 五端齐发打包同构与体验一致性顶层设计（SSOT）

Owner: `one-person-lab-app`
Machine Contract: [`contracts/app-five-platform-packaging-ssot.json`](../../contracts/app-five-platform-packaging-ssot.json)
Related SSOTs: [`distribution-and-install-ssot.md`](distribution-and-install-ssot.md) · [`v1.1-microkernel-dual-engine-and-fleet-bridge-plan.md`](../active/v1.1-microkernel-dual-engine-and-fleet-bridge-plan.md) · [`stable-release-sop.md`](release/stable-release-sop.md)

本文是 One Person Lab App 面向 **macOS arm64、Windows x64、Linux x64、Android 12+ (`arm64-v8a`)、Docker WebUI (`linux/amd64` + `linux/arm64`)** 五端齐发的顶层打包架构与跨端体验一致性唯一权威设计（SSOT）。

## 1. 顶层设计准则：同源灵魂、对称底座、自适应系统沙箱

五端跨越了原生 Mach-O 公证应用、NTFS Electron + WSL2 跨子系统宿主、原生 Linux 桌面、Android APK + PRoot 沙箱以及无头多架构 OCI 容器，因此**不追求物理安装包字节相同，而追求“业务灵魂、L0 微内核底座、官方能力包种子与远控交互语义 100% 同构”**：

1. **单一产品灵魂（Shared Product Soul）**：五端在每次发版中严格绑定同一组冻结 40 位源码提交（`app_ref`、`shell_ref`、`framework_ref`）、同一套 `opl-studio` React 渲染层与 16 个 DSH 插件、同一份 [`app-product-profile.json`](../../contracts/app-product-profile.json) 以及相同的 `opl-official` 首装意图（7 个官方领域智能体 `mas`、`mag`、`rca`、`oma`、`obf`、`med-autocast`、`opl-flow` + `mac-media-assets` 轻量目录包）。
2. **统一 11 命令 L0 微内核底座（Universal L0 Microkernel Core）**：无论桌面、移动平板还是服务器容器，运行期开箱必带且路径可解析同一套 11 个基础命令：
   `node`、`opl`、`codex`、`agy`、`uv`、`officecli`、`xberg`、`rg`、`fd`、`jq`、`rtk`。
   所有客户端与容器运行期**严禁打包 `Bun` 运行时与本地 `MinerU` Python/Torch 模型权重**；日常 85% 数字 PDF/Office 由内置 L0 `xberg` 本地毫秒级解析，重型双栏论文/公式/扫描件统一经 `mineru-open-api` 路由至 OPL Gateway 或 `OPL Fleet Bridge` 家庭/实验室 GPU 算力池。
3. **单一平台无关离线种子（Universal Platform-Agnostic `catalog-seed`）**：废除各端各自拉源码仓重复编译能力包种子的历史分叉。11 个官方 `opl.package.v2` 能力包（7 个官方智能体根包 + 必选传递依赖闭包 `mas-scholar-skills`、`mac-media-assets`、`opl-autocast`、`opl-autocast-assets`）本身是平台无关资产，统一由 `opl-studio/scripts/oci/stage-catalog-seed.mjs` 从香港边缘镜像 `/catalog` 与 `/ghcr`（自动回退官方 `opl-catalog` / `ghcr.io`）按 SHA-256 一次性拉取生成并自动展开传递依赖，供 **macOS/Windows/Linux Full、Docker WebUI 与 Android** 全平台直接复用。
4. **首装密度清晰分层（Symmetric Density Taxonomy）**：
   - **三端桌面（macOS / Windows / Linux）** 对称提供 `Standard`（轻量联网快装，220–280 MiB 级）与 `Full`（复用已签名 Standard 壳层 + 注入通用 `catalog-seed` 与平台离线工具链，零二次重编 Electron）；
   - **容器与移动端（Docker WebUI / Android）** 统一采用 **`L0 微内核 + 双引擎 + catalog-seed` 单一自包含形态**，不拆分 Standard/Full，确保 NAS、云服务器与安卓平板首启零外部包拉取即可离线激活全部 7+1 官方智能体；重型离线媒体库与 LibreOffice 渲染引擎统一归口软件中心（`supplemental_profiles`）按需加装。

## 2. 五端标准化打包与运行时矩阵

| 维度 | macOS arm64 | Windows x64 | Linux x64 | Android 12+ (`arm64-v8a`) | Docker WebUI (`amd64` / `arm64`) |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **分发载体** | Standard / Full `.dmg` + `.zip` + Homebrew Cask | Standard / Full NSIS `.exe`（外置按需 `opl-wsl-base`） | Standard / Full `.deb` + `.AppImage` + `opl-install.sh` | 签名 `APK` + 签名 `tar.zst` ARM64 rootfs | `one-person-lab-webui` 多架构 OCI 镜像 |
| **运行时沙箱** | 原生 macOS POSIX | NTFS Electron 薄壳 + WSL2 Linux `x64` | 原生 Linux POSIX（支持无头浏览器模式） | PRoot (`seccomp-bpf`) Debian ARM64 | `node:26-bookworm-slim` 非 root 容器 |
| **双执行引擎** | `codex` + `agy`（Full 随包 / Standard 边缘快装） | WSL2 `runtime/` 预置 `node` + `codex` + `agy` | `codex` + `agy`（Full 随包 / Standard 边缘快装） | `/opt/codex` + `/opt/agy` 原生预置（含 L2 兜底） | `/opt/codex` + `/opt/agy` 原生预置 |
| **L0 工具闭包** | `uv`、`officecli`、`xberg`、`rg`、`fd`、`jq`、`rtk` | WSL2 `runtime/l0-tools.tar.gz` 对称预置（含 `xberg`） | 同左 7 项 L0 单二进制闭包 | `/opt/xberg` + `/usr/local/bin` 全量内置 7 项 L0 | `/opt/xberg` + `/usr/local/bin` 全量内置 7 项 L0 |
| **7+1 官方包种子** | Standard 联网收敛；Full 内置通用 `catalog-seed` | Standard 联网收敛；Full 内置通用 `catalog-seed` | Standard 联网收敛；Full 内置通用 `catalog-seed` | `/opt/opl/full-seed/opl/catalog-seed` 默认内置 | `/opt/opl/full-seed/opl/catalog-seed` 默认内置 |
| **OPL Link 远控宿主** | 随包共享 Node 版 `OPL Fleet Bridge.app` | 随包 `OPL-Fleet-Bridge-Windows-Embedded.zip` | **自适应双轨**：优先 `systemd` 独立守护，未装时自动回退进程内 `linkInternet` | 进程内直嵌 `@one-person-lab/opl-link-host` | 进程内直嵌 `@one-person-lab/opl-link-host` |
| **桌面操控与浏览器** | 原生 `dsh-cua-macos` + 系统 Chrome `playwright-mcp` | 系统 Chrome/Edge `playwright-mcp`（CUA 按平台演进） | 系统 Chrome `playwright-mcp` | 隐藏桌面 CUA，路由至工作区文件与网关能力 | 隐藏桌面 CUA，路由至 `/projects` 数据卷与网关能力 |

## 3. 关键收敛机制与工程契约

### 3.1 `Dockerfile`（Docker WebUI 与 Android 同源底座）的 L0 与种子闭环

`opl-studio/Dockerfile` 同时产出 `one-person-lab-webui` 多架构镜像与 Android ARM64 PRoot rootfs，必须保证两者开箱能力严格对称：

1. **L0 `xberg` 原生归档构建阶段（`xberg-builder`）**：通过 `scripts/oci/xberg-build-inputs.mjs` 优先从边缘运行时依赖清单 `/runtime-deps/manifest.json`（回退 `xberg-io/xberg` 官方 Release 摘要）解析 `linux-x64`（`xberg-cli-x86_64-unknown-linux-musl.tar.gz`）与 `linux-arm64`（`xberg-cli-aarch64-unknown-linux-gnu.tar.gz`），强制执行 SHA-256 校验，完整保留启动器 `xberg`、`xberg.bin` 与 `lib/libonnxruntime*` 动态库软链闭包至 `/opt/xberg` 并链接 `/usr/local/bin/xberg`，同时写入 `/opt/opl/seed/metadata.json`。
2. **默认内置通用 `catalog-seed`**：`release-webui.yml` 与 `build-android-runtime.mjs` 统一调用 `scripts/oci/stage-catalog-seed.mjs` 将 11 个官方能力包（7 个根包 + 传递必选依赖闭包）的签名 OCI 归档物化至 `.opl-frozen-inputs/catalog-seed`（兼容旧路径 `.opl-frozen-inputs/android-full-seed`），装入镜像 `/opt/opl/full-seed/opl/catalog-seed`。
3. **双入口自动导出 `OPL_FULL_RUNTIME_HOME`**：`docker-entrypoint.sh` 与 `android-runtime-entrypoint.sh` 在检测到 `/opt/opl/full-seed/opl/catalog-seed/catalog-index.json` 时统一导出 `OPL_FULL_RUNTIME_HOME=/opt/opl/full-seed`，使容器与安卓首启直接从本地种子秒级收敛 Official Profile。

### 3.2 Windows WSL2 载荷对称预置与轻量 Standard 边界

1. **双引擎与 L0 工具对齐**：[`contracts/app-windows-bootstrap-pins.json`](../../contracts/app-windows-bootstrap-pins.json) 与 [`release-stable.yml`](../../.github/workflows/release-stable.yml)（`prepare-wsl-host` 作业）除 `node` 与 `codex-cli` 外，一并解析 `linux-x64` 平台的 `agy-cli` 及 L0 工具（`uv`、`officecli`、`xberg`、`rg`、`fd`、`jq`、`rtk`）。`prepare-wsl-host-payload.mjs` 校验全部归档 SHA-256 后生成 `runtime/agy.tar.gz` 与 `runtime/l0-tools.tar.gz`，由 `windows-bootstrap.sh` 在 WSL2 初始化阶段校验清单摘要并原子部署至 `/opt/opl/studio-runtime/` 与 `/usr/local/bin/`。
2. **WSL2 Base 外置按需流式拉取**：Standard `.exe` 默认保持 `OPL_WINDOWS_WSL_BASE_EMBED=0`，仅绑定 `opl-wsl-base-x64.tar.zst` 的 SHA-256 与边缘镜像优先地址，将默认 Windows 安装包体积控制在轻量桌面区间，仅在目标机器缺少可用 WSL2 发行版时按需高速拉取。

### 3.3 Linux 桌面端远控自适应回退（消除远控空档）

- **macOS 与 Windows** 随安装包内嵌共享 Node 版 `OPL Fleet Bridge`，桌面主进程显式设置 `OPL_DISABLE_DESKTOP_EMBEDDED_LINK_INTERNET=1`，统一交由舰桥伴侣承载 `OPL Link` 手机远控与顶栏状态，彻底避免双进程抢占。
- **Linux 桌面** 在未随包捆绑 GUI 托盘版 `OPL Fleet Bridge` 时，**主进程不得默认注入 `OPL_DISABLE_DESKTOP_EMBEDDED_LINK_INTERNET=1`**：
  - 若系统已安装并运行 `opl-fleet-bridge` 或 `opl-link-host.service`（`systemd --user`），`OplHostCore.resolveActiveStandaloneLink()` 自动礼让并复用独立守护进程；
  - 若未安装独立守护进程，自动启用进程内 `linkInternet`（`StudioCodexHarnessAdapter` + `StudioAgyHarnessAdapter`），确保 Linux 桌面开箱即可扫码配对 `OPL Link` 并同时操控 `Codex` 与 `AGY` 双引擎。

### 3.4 五端运行时能力矩阵投射与前端优雅降级（`opl_app_carrier_capabilities.v1`）

为消除不同系统沙箱在特权能力上的报错割裂感，`OplHostCore` 通过 `capabilities().carrierCapabilities` 与 `readCarrierCapabilities` RPC 统一投射 `opl_app_carrier_capabilities.v1`：

- **`desktopCua`**：macOS（及后续已装原生 helper 的桌面端）为 `supported: true`（按 `elicit / allow` 引导系统辅助功能与录屏授权）；Docker WebUI 与 Android 明确返回 `supported: false`，前端隐藏无效的系统 TCC 权限引导卡片。
- **`nativeFileDialog` / `localPathReveal` / `setLogDirectory`**：三端 Electron 桌面为 `true`；Docker WebUI 与 Android 为 `false`，自动切换为容器 `/projects` 目录浏览、Android SAF 工作区导入导出及只读日志路径展示。
- **`remoteCompanion`**：五端均为 `supported: true, dualHarness: true`，精确标识当前运行于 `fleet_bridge_companion`、`adaptive_systemd_or_embedded` 或 `embedded_in_process` 模式。

## 4. 验收与防漂移门禁

1. **契约一致性校验**：`tests/release/five-platform-packaging-ssot.test.ts` 自动核对 `contracts/app-five-platform-packaging-ssot.json`、工作流配置（`release-stable.yml`、`release-webui.yml`、`release-android.yml`）与 `app-product-profile.json` 的 Official Profile 包集合及 L0 工具清单零漂移。
2. **容器与 Android 同源测试**：`opl-studio` 的 `tests/headless/docker-contract.test.mjs` 与 OCI 单测强制断言 `Dockerfile` 同时包含 `codex`、`agy`、`uv`、`officecli`、`xberg`、`rtk`、`rg/fd/jq` 以及通用 `catalog-seed` 挂载与 `OPL_FULL_RUNTIME_HOME` 自动激活逻辑。
3. **宿主能力与 Linux 远控回归**：`opl-studio` 的 `desktop` 与 `host-core` 测试集强制验证 `macos / windows / linux / docker / android` 五种载体下的 `readCarrierCapabilities` 投射结果及 Linux 桌面端 `OPL Link` 自适应内嵌回退行为。
