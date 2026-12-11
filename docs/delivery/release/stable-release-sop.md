# OPL App 发布与晋升 SOP

本文件是 One Person Lab App 的发布与稳定版晋升操作规程。完整架构真值、同源周度晋升协议、三道稳定版验收门禁（净室 VM + 全页面 UI 巡检 + 认知签收）及 `v1.0.0` 标准 SemVer 纪元规则见权威规范 [`engine-update-and-release-channels.md`](engine-update-and-release-channels.md)；入口索引见 [发布路径与矩阵](release-paths.md)。所有 CI/CD 均由 5 个扁平工作流（[`ci.yml`](../../../.github/workflows/ci.yml)、[`release-stable.yml`](../../../.github/workflows/release-stable.yml)、[`release-nightly.yml`](../../../.github/workflows/release-nightly.yml)、[`release-webui.yml`](../../../.github/workflows/release-webui.yml)、[`release-android.yml`](../../../.github/workflows/release-android.yml)）与 `gaofeng21cn/opl-release` 通道晋升工具协同执行。

## 1. 先选入口与发版节奏（每日自动 Canary + 每周同源升 Stable）

OPL App 严格执行**“同源构建、同摘要晋升（Build Once, Promote Same Digest）”**：日常子模块与双引擎更新自动进入 `Canary` 先行流，每周固定班车（或紧急热修手动触发）直接针对当前 `Canary` 快照跑完三道稳定版质量门禁，通过后**零重编原地切换指针晋升为 `Stable`**（架构详见 [`engine-update-and-release-channels.md`](engine-update-and-release-channels.md) 与 [`managed-update-three-layer.md`](../../product/managed-update-three-layer.md)）：

| 改动范围 | 平日自动 `Canary` 准入通道（无需重打 DMG） | 每周同版本转 `Stable` 方式 | 何时才需要跑 `release-stable.yml` |
| --- | --- | --- | --- |
| **领域能力包**（`med-*`、`opl-flow` 等） | 各包独立发布 GHCR / Git → 更新目录快照入 `Canary` | 周度全检通过后 `promote-channel` 原子切流，`opl packages update` 获更 | 仅在按月刷新 Full DMG 离线首装种子时触发 |
| **DSH 插件与前端界面**（`opl-studio/plugins/*`） | `opl-studio` 递增版本合入 `main` → 自动发布 `dsh-plugins-latest` 并入 `Canary` | 跑通净室 VM + 全页面 7 域 UI 巡检无坏点后，同摘要直推 `Stable`（客户端 `renderer_reload` 热刷） | **日常迭代绝不触发** |
| **双 CLI 执行引擎**（`codex`、`agy`） | 边缘镜像 `/runtime-deps/*` 聚合 + 协议烟测通过后写入 `Canary` 快照 | 跑通双引擎真对话与无权限账号 Fail-Open 验收后，同摘要直推 `Stable`（PID 租约保护下空闲切软链） | **绝不触发主仓打 Tag** |
| **OPL Base 框架运行时**（`one-person-lab`） | 推送附注标签 `vX.Y.Z` → 发布 OCI 与归档入 `Canary` | 净室 VM 冷启动与升级保留数据验收通过后，同摘要直推 `Stable` | 仅在首装引导契约发生破坏性调整时触发 |
| **Electron 桌面薄壳核心**（Electron、`desktop/` 原生桥接、`min_shell_abi`） | 一次性构建已完成签名公证的候选壳 Release（标 `prerelease`）并入 `Canary` | 对**同一份 SHA-256 安装包**跑完净室 VM + 全页面 UI 验收后，原地取消 `prerelease`、切 `Latest` 与 `Stable` 清单 | **必须触发**（全程只编一次，转正零二次重编） |

具体操作入口：
- **只查状态**：使用只读 `gh release view` / `gh run view`，不触发构建或资产写入。
- **日常插件 / 前端快更（默认高频路径）**：在 `opl-studio` 走插件快更通道（`npm run dsh:plugins:bump` → Track 1/2 CI）；本机开发验证走 `npm run manual:plugins:apply`。
- **每周 / 按需 `Canary → Stable` 同版本晋升与首装包自动刷新**：在 `opl-release` 由 `weekly-promote-stable.yml` 对目标 `<snapshot_id>` 完成净室 VM 首装登录与 7 域全页面 UI 走查后，原子更新 `channels/stable/manifest.json`；若本周框架或领域包相比当前 `Latest` 安装包发生实质演进，自动派发 `release-stable.yml` 重封装 `Standard` + `Full` 首装包（`oplShellFingerprint` 不变时存量客户端自动跳过整包重装，新用户直接下载最新基线）。
- **低频桌面薄壳基线手动发版（`Standard` + `Full`）**：壳层大/中版本变更时手动派发 `release-stable.yml`（默认 `targets=all`，执行 **macOS 标准版先行、其余平台与 Full 离线包异步附加发布**：`build-macos-standard` 与 Clean-VM 冒烟通过后即由 `publish-standard` 与 `publish-homebrew-standard` 公开正式 Release 与 Homebrew Standard Cask，Windows/Linux Standard、`build-full` 离线包、Android 与 WebUI 各自独立追加；若仅需极速 macOS 热修，可单选 `targets=macos-standard`；若仅补全部分产物，传 `targets=standard|full|windows|linux|wsl-base|linux-full|windows-full|homebrew|webui|android` 与已分配的 `version`；纯快照刷新可传 `composition_run_id`）。
- **按需壳层预发布（`release-nightly.yml`）**：每日定时已退役；仅在桌面壳层重构需跨机预验时手动 `workflow_dispatch`（若 `oplShellFingerprint` 与引导指纹未变且未传 `force_build=true`，直接回传 `stage=unchanged` 免构建）。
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
- `npm run validate:workflows` 校验 5 个扁平工作流与 2 个 Action 的 YAML 语法、本地脚本引用及 `.opl-release.json` lanes 配置。

## 3. macOS 签名、公证与 Clean-VM 验收

- **钥匙串与凭据**：`release-stable.yml` 与 `release-nightly.yml` 在临时钥匙串（`opl-build.keychain-db`）导入 Developer ID 证书，使用 `xcrun notarytool store-credentials --no-validate` 存储瞬态凭据并立即 `unset` 明文环境变量，调用 `scripts/notarize-macos-dmg.ts` 完成公证与装订（staple），自托管 runner 结束时始终通过 `scripts/macos-release-keychain.ts restore` 还原钥匙串列表。
- **updater metadata 与差分 blockmap 对齐**：公证并重新装订 `.app` / 重打 ZIP（同时生成对应 `.zip.blockmap`）后，统一通过 `scripts/update-electron-updater-metadata.ts` 重写 `latest-mac.yml` / `latest-arm64-mac.yml` 的文件哈希（`sha512`）、体积（`size`）、差分映射大小（`blockMapSize`）并保留 `oplShellFingerprint`，确保 `electron-updater` 块级差分与壳层指纹跳过同时生效。
- **Full 运行时完整性**：`build-full` 对 `mac-media-assets` 保持仅 3 个清单文件的稀疏检出，生成单文件 `One-Person-Lab-Full-<version>-mac-arm64.dmg`，挂载镜像并用 `scripts/materialize-mounted-full-runtime.ts` 与 `scripts/verify-full-runtime-native-trust.ts` 校验嵌套签名和 Team ID。
- **Clean-VM Smoke**：Standard 与 Full macOS DMG 在发布或附加公开前，分别经自有 `opl-cert-mac-tart` 池运行纯净虚拟机首启与就绪校验。

## 4. 公开资产与 Homebrew 同步

- **GitHub Release 资产契约**：
  - `publish-standard`（Mac 先行主发布）生成冻结安装器 `opl-install.sh`、`opl-app-component-manifest.json`（含 `shell_fingerprint`）、`opl-release-attestation.json`（含公证回执与组件清单 SHA-256），连同 macOS Standard 安装包与 updater feed 率先创建正式 Release，并由 `publish-homebrew-standard` 立即同步 Homebrew Standard Cask；随后 `publish-cross-platform-standard` 独立追加 Windows/Linux Standard 与按配方哈希缓存复用的 `opl-wsl-base-x64.tar.zst`，`android` 作业追加已签名的 Android APK（启用 Google Maven Central 镜像与重试退避）与 ARM64 Zstd 运行时资产。
  - `publish-full` 在 Clean-VM 冒烟后下载同 tag 的 `opl-release-attestation.json`，生成 `opl-release-manifest.json`（`schema: opl_public_release_manifest.v1`、`package_kind: opl_full_first_install_macos_arm64`）并连同 Full DMG 一并上传、刷新多端说明后触发 `publish-homebrew` 更新 Full Cask，兼容 `install.sh` 校验。
- **Homebrew Cask 推送**：统一使用 `scripts/push-homebrew-cask.mjs`（npm 别名 `npm run release:homebrew:push`），读取已公开 GitHub Release 资产与组件清单渲染 Cask，避免手工改 Tap 导致版本或摘要漂移。
- **集中发布回执**：`release-stable.yml` 与 `release-nightly.yml` 完成后调用 `gaofeng21cn/opl-release` 回执工具回传完成状态（含 Nightly 未发生壳层变更时的 `stage=unchanged`）。

## 5. Runner 与故障最小恢复

| 平台／阶段 | 仓库变量（为空时回落托管 Runner） |
| --- | --- |
| macOS 构建／公证 | `OPL_RELEASE_MACOS_RUNNER_LABELS` / `OPL_RELEASE_FULL_RUNNER_LABELS`（默认托管 `macos-15`，推荐设自托管 `["self-hosted","macOS","ARM64","opl-cert-mac-tart"]`） |
| macOS Clean-VM | 固定使用自有 `opl-cert-mac-tart` |
| Linux x64 / WebUI amd64 | `OPL_RELEASE_LINUX_X64_RUNNER_LABELS`（默认 `ubuntu-latest`） |
| WebUI arm64 | `OPL_RELEASE_LINUX_ARM64_RUNNER_LABELS`（默认 `ubuntu-24.04-arm`） |
| Windows x64 | `OPL_RELEASE_WINDOWS_X64_RUNNER_LABELS`（默认 `windows-latest`） |

**失败恢复原则**：哪个阶段失败，直接传已公开或预期的 `version` 重跑 `release-stable.yml` 对应的单个 `targets`（例如 `targets=full`、`targets=windows`、`targets=linux`、`targets=homebrew` 或 `targets=webui`），无需重新构建或重发已经公开的平台产物。
