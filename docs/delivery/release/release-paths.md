# Studio 发布路径与矩阵

本页是 One Person Lab App 的发布入口索引，不保存某次发布的状态账本。平台与产品边界由 [`app-release-channel.json`](../../../contracts/app-release-channel.json)、[`app-shell-adapter.json`](../../../contracts/app-shell-adapter.json)、[`.opl-release.json`](../../../.opl-release.json) 和 `.github/workflows/*.yml` 共同决定；操作规程见 [SOP](stable-release-sop.md)，面向引擎式更新与 `Stable / Canary` 通道演进的架构规范见 [`engine-update-and-release-channels.md`](engine-update-and-release-channels.md)。

## 工作流清单（4 个扁平入口）

| 工作流 | 触发方式 | 职责 |
| --- | --- | --- |
| [`ci.yml`](../../../.github/workflows/ci.yml) | `pull_request`、`push(main)`、`workflow_dispatch` | 源码单测、TypeScript 类型检查、Workflow 校验与发布边界测试（`test:release:ci`） |
| [`release-stable.yml`](../../../.github/workflows/release-stable.yml) | `workflow_dispatch` | 按需低频执行 Stable macOS Standard / Clean-VM / macOS Full / Clean-VM / Windows x64 / Linux x64 / Docker WebUI / Homebrew Cask 与 `opl-release` 回执 |
| [`release-nightly.yml`](../../../.github/workflows/release-nightly.yml) | 按需 `workflow_dispatch`（每日定时已退役，日常先行体验改由 `Canary` 清单流承载） | 带壳层指纹门控（`oplShellFingerprint` + 首装引导输入未变时回传 `unchanged` 免构建）；发生壳层/引导变更或 `force_build=true` 时发布 macOS arm64 Nightly prerelease 与 `one-person-lab-nightly` Homebrew Cask |
| [`release-webui.yml`](../../../.github/workflows/release-webui.yml) | `workflow_dispatch` | 独立构建多架构 Docker WebUI（`linux/amd64` + `linux/arm64`）、推送 GHCR、生成构建溯源 attestation 并可选晋级 `:stable` / `:latest` |

辅助 Composite Actions 仅保留两项：
- `.github/actions/setup-active-shell-deps`：检出并安装 `opl-studio` 依赖。
- `.github/actions/desktop-renderer-cache`：在 GitHub 托管环境下缓存桌面渲染层产物。

## 正式入口和附加发布

| 需求 | 入口 | 参数与产物 |
| --- | --- | --- |
| 全量 Stable 发布（壳层变更或里程碑首装刷新） | `release-stable.yml` | `targets=all`；依次完成准备、macOS Standard（签名/公证/装订/blockmap 同步）、Tart Clean-VM、Windows NSIS、Linux DEB、GitHub Release 上传（含 `opl-install.sh`、`opl-app-component-manifest.json`、`opl-release-attestation.json`）、macOS Full（含 `opl-release-manifest.json`）、Full Clean-VM、Homebrew `one-person-lab` / `one-person-lab-full`、Docker WebUI（`:version`/`:stable`/`:latest`） |
| 仅发 Standard 桌面端 | `release-stable.yml` | `targets=standard`（macOS Standard + Clean-VM + Windows + Linux + Release + Homebrew） |
| 仅补发／恢复 Full | `release-stable.yml` | `targets=full` 并传入目标 `version`（可复核既有 tag、补传 Full DMG 与 `opl-release-manifest.json`、同步 `one-person-lab-full` Cask） |
| 单平台补发（Windows / Linux） | `release-stable.yml` | `targets=windows` 或 `targets=linux` 并传入目标 `version` |
| 仅同步 Homebrew Cask | `release-stable.yml` 或本地 CLI | `targets=homebrew` + `version`，或本地运行 `npm run release:homebrew:push`（底层调用 [`scripts/push-homebrew-cask.mjs`](../../../scripts/push-homebrew-cask.mjs)） |
| Docker WebUI 独立发布／晋级 | `release-webui.yml` 或 `release-stable.yml` | 传入版本号、`tag_channel` / `promote_latest`；`release-stable.yml` 下也可直接传 `targets=webui` |
| Nightly 日常／手动发布 | `release-nightly.yml` | 默认比对 `oplShellFingerprint` 与首装引导指纹，未变更时跳过构建并回传 `unchanged`；变更或传 `force_build=true` 时发布 `v<base>-nightly(.rN)` prerelease 与 `one-person-lab-nightly` Cask |
| 复用 Studio 插件组合结果（首装快照刷新） | `release-stable.yml` | 传入 `composition_run_id`（对应 `opl-studio` 的 `release-plugin-composition-test.yml` 成功 run）；新包携带相同 `oplShellFingerprint`，已安装同壳层客户端自动 `0 B` 跳过桌面包下载 |
| 本地开发调试插件／安装包 | 本地 npm 脚本 | `npm run manual:plugins:apply`（本机即时应用插件并重启）、`npm run manual:local-app`、`npm run manual:full-dmg` |

查看合同生成的平台构建矩阵与校验脚本：

```bash
node --experimental-strip-types scripts/resolve-release-platform-matrix.ts --policy stable_required
npm run validate:workflows
npm run test:release
```

## 四通道在线更新与 DSH 插件快更主航道

OPL App 日常更新由四条正交通道分工完成（详见 [`managed-update-three-layer.md`](../../product/managed-update-three-layer.md) 与 [`docs/delivery/dsh-plugin-publication.md`](../dsh-plugin-publication.md)）：
1. **领域能力包**（`opl.package.v2`）：各领域仓独立发布 GHCR/Git，客户端通过 `opl packages update` 按包拉取。
2. **DSH Host/Client 插件**（`opl-studio/plugins/`，含前端界面 `opl-studio-client`）：在 `opl-studio` 执行 `npm run dsh:plugins:bump` 并合并 `main`，自动触发 Track 1（`release-dsh-plugins.yml`，同步免 Token 公开源 `dsh-plugins-latest`）与 Track 2（`release-plugin-composition-test.yml`），客户端增量安装至 `~/.dsh/profiles/opl-studio/`（KB–MB 级，纯界面改动直接 `renderer_reload` 热刷新）。
3. **OPL Base 运行时**（`one-person-lab`）：独立暂存新代际并在冷启动时切换。
4. **Desktop 壳层载体**（`release-stable.yml` / `release-nightly.yml`）：降频至**仅当 Electron、锁定 DSH cohort、`desktop/` 或启动壳变更时按需发版**（走修复后的 `.blockmap` 二进制差分下载）；偶发首装基线刷新依靠 `oplShellFingerprint` 让存量用户零流量跳过。
