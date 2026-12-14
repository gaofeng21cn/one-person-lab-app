# OPL App 分发与安装 SSOT

## 产品边界与五端同构顶层契约

OPL App 面向桌面、移动端与容器发布同源工作台产品；五端（macOS arm64、Windows x64、Linux x64、Android 12+ `arm64-v8a`、Docker WebUI `linux/amd64` + `linux/arm64`）的打包同构、通用 `catalog-seed` 组装与跨端能力自适应规范由顶层设计 [`five-platform-packaging-and-experience-ssot.md`](five-platform-packaging-and-experience-ssot.md) 及机器真值 [`contracts/app-five-platform-packaging-ssot.json`](../../contracts/app-five-platform-packaging-ssot.json) 统一约束。

OPL App 对用户发布的桌面产品只有 **Desktop**。浏览器访问不是第二个 App 产品：
macOS 与 Linux Desktop 可在无图形会话中运行，并通过 Desktop 自带的 WebUI 提供同一工作台。

`--headless` 只安装 Framework Base/CLI，不安装 App，因此不属于 Desktop 发布产品。
Docker WebUI 保留为独立容器产品线，使用 GHCR 自己的版本、资格与移动标签；它不是
Desktop GitHub Release 的附加资产。Stable 自动以同一 App/Framework cohort 和统一版本
发布 Docker（默认内置与 Android 同源的 L0 `xberg` 与 8 包 `catalog-seed`）；它独立验收与恢复，不阻塞 macOS 主发布。完整入口见
[发布路径与矩阵](release/release-paths.md)。

## 名称、帮助与运行环境

正式界面统一使用 One Person Lab App；发布渠道单独显示，不把“预览版”写入固定产品名称。
帮助和反馈指向 App 的公开教程与问题入口。安装教程的文字、按钮路径和截图必须对应当前
Studio 界面，历史 AionUI 截图保留在 Git 历史中。恢复提示说明受影响功能、保留状态和
用户可执行的下一步，不要求普通用户操作内部更新源。

Codex CLI 与 Antigravity CLI（`agy`）构成受管优先（`Managed-First`）的双一等执行引擎：发布构建为首装种子读取冻结版本与摘要，运行期走香港边缘镜像（`opl-dl-cache`）与官方上游并发比对择新快车道，并完整共享 `$CODEX_HOME`、`~/.gemini` 与 OPL Gateway 凭据。桌面与线上容器运行时正向 **`L0 微内核单二进制 + L1 按需边缘拉取 + L2 云端/舰队算力池`** 演进（内置 `uv`、`officecli`、`xberg`、`rg/fd/jq/rtk` 并复用宿主 Node，剥离运行期 `Bun` 与客户端重型 `MinerU` 权重；具体实施与退出门禁归属 [`v1.1` 收敛计划](../active/v1.1-microkernel-dual-engine-and-fleet-bridge-plan.md)）。

## Codex 插件安装范围

安装器按 Package owner descriptor 区分交互式入口和内部能力。只有直接供用户使用的
交互式入口安装到用户的系统 Codex；`headless_internal` Package 使用 Framework state
下的 `internal-package-carrier`，由同一个原生插件管理器负责生命周期，Framework 聚合
实际安装状态。App 不另建插件清单，也不复制认证、Profile 或会话。

Scholar Skills 与 Fleet Agent 等内部能力包使用 `internal-package-carrier`；微信远程通道与 OPL Link 手机伴侣已由 Studio 原生插件（`opl-channel-weixin`）和 `opl-host-core` 直接交付。它们不以普通交互插件出现在系统 Codex 的已安装插件列表中。

升级后的 App 通过既有启动维护入口迁移旧安装：核验并复用已安装文件，验证内部安装和
Framework descriptor 可读取，再原生卸载系统 Codex 的旧条目。历史下载地址不可用不妨碍
同版本迁移；文件冲突或内部安装失败时保留原安装。后续启动没有旧条目时不重复写入。

## GUI 演进与升级路线

机器真值位于
`contracts/app-release-channel.json#shell_transition_policy`。当前正式 Desktop、Nightly 和
Docker WebUI 均使用 Studio。正式 App 保留既有安装身份与 Stable feed；旧 Aion Shell
已归档，仅保留迁移基线、历史发布与固定测试夹具。

| 身份 | Bundle ID / 安装路径 | 更新 authority | 当前用途 |
| --- | --- | --- | --- |
| 历史 OPL App（AionUI） | `cn.onepersonlab.opl` / `/Applications/One Person Lab.app` | App Stable feed | 自动升级到 Studio 实现 |
| 历史 OPL Studio Preview | `cn.onepersonlab.opl.studio.preview` / `/Applications/One Person Lab Preview.app` | 最终迁移 feed | 仅供既有安装转入正式 App |
| 正式 OPL App（Studio） | `cn.onepersonlab.opl` / `/Applications/One Person Lab.app` | App Stable feed | 唯一正式 Desktop 身份 |

因此有两条不同但最终汇合的升级路线：

1. **AionUI 主线用户原地自动升级。** 第一版 Studio 内核的正式 App 必须继续使用现有
   Bundle ID、安装路径、Stable repository、updater metadata 命名和严格递增版本。更新后
   第一次启动先执行幂等数据迁移，再进入正常 renderer。实现必须直接支持 cutover manifest
   声明的全部仍受支持 AionUI 版本，不能把用户曾经安装某个中间桥接版本作为正确性前提。
2. **Studio Preview 用户迁移。** 独立 Preview 发布已经退休，只保留最终迁移 feed 供既有安装转入正式 App。不同 Bundle ID 和 feed 不能冒充原地更新。
   最后一个 Preview 更新只能下载并校验 exact version、URL、SHA-256、Developer ID、
   notarization 和 Gatekeeper 均通过的正式 App，导出 Preview 的允许迁移状态，退出后安装或
   激活正式 App，由正式 App 完成导入并回写 receipt。Preview feed 永远不变成 Stable feed；
   正式 App 成功启动、迁移和 owner readback 前不得删除 Preview 或源数据。

状态分两类处理：

- Codex 对话、Gateway 凭据/账户、Framework Package/runtime/receipt、Workspace source 与
  domain artifact 继续从原 owner 读取。同一 `CODEX_HOME` 下直接读取
  Codex App Server 的同一批线程和消息，不创建副本或自动导入其他后端会话。旧 OPL 数据
  只提供可确认原生线程的置顶、排序和偏好；不扫描独立 AionUI/AionUi 数据目录。
- 只有 Shell 私有且不可重建的配置需要版本化迁移：语言、主题与无障碍偏好，非敏感的
  模型/推理/权限偏好，工作区选择与标签，canonical thread keyed UI metadata，未发送草稿，
  通知与日志位置。迁移清单不得包含密码、API key、token、cookie、Keychain material、
  AionCore/AionUI backend database、Codex 消息正文、Framework 状态或 Electron cache。

旧迁移索引和来源快照保留作恢复证据；无效或范围外关联退出自动迁移，不删除已经存在的
Codex 原生线程。没有原生关联的记录仍保留在来源中。草稿只迁移可读取的持久内容，旧进程
内存中的未保存草稿不能从磁盘恢复，也不能当作 Codex 会话迁移。

Docker 复用挂载的 Codex 数据，显式旧目录只读提供上述 Shell 元数据；未挂载的数据卷
不能由容器自动发现。新任务、消息、归档和删除继续使用 Codex 公开操作。

新候选先完成签名、公证与准确字节首装验收，再公开 Standard；随后验收真实升级链路，
必要时在同一可变 tag 修复资产并递增机器版本。迁移问题须修实现，不能仅扩大测试等待。
两条用户来源的升级与数据延续都要完成验证，但不把全部历史迁移测试设为每次普通发布的
重复前置条件。涉及升级身份、数据迁移或运行时协议的改动覆盖相应路线。源数据或 Preview
清理必须在正式 App 成功启动与 owner 回读后进行，固定 handoff 依赖的资产继续保留。

## Stable Desktop artifact

每个 Stable 版本只有一个 GitHub Release 和一个 `v<version>` tag：

| 成员 | 角色 | 发布位置 |
| --- | --- | --- |
| macOS arm64 Desktop Standard | 主发布、Latest 激活门槛 | 同一 Stable Release/tag |
| macOS arm64 Desktop Full | 可追加的离线密度 | 同一 Stable Release/tag |
| Linux x64 Desktop | 同版本 Desktop 成员 | 同一 Stable Release/tag |
| Windows x64 Desktop | 同版本 Desktop 成员 | 同一 Stable Release/tag |

Linux、Windows 和 Full 不创建 optional、adjunct 或独立 Release/tag。追加操作必须对
同名资产执行 digest CAS：缺失则上传，同名同 digest 视为幂等，同名不同 digest 失败关闭。

## Computer Use 分发一致性

Standard 与 Full 共用 Official Profile，包含 Med Auto Cast (`med-autocast`)。
MAC 及其 manifest 声明的必需素材库由 Framework Package 生命周期安装，所有 MAC 标准安装默认选择轻量目录包。Full 仅集成同一素材包经内容锁校验的小核心，解包上限为 50 MiB；已发布旧大包继续排除，直到 Framework 冻结来源指向新版目录包。用户可在软件中心为同一素材库选择“安装离线完整版”，该独立媒体安装不影响核心激活和默认依赖。Full 的小核心提供索引、来源、工具和随包组件，完整媒体离线能力由用户主动安装的完整版提供。
已有安装保留用户选择，只在首次安装或显式恢复 Official Profile 时收敛全部 roots。

macOS arm64 Standard 与 Full 均通过 Studio 应用随包的 DeepSeek Harness 原生
Computer Use（`@deepseek-ai/dsh-cua-mcp` + `@deepseek-ai/dsh-cua-macos`）提供桌面操作能力，
并通过 `opl-codex-native` 在启动 Codex App Server 时按 `required=false` 动态注入
`-c mcp_servers.dsh_cua.*`（不修改 `~/.codex/config.toml`）。Standard 与 Full 携带
完全相同的 Studio 内建 helper，不再下载或随 Full 包分发单独的 KimiCU 离线 seed。
默认授权模式为按应用弹窗确认（`elicit`），设置页同时提供切向无人值守 `allow` 模式的入口；
未授予 Accessibility / Screen Recording TCC 权限时不阻塞普通 OPL/Codex 对话，仅引导用户完成系统授权。

机器真值在 `contracts/app-release-channel.json#computer_use_distribution` 和
`contracts/app-gui-product-contract.json#computer_use_policy`；
人读设计与落地计划见 [`../product/gui/computer-use.md`](../product/gui/computer-use.md)。
这些追加不得改写主 macOS 资产、release body、updater identity 或 Latest。

不再发布独立 Native WebUI tarball、WebUI qualification tarball、`install-web.sh`，也不再
运行 WebUI follower、Native WebUI follower 或 optional existing-base publisher。

## 舰队伴侣（OPL Fleet Bridge）随包首装与功能自选边界

桌面端采用 **One Person Lab App + OPL Fleet Bridge** 协同构成完整体验：`OPL Fleet Bridge`（`gaofeng21cn/opl-fleet-bridge`）作为唯一跨平台舰队伴侣主仓，集成 `pulse_fuel`（脉搏与燃料）、`fleet_link`（多 Harness 手机远控，覆盖 Codex / AGY / Claude / DSH）、`gateway`（模型网关）与 `fleet_host`（跨机算力与桌面守护）四个内置可开关插件。

Fleet Bridge 的 [GitHub Latest Release](https://github.com/gaofeng21cn/opl-fleet-bridge/releases/latest) 独立发版演进，Homebrew Cask 与香港 `opl-dl-cache` 边缘镜像自动同步。通过 [香港最新 Embedded 清单](https://dl.medopl.com/fleet-bridge-releases/latest/OPL-Fleet-Bridge-Embedded.manifest.json) 实测回读到同一版本、构建号、归档大小和 SHA-256，清单字节与 GitHub 源站一致。

自 `v1.1` 收口起（未完工程项见 [`v1.1` 收敛计划](../active/v1.1-microkernel-dual-engine-and-fleet-bridge-plan.md)），桌面随附安装与生命周期遵循四条硬边界：

1. **开放自由组合、共享 Node 瘦身随附与 `Install-Once` 静默首装**：`OPL App` 与 `OPL Fleet Bridge` 保持解耦与开放组合，不维护跨仓静态版本锁文件；`Standard`、`Full` 及 `Nightly` 构建与 `install.sh` 均动态组合最新正式版 `OPL Fleet Bridge`，通过随附自描述清单（`opl_fleet_bridge_embedded_bundle.v1` 的 `sha256`、`size_bytes`、`build`）及 Apple Developer ID（`SVVC4TA784`）公证签名完成完整性校验（运行期通过 `OPL_FLEET_BRIDGE_NODE_BIN` 复用 OPL 受管 Node，纯 JS `werift` + 按需 `CrossDesk` 架构将 macOS 随附归档压缩至 `7.3～7.5 MiB` 量级）。冷启动引导（`runtime-bootstrap`）在首次安装时调用 `install-from-opl-app.sh` 静默装入系统并拉起；若本机已存在同等或更高 `CFBundleVersion` 则原位保留，绝不反向降级。
2. **尊重用户自由开关与主动退出（Zero Nagging）**：首次写入引导回执后，若用户手动退出 `OPL Fleet Bridge` 或将其移除，OPL App 日常启动绝不强行复活或静默重装，仅在用户于设置页主动启用远控或舰队功能时提供一键唤醒/恢复。
3. **分级默认启用策略**：新机首装默认开启零系统特权弹窗的 `pulse_fuel`、`fleet_link`、`gateway`；涉及跨机守护与 macOS 完全磁盘访问（FDA）的 `fleet_host` 仅在检测到既有舰队配置时自动开启，普通单机默认关闭待命（关闭的插件 0 子进程驻留）。
4. **独立自更新与五端远控无缝自适应**：`OPL Fleet Bridge` 安装后通过自身单一 Sparkle 2 `appcast.xml`（及对应平台伴侣通道）独立热更，不绑架 OPL App 发版频率；已随包内嵌舰桥的 macOS 与 Windows 桌面端默认禁用 Studio 进程内 `linkInternet`；尚未随包内嵌 GUI 舰桥的 Linux 桌面端采用自适应双轨（检测到独立 `opl-fleet-bridge` 或 `opl-link-host.service` 时自动礼让，未安装时自动回退进程内 `linkInternet`）；无独立桌面伴侣的 Docker WebUI / Cloud 容器与 Android 平板进程内直嵌 `@one-person-lab/opl-link-host`，保证五端一致的 `Codex` + `AGY` 双引擎远控体验。

## 安装入口

公开分发 authority 是 exact GitHub Release 中、经名称/URL/大小/SHA-256 校验的
`opl-install.sh`。仓库 `install.sh` 只服务已审阅 source checkout 的开发与恢复，不得在
公开教程中替代 Release installer，也不得把 `main` 或未验证的 Latest 字节作为 fallback。
Docker/WebUI 子安装器可保存 exact Release 身份缓存：元数据/网络中断时重算缓存大小和
SHA-256 后继续；明确 mismatch 只拒绝新字节并保留既有缓存/安装。可选 attestation 不属于
这条必需获取链。

### macOS

Homebrew 用户安装 Desktop Standard：

```bash
brew install --cask gaofeng21cn/one-person-lab/one-person-lab
open -a "One Person Lab"
```

Homebrew Tap（`gaofeng21cn/homebrew-one-person-lab`）仅分发 `opl` Formula（`opl_base`）与 `one-person-lab*` Cask（`opl_app`）；全部 OPL Packages 生命周期归属 Framework `opl pack`（Cask 边界标记 `# opl_packages_lifecycle_command: opl pack`），Nightly Tap 更新由 App `release-nightly-followups.yml` 单写推送。

直接安装使用 exact Stable tag 中的 DMG，或同 tag 的 `opl-install.sh`。Full 只从该
Release 的 `opl-release-manifest.json` 解析；缺失、重复或 digest 不一致均失败关闭。对用户端继续坚持**单一 Full DMG 下载入口**（不拆分为双文件下载）；按 Wave 2A 收敛目标，Full DMG 将取消二次 Electron/Studio 全量重编译，改为复用已签名/公证的 Standard `.app` 与单一无编译离线资源归档（`opl-offline-seed.tar.zst`），具体排期与保留边界见 [发布路径中的架构收敛规划](release/release-paths.md#家族架构收敛路线与轻量单文件-full-dmg-目标wave-1--wave-3)。

### Linux

Linux 使用 exact Stable tag 中的 `.deb`、`opl-install.sh`、
`opl-app-component-manifest.json` 与 `opl-desktop-platforms-manifest.json`。安装器必须证明
这些文件来自同一个 Release/tag，再校验 digest 并安装。Desktop 可在 headless host 上
启动内置 WebUI，用户通过浏览器访问该 Desktop 实例。

### Windows

Windows x64 installer、blockmap、`latest.yml` 与 updater receipt 均属于同一个 Stable
Release/tag。旧独立 Windows Preview/RC 发布入口已退役；当前通过同 tag 附加发布
交付 Windows。未签名状态与真实旧版升级是否通过认证须分别披露。

## 质量与指针

Stable/Preview 是质量；Manual/Automated 是触发方式；Latest 是可移动指针，三者互不替代。
Desktop GitHub Latest 只由合格的 macOS arm64 主发布激活。Full、Linux、Windows 的同 tag
追加不移动 Latest。

Docker WebUI 使用独立的 `independent_stable` 与 `independent_preview` authority：

- Stable 自动发布与主 Desktop 相同 cohort/日期版本的不可变镜像，随后以一次 CAS 同时
  移动 `:stable` 与 `:latest`；手动 Stable 修复仍使用同版本并接续 promotion；
- Preview 发布不可变版本，并在显式确认后只移动 `:latest`，保持 `:stable` 不变；
- 两者都绑定 WebUI source authority，promotion 消费 durable GHCR publication record。
  自动路径从 Stable 冻结 cohort 生成该 authority；仅有 Desktop run ID 或短期 artifact
  不能替代它。手动恢复可复用已合格镜像，但须核验其准确源码和资格来源。

## 真实完成

合同、测试、candidate、task branch 或单次 API 写入都不等于发布完成。终态至少需要：

1. canonical `main` 的 commit/tree/blob 回读；
2. 本地与 hosted 非发布门禁通过；
3. GitHub Release 的 exact asset name/size/SHA-256、Latest、draft/prerelease 状态回读；
4. 临时 Release/tag 的 exact absence；
5. 安装或公开下载的实际字节校验；
6. task-owned 临时目录、ref、worktree 与 lifecycle receipt 清理，`remaining=[]`。
