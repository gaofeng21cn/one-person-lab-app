# Studio 发布路径与矩阵

本页是 One Person Lab App 的发布入口索引，不保存某次发布的状态账本。平台与产品边界由 [`app-release-channel.json`](../../../contracts/app-release-channel.json)、[`app-shell-adapter.json`](../../../contracts/app-shell-adapter.json)、[`.opl-release.json`](../../../.opl-release.json) 和 `.github/workflows/*.yml` 共同决定；操作规程见 [SOP](stable-release-sop.md)。

## 工作流清单（4 个扁平入口）

| 工作流 | 触发方式 | 职责 |
| --- | --- | --- |
| [`ci.yml`](../../../.github/workflows/ci.yml) | `pull_request`、`push(main)`、`workflow_dispatch` | 源码单测、TypeScript 类型检查、Workflow 校验与发布边界测试（`test:release:ci`） |
| [`release-stable.yml`](../../../.github/workflows/release-stable.yml) | `workflow_dispatch` | 统一执行 Stable macOS Standard / Clean-VM / macOS Full / Clean-VM / Windows x64 / Linux x64 / Docker WebUI / Homebrew Cask 与 `opl-release` 回执 |
| [`release-nightly.yml`](../../../.github/workflows/release-nightly.yml) | 每日 `schedule` 或 `workflow_dispatch` | 每日自动或手动发布 macOS arm64 Nightly prerelease、更新 `one-person-lab-nightly` Homebrew Cask，并向 `opl-release` 回传回执 |
| [`release-webui.yml`](../../../.github/workflows/release-webui.yml) | `workflow_dispatch` | 独立构建多架构 Docker WebUI（`linux/amd64` + `linux/arm64`）、推送 GHCR、生成构建溯源 attestation 并可选晋级 `:stable` / `:latest` |

辅助 Composite Actions 仅保留两项：
- `.github/actions/setup-active-shell-deps`：检出并安装 `opl-studio` 依赖。
- `.github/actions/desktop-renderer-cache`：在 GitHub 托管环境下缓存桌面渲染层产物。

## 正式入口和附加发布

| 需求 | 入口 | 参数与产物 |
| --- | --- | --- |
| 全量 Stable 发布 | `release-stable.yml` | `targets=all`；依次完成准备、macOS Standard（签名/公证/装订）、Tart Clean-VM、Windows NSIS、Linux DEB、GitHub Release 上传（含 `opl-install.sh`、`opl-app-component-manifest.json`、`opl-release-attestation.json`）、macOS Full（含 `opl-release-manifest.json`）、Full Clean-VM、Homebrew `one-person-lab` / `one-person-lab-full`、Docker WebUI（`:version`/`:stable`/`:latest`） |
| 仅发 Standard 桌面端 | `release-stable.yml` | `targets=standard`（macOS Standard + Clean-VM + Windows + Linux + Release + Homebrew） |
| 仅补发／恢复 Full | `release-stable.yml` | `targets=full` 并传入目标 `version`（可复核既有 tag、补传 Full DMG 与 `opl-release-manifest.json`、同步 `one-person-lab-full` Cask） |
| 单平台补发（Windows / Linux） | `release-stable.yml` | `targets=windows` 或 `targets=linux` 并传入目标 `version` |
| 仅同步 Homebrew Cask | `release-stable.yml` 或本地 CLI | `targets=homebrew` + `version`，或本地运行 `npm run release:homebrew:push`（底层调用 [`scripts/push-homebrew-cask.mjs`](../../../scripts/push-homebrew-cask.mjs)） |
| Docker WebUI 独立发布／晋级 | `release-webui.yml` 或 `release-stable.yml` | 传入版本号、`tag_channel` / `promote_latest`；`release-stable.yml` 下也可直接传 `targets=webui` |
| Nightly 日常／手动发布 | `release-nightly.yml` | 默认发布 `v<base>-nightly(.rN)` prerelease 至 GitHub Release 并推送 `one-person-lab-nightly` Cask；由 `opl-release` 调度时附带 `opl_release_control_run_id` 并回传回执 |
| 复用 Studio 插件组合结果 | `release-stable.yml` | 传入 `composition_run_id`（对应 `opl-studio` 的 `release-plugin-composition-test.yml` 成功 run） |
| 本地开发调试插件／安装包 | 本地 npm 脚本 | `npm run manual:plugins:apply`（本机即时应用插件并重启）、`npm run manual:local-app`、`npm run manual:full-dmg` |

查看合同生成的平台构建矩阵与校验脚本：

```bash
node --experimental-strip-types scripts/resolve-release-platform-matrix.ts --policy stable_required
npm run validate:workflows
npm run test:release
```

## DSH Host/Client 插件快更通道

DSH Host/Client 插件（`opl-studio/plugins/<plugin-id>/`）通过独立 CI 发布到 `@gaofeng21cn` GitHub Packages，与重型 App 整包解耦（详见 [`docs/delivery/dsh-plugin-publication.md`](../dsh-plugin-publication.md)）。当改动仅限于插件层、Electron 与 `desktop/` 未变且无需刷新新用户首装基线时，直接在 `opl-studio` 执行 `npm run dsh:plugins:bump` 并合并 `main`，自动触发 Track 1（`release-dsh-plugins.yml`）与 Track 2（`release-plugin-composition-test.yml`）。
