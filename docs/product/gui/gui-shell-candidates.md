# 本地启动 OPL Studio

本仓通过 OPL Studio 提供 Desktop 和 WebUI。运行 `npm run gui` 打开启动入口，或用已有 Studio checkout 启动桌面：

```bash
OPL_APP_SHELL_ROOT=../opl-studio npm start
```

需要由本仓准备正式载体构建输入时，运行 `npm run build-mac:arm64`、`npm run build-win` 或 `npm run build-deb`。平台签名、更新和正式发布按 [Stable Release SOP](../../delivery/release/stable-release-sop.md) 执行。

历史候选 Shell 评估见 Git 历史。Studio 的交互和运行冒烟从 [Studio 开发入口](https://github.com/gaofeng21cn/opl-studio) 开始。
