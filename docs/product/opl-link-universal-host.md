# OPL Link：四层移动加载优化与独立多 Harness 宿主演进架构

Owner: `one-person-lab-app`
Purpose: `opl_link_mobile_projection_and_universal_host_design`
State: `active_design`
Related contracts: [`app-remote-companion.json`](../../contracts/app-remote-companion.json) · [`app-remote-companion-wire.json`](../../contracts/app-remote-companion-wire.json) · [`app-remote-companion-internet.json`](../../contracts/app-remote-companion-internet.json)
Primary baseline: [`opl-link.md`](opl-link.md)

本文定义 OPL Link 从“依赖 OPL App 桌面 GUI、全量传输历史、仅限单一 Codex 实例”演进为**秒开移动体验 + 通用多 Harness 远程伴侣**的技术设计与产品边界。

---

## 一、背景与真实瓶颈

实测一条长 Codex 对话（例如 `01a1e806-23ad-7d92-bdcc-69106a4f9008`）磁盘体积可达 49 MB、`thread/read` 输出约 38 MB，其中：
- **用户与助手对话正文**：合计仅约 **0.37 MB（不足 1%）**；
- **过程明细与元数据**：历史命令输出（~11.2 MB）、推理过程（7.3 MB）、事件记录等占 **99% 以上**。

现有链路同时叠加了四个放大器：
1. **整包无裁剪下发**：手机界面默认折叠过程步骤，桌面端仍一次性吐出数十 MB 全量工具输出和 diff。
2. **流式回复高频重读**：`SessionProjection` 在流式 delta 期间每 350 ms 触发一次整条 `readThread(includeTurns: true)`，导致一轮对话反复重拉整条历史。
3. **无压缩 + Loopback Base64 膨胀**：未启用 `gzip`，走 `LinkLoopback` Base64 分块后膨胀为约 51 MB、数百次串行 RPC 往返。
4. **手机无加密缓存**：切换对话或退后台返回后全部重新拉取。

---

## 二、方案 A：四层移动加载架构（严格向后兼容 `opl_link_studio_wire.v2`）

所有扩展均保持在 `opl_link_studio_wire.v2` 内**纯增量兼容**：未声明新能力的老宿主或老客户端继续原样工作。

### 1. 桌面端瘦身投影（Slim Projection）与按需展开（`readThreadItem`）
- **`readThread` 传入 `slim: true`**：
  - 用户消息与助手正文完整保留（单个极端超大正文做安全上限保护）。
  - `commandExecution`、`fileChange.diff`、`reasoning.content`、`mcpToolCall` 等过程项超过阈值（默认 1,500 字符）时，投影为保留首尾的摘要预览，并附加 `truncated: true` 与 `fullBytes`。
  - 始终返回基于全量 turns 扫描的 `artifactsSummary`（改动文件路径 + 正文引用文件），保证分页截断早先轮次后“文件与成果”卡片依然完整。
- **按需展开方法 `readThreadItem`**：
  - 仅在用户主动点看被截断过程项详情时，调用 `invoke("readThreadItem", { threadId, turnId, itemId, harnessId? })` 获取完整原始输出（单次上限 8 MiB），以独立可读详情页展示。

### 2. JSON 路由 `gzip` 传输压缩
- 客户端在 `/invoke`、`/bootstrap` 请求携带 `Accept-Encoding: gzip`（在 `LinkLoopback` 白名单中显式放行 `accept-encoding`）。
- 宿主机对超过 1 KiB 的 JSON 响应执行 `zlib` gzip 压缩并返回 `Content-Encoding: gzip` + `Vary: Accept-Encoding`。
- **绝不压缩 SSE `/events` 与二进制分片 `/download`**；iOS 端使用 Darwin 原生 `zlib` 解压并严格校验 `maximum` 上限防 Zip Bomb。

### 3. 轮次窗口分页（Turn Windowing）与活跃尾轮同步
- **`readThread` 可选参数**：
  - `tailTurns`（1..200，默认手机首屏拉取最近 15 轮）
  - `beforeTurnId`（向上翻阅时拉取更早一页，返回 `hasOlderTurns`、`oldestTurnId`、`totalTurns`）
  - `afterTurnId`（流式刷新期间**仅拉取最后活跃轮次及之后新增轮次**）
  - `ifRevision`（服务端计算的确定性摘要 `revision`；若未变化且非翻历史请求，直接返回 `{ id, revision, unchanged: true }`）
- **交互约束**：进入对话先以 `.defaultScrollAnchor(.bottom)` 定位到底部；往上翻到顶部触发加载更早轮次时保持滚动位置不跳动。

### 4. 手机端加密只读加速缓存（`ThreadCache`）
- 目录位置：`Caches/OPLLinkThreadCache/`（文件保护属性 `.completeFileProtection`），按 `ownerKey`（`serverOrigin | accountScope | hostDeviceId` 哈希）分桶。
- 容量上限：总计 50 MiB、最多 100 条对话，按文件修改时间 LRU 淘汰；**撤销设备、退出 OPL Gateway 账号或退出演示时立即清空**。
- 权威边界：**缓存仅供只读首屏秒开，不是第二份历史数据库**。每次点开对话 先 0 ms 展示缓存（如有），随后带 `ifRevision` 向宿主端核对；一切写入、审批、待处理请求仍 100% 以在线宿主端权威回读为准。

---

## 三、方案 B：通用多 Harness 后台宿主（`OPL Link Host`）

### 1. 为什么从 OPL App 拆分为独立后台进程
- One Person Lab App 是面向复杂知识工作的桌面工作台，用户不会长期保持开启，且无头 Linux 工作站 / GPU 服务器并不运行桌面 GUI。
- 远程伴侣应下沉为轻量常驻服务 **`OPL Link Host`**（位于 `opl-link/host/`）：
  - 统一托管 DSH Remote（Noise IK + WebRTC/TURN/WSS Relay）、OPL Cloud 账号授权、单次 QR 配对、30 天设备令牌与 Wire v2+ 瘦身投影层。
  - 各自 Harness 的**对话历史、执行循环、模型凭据与权限沙箱仍完全归属原宿主**，Host 仅作安全路由器与投影适配器，不创建第二套 Agent Runtime 或历史数据库。
  - **不放入 `OPL Fleet Agent`**：Fleet Agent 保持“纯只读用量统计、不读取或转发对话正文”的硬信任边界。

### 2. 各 Harness 真实能力矩阵与接口依据

| Harness | ID | 模式 | 底层权威与接口 | 手机端能力范围 |
| --- | --- | --- | --- | --- |
| **Codex / OPL App** | `codex` | `readwrite` | 优先通过 `codex app-server proxy` 接入本机共享的 `codex app-server daemon`（与 OPL App 共用而不互相抢锁），回退兼容独立 `codex app-server` | **全功能**：列表、历史、新建、续聊、run 中 `steer`、停止、命令/文件审批、结构化提问、模型选择、工作区浏览下载、重命名、归档 |
| **Antigravity CLI** | `antigravity-cli` | `readwrite` | 读取 `~/.gemini/antigravity-cli/brain/` 会话存储，执行期通过官方 `agy acp --stdio`（ACP JSON-RPC）建会/续聊/取消并流式回传思考与工具事件 | **完整对话操控**：列表、历史、新建、续聊、停止、思考与工具流、工作区浏览下载 |
| **Antigravity 桌面端 2.0** | `antigravity-desktop` | `readonly` | **只读**监听 `~/.gemini/antigravity/brain/*/.system_generated/logs/transcript.jsonl` 与工件目录；不探测内部 LS 或绕过 CSRF 鉴权 | **实时只读监控 + 接力**：查看全部历史、实时进展、思考与过程摘要、文件预览下载；界面诚实显示只读状态，并在同机 `antigravity-cli` 在线时提供**“用 Antigravity CLI 接力”** |
| **OPL DSH** | `dsh` | `readwrite` / `readonly` | 直接读取本机 `~/.dsh`（或 `DSH_HOME`）会话文件（`session.v4.jsonl.zstd` / `session.v3.jsonl.zstd` / `session.jsonl`）并探测写锁，通过无头 `dsh` CLI（`OPL_DSH_BIN` / `dsh`）续聊写轮；缺少 CLI 时自动降级为只读 | **对话操控**：浏览 DSH 专属会话（按最后接管 harness 归属判定，避免与其他适配器重复）、续聊、停止、归档投影（`dsh-archive.json`）、查看工作区文件 |
| **Claude Code** | `claude` | `readwrite` / `readonly` | 扫描 `~/.claude/projects` 原生会话，通过 `claude -p --output-format stream-json --input-format stream-json` 执行与流式解析；缺少 CLI 时仅只读展示本地会话 | **完整对话操控**：列表、历史、新建、续聊（`--resume`）、模型切换、实时部分消息流、工作区浏览与本地归档 |
| **通用 ACP Harness** | `opencode` / `cursor` / `copilot` / `kimi` / `qwen` / `gemini` | `readwrite` | 通过通用 `AcpAdapter` 以 `acp --stdio` 接入官方 ACP CLI，并在共享 `control.sock` 配置（`enabledHarnesses`）中按需启用 | **标准 ACP 操控**：列表、历史、新建、续聊、取消、思考/工具事件流与工作区只读访问 |

### 2.1 运行策略、稳定性与流式增强

- **权限默认全权放行、非强制手动审批**：远程新会话默认采用 `approvalMode: "auto"`（Codex `danger-full-access` + `approvalPolicy: "never"`、Claude `--dangerously-skip-permissions`、ACP 自动选中 `allow_once`），避免远程用户持续盯屏点同意；同时保留 `manual` 手动模式及 CLI / `control.sock` 运行时切换能力，且续聊既有线程默认延续其既有策略，手机端仍保留命令/diff 审批、超 64 KiB diff 降级提示与结构化问答 UI。
- **macOS 守护可靠性与诊断**：独立 Host 启动时自动识别 macOS 系统代理环境变量并透传至 Claude/ACP 子进程，运行 turn 期间通过 `caffeinate` 阻止系统空闲休眠，并提供 `opl-link-host doctor` 体检命令核验环境与 Binary。
- **事件断线续传与半成品渲染**：SSE 帧携带单调递增 `seq`（保留 2,000 条环形缓冲），支持 `?afterSeq=` / `Last-Event-ID` 断线续传并在游标超出缓冲窗口时下发 `host/ready.streamReset` 触发客户端 canonical 全量回读；`?partial=1` 启用 100 ms 节流 `agent/draft` 草稿推送，配合 Web 端 `remend` 未闭合 Markdown 补全、未闭合竖线表格暂缓与 400 ms 静默发送态平滑体验。
- **远端主机身份绑定与可选 E2EE 推送**：远端 `/claim`、`/account/claim` 与 `/bootstrap` 强绑定 `host.id == hostDeviceId`；支持客户端通过 `/push/register` 注册 APNs token 与 X25519 公钥，Host 离线期间按 RFC 9180 HPKE 加密封装摘要交由 Relay 转发，未配置 APNs 凭据时由 Relay 以 `503 PUSH_UNCONFIGURED` fail-closed 拒收，不回退明文。

### 3. 手机端多 Harness 交互原则
1. **统一聚合入口**：默认在「全部电脑」聚合展示在线主机与 Harness 对话；多于一个 Harness 可用时，侧栏提供轻量筛选胶囊（`全部` · `Codex` · `Antigravity` · `DSH`）。
2. **明确身份标识**：每条对话副标题与行角标清楚显示所属电脑与 Harness（如 `Codex`、`AGY`、`AGY 桌面 · 只读`、`DSH`）。
3. **能力驱动 UI**：按钮（新建、`steer`、停止、模型选择、重命名/归档、只读提示条）严格以宿主 `/bootstrap` 声明的 Harness `capabilities` 和对话 `readOnly` 属性为准，绝不渲染必然报错的假按钮。
4. **新建对话目标选择**：存在多个在线可写“电脑 × Harness”组合时，弹窗明确让用户选择目标（例如 `MacBook · Codex` / `MacBook · Antigravity CLI` / `MacBook · DSH`）。

## 四、桌面控制形态与“智能单图标协同”交互规范

为了彻底告别命令行运维并保持“认知成本最低”，OPL Link 在 macOS 桌面按三类使用场景分层、底层严格保持**单一后台引擎 + 两块同步遥控面板**：

### 1. 三类用户零困惑分层
1. **只用 OPL App（不开常驻远程）**：保持 OPL App 原生 Electron 托盘图标与菜单；退出 OPL App 时主程序与全部内置进程彻底退出，零残留后台与图标。
2. **只用 OPL Link（不装/不开 OPL App）**：使用独立轻量原生 SwiftUI 菜单栏助手 `OPL Link.app`（`LSUIElement=true`，内嵌或自动托管唯一后台 `opl-link-host`）。界面纯净不出现任何 OPL App 卡片，支持“一键复用本机 OPL 账号 / 原生账号密码与 2FA 登录 / 浏览器账号中心入口 / 扫码配对”。
3. **两者都用（开了 OPL App + 启用常驻远程）**：采用**智能单图标协同**——右上角始终只占用 **1 个状态栏图标**。OPL App 探测到 `OPL Link` 菜单栏活跃且启用合并模式时，自动隐藏自身重复的 Electron 托盘，并在 `OPL Link` 面板顶部动态浮出 One Person Lab 快捷控制卡（显示/隐藏主窗口、新建任务、运行状态、最近任务、检查更新、重启与退出）；一旦退出 OPL App，主程序释放全部桌面内存，同一个右上角图标原地切换回「仅 OPL Link」形态，手机远程继续在线。

### 2. 右上角四态单色模板图标规范
遵循 Apple macOS 状态栏模板图标（18×18pt `isTemplate = true`）与本产品禁绿原则，图标直接向用户传达当前所处状态：
- **状态 1（只用 OPL App）**：沿用 OPL App 既有 `trayTemplate.png`（单人核心 + 轨道弧）。
- **状态 2（仅 OPL Link）**：OPL Link 标志性 42° 双相接几何环（空心），并在右下角通过空心微环/实心提醒点/斜断线分别表达「连接中 / 需登录或注意 / 远程已暂停」。
- **状态 3（OPL App + OPL Link 双端协同）**：双相接几何环中心嵌入清晰饱满的 **OPL 实心工作台核**（运行中任务数 `> 0` 时图标右侧附等宽计数）。
- **状态 4（OPL App 在线、OPL Link 远程已暂停）**：保留中心 **OPL 工作台核**，双环降饱和并加斜断线。

### 3. 异常兜底与独立后台接管边界
- 若用户在 OPL Link 菜单中隐藏状态栏图标、关闭「单图标共用」、或菜单栏助手退出，`opl-app-bridge`（私有 `0600` Unix Socket）会立即通知 OPL App **自动恢复显示 Electron 原生托盘**，绝不把桌面窗口“藏丢”。
- `opl-studio` 启动与轮询期间若探测到本机 `opl-link-host`（`~/.opl-link-host/control.sock`）在线，自动停用自身内置的重复 `linkInternet` 连接并把「设置 → OPL Link」面板无缝代理为同一后台的遥控界面（补齐「退出 OPL App 后保持手机在线」、4 大 Harness 独立开关与唤醒菜单栏按钮），杜绝手机端出现两台同名电脑。

---

## 五、演进路线与平滑衔接
1. **Phase A（立即收益）**：在现有 `opl-studio` + `opl-link` iOS 中上线四层移动加载优化（瘦身投影、gzip、轮次分页、加密只读缓存）。
2. **Phase B1（独立多 Harness 后台 `opl-link-host`）**：在 `opl-link/host/` 交付跨平台守护进程，接入 Codex / Antigravity CLI / Antigravity Desktop / OPL DSH 与私有 `control.sock` 控制面（含配置持久化、动态 Harness 开关、远程启停及独立 Gateway 登录换证）。
3. **Phase B2（原生四态菜单栏与 OPL App 单图标协同）**：在 `opl-link/Sources/OPLLinkMenuBar/` 与 `scripts/build-macos-app.sh` 交付原生 macOS `OPL Link.app`（支持 iCloud/OPL 账号发现、内嵌二维码、开机自启与日志一键排查），并由 `opl-studio` 完成单图标避让与设置页统一接管。
