# OPL Computer Use

Owner: `one-person-lab-app` for product policy and user experience; `opl-studio`
(`opl-codex-native`) for DeepSeek Harness native Computer Use integration, dynamic Codex
injection, macOS TCC checks, and settings bridge.
State: `active_ssot`.

## 结论

OPL App 默认通过 OPL Studio 随包携带的 DeepSeek Harness 原生 Computer Use
（`@deepseek-ai/dsh-cua-mcp` + `@deepseek-ai/dsh-cua-macos`）提供 macOS Desktop
Computer Use，provider 为 `dsh-cua`。OPL 不再打包、下载或注册第三方 KimiCU
独立应用，不依赖 ChatGPT App，也不自行维护屏幕识别、窗口截图或 Accessibility 输入注入内核。

Standard 与 Full 安装包包含完全一致的 Studio 应用内建原生 helper 与 CUA MCP 包，不需要单独的
Full 离线归档 seed 或额外解析源。

## 固定身份与运行时形态

| 字段 | SSOT |
| --- | --- |
| Provider | `dsh-cua` |
| Owner / Adapter | `opl-studio` (`plugins/core/opl-codex-native/src/computer-use.mjs`) |
| MCP 包 / Native Helper | `@deepseek-ai/dsh-cua-mcp` + `@deepseek-ai/dsh-cua-macos` |
| MCP Server ID | `dsh_cua` |
| 平台与架构 | macOS（arm64；预签/公证包中 `dsh-cua-macos/native/bin` 通过 `mac.signIgnore` 保留上游签名） |
| 可用工具 | `cua_get_api_reference`、`cua_run_code`、`cua_reset` |
| Codex 注入方式 | 启动 Codex App Server 时通过 `-c mcp_servers.dsh_cua.*` 动态注入（`required=false`） |
| 全局配置修改 | 禁止修改 `~/.codex/config.toml` |

## 运行时拓扑与同意模式（`elicit` vs `allow`）

```text
OPL App / Settings UI (Capabilities -> Computer Use)
  -> oplBridge.readComputerUse / setComputerUse / performComputerUseAction
  -> opl-codex-native (reads/writes opl-computer-use.json + prepares cua-mcp DSH profile)
  -> Codex App Server launch (-c mcp_servers.dsh_cua.*, required=false)
      -> dsh --profile cua-mcp (@deepseek-ai/dsh-cua-mcp)
          -> dsh-cua-native Unix socket (Accessibility & Screen Recording TCC)
```

- **默认启用且不阻塞**：macOS 默认 `enabled=true`，并在注入 Codex 时设置
  `mcp_servers.dsh_cua.required=false`。即使系统 TCC 权限尚未授予或非 macOS 环境不可用，
  也不影响普通 OPL 与 plain Codex 对话。
- **默认同意模式 `elicit`**：默认启动时 `DSH_CUA_CONSENT` 使用按应用弹窗确认（`elicit`），
  每次对目标应用操作前通过 Codex MCP elicitation（由 `CodexServerRequestPanel.tsx` 呈现）
  征求授权，授权记录可随 `@deepseek-ai/dsh-storage-json` 持久化并在设置页撤销或重试。
- **可选无人值守 `allow` 模式**：设置页提供明确选项，允许用户将授权模式切换为无人值守 `allow`（附风险提示）。
  切到 `allow` 后，`opl-codex-native` 动态注入 `DSH_CUA_CONSENT=allow` 与
  `mcp_servers.dsh_cua.tools.cua_run_code.approval_mode="approve"`，修改开关或模式后可通过重新加载或重启
  Codex App Server 生效；若当时正在执行 turn，则置位 `restartPending=true`。

## TCC 权限控制

macOS Accessibility 和 Screen Recording 属于系统 TCC，不能伪造或绕过：

- 设置页通过 native Unix socket（`permissionStatus`、`requestPermission`、`openPermissionSettings`）
  真实读取、触发授权请求或跳转系统设置。
- 缺失权限时，`Capabilities` 显示明确权限引导与系统设置入口，同时普通 Codex 对话保持可用。

## 浏览器策略

Playwright MCP 仍是结构化、可重复浏览器自动化的默认 provider，产品 id 为
`playwright-mcp`，Codex MCP registry 中的 server id 为 `playwright`。上游实现由
`microsoft/playwright-mcp` 持有，`one-person-lab`（Framework）继续作为其唯一安装、
`registerOplManagedMcpServer` 写入与健康状态 owner。App 只定义默认角色与 Standard/Full parity；
Shell 只消费 Codex 已配置的 MCP entry，不得直接写入 registry。

Standard 与 Full 使用同一个 provider id、server id、registry writer、默认启用状态、
结构化行为、system Chrome 要求和 Codex session authority。`dsh-cua` 只负责视觉桌面操作，
或在结构化路径无法表达任务时作为桌面视觉兜底，不得替代 Playwright MCP 的默认浏览器角色。

## 技术路线评估、跨平台演进与生态共存（2026-12-01 决策）

结合上游 [DSH Computer Use 子系统](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/subsystems/computer-use.md) 与开源跨平台驱动 [trycua/cua（`cua-driver`）](https://github.com/trycua/cua/blob/main/libs/cua-driver/README.md) 的全面调研，OPL App 明确以下长期选型与演进边界：

### 1. 默认底座锁定 DSH 原生 `dsh-cua`，不替换为 `cua-driver`

- **单包交付与签名公证闭环**：`dsh-cua-macos/native/bin` 已随 Studio 打包并保留上游签名，Standard 与 Full 载荷完全一致，用户无需额外安装外部常驻守护进程（如独立 `CuaDriver.app` 或要求 macOS 26+、采用 FSL-1.1-MIT 协议的 Cua Spaces）。
- **审批与权限控制面已闭环**：OPL App 已基于 `dsh-cua` 完成 `elicit`/`allow` 同意模式、持久化应用授权撤销/重试以及 Unix socket 真实 macOS TCC 探测，替换为上游原生工具目录会破坏既有产品控制面。
- **执行器与浏览器职责契合**：OPL App 主执行器为 Codex，契合 `dsh-cua` 的代码化操控（`cua_run_code`）；浏览器自动化已由 `playwright-mcp` 独占，避免与 `cua-driver` 内置 CDP 浏览器能力产生职责重叠。
- **明确排除 `Cua Driver native`（进程内 SDK）**：上游 [`@deepseek-ai/dsh-experimental-computer-use-cua-driver-native`](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/experimental/computer-use-cua-driver-native/README.zh.md) 将原生运行时直接加载进宿主进程，桌面权限耦合宿主应用且原生崩溃会连带终止 Studio 主进程，不符合桌面产品的稳定性红线。

### 2. Windows / Linux 跨平台现状与演进触发条件

当前 `opl-studio`（`plugins/core/opl-codex-native/src/computer-use.mjs`）仅在 `darwin` 平台启用并解析 `@deepseek-ai/dsh-cua-macos` helper；Windows 侧虽在 `optionalDependencies` 声明了 `@deepseek-ai/dsh-cua-windows`（`0.2.3-alpha.3`），但其源码 `native-build.ts` 中已安装包布局仍标注为占位实现、尚未提供正式随包分发的 `dsh-cua-windows.exe`，Linux 侧无 DSH 原生 CUA 实现。后续跨平台演进遵循两级路径：

- **默认路径（优先）**：持续跟进官方 DSH 后续版本或正式版随包打包 `dsh-cua-windows.exe`，在 Windows 上沿用同一 `dsh-cua` 产品合同实现零外部依赖开箱可用。
- **可选增强路径（按触发条件评估）**：仅当出现以下任一明确需求时——（a）需要补齐 **Linux 桌面** Computer Use、（b）官方 DSH Windows 随包 helper 长期缺席、或（c）产品明确将“**后台操控不抢前台焦点**”列为核心能力——再考虑以**默认关闭的可选外部连接器**方式接入独立安装的 `cua-driver mcp`，绝不取代默认内建的 `dsh-cua`，亦不改变 Standard/Full 单包交付契约。

### 3. 与 `opl-dsh` 及本机全局 Codex `cua-driver` 的共存边界

`opl-dsh` 作为多 Harness 本地 Agent 中台，在跨 Antigravity / Codex / Claude Code 场景下推荐共享本机独立安装的 `cua-driver`（MCP 形态，详见 `opl-dsh/docs/computer-use.md`）。当同一台 Mac 上同时使用 OPL App 与全局注册了 `cua-driver` 的 Codex CLI 时，由于 OPL App 会通过 `-c mcp_servers.dsh_cua.*` 动态注入 `dsh_cua` 而 Codex 同时读取 `~/.codex/config.toml`，会话内可能同时出现 `dsh_cua` 与 `cua-driver` 两套桌面操控工具。推荐规避方式二选一：

- 若希望本机所有 Codex 入口统一使用 `cua-driver`，可在 OPL App「设置 → Capabilities → Computer Use」中关闭内建 `dsh_cua`；
- 若希望 OPL App 继续使用内建 `dsh_cua`，则将 `cua-driver` 配置在需要它的受信任项目级 `.codex/config.toml` 中，避免在 `~/.codex/config.toml` 全局注册。

## 机器合同与验证入口

- 产品策略：`contracts/app-gui-product-contract.json#computer_use_policy`
- 产品配置：`contracts/app-product-profile.json#computer_use`
- 分发 parity：`contracts/app-release-channel.json#computer_use_distribution`
- 控制面设置：`contracts/app-settings-control-plane.json#managed_computer_use`
- 页面状态矩阵：`contracts/app-page-state-matrix.json#computer_use_state_model`
- 首次安装矩阵：`contracts/app-first-run-test-matrix.json#computer_use_qualification`
- 契约单测：`node --experimental-strip-types --test tests/release/computer-use-distribution-contract.test.ts`
