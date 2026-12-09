# Android 双产品拆分架构与本机运行时规划

Owner: `one-person-lab-app`
Purpose: `android_product_architecture_and_delivery_plan`
State: `split_standalone_android_and_opl_link_companion`
Related SSOT: [`opl-link.md`](opl-link.md) · [`app-android-local-host.json`](../../contracts/app-android-local-host.json) · [`app-remote-companion.json`](../../contracts/app-remote-companion.json) · [`app-remote-companion-wire.json`](../../contracts/app-remote-companion-wire.json) · [`app-remote-companion-internet.json`](../../contracts/app-remote-companion-internet.json)

> **架构定型（2026-12 收口）**：Android 端已完成清晰的**双产品解耦拆分**：
> 1. **One Person Lab Android（本仓 `android/`，包名 `cn.onepersonlab.opl`）**：独立全屏安卓工作台（类似桌面 Electron 壳），内置 Linux ARM64 Zstd 运行时（Codex CLI + 原生 `agy` CLI L1 + 8 个官方能力包与 CLI 工具链）、`dl.medopl.com` 双通道在线 OTA、原子回滚与内置 `@one-person-lab/opl-link-host`（`platform=android`）。
> 2. **OPL Link Android（收口至 [`gaofeng21cn/opl-link`](https://github.com/gaofeng21cn/opl-link)，包名 `cn.onepersonlab.opl.link`）**：纯轻量远程伴侣与商店合规客户端，专注通过 `link.medopl.com` 控制 Mac、Windows、Linux 或本平板。
> 下文保留的早期选型分析仅作背景记录；当前实施与验收均以 `android/README.md` 与 `contracts/app-android-local-host.json` 为准。

---

## 一、产品定位与路线取舍

Android 与 iOS 的本质差异在于系统开放度不同：iOS 无法在本地运行 `codex` 二进制，因此 `OPL Link` 在苹果生态严格定位为无本地执行器的远程伴侣；Android 具备 Linux 内核，可在用户态（如 PRoot + ARM64 Linux rootfs）运行标准 Linux CLI 与 Node.js 服务，但也受限于 Bionic libc、`W^X`、`Phantom Process Killer`、前台服务配额及应用商店审查政策。

结合现有 `opl-studio`（Headless WebUI + `opl-codex-native`）、`opl-link`（多电脑并发与 `/api/link` 协议）以及社区 `dsh-Go` 的实践经验，对三条可选路线对比如下：

| 对比维度 | 路线 A：全功能 OPL App 安卓版（WebView 套壳 + 全量 PRoot） | 路线 B1：OPL Link 安卓版 + 纯 DSH JS Harness（照搬 `dsh-Go`） | 路线 B2（选定路线）：OPL Link 安卓原生版 + 可选「本机 OPL Studio/Codex 节点」 |
| --- | --- | --- | --- |
| **与 OPL 架构一致性** | 仍是 Codex 权威，但手机易变成与桌面割裂的独立孤岛 | **冲突**：引入第二套 DSH Agent Loop、会话格式与模型路由，直接违背 [`app-shell-adapter.json`](../../contracts/app-shell-adapter.json) 的排除边界 | 远程通过 `/api/link` 路由至所属电脑与 Harness。本机节点通过 Studio 的官方 Codex 运行时执行 |
| **包体与依赖负担** | 极重：基础包体 300–500 MB，附带 Python/Skills 后轻松超过 1 GB | 中重：约 150–250 MB（含 Ubuntu rootfs 与 Node 运行时） | **分层可控**：基础纯远程伴侣约 20–40 MB；本机引擎按需下载安装 |
| **商店合规与分发** | 难以通过 Google Play 审核，只能侧载 APK | 无法上架 Google Play（`dsh-Go` 仅作 APK 侧载） | **双轨兼容**：Phase 1 首发走 GitHub Releases APK 灰度，但代码底座保持 `targetSdk >= 35` 与 16KB 页对齐合规结构，保留未来随时上架 Google Play/国内商店的能力；Phase 2 本机引擎增强版继续以 GitHub Releases 侧载分发 |
| **手机 / 平板 UI 体验** | 手机小屏 WebView 体验受限（键盘遮挡、手势冲突、密集桌面控件） | 移动端交互流畅，但缺少完整桌面级面板与 OPL 插件体系 | **大小屏兼得**：手机/折叠屏原生自适应体验，平板一键可进本机完整 Studio WebUI |
| **真机稳定性与预期** | 桌面重技能（视频渲染、Playwright、LaTeX、CUA）在手机极易 OOM/被杀 | 轻量 JS 稳定，但同一批 OPL Codex Skills 与桌面表现不一致 | **主链路零风险**：远程电脑承接重任务，本机节点聚焦轻量移动 Codex |

### 核心产品决定（路线 B2）

1. **单一产品入口，而非两个割裂 App**：Android 端统一以 **OPL Link** 作为产品载体，基础形态保持轻量原生远程伴侣，与 iOS 版共用相同的 Gateway 同账号发现与 `/api/link` 协议。
2. **「本机节点（Local Host）」抽象**：用户需要离线或无电脑时独立使用 Codex，可选择启用本机运行时，在本地拉起裁剪后的 `opl-studio` headless + 官方 `@openai/codex` + `opl-framework` core。在 OPL Link 的设备列表中，它以一台独立的本机 Host 与 Mac / Windows / Linux / Docker 主机平级呈现。
3. **平板工作台增强**：在宽屏安卓平板上，针对本机节点（及受信任的可直连节点）提供一键切入完整 `opl-studio` React WebUI 的内置 WebView 入口，兼顾轻量移动沟通与平板桌面化工作台需求。

---

## 二、总体架构与跨仓 Owner 分工

### 1. 运行拓扑

```mermaid
flowchart LR
    Android["Android 原生端 (Compose + M3 Adaptive)"]
    TabletWeb["平板可选 WebView (opl-studio dist/webui)"]
    Relay["link.medopl.com (WSS / coturn)"]
    RemoteHost["远端 OPL Link Host 或 Studio (Mac / Win / Linux / Docker)"]
    LocalHost["可选本机节点 (PRoot + ARM64 rootfs, 127.0.0.1 loopback)"]
    LocalCodex["本机 codex app-server + opl-framework core"]

    Android <-->|"opl_link_studio_wire.v2 (/api/link)\nLAN/P2P 优先 -> TURN -> WSS Relay + Noise_IK"| Relay
    Relay <--> RemoteHost
    Android <-->|"opl_link_studio_wire.v2 (/api/link)\n本机回环鉴权"| LocalHost
    LocalHost <--> LocalCodex
    TabletWeb -.->|"平板宽屏一键进入完整工作台"| LocalHost
```

### 2. 跨仓 Owner 分工

| 职责域 | Owner | 边界与交付说明 |
| --- | --- | --- |
| **产品边界、跨端协议与独立安卓壳** | `one-person-lab-app` | 维护 `android/` 独立应用（`cn.onepersonlab.opl`）、APK 签发 OTA、`app-android-local-host.json` 与跨端验收门禁 |
| **纯远程伴侣（iOS / Web / Android）与中继** | `opl-link` | 统一承载纯远程控制端（`cn.onepersonlab.opl.link` 等）与 `link.medopl.com` Relay/TURN 服务 |
| **Linux ARM64 运行时与 `/api/link` 宿主** | `opl-studio` | 构建签名 `opl-studio-android-<ver>-linux-arm64.tar.zst` Full 齐平运行包与 `opl-host-core` |
| **CLI 与账号认证桥** | `one-person-lab`（Framework） | 提供 `opl` CLI 核心状态/动作接口、Gateway 同账号认证与 8 个官方能力包投影 |
| **公网部署与容量限额** | `opl-instance-medopl` | 维护 `dl.medopl.com` 边缘镜像与 `link.medopl.com` 部署合同 |

### 3. 双产品解耦而非单壳硬塞的原因

- 早先将本机 PRoot 运行时与 OPL Link 三栏原生壳混装会产生双顶栏/双侧栏割裂感，并受应用商店政策约束；
- 拆分为 **`one-person-lab-app/android/`（全屏本机工作台）** 与 **`opl-link`（纯远程控制伴侣）** 后，前者追求与桌面 Full 对齐的 100% 全屏开箱即用体验，后者专注轻快远程协同且兼容商店合规，两者通过 `link.medopl.com` 无缝互通。

---

## 三、Android 客户端技术选型与多形态 UI 适配（手机 / 折叠屏 / 平板）

### 1. 技术选型：Kotlin + Jetpack Compose + Material 3 Adaptive

不采用 Flutter 或 KMP 重写全端，选定纯原生 **Kotlin + Jetpack Compose + Material 3 Adaptive**，核心考量如下：

1. **保护既有 iOS 投资**：`opl-link` 已有成熟的纯 SwiftUI 实现与真机闭环，引入 Flutter 或 KMP 只会给现有 iOS 线带来迁移摩擦，而协议边界已由 [`app-remote-companion-wire.json`](../../contracts/app-remote-companion-wire.json) 与测试夹具清晰冻结，在 Kotlin 中对等实现协议客户端与传输层成本可控。
2. **原生系统深度能力最顺手**：Android Keystore 硬件密钥库、`DocumentsProvider` + Storage Access Framework（SAF）、Foreground Service 生命周期、JNI 封装 `libproot.so`、16KB 内存页对齐、通知/分享 Intent 以及按需 WebView 桥接，均以原生 Kotlin 为第一等公民。
3. **跨窗口形态自适应能力成熟**：Material 3 Adaptive 原生提供 `WindowSizeClass` 与 `ListDetailPaneScaffold`，可一套代码覆盖直板手机、折叠屏内外屏及大屏平板。

### 2. 三档窗口自适应布局（按窗口可用空间决策，禁止按机型硬编码）

| 窗口断点 | 典型设备形态 | 布局策略与状态连续性 |
| --- | --- | --- |
| **Compact (`< 600dp`)** | 手机竖屏、折叠屏外屏 | 单列对话优先；工具调用过程默认折叠；审批（展示动作原因、对象、范围与完整 diff）、结构化问题与附件上传采用底部 BottomSheet；严格处理 edge-to-edge 安全区与 IME 软键盘弹起避让 |
| **Medium (`600dp – 840dp`)** | 折叠屏展开态、小尺寸平板 | 左侧 `NavigationRail` + 自适应双栏（设备/会话列表 + 当前对话）；折叠/展开/横竖屏切换及分屏窗口调整时，必须完整保留当前选中的 Host、`canonical_thread_id`、输入框草稿、待处理审批身份及滚动阅读位置 |
| **Expanded (`>= 840dp`)** | 10"–13" 安卓平板、横屏、桌面模式 / DeX | 常驻多电脑与对话侧栏 + 主对话区 + 右侧辅助检查栏（文件预览、Git 变更或审批详情）；针对本机节点（及受信任直连节点）提供「打开完整工作台」入口 |

### 3. 平板内置完整 WebUI 桥接原则

`opl-studio-client` 现有的 `codexWorkbenchStyleResponsive.ts` 已具备宽屏以及 `max-width: 980px`、`max-width: 760px`、`max-width: 680px` 等断点基础，因此**平板端不需要重写一套桌面级 React 工作台**，可在 Expanded 布局中按需挂载内置 WebView 承载本机 `opl-studio` `dist/webui`，并重点补齐四项移动端兼容：
- 触控热区放大与原本依赖鼠标 hover 显示的操作按钮在粗指针（`pointer: coarse`）下常驻可见；
- 拦截 Web 文件选择请求，桥接至 Android 原生 SAF 文件选择器；
- 接管系统返回手势/物理返回键与页面内抽屉/弹窗关闭状态；
- 限制 WebView 仅允许连接本机受认证的 loopback 原点（Release 下禁止任意外跳或明文非回环连接）。

### 4. 交互与安全底线（对齐 [`opl-link.md`](opl-link.md)）

- 中性表面、克制强调色，品牌、连接与运行态**均不使用绿色强调**；
- 长文本原生渲染 Markdown 与代码块复制，工作区文件区分引用与交付成果并提供系统预览/分享；
- 审批遵守主线大图/超大 diff 放行规则：保留完整动作原因与对象标识；若文件变更 diff 超过 `64 KiB` 或仅取得部分预览，须给出明确提示并仍允许用户单次批准（或交回电脑审阅）与拒绝；
- 严格遵循无离线写队列：断线期间保留本地草稿但禁用 mutation；发送结果未知时展示不确定态并回读 canonical 状态，**禁止自动重播**；
- 账号会话、设备身份与每台电脑签发的 30 天 bearer 凭据按 origin / account / host 隔离存储于 Android Keystore 加密存储，不入普通日志与消息历史。

---

## 四、本机 `OPL Studio / Codex` 节点方案与依赖裁剪

### 1. 为什么不能直接运行 Linux 桌面发行版？

现有 Linux 桌面版是 `x64` Electron `.deb`（见 [`distribution-and-install-ssot.md`](../delivery/distribution-and-install-ssot.md)），无法直接在 Android 运行，根本障碍有四点：
1. **Electron 无法运行于 Android**：Android 无桌面窗口系统与完整 X11/Wayland 生态；必须跳过 Electron 壳，复用 `opl-studio` 的 `linux/arm64` Headless HTTP/SSE 架构。
2. **用户态 C 库与基础路径不兼容**：Android 用户态采用 **Bionic libc**，系统缺少 `/bin/sh`（在 `/system/bin/sh`）与标准 `/etc/resolv.conf`；而官方 `@openai/codex` 预编译二进制为 `aarch64-unknown-linux-musl`，直接运行常触发平台校验、DNS 解析与 shell 路径失败。
3. **`W^X` 与二进制执行限制**：Android 10+ 禁止直接从应用私有可写数据目录通过 `execve` 启动可执行文件；需要通过 `jniLibs` 打包的原生装载器或专用可执行包装策略运行。
4. **Linux 沙箱原语受限**：非 Root Android 环境无法提供完整 mount/user namespace、`bwrap` 或普遍可用的 Landlock。

### 2. 选定执行底座与抽象接口

将本机运行时后端抽象为 **`LocalHostRuntimeAdapter`**，避免业务逻辑与底层容器机制死绑：

- **近期落地实现（PRoot + 精简 ARM64 rootfs）**：
  - 通过 `jniLibs/arm64-v8a/libproot.so`（及配套装载组件）启动精简版 Debian/Ubuntu ARM64 rootfs；
  - rootfs 直接对齐 `opl-studio/Dockerfile` 的 `node:26-bookworm-slim` ARM64 基线，从而**原样复用官方 Node.js 26 `linux-arm64`、官方 `@openai/codex`（`aarch64-unknown-linux-musl`）与官方 `opl-framework`**，不维护脱离上游的私有 Bionic Codex 分支。
- **远期可扩展后端（AVF / Linux Terminal）**：
  - 随着 Android 15/16+ 基于 AVF（pKVM）的原生 Linux 虚拟机逐步普及，后续可在不改写上层 `opl-studio` 与 OPL Link 协议的前提下，把硬件虚拟化后端作为 `LocalHostRuntimeAdapter` 的高配实现接入。

### 3. Android 本机运行时裁剪清单

| 分类 | 组件 / 包 | 处理策略与原因 |
| --- | --- | --- |
| **保留（Core）** | Node.js 26 (`linux-arm64`) | 驱动 `opl-studio` headless 与 `opl` CLI 的基础运行时 |
| **保留（Core）** | `opl-studio` headless 精简集 | 保留 `src/host/dsh/host.mjs`、`scripts/headless/server.mjs`、`opl-codex-native`、`opl-dsh-tool-mcp`、`opl-framework-bridge`、`opl-host-core`、`opl-web-routes`、`dist/webui` |
| **保留（Core）** | 官方 `@openai/codex` (`linux-arm64`) | 由冻结依赖清单与 SHA-256 校验，通过标准 `codex app-server` stdio 接入 |
| **保留（Core）** | `opl-framework` CLI 核心 + `ca-certificates`、`git`、`curl` | 支撑 `opl app state/action`、TLS 根证书、HTTPS 与代码工作区操作 |
| **可选按需扩展** | 轻量 Python / `uv` | 不打入首发基础 rootfs，在 Phase 2 后期作为独立按需扩展包提供 |
| **明确剔除（Non-goals）** | Electron、`@deepseek-ai/dsh-cua-*`、`@deepseek-ai/libreoffice-kit`、`@roamhq/wrtc`、`sherpa-onnx`、`@playwright/mcp`（Chromium）、Docker、大体积离线媒体包、默认常驻 Temporal worker | 手机无桌面 CUA 窗口、无本机 WebRTC 中转需求（本机走 loopback）、无离线大型渲染/浏览器自动化算力与内存预算；非显式启用定时任务时不常驻 Temporal worker |

### 4. 本机节点的能力定位、隔离与安全边界

1. **与远端电脑彻底隔离**：
   - 基础远程模式保持“手机端零模型凭据、零本地历史权威”；
   - 只有用户显式启用「本机节点」后，才在设备内部创建独立 `hostDeviceId` 的本机 OPL Host、独立 `CODEX_HOME` 与受控工作区目录，**绝不与远端电脑的对话历史静默混合或覆盖**。
2. **沙箱降级与显式披露**：
   - `opl-codex-native` 默认权限档 `:danger-full-access` 可在无 root 的 PRoot 下正常拉起工具与命令；
   - Android PRoot 无法提供桌面级 `:workspace` / `:read-only` 的内核 `bwrap`/`landlock` 沙箱。本机隔离边界由 Android 应用私有沙箱 + 显式授权的工作区目录保障；界面须清晰披露此差异，选择受限沙箱档位时须显式拦截或提示风险，不得假装存在内核级容器隔离。
3. **移动本机功能边界**：
   - 聚焦 Codex 移动独立对话、代码与文档编辑、轻量 CLI/Git/Skill、离线草稿和本地文件交付；
   - 明确不承诺在手机本地运行桌面重型领域管线（如 `med-autocast` 视频渲染、Playwright 浏览器抓取、重型 LaTeX/Quarto 编译）。

### 5. 本机工作区存储方案（社区成熟实践）

- **默认采用应用私有高速内部存储（`context.filesDir` 下的受控 POSIX 目录，如 `workspaces/`）**：Android 外部共享存储（`/sdcard` 的 FUSE / `sdcardfs`）不支持完整 POSIX 权限（`chmod +x`）、软链接与文件锁，且小文件 I/O 比内部存储慢 5–10 倍，会导致 `git`、`npm`、`codex` 频繁异常；SAF 返回的 `content://` URI 也不是标准 POSIX 路径，CLI 工具无法直接读写。
- **用户文件互通补齐方案**：
  1. 仿照 Termux 实现轻量的 Android **`DocumentsProvider`**，把应用私有工作区安全暴露给系统「文件」App 及第三方编辑器（如 MT 管理器、Obsidian、代码编辑器），既享有原生 POSIX 性能，又能在系统文件管理器直接浏览与编辑；
  2. 在对话结果文件卡片提供一键预览、系统分享与 **SAF 导出（保存到下载/文档目录）**，在输入与工作区入口提供 **SAF 导入（从手机拷贝文件或文件夹进工作区）**。

### 6. 双形态分发策略

| 分发渠道与形态 | 包名与原生要求 | 包体与包含内容 | 目标用户与定位 |
| --- | --- | --- | --- |
| **OPL Link Android（纯远程伴侣）** | `cn.onepersonlab.opl.link`，`targetSdk >= 35`、16KB 页对齐、无 PRoot/可执行下载 | 纯原生远程伴侣，归属 `opl-link` | 面向商店分发与远程控制 Mac/Linux/平板的场景 |
| **One Person Lab Android（独立本机版）** | `cn.onepersonlab.opl`，`jniLibs/arm64-v8a/libproot.so` + 16KB 页对齐，strict SSHSIG + SHA-256 验签 | APK（~23 MB）+ Zstd Full 齐平运行时（Codex + 原生 `agy` L1 + 8 个官方能力包） | 面向侧载全屏本机 AI 工作台与内置 Link Host |

---

## 五、关键技术风险与工程对策

| 风险项 | 触发原因与真机表现 | 工程对策与兜底方案 |
| --- | --- | --- |
| **`W^X` 与高 `targetSdk` 限制** | Android 10+ 禁止从应用私有数据目录直接 `execve`；商店要求 `targetSdk >= 35` 与 16KB 页对齐 | 基础纯净版完全剥离 PRoot 与外部二进制加载；增强版在 Phase 0 验证「高 `targetSdk` + `jniLibs/lib*.so` 装载器」全链路可用性，仅在不可逾越时将侧载版与商店版做构建变体隔离 |
| **无本地真机下的厂商内核与 `proot` 兼容盲区** | 本地无安卓真机：ARM64 AVD 运行标准 AOSP Android 15/16，无法运行小米 HyperOS 等闭源系统镜像，也无法提前覆盖华为鸿蒙或厂商魔改内核的 `proot`/`seccomp`/`getcwd` 坑及真实蜂窝 NAT 直连率 | 本地仅按最新款小米手机与小米平板规格配置 ARM64 AVD 完成标准 AOSP 门禁并标记 `emulator_qualified`；厂商 ROM 内核兼容与真机网络穿透由 GitHub Releases 灰度反馈收集，**严禁将模拟器通过宣称为真机或 HyperOS 已验证**；PRoot 探测失败时仅局部降级禁用本机节点，绝不阻塞远端连接主链路 |
| **PRoot 下双栈 DNS `EAI_AGAIN` 与 `/etc/resolv.conf` 缺失** | Android 不维护 `/etc/resolv.conf`；部分 Wi-Fi 下 glibc 双栈并行解析会因 `AAAA` 超时导致 Node / Codex 网络失败 | 宿主机监听 Android `ConnectivityManager`/`LinkProperties` 变化，实时写入 rootfs 内 `/etc/resolv.conf`；内置 `options no-aaaa` 开关与 IPv4 优先兜底 |
| **Phantom Process Killer（32 子进程上限）** | Android 12+ 默认限制单应用派生的后台幽灵子进程总数（含终端、Node、Codex、MCP、Git/Python 工具链），超限会被内核静默 SIGKILL | 精简掉非必要常驻 daemon（Temporal worker 等）；限制并发工具子进程上限；在诊断面板实时观测活跃子进程数并提示高风险机型关闭限制或转用远端主机 |
| **Android 15+ 前台服务 6 小时配额与国产 ROM 杀后台** | `dataSync` 前台服务在 Android 15+ 存在 24 小时累计 6 小时配额，超时不 `stopSelf()` 会崩溃；小米 HyperOS 神隐模式/自启动限制在本地模拟器无法复现 | 仅在本机引擎启动或存在活跃 turn 时按需申请前台服务，空闲即时停止并响应 `onTimeout()`；提供电池优化/自启动白名单引导，并将国产 ROM 后台存活率作为 GitHub Releases 灰度观察指标；被杀后依赖 `opl-link` 断线重连协议自动重新拉起并 `readThread` 回读权威状态 |
| **PRoot I/O 性能与手机存储膨胀** | `ptrace` 文件系统映射导致大量小文件读写（`npm`/`git`）慢 2–5x；外部共享目录在 POSIX 语义下损耗更严重 | 沿用第 4.5 节 `filesDir` 内部高速目录 + `DocumentsProvider` + SAF 导入/导出方案；设置页透明展示本机节点磁盘占用明细，提供一键清理缓存与完整卸载重置 |

---

## 六、分阶段实施路线与当前收敛定位

### Phase 0：ARM64 虚拟机技术验证 PoC（**已局部验证并归档**）

已在标准 Apple Silicon ARM64 Android 15 AVD 证明核心技术路径可行，`scripts/phase0/` 一次性探针已清理：
- **已通过项（`emulator_qualified`）**：`untrusted_app` 域 PRoot 启动与公网 HTTPS 连通、ELF 16 KiB 对齐、`opl-studio` `0.1.19` 签名 ARM64 归档的应用内验签/解包/启动、`/healthz` 与 `/api/link/bootstrap` 回读、Framework `opld` `app.state.get(profile=fast)`、官方 Codex `0.172.0` `app-server` `initialize` 与无凭据 `account/read`、平板同源鉴权 WebView `/first-run` 首屏渲染，以及 **15 分钟强制 Doze 恢复（900,001 ms）**。
- **未补齐项（随 Phase 2 暂缓）**：真实登录态 Codex 10 轮联网会话、guest 动态 DNS `/etc/resolv.conf` 同步、双版本升降级与 `2.59 GB` rootfs 瘦身。因 Phase 2 转入暂缓观察，暂不再为追求全套 Go 门禁消耗跨仓维护成本。

### Phase 1 & Phase 2 收敛成果：独立版与伴侣端双轨成型

- **One Person Lab Android (`one-person-lab-app/android/`)**：已完成 `:core:runtime` + `:app` 独立全屏应用、真机小米平板（HyperOS / Android 17）seccomp PRoot 验证、Zstd 运行时 + APK 双通道 `dl.medopl.com` 边缘 OTA 与原子回滚、双后端（Codex + 原生 `agy` L1）与 8 个官方能力包开箱即用。
- **OPL Link Android (`opl-link`)**：聚焦纯远程伴侣，撤销本地混搭包袱。

### Phase 3：Android 原生系统深层扩展（**保持克制 / Non-goal**）

- **已保留入口**：SAF 工作区导入导出、`DocumentsProvider` 与通知栏保活控制。
- **暂不推进**：日历、提醒、位置、相册摘要、通知上下文或无障碍屏幕采集等高敏原生权限模块均不作为主工作台前置依赖。

---

## 七、已拍板基线决策（2026-12 收口更新）

| 决策项 | 已确认结论 | 说明与边界 |
| --- | --- | --- |
| **1. 源码仓与产品拆分** | **独立 `One Person Lab Android` 归属 `one-person-lab-app/android/`**，纯远程伴侣归属 **`opl-link`** | 各自独立发布与演进，消除外框套娃与历史包袱 |
| **2. 测试与验证基线** | 单测（JVM + Kotlin/TS 契约）+ **物理小米平板実测回读** | 本地校验涵盖 16KB 对齐、XDG 映射与真实 `link.medopl.com` 链路 |
| **3. 本机工作区存储** | 私有高速内部存储（`filesDir` POSIX 目录）+ `DocumentsProvider` + SAF 导入/导出 | 保障原生 POSIX 语义、工作台性能与外部文件互通 |
| **4. 自动构建与分发** | `dl.medopl.com` 香港边缘加速（`Range` 断点续传）+ GitHub Releases `android-v*` 预发布通道 | APK 验签指纹与运行时 Ed25519 SSHSIG 双重防线 |
