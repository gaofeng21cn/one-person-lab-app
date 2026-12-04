---
name: opl-app-release
description: "执行、跟进、恢复或梳理 One Person Lab App 的 Stable、Nightly、Docker WebUI 与 Homebrew 发布，以及发布流程整理。普通开发、仅构建和一般 CI 巡检使用开发能力。"
---

# OPL App 发布

定位当前任务的 `one-person-lab-app` 仓库，核实 Git remote 与 [`contracts/app-release-channel.json`](../../contracts/app-release-channel.json)。当前目录不是该仓库时，先从本 Skill 的真实安装路径定位仓库，不把其他 OPL 产品当作 App。

先按 [发布路径与矩阵](../../docs/delivery/release/release-paths.md) 选择直接入口，再按需要读取 [发布 SOP](../../docs/delivery/release/stable-release-sop.md)。SOP 记录真实可执行操作；工作流和脚本以仓库内 `.github/workflows/*.yml`、`.opl-release.json` 和 `scripts/` 为准。

## 核心规则

1. **区分检查与发布**：只查状态不触发发布或资产改写；仅优化流程时修改源码与文档，不顺带发版。
2. **插件改动走插件快更**：若改动仅限 `opl-studio/plugins/*` 或共享 `packages/*`（且壳层、`desktop/`、Electron 与 DSH cohort 未变），除非用户明确要求刷新新用户首装基线，否则走 `opl-studio` 的 `release-dsh-plugins.yml` + `release-plugin-composition-test.yml`（或本机即时调试 `npm run manual:plugins:apply`），不重跑重型 Stable 整包。
3. **直接选择 4 个扁平工作流之一**：
   - `release-stable.yml`（按 `targets`：`all` / `standard` / `full` / `windows` / `linux` / `homebrew` / `webui`，支持传入 `version` 覆盖和 `composition_run_id`）
   - `release-nightly.yml`（定时、集中 `opl-release` 调度或手动触发，发布非 Latest prerelease 与 `one-person-lab-nightly` Cask）
   - `release-webui.yml`（独立多架构 Docker WebUI 构建与 GHCR 发布/晋级）
   - `ci.yml`（PR 与 `main` 校验：源码、TypeScript、Workflow 与发布测试）
4. **局部补救直接选对应 target**：例如 Desktop Standard 已公开但 Full 或 Homebrew 失败，重跑 `release-stable.yml` 时传已发布的 `version` 与 `targets=full` 或 `targets=homebrew`，或本地执行 `npm run release:homebrew:push`。
5. **报告只写实证结果**：仅报告真实观察到的 GitHub Release / tag / GHCR 摘要 / Homebrew Cask / clean-VM 结果与公开 URL；测试通过或排队中不代表发布完成。
