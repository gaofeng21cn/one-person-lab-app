# One Person Lab App

本仓持有 App 产品、GUI contracts、打包、更新、用户文档与发布验收。核心合同为 `contracts/app-gui-product-contract.json`、`contracts/app-page-state-matrix.json`、`contracts/app-shell-adapter.json` 和 `contracts/app-release-channel.json`。

- `opl-studio` 是唯一发布 Shell，提供 Desktop、WebUI、Docker、DSH/Cordis Host 与原生 Codex。AionUI 和 `opl-aion-shell` 仅在 Git 历史中追溯。AionCore 通过 App/Shell 合同选择官方发行版，升级走完整 App 构建、安装及运行时回读。
- Framework 持有 runtime、安装发现、状态聚合与平台适配。领域 owner 持有任务、产物与交付授权。App 通过 CLI JSON、合同和动态投影消费这些能力。v2 使用 opld 的 `app.state.get`（fast）与 `app.action.execute`，v1 使用 `opl app state --profile fast --json` 与 `opl app action execute`。未知外部写入通过原 owner 只读对账。
- GUI 从 [产品文档](docs/product/gui/README.md) 进入。改用户行为、页面、模型、引导或发布条件时，先更新对应合同、文档和测试，再改 Shell。合同或 wrapper 变更后运行 `bun run validate:active-shell`，缺 Shell 时运行 `npm run ensure:shell`。迁移入口时验证真实挂载、读写和原入口到新入口的用户路径。
- DSH 扩展优先使用官方插件、Cordis 服务及生命周期、客户端 slots 与 profile。所有权与依赖方向见 [插件组合](docs/product/gui/plugin-composition-map.md#源码所有权与依赖方向) 和 [DSH 升级原则](docs/product/gui/dsh-plugin-and-settings-map.md#工程原则与升级边界)。插件消费公开入口或 Cordis 服务，客户端组合归 `opl-studio-client`，用 `npm run test:dsh-plugins` 验证源码边界和仓库外启动。设置按功能走统一贡献机制。
- OPL Link 用于操作所选电脑的 Harness 对话。手机连接器遵循 `contracts/app-remote-companion-extensions.json`，默认关闭并按当前请求显式启用。缺少可信动态隔离时用一次性原生上下文，扩展故障局部处理。执行限制遵循 Framework 的[必要性与作用范围政策](https://github.com/gaofeng21cn/one-person-lab/blob/main/docs/policies/engineering-boundary-policy.md)。
- App 内置模型只取所选官方 Codex CLI 在隔离 `CODEX_HOME` 下的 `codex debug models --bundled` 中 `visibility=list` 的条目。模型或 CLI 变更运行 `npm run codex:model-policy:check -- --bundled`，漂移时用 `npm run codex:model-policy:sync -- --bundled` 同步目录。Auto 默认模型、推理档和高级自定义按各自产品合同管理。
- 发布、跟进与恢复从 [Stable Release SOP](docs/delivery/release/stable-release-sop.md) 进入。插件快更见 [DSH 插件发布](docs/delivery/dsh-plugin-publication.md)。GitHub 上新建的 commit、PR、Issue、comment 和 Release 文本用英文。回复已有讨论时沿用对方语言。评审以当前 diff 的可复现行为和 App 合同为准。
- 结构检索使用本地、未跟踪的 `.codegraph/`，缺失或过期时运行 `codegraph init .` 或 `codegraph sync .`。字面检索使用 `rg`。
