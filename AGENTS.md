# One Person Lab App

本仓持有桌面 App 的产品定义、GUI contracts、页面状态、打包、更新、用户文档与发布产品 truth。

- App 侧核心机器边界是 `contracts/app-gui-product-contract.json`、`contracts/app-page-state-matrix.json`、`contracts/app-shell-adapter.json` 和 `contracts/app-release-channel.json`。
- OPL Framework 持有通用 runtime、installed discovery/status aggregation 与平台 adapter；领域 task、artifact 和交付 authority 归对应 domain owner。App 只消费其 contracts、CLI JSON 和 projections。
- `opl-studio` 是唯一有效的 Desktop、WebUI 和 Docker 发布实现，提供 DSH/Cordis Application Host 与原生 Codex 集成。AionUI 与 `opl-aion-shell` 已彻底退役：构建、启动、迁移、兼容、发布和测试路径都不得依赖它们；历史源码与发布证据通过 Git 历史追溯。App 持有产品行为、active-shell 与验收 authority。
- DSH 原生扩展机制与可持续升级是 App 的工程约束。定制优先使用官方插件、Cordis 服务/生命周期、客户端 slots 与 profile；OPL contract 只增加产品、领域及 owner 边界所需语义，不建立平行插件格式、加载器、生命周期或通用通信协议。现有兼容适配和源码 overlay 不是新增私有机制的先例；新增能力与 DSH 升级均按 [DSH 插件与升级原则](docs/product/gui/dsh-plugin-and-settings-map.md#工程原则与升级边界) 核对复用、具体差距和退出条件。
- DSH 插件的源码所有权与依赖方向以 [插件组合与仓库边界](docs/product/gui/plugin-composition-map.md#源码所有权与依赖方向) 及 `contracts/app-plugin-composition-taxonomy.json#source_ownership_policy` 为准。`plugins/<plugin-id>/` 持有独立 DSH 包源码；Workbench 和客户端组合归 `opl-studio-client`。载体消费插件公开入口或 Cordis 服务，插件通过 `exports` 消费共享包。保持 `npm run test:dsh-plugins` 的源码边界和仓库外启动验证。
- AionCore 是只读上游依赖。不得为 OPL 建立或维护 AionCore fork、PR 或 patch，也不得单独替换 `/Applications/One Person Lab.app` 内嵌的 AionCore；升级只能由 App/Shell 合同选择官方 release，并通过完整 OPL App 构建、安装和运行时版本回读闭环。
- 用户可见行为、页面状态、模型/引导策略或 release-ready 边界变化时，先更新 App contract、docs 和 tests，再实现 Shell；上游 fork body 默认只读。
- 新功能先明确软件用途、主功能影响、owner 与验收。OPL Link 的主要任务是通过独立 Link Host 或 OPL App 操作所选电脑上的 Harness 对话；手机连接器遵循 `contracts/app-remote-companion-extensions.json`，默认关闭、仅当前请求显式选择，不向普通电脑或手机远程对话注入工具/提示词。缺少可信动态工具隔离时使用一次性原生上下文路径，不把手机工具全局注册；扩展失败不得改变主功能。
- 所有执行限制遵循 Framework 的[必要性与作用范围政策](https://github.com/gaofeng21cn/one-person-lab/blob/main/docs/policies/engineering-boundary-policy.md)：说明具体可达故障与最小阻断范围，不能仅凭旧实现、合同或测试保留限制；可选服务和开发验证的问题局部处理，不套用发布或不可逆操作的全局门禁。
- 模块拆分以职责内聚和调用清晰为准，在日常开发与 PR 阶段维护，不靠机械行数阈值或周期拆文件脚本：既避免把不相关职责堆成巨石文件，也禁止制造嵌套 `*-parts/*-parts`、过薄胶水切片或大段回调参数转运；重构优先消除重复与化简调用链，来源不明或储备能力默认保留（无静态调用者只作调查信号）。
- Package、carrier 与 executor 是独立角色。App/Shell 从动态 projection 渲染，不维护固定 Package/Agent 清单、依赖图、版本解析、lock、payload、receipt 或 currentness 镜像。
- 按实际 Framework 版本选择入口。v2 Studio 通过本机 opld 的 `app.state.get`（fast）和 `app.action.execute` 读写；v1 载体使用 `opl app state --profile fast --json` 与 `opl app action execute ... --json`。未知外部 mutation 只做 owner-authoritative inspect/reconcile，不重发或猜测。
- 迁移、合并或隐藏 GUI 入口时，验证从原入口到新入口的完整用户路径；按 fresh owner projection 覆盖普通软件、运行组件、第三方、未安装与已停用状态。安装分类不决定功能配置归属；所有插件设置通过同一贡献机制按功能进入设置，微信远程是 App 标准功能，插件化只用于开发与运维。移除旧入口前，新入口须已有真实挂载、读取和动作验证，描述符存在或安装成功不能代替可达性验收。
- GUI 工作从 `docs/product/gui/README.md` 开始；App contracts 或 wrappers 变更后运行 `bun run validate:active-shell`，本地缺 Shell 时先运行 `npm run ensure:shell`。测试通过不等于发布完成。
- App 内置模型列表来自选定官方 Codex CLI 在隔离 `CODEX_HOME` 下的 `codex debug models --bundled`，仅纳入 `visibility=list`；不得从本机合并目录、普通 `debug models` 或运行时 `model/list` 反推内置身份。模型功能开发、CLI 升级及相关 PR 验收时运行 `npm run codex:model-policy:check -- --bundled`，漂移则用 `npm run codex:model-policy:sync -- --bundled` 动态刷新合同并验证；可用 `--codex /absolute/path/to/codex` 指定运行时。同步只更新目录与投影，不能顺带改变 Auto 默认模型、推理档或高级自定义开关。
- 并发只拆分可独立推进且可验收的任务；不得创建只能等待其他 repo、producer、candidate 或 `main` 进入 authority 的 consumer 任务。依赖只决定最终吸收顺序：各 owner 先在任务 worktree 完成兼容桥、producer/consumer 实现、cross-test 与 fresh replay；无独立可执行切片时立即合并 ownership 或重组 scope。write-set overlap 仅在最终 canonical 集成短窗口串行，并按 fresh SSOT 解决冲突。
- failed run 或 fail-closed 只终止当前 operation，不结束 objective；除非确实缺少权限或外部输入，owner 必须修复首个真实断点并继续。source 吸收须基于 fresh `main` 语义重放和验证，远端 ref/tree/blob 回读一致后用 OPL Flow `scripts/worktree_absorption_audit.py` 或等价确定性证明确认已吸收，才清理 task-owned worktree/branch。
- GitHub 上自己新建的对外文本用英文书写：commit subject/body、PR 标题与正文、Issue、comment、Release 正文与 Release Notes。产品名、代码标识、路径、命令与原始引用除外。他人写的 Issue、PR 或 comment，无论对方用什么语言，回复沿用对方的语言，不把对象语言改成英文。历史中已有的非英文 commit 保持原样；生成的公开正文直接省略非英文条目，语言不影响任何流程的准入或终态。

## Release Execution Discipline

- 发布、跟进与恢复统一从 `docs/delivery/release/stable-release-sop.md` 进入；专用 Skill 源位于 `skills/opl-app-release`。Skill 只路由，不能建立第二套发布规则或扩大用户授权。普通流程优化不触发产品发布。
- 发布或更新前先按 `docs/delivery/release/stable-release-sop.md` 第 1 节与 `docs/delivery/dsh-plugin-publication.md` 分流：若改动仅涉及 `opl-studio/plugins/*` 或共享 `packages/*`（未改 Electron、`desktop/`、`src/host/`、`AppWebEntry` 或 DSH cohort），且用户未要求刷新首装基线，走插件快更通道（在 `opl-studio` 执行 `dsh:plugins:bump` → PR 合入 → 跟进 `release-dsh-plugins.yml` 与 `release-plugin-composition-test.yml` 绿灯并回读 `dsh-plugins-latest`）；用户明确要求本机立刻试用时执行 `manual:plugins:apply`（连续调试 `manual:plugins:link`，还原基线 `manual:plugins:reset`），不盲目触发重型 Stable 整包发版。
- 新增或轮转发布凭据前，先核对实际写入入口、目标仓库、所需权限和现有发布身份。优先复用能在现有授权范围内完成写入的凭据。构建前只检查凭据是否可用，凭据值只传给实际写入步骤。只有已证实的权限或隔离缺口无法通过现有身份解决时，才申请或轮转凭据。Nightly 的 App tag 和 GitHub Release 写入使用 [发布路径](docs/delivery/release/release-paths.md#正式入口和附加发布) 记录的共享 App 发布凭据。

- GitHub 发布遇到认证或上传失败时，先查目标仓库或包的归属、现有发布工作流和具体失败步骤，分别核对源码读取、跨仓派发和产物写入所用的身份。跨仓操作优先复用已有的最小权限授权，GHCR 写入使用目标包已授权的发布工作流及其 `GITHUB_TOKEN`（`packages: write`）。如果本机凭据权限不足，先走现有发布入口。根据失败证据区分传输、目标状态和权限问题，确需新增授权或用户认证时再说明具体目标、缺少的权限和所需动作。见 [Framework Package 发布规则](https://github.com/gaofeng21cn/one-person-lab/blob/main/docs/delivery/artifact-package-lifecycle-boundary.md#软件包的发布入口)。
- 直接发布任务以 90 分钟内到达公开终态为默认执行预算。预算不是跳过签名、公证、clean-VM 或公开回读的理由；超过预算时必须指出当前精确 job/step、已证根因和不可替代的外部阻塞，不能用继续测试、审计、整理证据或搜索历史维持 `ACTIVE`。
- 根因或最深断点一旦明确，先修改真实 owner 持有的实现、配置或 workflow caller。修复后只运行能证明该断点关闭的 focused check，以及 release contract 明确要求的一次 aggregate/source gate；测试、计划、authority、nonce、digest 和 receipt 都不能替代实际 dispatch、publication 或 clean-install acceptance。
- 同一 exact candidate 的已通过门禁不得重复运行，除非候选字节、依赖 cohort、相关 contract、执行环境或失败证据发生了能使旧结果失效的变化。不得因为时间流逝、上下文切换、需要“更放心”或准备 commit/push/dispatch 而重跑同类门禁。
- 发布 authority 绑定已通过门禁的 immutable exact candidate，不绑定持续移动的 `main`。候选冻结后，其他普通提交、文档更新或 `main` 前进不得使当前发布追新、重建或重跑门禁；只要冻结提交仍可达、authority/critical blobs 未漂移且真实发布前提仍成立，就继续发布原候选。只有用户明确要求改发更新候选，或新事实证明冻结候选不合法、不可构建、不可安装或必然验收失败时，才废弃它并生成新 operation。
- 必需的 pre-dispatch gates 全部通过、canonical main 与 cohort 回读一致、发布 authority 可用后，下一生产性动作必须在同一执行轮次触发唯一一次正式 dispatch。此时停止新增测试、格式化、历史检索、Skill/流程阅读、额外 evidence schema、重复 readback 或旁路审计；只有发现会使发布不合法或必然失败的新事实时才能暂停 dispatch。
- 发布 run 失败时只读取失败 run 的精确首个失败 step 和必要日志，选择 `direct_fix`、最小 `delivery_bridge` 或真实 `stop`。修复后废弃旧 operation，按合同生成一个 fresh operation 并继续；不得扩大为全仓巡检、无关重构或重复验证已经通过且未失效的阶段。
- 监控只跟踪当前唯一 owner run，不以高频轮询、重复状态摘要或等待回调冒充进展。Standard 成功后立即进入其合同规定的 Full 路径；最终完成必须回读 Latest/tag、Standard/Full 资产与 digest、签名/公证、普通账号 clean-install 登录和 Framework-owned Agent projection。
- 每次发布监控都先运行一次 `npm run --silent release:incident-status -- --run-id <id>` 或等价新鲜只读检查，并报告精确 job/step、step 开始时间、最后可证变化时间、已完成的真实阶段/产物和唯一生产性 `next_action`。非 Apple 公证等外部服务 step 连续 5 分钟没有可证变化时，立即读取该 step 的必要日志或 runner/产物证据，修复已证断点。日志不可得、GitHub 页面虚拟化或旧 API 快照只说明观测缺口，不能据此取消、重建或宣称进程卡死；局部日志可用 `--job-id <id> --job-log-file <path>` 绑定当前 run 分析。取消前确认新鲜状态、首个真实故障和最小恢复范围；已公开 Standard 的附加渠道失败应单渠道恢复，不能把整个 run 的取消状态当成 Standard 发布失败。
- Tart/VM 只有在日志或运行产物出现 `stage=clone_vm`、`stage=start_vm`、`stage=wait_for_ip`、`vm_name` 或 `guest_ip` 等真实 runtime marker 后才可报告对应状态；marker 出现前必须明确“VM 尚未证实创建”，不得从 job 名称、静止 GUI 或等待时长推断。已签名、公证且 candidate 字节未变化时，若存在经 Framework 验证的 `full_built` 或更后 checkpoint，优先消费 checkpoint 继续 qualification/publication，不得默认重建。
- 测试凭据只使用用户授权的最低权限专用账号和既有瞬态凭据桥，不使用管理员账号，不把密码写入 GitHub Secrets、仓库、日志、receipt 或聊天。缺少可执行测试凭据时明确转为 `NEEDS_ACTION`，不得用管理员账号或伪造登录结果绕过。

## Code Review Rules

- 第三方 PR 是提案，不能替代 App SSOT 和原始产品意图。涉及默认模型、Auto、回退、可见模型或普通用户行为时，合并前必须证明改变默认行为的必要性，并给出当前合同、真实调用路径和行为回归证据；CI 通过或可合并本身不构成必要性。可选扩展默认关闭，归入对应功能页的显式高级设置，分别验证默认路径和用户开启后的路径。
- 只报告当前 diff 可复现的正确性、安全、数据完整性、release/CI 或 machine-readable contract 回归；每条必须给出精确代码或 contract 证据、触发路径和用户可见或自动化可证的影响。安全路径是修复 canonical owner 或其真实 consumer，不是复制一份平行 truth。
- 将 App contracts、动态 projection 和跨仓 owner 边界视为事实来源；只有改动实际违背这些边界时才报告 P2。不得把文档措辞、命名、格式、主观重构或没有具体回归路径的建议升级成发现。
- 不报告与当前 diff 无关的既有问题，也不把缺少测试或文档本身当作问题；只有它们直接造成可复现的行为或契约回归时才报告。若不存在高价值可复现问题，明确返回无发现。

<!-- CODEGRAPH_START -->
## CodeGraph

- 本仓库使用本地 `.codegraph/` 索引；该目录不得纳入 Git。
- 定义、调用、影响范围和代码路径等结构检索优先使用 CodeGraph；字面文本检索使用 `rg`。
- 索引缺失或过期时运行 `codegraph init .` 或 `codegraph sync .`。
<!-- CODEGRAPH_END -->
