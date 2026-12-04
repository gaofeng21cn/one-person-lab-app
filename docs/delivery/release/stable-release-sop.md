# OPL App 发布 SOP

本文件是 One Person Lab App 发布的精简操作规程。所有 CI/CD 均由 4 个扁平工作流（[`ci.yml`](../../../.github/workflows/ci.yml)、[`release-stable.yml`](../../../.github/workflows/release-stable.yml)、[`release-nightly.yml`](../../../.github/workflows/release-nightly.yml)、[`release-webui.yml`](../../../.github/workflows/release-webui.yml)）直接执行；入口索引见 [发布路径与矩阵](release-paths.md)。

## 1. 先选入口与范围

- **只查状态**：使用只读 `gh release view` / `gh run view`，不触发构建或资产写入。
- **仅改 DSH 插件 / 前端面板**：在 `opl-studio` 走插件快更通道（`npm run dsh:plugins:bump` → Track 1/2 CI）；仅本机验证走 `npm run manual:plugins:apply`。只有改动了 Electron、`desktop/`、启动壳层或需刷新首装基线时才触发 `release-stable.yml`（可传 `composition_run_id` 消费刚验证过的插件组合字节）。
- **整套 Stable 发版**：手动派发 `release-stable.yml`，默认 `targets=all`（若仅补全部分产物，传 `targets=standard|full|windows|linux|homebrew|webui` 与已分配的 `version`）。
- **日常 Nightly**：每日定时或由 `opl-release` 集中调度 `release-nightly.yml`（传入 `opl_release_control_run_id`），发布非 Latest prerelease 与 `one-person-lab-nightly` Cask。
- **独立 Docker WebUI**：使用 `release-webui.yml` 构建并推送多架构镜像（`linux/amd64`、`linux/arm64`），生成构建溯源 attestation。

## 2. 发布前本地校验

提交代码或发起发布前，在 `one-person-lab-app` 根目录运行：

```bash
npm test
npm run typecheck:release
npm run validate:workflows
OPL_APP_SHELL_ROOT=/Users/gaofeng/workspace/opl-studio npm run test:release
```

说明：
- `npm test` 检查测试归属（`test:ownership`）、产品 `tsconfig.json`、Codex 模型策略与仓根边界。
- `npm run typecheck:release` 检查 `tsconfig.release.json` 列出的发布关键 TypeScript 脚本。
- `npm run validate:workflows` 校验 4 个扁平工作流与 2 个 Action 的 YAML 语法、本地脚本引用及 `.opl-release.json` lanes 配置。

## 3. macOS 签名、公证与 Clean-VM 验收

- **钥匙串与凭据**：`release-stable.yml` 与 `release-nightly.yml` 在临时钥匙串（`opl-build.keychain-db`）导入 Developer ID 证书，使用 `xcrun notarytool store-credentials --no-validate` 存储瞬态凭据并立即 `unset` 明文环境变量，调用 `scripts/notarize-macos-dmg.ts` 完成公证与装订（staple），自托管 runner 结束时始终通过 `scripts/macos-release-keychain.ts restore` 还原钥匙串列表。
- **updater metadata 对齐**：公证并重新装订 `.app` / 重打 ZIP 后，统一通过 `scripts/update-electron-updater-metadata.ts` 重写 `latest-mac.yml` / `latest-arm64-mac.yml` 的文件哈希与体积。
- **Full 运行时完整性**：`build-full` 对 `mac-media-assets` 保持仅 3 个清单文件的稀疏检出，生成单文件 `One-Person-Lab-Full-<version>-mac-arm64.dmg`，挂载镜像并用 `scripts/materialize-mounted-full-runtime.ts` 与 `scripts/verify-full-runtime-native-trust.ts` 校验嵌套签名和 Team ID。
- **Clean-VM Smoke**：Standard 与 Full macOS DMG 在发布或附加公开前，分别经自有 `opl-cert-mac-tart` 池运行纯净虚拟机首启与就绪校验。

## 4. 公开资产与 Homebrew 同步

- **GitHub Release 资产契约**：
  - `publish-standard` 生成冻结安装器 `opl-install.sh`、`opl-app-component-manifest.json`、`opl-release-attestation.json`（含公证回执与组件清单 SHA-256），连同 macOS/Windows/Linux 安装包及 updater feed 上传。
  - `publish-full` 下载同 tag 的 `opl-release-attestation.json`，生成 `opl-release-manifest.json`（`schema: opl_public_release_manifest.v1`、`package_kind: opl_full_first_install_macos_arm64`）并连同 Full DMG 一并上传，兼容 `install.sh` 校验。
- **Homebrew Cask 推送**：统一使用 `scripts/push-homebrew-cask.mjs`（npm 别名 `npm run release:homebrew:push`），读取已公开 GitHub Release 资产与组件清单渲染 Cask，避免手工改 Tap 导致版本或摘要漂移。
- **集中发布回执**：`release-stable.yml` 与 `release-nightly.yml` 完成后可选调用 `gaofeng21cn/opl-release/.github/workflows/reusable-emit-receipt.yml@v1` 回传完成状态。

## 5. Runner 与故障最小恢复

| 平台／阶段 | 仓库变量（为空时回落托管 Runner） |
| --- | --- |
| macOS 构建／公证 | `OPL_MACOS_RELEASE_RUNNER`（托管 `macos-latest` 或 `opl-release-macos-arm64`） |
| macOS Clean-VM | 固定使用自有 `opl-cert-mac-tart` |
| Linux x64 / WebUI amd64 | `OPL_RELEASE_LINUX_X64_RUNNER_LABELS`（默认 `ubuntu-latest`） |
| WebUI arm64 | `OPL_RELEASE_LINUX_ARM64_RUNNER_LABELS`（默认 `ubuntu-24.04-arm`） |
| Windows x64 | `OPL_RELEASE_WINDOWS_X64_RUNNER_LABELS`（默认 `windows-latest`） |

**失败恢复原则**：哪个阶段失败，直接传已公开或预期的 `version` 重跑 `release-stable.yml` 对应的单个 `targets`（例如 `targets=full`、`targets=windows`、`targets=linux`、`targets=homebrew` 或 `targets=webui`），无需重新构建或重发已经公开的平台产物。
