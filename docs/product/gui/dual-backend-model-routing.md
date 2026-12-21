# 双后端无感模型路由与统一能力注入规范（Codex CLI + AGY CLI）

Owner: `one-person-lab-app`
Purpose: `dual_backend_model_routing_and_capability_injection_ssot`
State: `active`
Machine boundary: 本文是 OPL App 双后端（Codex CLI 与 AGY CLI）产品行为、无感模型路由、OPL Gateway 双分组配钥及智能体/Skills/指令/MCP 同构注入的单一权威设计规范（SSOT）。产品默认模型策略与可见列表以 `contracts/app-product-profile.json` 为准，Framework 配钥与载体同步以 `one-person-lab` 实现为准，Studio 路由与插件适配以 `opl-studio` 实现为准。

## 1. 核心产品结论

One Person Lab App 将 **Codex CLI（`codex`）** 与 **AGY CLI（`agy`，Antigravity CLI）** 同时作为一等默认后端维护，但对普通用户保持 **零后端心智负担**：

1. **界面继续隐藏后端选择器**：首页与会话内均不展示 CLI / Backend 切换控件（`home_executor_selector_visible: false`、`conversation_backend_selector_visible: false`）。用户只需选择模型与推理强度。
2. **按模型族无感自动路由**：
   - 选择 **GPT 系列模型**（如 `gpt-6.3-astra`、`gpt-6.2-astra`、`gpt-6.2-sol` 等）或保持默认 `Auto`（在 Codex 可用时解析至当前默认前沿模型 `gpt-6.3-astra + max`；当 Codex 未配置、无 `codex` 分组权限或 CLI 不可用且 AGY 侧存在可用 Gemini 模型时，自动回退解析至 **`gemini-4-neon + xhigh`**）时，无感路由至对应的原生后端。
   - 接入 OPL Gateway 或自定义兼容网关时，Codex 侧与 AGY 侧均按上游真实模型目录与本机 CLI 支持清单双向取交集（Codex 侧请求上游 `/v1/models` 与 CLI `model/list` 取交集；AGY 侧在 L1 原生模式下并发探测 `agy` 内置 provider 模型目录与 `/v1beta/models` 取交集并继承各模型真实支持的推理强度档位，L2 无二进制回退模式下按 Gemini 4+ 规则准入），确保不出现“菜单可选但网关或 CLI 不可用”的漂移；网关离线、超时或非 OPL 代理异常时严格 Fail-Open，不阻塞启动或已有对话。
   - 选择 **Gemini 系列模型**——首发旗舰为 OPL Gateway 提供的 **`gemini-4-neon`**（默认锁定最高推理强度 **`xhigh`**，用户可在推理菜单手动覆写；后续 Gateway 上架的新 `gemini-*` 模型动态归入同一家族并默认取最高支持强度）——自动路由至 **AGY CLI**（`opl-agy-native`，`agy --input-format stream-json --output-format stream-json`）。
3. **OPL Gateway 首次登录双分组自动配钥（并兼容仅 Gemini 分组账号）**：用户使用 OPL Gateway 账号登录并确认“设为模型访问方式”时，Framework 自动并行对账 **`codex` 分组** 与 **`gemini` 分组** 两把托管 API Key，分别完成 `$CODEX_HOME/config.toml` 绑定与受保护本地凭据落盘（`0600`），用户无需手工申请或粘贴第二把密钥；若账号仅开通 `gemini` 分组（无 `codex` 分组），直接跳过 Codex 绑定并激活 Gemini 凭据，保持 `connected` 状态且由 `Auto` 自动接管至 `gemini-4-neon + xhigh`。
4. **保下限、争上限、弹性开放**：
   - **保下限（L0）**：任一后端 CLI 缺失或某一 Gateway 分组暂未开通时，绝不阻塞 App 启动或另一健康后端的正常对话；仅在用户显式选择缺失后端对应的模型族时给出单行就地引导。
   - **争上限（L1/L2）**：自动探测受管运行时与本机已安装的 `codex` / `agy`（含环境变量覆盖、OPL 受管目录、Antigravity.app 内置二进制、`~/.local/bin/agy` 与 Homebrew），并实时合并 OPL Gateway `/v1beta/models` 动态目录。
   - **单一存储红线**：严禁在 Studio 层新建第二套本地会话数据库（`second_session_store_or_action_bus_allowed: false`）。Codex 与 AGY 各自持有原生会话历史，跨模型族切换通过轻量级伴生会话接力索引（Companion Thread Handoff）透明衔接。

## 2. 跨仓职责边界（Owner Matrix）

| 仓库 | 权威职责 | 禁止越界行为 |
| --- | --- | --- |
| `one-person-lab-app` | 持有可见模型清单（含 `gemini-4-neon` 及默认强度 `xhigh`）、模型族路由合同、双默认依赖声明与无后端选择器 UI 约束 | 不直接管理 CLI 子进程，不持有网关密钥正文，不在包根堆积宿主运行代码 |
| `one-person-lab`（Framework `opld`） | 持有 OPL Gateway 双分组（`codex` + `gemini`）幂等配钥、`buildAgyGatewayEnv` 环境净化、`codex-sync` + `agy-sync` 双载体同步、全局用户指令双端镜像与后端中立智能体投影 | 不接管 App 默认模型选择算法，不将明文密钥投影至公开 `app_state` 或 `read_model` |
| `opl-studio` | 持有 `OplExecutionRouter`、`opl-codex-native`、`opl-agy-native` 及公共 `HostMcpTopology`，提供统一线程/轮次/审批 RPC 与流式事件归一化 | 不创建第二套 SQLite 聊天记录库，不复制或私自裁剪 Framework 投影的智能体目录 |

## 3. 模型目录、推理强度与无感路由规则

### 3.1 模型族判定与默认强度

- **模型族分类器（`resolveModelBackend`）**：
  - `gemini-*`（或目录项显式标记 `backend: "agy"` / `provider: "antigravity"`）→ 路由至 `agy`。
  - 其余 App 准入 GPT 模型及 `codex` 目录模型 → 路由至 `codex`。
- **`gemini-4-neon` 与上游动态准入策略（`upstream_dynamic_fail_open`）**：
  - 静态契约（`visible_models` 与 `frontier_model_preference_order`）仅持有 Codex 内置 `gpt-*` 家族列表，**严禁静态硬编码 `gemini-*` 保底项**，确保无 `gemini` 分组权限或未配置 Gemini 渠道的账号**不报错、不展示任何不可用的 `gemini-*` 模型（严格 Fail-Open）**。
  - 可用 `gemini-*` 模型完全由上游与本机 CLI 能力共同决定（Gateway 模式下将 `/v1beta/models` 与 `agy` 内置 provider 模型目录取真交集并排除 `<=3.x` 旧代际模型，本机原生模式下解析 `agy models` 制表符及 `-low`/`-medium`/`-high`/`-xhigh` 后缀聚合与真实推理档位推导，同时排除 `orchestrator` 等非对话入口）；前端 `resolveCodexModelOptions` 自动放行交集后的全部非隐藏 `gemini-*` 模型而无需开启自定义模型开关。
  - Codex 侧在接入 OPL Gateway 或自定义兼容网关时，实时请求上游 `/v1/models` 与 Codex CLI `model/list` 取交集（网络异常或非 OPL 代理报错时严格 Fail-Open；OPL Gateway 明确返回空列表或 `401`/`403` 时视为无可用 Codex 模型）；当 Codex 侧无可用凭据、无 `codex` 分组权限或 CLI 不可用而 AGY 侧已有可用模型时，抑制未就绪的 Codex 内置条目，使 `Auto` 自动收敛至 `gemini-4-neon + xhigh`。
  - 在 `known_model_reasoning_effort_overrides` 中固定 `gemini-4-neon` 默认推理强度为 `"xhigh"`（且在 Gemini 家族中置顶排序）；其余准入 `gemini-*` 模型自动继承该模型在 `agy` CLI 中真实支持的最高推理强度（如四档模型 `gemini-4-hydrogen` 默认 `xhigh`、三档模型 `gemini-4-carbon` / `gemini-4-argon` 默认 `high`，跨后端切模传入的更高强度在宿主侧自动向下钳制至模型支持上限）。
- **原生 `agy` 订阅与网关平滑覆盖**：
  - 用户本机若已预先安装并登录原生 `agy`（Google 订阅 OAuth 或本机 `GEMINI_API_KEY`），无需强制登录 OPL Gateway 即可直接发现并调用本机 `gemini-*` 模型（与 Codex CLI 原生登录体验完全对齐）。
  - 一旦用户登录 OPL Gateway：若账号具备 `gemini` 分组权限，自动切换至网关托管密钥并实时重载网关模型列表；若账号不具备 `gemini` 分组权限，清理残留网关 Gemini 凭据、静默隐藏 `gemini-*` 模型且绝不阻断登录或 `gpt-*` 正常使用。

### 3.2 新会话与同会话跨后端切模接力（Companion Thread Handoff）

- **新建会话**：首轮 `sendMessage` 根据解析后的目标模型直接调用对应原生后端创建会话（`canonical_thread_host` 为 `"codex"` 或 `"agy"`）。
- **已有会话同族切模**：沿用原后端原生切模能力（Codex 走 `turn/start` 模型/强度覆写；AGY 在轮次空闲期平滑热替换会话 worker 的 `--model` 与 `--effort` 参数）。
- **已有会话跨族切模（GPT ↔ Gemini）**：
  - `OplExecutionRouter` 维护只存 ID 与游标的轻量路由索引 `thread-handoff-index.json`（不存消息正文副本）。
  - 当检测到当前选中模型的目标后端与原线程宿主不同，自动以相同工作目录 `cwd` 在目标后端懒创建或复用伴生会话，读取原宿主最新已完成轮次的精简上下文摘要作为首轮 `<opl_cross_backend_handoff>` 系统背景注入，并在 `readThread` / `listThreads` 时按主会话身份聚合展示。

## 4. OPL Gateway 首次登录双分组无感配钥

1. **双槽位幂等协调**：
   - `codex` 槽位：匹配标签含 `codex` 的分组，沿用存量幂等键 `opl-app-key-create:<user_id>:<installation_id>`，保持已登录老用户零迁移无感兼容，写入 `$CODEX_HOME/config.toml`。
   - `gemini` 槽位：匹配标签含 `gemini` 的分组，使用幂等键 `opl-app-key-create:<user_id>:<installation_id>:gemini` 与名称 `<canonical_key_name>-gemini` 自动创建或重激活托管 Key。
2. **密钥隔离与进程级环境净化**：
   - Gemini 托管 Key 仅写入 `~/.opl/state/connect/gateway-gemini-credential.json`（目录 `0700`、文件 `0600`），严禁出现在 `opl_gateway_account_read_model.v1` 或任何 CLI 标准输出中。
   - 宿主启动 `agy` 时通过 `buildAgyGatewayEnv()` 剥离本机 `GOOGLE_API_KEY`、`GOOGLE_APPLICATION_CREDENTIALS`、`GOOGLE_GENAI_USE_VERTEXAI`、`GOOGLE_CLOUD_PROJECT`、`VERTEX_PROJECT` 等 11 项冲突环境变量，精确注入 `GOOGLE_GEMINI_BASE_URL=https://gateway.medopl.com`（不含 `/v1`）、`GEMINI_API_KEY` 与 `AGY_CLI_DISABLE_AUTO_UPDATE=true`。

## 5. 智能体、全局/Package Skills、指令与 MCP 的双后端同构注入

以 Framework `~/.opl` 为唯一真相源，通过 **安装期静态双载体投射 + 会话期动态装配** 保证两套后端行为一致：

| 能力面 | Codex CLI 注入路径 | AGY CLI（`v1.5.24+`）同构注入路径 |
| --- | --- | --- |
| **Package / 全局 Skills** | `carriers/codex-sync` 投射至 `~/.opl/carriers/codex-marketplace` 并注册插件 | `carriers/agy-sync` 投射至 `~/.opl/carriers/agy-plugins`（支持 `agy plugin install`），且会话级 `--settings` 临时文件通过 `skillDirs` 强制兜底挂载启用包 `skills/` 与 `~/.opl/skills` |
| **单轮显式点名 `@Skill`** | `turn/start` 传入 `{ type: "skill", name, path }` | `opl-agy-native` 将点名项编译为受控 `<opl_invoked_skills>` 指引块（附精确 `SKILL.md` 绝对路径），指示模型读取并执行对应规程 |
| **OPL 标准智能体** | `threadDeveloperInstructions` + `additionalContext` | 升级路由快照为后端中立字段（保留 `codex_visible_entry` 兼容），向 AGY 首轮注入等价 `<opl_standard_agent_selection>` 路由快照（及可选 `--agent` 绑定），中途切智能体注入 `<opl_turn_agent_override>` |
| **全局双轨基线指令（`AGENTS.md` / `GEMINI.md`）** | `opl-flow` 的 `templates/AGENTS.md` 物化至 `$CODEX_HOME/AGENTS.md` | `opl-flow` 的 `templates/antigravity/GEMINI.md` 独立物化至受管 `~/.opl/state/carriers/agy-home/GEMINI.md`（带 `OPL_FLOW_AGY_BASELINE` 托管块，用户自定义指令追加在托管块下方，绝不用 Codex 模板覆盖 AGY 专属派单基线）；启动注入 `GEMINI_HOME` 隔离加载 |
| **双引擎监工派活与加速插件** | 作为被委派执行核（`CODEX_BIN` + `CODEX_HOME`）承接非 UI 代码、测试与部署 | 受管 `agy-home/config/plugins` 自动投射内置 `agy-fast`（5 个 eager 批处理 MCP 工具）与 `codex-supervisor`（按 `GEMINI.md` 分工主动派单、`wait --timeout 0` + Hook 唤醒监工），以及 `agy-pretool-guard.mjs`；若账号仅开通 `gemini` 分组无 Codex 凭据，注入 `OPL_CODEX_DELEGATION_UNAVAILABLE=1` 自动 Fail-Open 回退本地完成 |
| **宿主与扩展 MCP 工具桥** | `-c mcp_servers.<id>.*` 挂载 `opl_studio_dsh`、`sharedAppsMcp`、`dsh_cua` | `OplHostCore` 抽离公共 `HostMcpTopology`，写入会话临时 `--settings` 的 `mcpServers`（合并宿主三桥与已启用 Package MCP） |
| **三档权限与执行模式** | `:danger-full-access` / `:workspace` / `:read-only` | 分别映射 `--dangerously-skip-permissions --mode auto`、`--mode accept-edits --add-dir <cwd>`、`--mode plan --sandbox`；`stream-json` 工具调用与流式文本块归一化为前端统一 `codex/*` 事件流 |

## 6. 多源缓存加速、单文件双离线种子、确定性冷启动与多级弹性回退

面向离线交付与受限企业网络场景，双后端运行时采用四层递进保障：

### 6.1 第一层（单文件首装交付）：`Full` 单文件包内置双引擎离线种子

- **双种子对称封装**：在 `One-Person-Lab-Full-<version>-mac-arm64.dmg`（及可选独立离线补充包 `.oplpack`）的 `runtime-payloads/` 下并列封装 `codex_offline_seed`（`opl_full_codex_offline_seed.v1`）与 `agy_offline_seed`（`opl_full_agy_offline_seed.v1`，采用 `zstd` 压缩，绑定精确 SHA-256 与字节数）。
- **冷启动零下载激活**：桌面端 `codex-offline-seed.mjs` 与 `agy-offline-seed.mjs` 在首次启动时校验离线种子摘要，通过 Framework `codex_install` 与 `agy_install` 动作将双 CLI 原子部署至受管运行时目录（`runtime/current/bin/{codex,agy}`），无需首启联网下载。

### 6.2 第二层（统一按需能力底座与线上同构）：`opl-dl-cache` `/runtime-deps/*` 与容器预装

- **统一边缘按需能力底座（`opl-dl-cache`）**：部署于香港节点 `opl-hub-hk` 的 `opl-dl-cache` 在 `/runtime-deps/manifest.json` 中除 `codex_cli` 与 `agy_cli` 外，统一聚合按需工具目录 `tools`（涵盖 `uv`、`python-standalone`、`officecli`、`mineru-open-api`、`rg`、`fd`、`jq`、`rtk`、`xberg`、`typst`）及 `/runtime-deps/tools/<id>/<platform>/<sha256>/<asset>` 摘要白名单流式缓存路由。客户端保持轻量化（移除运行期冗余 Bun 与受管 Python 内置 Tcl/Tk/IDLE 桌面死重，不在客户端打包数 GB 的本地深度学习解析权重，日常文档走轻量本地提取、复杂科研论文走 `mineru-open-api` 远端解析）。
- **线上 Docker / Cloud Workspace 原生同构**：`opl-studio/Dockerfile` 在构建期预装 `/opt/codex/bin/codex` 与 `/opt/agy/bin/agy`（`OPL_AGY_BIN`）、轻量 `uv`、`ripgrep`、`fd`、`jq` 并注入 `DOTNET_SYSTEM_GLOBALIZATION_INVARIANT=1`（保障 `.NET` AOT 单二进制 `officecli` 在 `bookworm-slim` 无 `libicu` 环境零报错运行），使线上工作空间默认运行于 L1 原生 `agy` 并完整打通 `GEMINI.md` → `codex-supervisor` → 同容器 `codex` 监工闭环。

### 6.3 第三层（确定性冷启动收敛）：受管更新与本地拓扑隔离

Framework 环境构建与 `opl-agy-native` 默认设置 `AGY_CLI_DISABLE_AUTO_UPDATE=true`、`NO_UPDATE_NOTIFIER=1`、`ANTIGRAVITY_SENTRY_SAMPLE_RATE=0` 与 `DO_NOT_TRACK=1`，并在每轮临时 `--settings` JSON 中配置 `"agy-plugin-marketplaces": []` 与 `"enable-marketplace-search-tool": false`，直接挂载本地 `HostMcpTopology` 与 `skillDirs`。

### 6.4 第四层（保下限弹性回退）：内置轻量执行核 `EmbeddedGeminiHarness` 与本地导入

当本机尚无 `agy` 可执行文件且后台预热暂未完成时，`@gaofeng21cn/opl-agy-native` 自动切换至零外部二进制依赖的 `EmbeddedGeminiHarness` 流式执行核（通过已配置模型网关调用 `gemini-4-neon` 默认 `xhigh`，桥接工作区工具与 MCP 并共用 `agy-threads-index.json`）；同时支持 `agy_import` 从本地校验摘要后原子导入受管 `agy`。

## 7. 验证门禁

1. `opl-instance-gaofeng/ops/opl-dl-cache`：覆盖 `/runtime-deps/manifest.json` 聚合、`/runtime-deps/codex/*` 与 `/runtime-deps/agy/*` 摘要校验落盘、未登记摘要拒绝及 `Range` 续传。
2. `one-person-lab`：`npm run v2:test` 覆盖 Gateway 双分组配钥、确定性启动环境变量、镜像优先与上游回退、`agy_offline_seed` / 本地离线导入及 `agy-sync` 投射。
3. `opl-studio`：`npm run test:webui-host`、`bun run scripts/model-policy-regression.ts` 与桌面测试覆盖 `gemini-4-neon` 默认 `xhigh` 解析、`OplExecutionRouter` 路由、确定性 `--settings` 配置、`L2 EmbeddedGeminiHarness` 工具循环与 `agy-offline-seed.mjs` 冷启动解包。
4. `one-person-lab-app`：`npm run test:source` 校验产品契约、双默认依赖声明、双离线种子与文档边界无漂移。
