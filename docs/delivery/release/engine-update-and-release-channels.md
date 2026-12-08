# OPL 引擎式更新、同源周度晋升与 v1.0.0 发版规范（SSOT）

Owner: `one-person-lab-app`
Purpose: `engine_update_and_release_channels_ssot`
State: `active`
Version: `2.1`
Effective Date: `2026-12-07`
Machine boundary: 本文是 One Person Lab App 在“薄壳桌面载体 + 多版本双引擎槽位（Codex CLI / AGY CLI）+ 微内核按需分层工具链 + OPL Fleet Bridge 伴侣协同 + 香港边缘缓存节点（`opl-dl-cache`）”架构下的最高发版与晋升权威规范（SSOT），统领日常自动 `Canary` 发布、每周同源自动验收晋升 `Stable`、三道稳定版质量门禁（净室 VM + 全页面 UI 巡检 + 认知签收）以及 `v1.0.0+` 标准 SemVer 纪元演进。机器可校验契约以 `opl-release/schemas/opl-channel-manifest.v1.schema.json`、`opl-release/schemas/opl-channel-qualification-receipt.v1.schema.json`、`contracts/app-release-channel.json` 及 `one-person-lab` 运行时实现为准。

## 1. 核心设计哲学与五大不变量

1. **同源构建、同摘要晋升（Build Once, Promote Same Digest）**：
   - **`Stable` 稳定版绝不单独从头重编！**
   - 无论是日常高频模块/双引擎快照，还是极低频的桌面薄壳安装包，均严格遵循 **“候选阶段一次性构建并锁定 SHA-256 → 自动化全检通过 → 原地切换指针/标签直接转正为 `Stable`”**。彻底杜绝因二次重编引入依赖漂移、签名差异与重复耗时。
2. **每日自动 `Canary` + 每周自动全检转正 `Stable`（Weekly Release Train）**：
   - 日常合入 `main` 或上游引擎更新时，系统自动完成烟测并推入 `Canary` 先行流；每周固定窗口（或紧急热修手动触发时），系统直接锁定当前 `Canary` 快照自动跑完**全量净室 VM 首装登录 + 全页面 UI 交互走查**，全部通过后**同版本零重编直接晋升为 `Stable`**；任一门禁不过则自动阻断，`Stable` 保持上一周健康快照不动。
3. **公开发布安装器唯一保留两款：`Standard` 与 `Full`（装后 100% 同构）**：
   - `Standard`（轻量在线版）与 `Full`（单文件离线完整版，内嵌 `Codex` + `AGY` 双离线种子及工具链/六大智能体）在首次启动后收敛至**完全一致的用户态多版本受管目录**，并在桌面端随包静默配齐 `OPL Fleet Bridge` 伴侣底座。`Full` 用户装好后在有网环境下与 `Standard` 共享同一套 MB 级增量热更，终身无需重复下载 GB 级大包；纯内网环境通过 `.oplpack` 单引擎包离线升级。
4. **退役重型每日 Nightly DMG，统一为单一公证壳内 `Stable / Canary` 清单切换**：
   - 所有用户统一安装经过完整 Developer ID 签名与 Apple 公证的正式版桌面壳，通过“设置 → 运行时与维护 → 更新通道”在 `稳定版（Stable，默认）` 与 `先行版（Canary）` 之间无损切换。
5. **会话租约保护与双层无感兜底（Fail-Open & Zero-Disruption）**：
   - 引擎升级写入不可变版本目录槽位，受 `active-leases/` PID 租约保护，绝不中断正在执行的对话轮次；网关账号无 `gemini` 或无 `codex` 单边分组权限时严格静默隐藏/回退且零报错；`agy` 二进制未就绪或极端受限网络下自动回落内置 `L2 EmbeddedGeminiHarness`。

## 2. `v1.0.0` 标准 SemVer 纪元与历史版本归零规则

当四正交模块、双引擎槽位与边缘缓存基线全面成型后，OPL App 桌面载体正式告别早期高频内测阶段的 `vYY.M.D`（及 `26.12.591` 机器偏移编码）日历版本号，切换进入 **`v1.0.0` 标准 SemVer 正式纪元**：

| 版本维度 | `v1.0.0` 纪元标准规则 | 递增触发条件 |
| --- | --- | --- |
| **桌面载体壳版本（`one-person-lab-app`）** | 标准 SemVer：`vMAJOR.MINOR.PATCH`（起点 `v1.0.0`，展示版本号、应用包 `CFBundleShortVersionString`、`updaterVersion` 与 Git Tag 四位一体严格相等） | **极低频**：`PATCH`（`1.0.1`）用于原生主进程小修或按月刷新首装种子/随附伴侣保底构建；`MINOR`（`1.1.0`）用于新增原生伴侣随包自动安装、微内核运行时分层切换、Electron 升级或提升 `min_shell_abi`；`MAJOR`（`2.0.0`）仅用于重大架构代际跃迁 |
| **舰队伴侣底座（`opl-fleet-bridge`）** | 独立标准 SemVer（`product-version.json` 如 `v1.0.4`）+ 单一 Sparkle 2 `appcast.xml` | **独立按需发版（与桌面壳解耦）**：日常功能与四大内置插件（`pulse_fuel / fleet_link / gateway / fleet_host`）走自身 Sparkle 通道原子自更新；OPL App 仅随包提供首装保底版本（`CFBundleVersion` 高覆盖低、绝不反向降级） |
| **DSH 工作台与宿主插件（`opl-studio`）** | 各插件独立 SemVer（如 `@gaofeng21cn/opl-studio-client@0.1.42`、`@gaofeng21cn/opl-agy-native@0.1.14`），聚合锚点 `dsh-plugins-latest` | **日级高频**：UI 页面、模型路由策略、设置交互等每次变更递增对应插件 SemVer 合入 `main`，**绝不触发桌面壳打 Tag** |
| **OPL Base 框架底座（`one-person-lab`）** | 独立 SemVer + 附注标签 `vX.Y.Z`（如 `v0.4.0`，历史 `framework-v*` 兼容保留） | **周/双周级**：守护进程 `opld`、网关配钥、Runway 引擎槽调度与状态机变更时独立发版 |
| **双 CLI 执行引擎（`codex` / `agy`）** | 沿用上游原生 SemVer（如 `codex 0.175.0`、`agy 1.5.25`）+ SHA-512/SHA-256 强锁 | **直通快车道（脱离周度壳门禁）**：默认采用 `Managed-First`（受管优先 + 共享 `$CODEX_HOME`/`~/.gemini`，高级设置保留“使用本机外部 CLI”免重启热切换开关），并发比对边缘镜像与官方上游（npm / Homebrew Cask）取 SemVer 更高者，切换前执行本地真机协议冒烟，健康转正后自动清理 `previous`（稳态磁盘仅留 1 份）；通道快照中的引擎版本在 `auto_update_engines=true` 时作为 **Minimum Verified Floor**（绝不反向降级本地已升级的更高受管版本） |
| **领域智能体与软件中心包** | 各领域仓独立 `opl.package.v2` SemVer + GHCR OCI Digest | **按需独立发布**：各智能体在各自仓库独立演进，由 `opl-catalog` 索引分发 |

### 2.1 `v1.0.0` 立元与历史旧版清理安全边界

1. **纪元切换方式**：以通过全套三道门禁验收的干净基线正式发布 `One Person Lab v1.0.0`（同时挂载 `Standard` 全平台安装包与 `Full` 单文件离线包），移除旧日历版本号偏移兼容逻辑，全员进入标准 SemVer 单调递增轨道（若需兼顾极少量 `26.*` 存量测试包在线过渡，仅在 `desktop/updater.mjs` 保留一条 `major === 26` 视作 Pre-1.0 的单向升级白名单）。
2. **历史 Release 清空范围与保留红线**：
   - **可彻底清空**：`one-person-lab-app` 仓库下 `v1.0.0` 之前的所有 `v26.*`、`v26.*-nightly`、`v26.*-preview` GitHub Releases 与对应 Git Tags；同步移除 `homebrew-tap` 中的 `one-person-lab-nightly.rb`，并清理边缘节点 `/var/cache/opl-dl-cache/app-releases/` 下的历史 `v26.*` 缓存目录。
   - **严禁误删的两个在线热更数据源**：必须保留 `opl-studio` 仓库下的 `dsh-plugins-latest` Release，以及 `one-person-lab` 仓库下的最新 `v*`（含历史 `framework-v*`）Release。

## 3. 全链路运转流程：日常自动 `Canary` → 每周同源晋升 `Stable`

整套研发与发版节奏按 **“平日自动入轨 `Canary`、周末自动全检同包升 `Stable`、紧急热修一键直通”** 闭环运行：

### 3.1 平日自动化先行轨道（Daily Auto-Canary，无需人工发版）

1. **模块合并即产物就绪**：
   - 改动工作台 UI 或宿主插件 → 在 `opl-studio` 执行版本递增合并 `main` → `release-dsh-plugins.yml` 在 **2～4 分钟**内编译校验并更新 `dsh-plugins-latest`。
   - 改动 OPL Base 框架 → 在 `one-person-lab` 推送附注标签 `vX.Y.Z` → `publish-framework.yml` 产出带 SLSA 溯源的 OCI 镜像与 `.tar.gz` 归档（约 `1.2 MiB`）。
   - 上游发布新版 `Codex CLI` 或 `AGY CLI` → 定时探测任务通过边缘镜像拉取二进制并执行冷启动协议烟测（`--version` + 最小握手 + 禁用内置自更新）。
2. **若检测到薄壳原生指纹（`oplShellFingerprint`）变化**：
   - 仅当 Electron 版本或 `desktop/` 原生代码变更时，自动或手动触发一次候选壳构建，一次性产出**已完成 Developer ID 签名与 Apple 公证装订**的 `v1.x.y` 候选资产（GitHub Release 标记 `prerelease: true`，不动 `Latest` 指针）。
3. **自动生成不可变快照并推进 `Canary`**：
   - `opl-release` 将最新通过单元与协议烟测的模块版本及 SHA-256 摘要组装为不可变快照 `channels/snapshots/<snapshot_id>.json`，调用 `publish-channel-snapshot` 原子更新 `channels/canary/manifest.json`。
   - 开启 `Canary` 通道的开发机与内部测试设备在 2 分钟 TTL 内自动增量热更到该快照。

### 3.2 每周固定班车：全量验收与同版本零重编转正（Weekly Stable Train）

每周固定时间窗口（默认每周日凌晨定时触发，同时支持维护者随时手动 `workflow_dispatch` 触发紧急热修转正）执行 `qualify-and-promote-stable` 流水线：

1. **步骤一：锁定待晋升 `Canary` 快照（零重新构建）**：
   - 读取 `channels/canary/manifest.json` 当前指向的 `<snapshot_id>` 与 `snapshot_digest`。
   - 若该 `<snapshot_id>` 已等于当前 `channels/stable/manifest.json` 的 `snapshot_id`，直接输出 `unchanged` 并结束（零算力消耗）。
2. **步骤二：针对同一份快照执行“三道稳定版硬门禁”（见第 4 节）**：
   - 测试对象严格锁定该 `<snapshot_id>` 声明的精确二进制与插件摘要，**绝不重新拉取 `main` 最新未测代码或重新打包**。
3. **步骤三：同摘要直接晋升 `Stable`（或自动阻断保留上周稳定版）**：
   - **全部通过**：自动签发绑定 `snapshot_id` 与 `snapshot_digest` 的 `opl.channel-qualification-receipt.v1`（`status: "passed"`），调用 `opl-release promote-channel --snapshot-id <snapshot_id> --qualification-receipt <receipt.json> --target-channel stable`：
     - 纯热模块/引擎周（占 95%）：仅原子更新 `channels/stable/manifest.json` 指针，5 分钟 TTL 内全网稳定版用户静默增量获更。
     - 含新薄壳候选 `v1.x.y` 的周：除更新 `channels/stable/manifest.json` 外，直接将该**已公证同 SHA-256** 的 GitHub Release 原地取消 `prerelease`、设为 `Latest` 并同步 Homebrew `one-person-lab` / `one-person-lab-full` Cask，**全程零二次编译、零二次公证**。
4. **步骤四：条件式新用户首装基线重封装（Weekly Slipstreamed Installer Refresh，`ENABLE_WEEKLY_INSTALLER_REFRESH=true`）**：
   - 当每周 `promote-stable` 成功且模块/框架/智能体目录快照相比当前 GitHub `Latest` 安装包内置种子存在实质更新时（无更新则自动 `unchanged` 跳过，绝不空刷版本），`weekly-promote-stable.yml` 自动递增 `PATCH`（如 `1.0.1`）派发 `release-stable.yml`（含净室 VM + 7 域全页面 UI 走查），刷新公开 `Standard` / `Full` / Windows / Linux 首装包与 Homebrew Cask。
   - **新老用户双层解耦**：首次下载的新用户（含离线 `Full` 包用户）永远直接装上本周最新稳定版全家桶，无需装老版本再二次升级；已安装的老客户端通过 `desktop/updater.mjs` 比对 `oplShellFingerprint` 发现壳层未变，自动 `0 B` 静默跳过整包客户端重装，仅通过 `channels/stable/manifest.json` 后台无感热更模块。
   - **任一门禁未通过（Fail-Closed）**：拒绝修改 `channels/stable/manifest.json`，稳定版用户 100% 不受影响；自动归档失败日志与异常页面 UI 截图供修复，修复合入下一版 `Canary` 后重跑验收即可晋升。

## 4. 稳定版三道晋升质量门禁规范（Stable Qualification Gates）

任何 `Canary` 快照想要晋升为 `Stable`，不论是否改动桌面薄壳，都必须完整通过以下三道贴合真实用户视角的验收门禁，并生成机器可校验回执：

### Gate 1：Tart 净室虚拟机全新首装、登录与双引擎真测（`clean_vm_install_login`）

在自有 `opl-cert-mac-tart` 空白 macOS 虚拟机快照上自动化执行：

1. **全新首装与系统信任**：挂载当前正式壳（或本轮候选新壳），验证 Developer ID 签名、Apple Stapler 票据与 Gatekeeper `spctl` 零弹窗放行；`Full` 基线更新周同步在断网态验证 `Codex` + `AGY` 双离线种子零外网解压入槽。
2. **冷启动对账与热快照拉取**：启动应用，指向待验收 `<snapshot_id>` 清单，验证 DSH 插件、OPL Base 与双引擎多版本槽位（`engines/codex/current`、`engines/agy/current`）激活成功且版本与快照完全一致。
3. **真实账号登录与双后端对话闭环**：
   - 使用测试网关账号完成 OPL Gateway 登录，验证具备双组权限时 `gpt-*`（Codex 引擎）与动态下发的 `gemini-*`（AGY 引擎，`gemini-4-neon` 置顶 + `xhigh`）各跑通至少 1 轮真实流式响应；
   - 验证无 `gemini` 分组权限账号登录零报错、自动清理残留凭据且界面不展示不可用 `gemini-*` 模型；
   - 覆盖升级测试：在预置旧版用户会话与工作区数据的 VM 上升级至目标快照，确认历史会话、设置与产出物 100% 完好保留。

### Gate 2：全页面 UI 逐页自动化走查与零坏点断言（`ui_all_pages_walkthrough`）

通过 Electron CDP 自动化驱动真实渲染窗口，逐一打开、操作并高清截图以下 **7 大必检界面域（全覆盖用户可见表面）**：

| 巡检编号 | 必检页面 / 视图域 | 自动化交互动作与核心断言 |
| --- | --- | --- |
| **UI-01** | **首启欢迎与网关登录卡** | 检查未登录态引导文案、网关登录表单交互、已连接账号配额/状态展示，无术语生造或原始错误栈 |
| **UI-02** | **对话主工作台与模型选择器** | 打开模型下拉框与思考强度选择器、发送消息、检查代码块与内联卡片渲染、附件按钮可点击且无遮挡 |
| **UI-03** | **左侧项目目录与会话树** | 新建项目会话、切换会话、重命名与归档菜单弹出正常，长标题省略号截断自然无横向溢出 |
| **UI-04** | **设置中心全部 7 个分区逐页遍历** | 依次点击进入 `概览`、`账号与模型`、`连接与部署`、`工作区`、`能力与指令`、`运行时与维护`、`偏好设置` 七页，验证所有开关/下拉框响应正常 |
| **UI-05** | **软件中心与领域能力包页** | 检查六大核心智能体及扩展能力卡片状态徽章、详情视图、安装/更新操作按钮可用性 |
| **UI-06** | **更新维护、引擎槽位与存储盘点页** | 验证 `稳定版 / 先行版` 通道切换器、当前/上一代引擎槽版本展示、`.oplpack` 导入入口及存储目录扫描读数正常 |
| **UI-07** | **亮色/暗色双主题与中英双语切换** | 在 `Light` / `Dark` 主题及 `简体中文` / `English` 语言下复查关键主视图与设置页，确保对比度合规且无半截未翻译词条 |

**一票否决硬指标（任一大于 0 即判定 `failed`）**：
- 渲染进程未捕获异常、`UnhandledPromiseRejection` 或严重 `console.error` 数量必须为 `0`；
- 死按钮（点击无响应、指向未注册 Action 或被透明层遮挡不可点）数量必须为 `0`；
- 内部机器字段泄漏（如裸露 `:danger-full-access`、`__auto`、`undefined`、`NaN`、原始內部 ID 或未本地化 Key）数量必须为 `0`；
- 白屏、无限骨架屏卡死（超过 5 秒未收敛）或容器可视区严重裁切数量必须为 `0`。

### Gate 3：用户认知走查与晋升回执签章（`ux_cognitive_review`）

1. **UI Atlas 拼图归档**：Gate 2 自动输出包含上述全部页面亮/暗色高清截图与 DOM 断言摘要的 `ui-walkthrough-atlas/` 证据包。
2. **认知一致性审查**：由多模态视觉审查脚本（及重大界面改版时的人工抽检）核验页面层级是否符合直觉认知、提示文案是否清晰说人话、空状态是否有明确下一步引导。
3. **签发强绑定晋升回执（`opl.channel-qualification-receipt.v1`）**：
   - 回执必须绑定精确的 `snapshot_id`、`snapshot_digest`、三道门禁各自的 `status: "passed"` 与证据运行链接。
   - `opl-release promote-channel --target-channel stable --qualification-receipt <path>` 在写入 `stable/manifest.json` 前强制核对回执签名摘要：若回执缺失、任一门禁非 `passed` 或 `snapshot_digest` 与快照文件不一致，直接拒绝晋升。

## 5. 安装包体积基线与构建提效规范

### 5.1 `v1.0.0` 实测基线与 `v1.1.0` 微内核瘦身预算守卫

- **当前 `v1.0.0` 实测体积基线**：
  - `Standard` 桌面标准包（macOS arm64 DMG）：约 `420 MiB`（红线 `<= 450 MiB`；壳不变时存量用户 `0 B` 跳过，壳变时走 `.blockmap` 差分下载 `20～60 MiB`）。
  - `Full` 单文件离线包（macOS arm64 DMG）：控制在 **`850～950 MiB`** 区间（含 `AGY` + `Codex` 双引擎种子、Python/Node/OfficeCLI/uv 工具链与六大智能体）。
- **`v1.1.0` 微内核单二进制瘦身与舰桥随附收敛目标**（执行蓝图见 [`v1.1` 收敛计划](../../active/v1.1-microkernel-dual-engine-and-fleet-bridge-plan.md)）：
  - **L0 微内核单二进制打底**：随核心内置 `uv`、`officecli`（.NET AOT）、`xberg`（日常百种文档毫秒转 Markdown）及 `rg / fd / jq / rtk` 微工具集；运行期统一复用宿主 Node，**移除运行期 `Bun`（省 `90～100 MiB`）**；`Standard` 与容器剥离预装 Python 解释器（脚本走 PEP 723 按需拉取，省 `120～200 MiB`，仅离线 `Full` 包保留精简 Python 3.12 种子）。
  - **L1 按需边缘加速与 L2 重模型卸载**：`typst`、`ffmpeg`、`pandoc` 纳入香港 `opl-dl-cache`（`/runtime-deps/`）摘要锁白名单按需秒拉；**彻底将本地 `MinerU` 重依赖与模型移出客户端打包**，复杂双栏论文/公式解析统一经 `mineru-open-api` 路由至 OPL Gateway 或舰队 GPU 算力池。
  - **共享 Node 轻量随附 `OPL Fleet Bridge`**：随 `Standard` / `Full` 内嵌的 `OPL Fleet Bridge` 通过 `OPL_FLEET_BRIDGE_NODE_BIN` 共享受管 Node（剔除独立 `Helpers/node` 重复拷贝），随附压缩载荷预算为 **`12～16 MiB`**。macOS Developer ID 签名的 `1.0.5` / `1000500` 实测为 **`14.91 MB`**（`14,908,743` 字节，约 `14.22 MiB`）。正式 `v1.1.0` Release 候选待打标。
- **日常热更单包参考体积**：OPL Base 框架归档约 `1.2 MiB`，工作台前端插件包约 `6.8 MiB`，宿主桥接插件 `80～140 KiB`。

### 5.2 CI 构建提效标准动作

1. **持久化四层 `Full` 组装缓存**：在自托管 macOS 构建节点将 `--runtime-cache-dir` 挂载至持久化 SSD 目录，对未变更的 `toolchain`、`domain-runtime`、`opl-runtime`、`skills` 层直接命中 `tar.zst` 缓存，跳过重复 `uv sync` 与 `go install`。
2. **单次前端与插件产物跨端复用**：跨平台壳构建统一消费 `opl-studio` 已通过校验的不可变插件组合包（`composition_run_id`），不在 macOS、Windows、Linux、Full 四个任务中重复编译同一份前端源码。
3. **壳层等价零构建门控**：任何定时或按需候选任务首先比对 `oplShellFingerprint` 与首装引导指纹；指纹未变时严禁触发重型 DMG 编译与 Apple 公证。

## 6. Managed-First 双引擎直通快车道、老用户网关自动补齐与存储空间治理

1. **受管优先 + 免重启热切换 + 100% 配置共享（Managed-First & External CLI Escape Hatch）**：
   - 状态目录 `${stateDir}/engine-preferences.json` 统一持久化 `engine_source: "managed" | "external"`（默认 `"managed"`）与 `auto_update_engines: true`。
   - 受管优先模式下，桌面宿主、DSH 原生桥接与 `opld` Runway 统一优先解析 `runtime/current/bin/{codex,agy}`（首次冷启动受管槽未就绪前可临时借用外部 `PATH` 保下限，就绪后自动切入受管槽）；高级设置开启「使用本机外部 CLI」时显式剔除 `runtime/current/bin` 防自环后优先调用外部 `PATH` CLI，并支持运行期空闲时免重启热重载生效。两种模式 100% 共享复用用户的 `$CODEX_HOME`、`~/.gemini` 与 OPL Gateway 凭据。
2. **双源择新直通快车道与防死循环（Mirror + Upstream Newest-Wins）**：
   - `Codex CLI`（边缘镜像 vs 官方 `registry.npmjs.org`）与 `AGY CLI`（边缘镜像 `manifest.json` vs 官方 Homebrew Cask API）通过短超时并发探测元数据，取 SemVer 更高者（同版本优先走边缘镜像加速，上游刚发新版即直连官方源秒级拉取，强制校验 `sha512`/`sha256`）。
   - `Full` 离线包内置种子遵循 **Seed-Once**：仅在受管 `current` 槽位为空的首次冷启动时零外网秒级入槽；入槽后在线检查直通上游，不再被静态种子版本锁死。命中 `quarantined_versions` 的异常版本自动跳过后台重下，杜绝反复下载回滚死循环。
3. **统一 `engine-slots.ts` 与两段式自动清理（稳态单本留存）**：
   - `Codex` 与 `AGY` 统一收敛至 `runtime/engines/{codex,agy}/versions/<ver>/`。切换当场清理 `current`/`previous`/活跃 PID 租约之外的历史槽位、历史遗留 `generations/codex-*` 与孤儿 `staging/*`；新 `current` 完成首轮真实健康运行（写入 `verified_healthy`）且 `previous` 无存活 PID 租约后，原子移除 `previous` 软链与版本目录，确保稳态磁盘仅保留 **1 份**当前引擎。
4. **存量老用户升级时的 OPL Gateway `gemini` 分组静默对账**：
   - 已登录 OPL Gateway 的老用户升级启动时，若本地快照已过期或尚无 `gemini-credentials.json`，`opld` 后台自动静默执行一次 `refreshOplGatewayAccount()`：若服务端账号拥有（或新开通了）`gemini` 分组权限，自动向网关幂等创建/绑定 `<canonical_key_name>-gemini` 并落盘 `gemini-credentials.json`，随即唤醒 AGY 引擎预检并刷新 Studio 模型列表，全程零重登；若服务端账号无 `gemini` 分组权限，严格 `Fail-Open` 保持静默隐藏，绝不报错打扰 Codex 使用。
5. **类微信本地存储空间统计与安全清理**：
   - 设置中心「存储空间」采用异步流式扫描 + `(dev, ino)` 硬链接去重统计，顶部展示总占用、五维分色占比条与「一键清理」主入口；支持按类或展开明细清理 `engine_old_versions`（自动跳过活跃 PID 租约）、`package_cache`、`app_cache` 与非活跃运行日志，同时清晰列出当前活跃双引擎、已装智能体、`$CODEX_HOME` 对话记忆与核心状态数据，杜绝误删。
