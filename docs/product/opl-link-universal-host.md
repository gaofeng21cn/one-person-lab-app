# OPL Link：四层移动加载优化与独立多 Harness 宿主架构

Owner: `one-person-lab-app`
Purpose: `opl_link_mobile_projection_and_universal_host_design`
State: `active_design`
Related contracts: [`app-remote-companion.json`](../../contracts/app-remote-companion.json) · [`app-remote-companion-wire.json`](../../contracts/app-remote-companion-wire.json) · [`app-remote-companion-internet.json`](../../contracts/app-remote-companion-internet.json)
Primary baseline: [`opl-link.md`](opl-link.md)

本文定义 OPL Link 秒开移动加载投影与跨平台独立多 Harness 远程宿主（`opl-fleet-bridge` 内置 `modules/fleet-link`）的技术架构与职责边界。

## 一、背景与真实瓶颈

实测一条长 Codex 对话磁盘体积可达 49 MB、`thread/read` 原始输出约 38 MB，其中用户与助手对话正文合计不足 1%（约 0.37 MB），历史命令输出、推理过程与事件记录占 99% 以上。为消除整包无裁剪下发、流式高频全量重读、Base64 无压缩膨胀与移动端无缓存重拉四类放大器，协议与宿主采用向后兼容 `opl_link_studio_wire.v2` 的四层加载架构与独立守护进程设计。

## 二、四层移动加载架构（兼容 `opl_link_studio_wire.v2`）

### 1. 桌面端瘦身投影（Slim Projection）与按需展开（`readThreadItem`）
- **`readThread` 传入 `slim: true`**：
  - 用户消息与助手正文完整保留（单个极端超大正文做安全上限保护）。
  - `commandExecution`、`fileChange.diff`、`reasoning.content`、`mcpToolCall` 等过程项超过阈值（默认 1,500 字符）时，投影为保留首尾的摘要预览，并附加 `truncated: true` 与 `fullBytes`（活跃待审批轮次且 `<= 64 KiB` 的 `fileChange` diff 保持完整）。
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
- 权威边界：**缓存仅供只读首屏秒开，不是第二份历史数据库**。每次点开对话先 0 ms 展示缓存（如有），随后带 `ifRevision` 向宿主端核对；一切写入、审批、待处理请求仍 100% 以在线宿主端权威回读为准。

## 三、通用多 Harness 后台宿主（`OPL Fleet Bridge · Link Host`）

### 1. 独立电脑端守护进程与三仓物理归属
- One Person Lab App 是面向复杂知识工作的桌面工作台，用户不会长期保持开启，且无头 Linux 工作站 / GPU 服务器并不运行桌面 GUI。
- 电脑端远程宿主与 macOS 状态栏伴侣统一归属 **[`gaofeng21cn/opl-fleet-bridge`](https://github.com/gaofeng21cn/opl-fleet-bridge)**（对外产品名 **OPL Fleet Bridge**，内含 `modules/fleet-link/host/` 守护进程 `opl-link-host` 与嵌入式 Link 控制模块），与三端合一远程伴侣/Web/Relay 仓库 **[`gaofeng21cn/opl-link`](https://github.com/gaofeng21cn/opl-link)**（`web/` + iOS `Sources/` + Android `android/` + `service/`）及独立安卓本机运行工作台 **[`gaofeng21cn/one-person-lab-app`](https://github.com/gaofeng21cn/one-person-lab-app)**（`android/`）正交解耦：
  - 统一托管 DSH Remote（Noise IK + WebRTC/TURN/WSS Relay）、OPL Cloud 账号授权、单次 QR 配对、30 天设备令牌与 Wire v2+ 瘦身投影层。
  - 各自 Harness 的**对话历史、执行循环、模型凭据与权限沙箱仍完全归属原宿主**，Host 仅作安全路由器与投影适配器，不创建第二套 Agent Runtime 或历史数据库。
  - **不放入 `OPL Fleet Agent`**：Fleet Agent 保持“纯只读吞吐与燃料配额采集、不读取或转发对话正文”的硬信任边界。

### 2. 各 Harness 真实能力矩阵与接口依据

| Harness | ID | 模式 | 底层权威与接口 | 手机端能力范围 |
| --- | --- | --- | --- | --- |
| **Codex / OPL App** | `codex` | `readwrite` | 优先通过 `codex app-server proxy` 接入本机共享的 `codex app-server daemon`（与 OPL App 共用而不互相抢锁），回退兼容独立 `codex app-server` | **全功能**：列表、历史、新建、续聊、run 中 `steer`、停止、命令/文件审批、结构化提问、模型选择、工作区浏览下载、重命名、归档 |
| **Claude Code** | `claude` | `readwrite` / `readonly` | 扫描 `~/.claude/projects` 原生会话，通过 `claude -p --output-format stream-json --input-format stream-json` 执行与流式解析；缺少 CLI 时仅只读展示本地会话 | **完整对话操控**：列表、历史、新建、续聊（`--resume`）、模型切换、实时部分消息流、工作区浏览与本地归档 |
| **Antigravity CLI** | `antigravity-cli` | `readwrite` | 读取 `~/.gemini/antigravity-cli/brain/` 会话存储，执行期通过官方 `agy acp --stdio`（ACP JSON-RPC）建会/续聊/取消并流式回传思考与工具事件 | **完整对话操控**：列表、历史、新建、续聊、停止、思考与工具流、工作区浏览下载 |
| **Antigravity 桌面端 2.0** | `antigravity-desktop` | `readonly` | **只读**监听 `~/.gemini/antigravity/brain/*/.system_generated/logs/transcript.jsonl` 与工件目录；不探测内部 LS 或绕过 CSRF 鉴权 | **实时只读监控 + 接力**：查看全部历史、实时进展、思考与过程摘要、文件预览下载；界面诚实显示只读状态，并在同机 `antigravity-cli` 在线时提供**“用 Antigravity CLI 接力”** |
| **历史兼容 DSH** | `dsh` | `readwrite` / `readonly` | 读取存量 `~/.dsh` 会话与 `dsh-archive.json` 归档投影，保留历史会话兼容访问 | **兼容访问**：浏览存量会话、归档投影与工作区文件读取 |
| **通用 ACP Harness** | `opencode` / `cursor` / `copilot` / `kimi` / `qwen` / `gemini` | `readwrite` | 通过通用 `AcpAdapter` 以 `acp --stdio` 接入官方 ACP CLI，并在共享 `control.sock` 配置（`enabledHarnesses`）中按需启用 | **标准 ACP 操控**：列表、历史、新建、续聊、取消、思考/工具事件流与工作区只读访问 |

### 3. 运行策略、稳定性与流式增强

- **权限策略可切换**：远程新会话默认采用 `approvalMode: "auto"`，同时保留 `manual` 手动模式及 CLI / `control.sock` 运行时切换能力，续聊既有线程延续其既有策略；手机端保留命令/diff 审批、超 64 KiB diff 降级提示与结构化问答 UI。
- **macOS 守护可靠性与诊断**：独立 Host 启动时自动识别 macOS 系统代理环境变量并透传至 Claude/ACP 子进程，运行 turn 期间通过 `caffeinate` 阻止系统空闲休眠，并提供 `opl-link-host doctor` 体检命令。
- **事件断线续传与半成品渲染**：SSE 帧携带单调递增 `seq`（保留 2,000 条环形缓冲），支持 `?afterSeq=` / `Last-Event-ID` 断线续传并在游标超出缓冲窗口时下发 `host/ready.streamReset` 触发客户端 canonical 全量回读；`?partial=1` 启用 100 ms 节流 `agent/draft` 草稿推送。
- **远端主机身份绑定与可选 E2EE 推送**：远端 `/claim`、`/account/claim` 与 `/bootstrap` 强绑定 `host.id == hostDeviceId`；支持客户端通过 `/push/register` 注册 APNs token 与 X25519 公钥，Host 离线期间按 RFC 9180 HPKE 加密封装摘要交由 Relay 转发，未配置 APNs 凭据时由 Relay 以 `503 PUSH_UNCONFIGURED` fail-closed 拒收。

### 4. 手机端多 Harness 交互原则
1. **统一聚合入口**：默认在「全部电脑」聚合展示在线主机与 Harness 对话；多于一个 Harness 可用时，侧栏提供轻量筛选胶囊（`全部` · `Codex` · `Claude Code` · `AGY`）。
2. **明确身份标识**：每条对话副标题与行角标清楚显示所属电脑与 Harness。
3. **能力驱动 UI**：按钮（新建、`steer`、停止、模型选择、重命名/归档、只读提示条）严格以宿主 `/bootstrap` 声明的 Harness `capabilities` 和对话 `readOnly` 属性为准，绝不渲染必然报错的假按钮。
4. **新建对话目标选择**：存在多个在线可写“电脑 × Harness”组合时，弹窗明确让用户选择目标。

## 四、桌面控制形态、统一舰桥与智能单图标协同

电脑端 `OPL Fleet Bridge.app`（内嵌 `modules/fleet-link` 状态栏面板与 `opl-link-host` 守护，兼容 LaunchAgent `com.onepersonlab.link-host`）将宿主机执行、燃料脉冲与多 Harness 加密远控收敛为单一主舰桥状态栏入口：

1. **统一舰桥状态栏（`OPL Fleet Bridge`）**：在主舰桥弹窗内直接提供远程总开关、内联账号/2FA 登录、120 秒配对二维码、已授权设备管理与 OPL App 窗口快捷入口（启动时自动清理历史独立 `OPL Fleet Link` / `OPL Fleet Host` / `OPL Fleet Agent` 遗留进程与自启项）。
2. **只用 OPL App（不开常驻舰桥/远程）**：保持 OPL App 原生 Electron 托盘图标与菜单；退出 OPL App 时主程序与全部内置进程彻底退出，零残留后台。
3. **舰桥在线与桌面工作台协同**：`OPL Fleet Bridge` 在线时采用 18×18pt 单色模板矢量图标（`isTemplate = true`），在与 OPL App 同时运行时可协同收起重复托盘；退出 OPL App 后主程序立即释放桌面内存，舰桥后台继续保持手机与网页端在线。
4. **异常兜底与独立后台接管边界**：
   - 若状态栏舰桥隐藏或退出，`opl-app-bridge`（私有 `0600` Unix Socket）立即通知 OPL App 自动恢复显示 Electron 原生托盘，确保桌面窗口入口始终可达。
   - `opl-studio` 启动与轮询期间若探测到本机 `opl-link-host`（`~/.opl-link-host/control.sock`）在线，自动停用自身内置的重复 `linkInternet` 连接并将「设置 → OPL Link」面板无缝代理为同一后台的遥控界面，杜绝手机端出现两台重复同名电脑。
