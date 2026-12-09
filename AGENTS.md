# One Person Lab App

本仓负责 macOS、Windows、Linux、Android 安装包和 WebUI Docker 交付、Apple 签名公证、Sparkle 与 Windows/Linux/Android 更新源、Homebrew Cask、Official Profile 资源引导和共享集成。发布入口见 [Stable Release SOP](docs/delivery/release/stable-release-sop.md)。

- [OPL Studio](https://github.com/gaofeng21cn/opl-studio) 是唯一发布 Shell，负责 Desktop 与 WebUI 的界面和交互、DSH/Cordis 插件组合及真实运行冒烟。先在 Studio 跑通可用路径，再更新必要的共享接口和发布输入。禁止在功能落地前堆砌静态 UI 状态矩阵。App 侧入口见 [GUI 指南](docs/product/gui/README.md)。
- Framework 负责运行环境、安装发现、状态聚合和平台适配。领域模块负责任务、产物和交付授权。App 通过 opld 的 `app.state.get`、`app.action.execute` 或对应 CLI JSON 消费共享接口。外部写入结果未知时，向原负责人只读对账。
- 保留打包与更新配置、Official Profile、运行桥、贡献 ABI 和首跑资格实际读取的字段。改发布输入时运行 `npm test`，并以当前 Studio checkout 运行 `OPL_APP_SHELL_ROOT=<studio-dir> npm run test:release`。验证发布时按平台回读实际工件。
- 内置 Codex 模型来自所选官方 CLI 在隔离 `CODEX_HOME` 下的 `codex debug models --bundled` 可见条目。改模型或 CLI 后运行 `npm run codex:model-policy:check:bundled`。
- OPL Link 手机连接器默认关闭，按请求显式启用，遵循 `contracts/app-remote-companion-extensions.json`。
- GitHub 上新建的 commit、PR、Issue、comment 和 Release 文本用英文。回复已有讨论时沿用对方语言。
