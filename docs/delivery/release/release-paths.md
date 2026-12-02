# Studio 发布路径与矩阵

本页是发布入口索引，不保存某次发布的状态账本。平台与身份由
[`app-release-channel.json`](../../../contracts/app-release-channel.json)、
[`app-shell-adapter.json`](../../../contracts/app-shell-adapter.json) 和真实 workflow 决定；
操作顺序与恢复规则见 [SOP](stable-release-sop.md)，公开仓库云端编译与自有节点混跑标化实践见 [公开仓混合 Runner 标准方案](public-repo-hybrid-runner-standard.md)。合同中的 `implemented` 表示入口已实现，
当前版本是否完成必须读取对应 Release、GHCR、Homebrew 或验收回执。

## 产品与平台

正式产品是 One Person Lab App，Studio 是全部当前 Desktop/WebUI 载体的实现。
Stable 与 Preview 表示质量，Nightly 是自动触发的 Preview；Latest 是分发指针。
Standard 和 Full 表示安装包内容密度。旧 Aion Shell 已归档，只用于历史迁移与固定测试夹具。

| 发布成员 | 平台 | 公开位置与更新方式 | 与主发布的关系 |
| --- | --- | --- | --- |
| Desktop Standard Stable | macOS arm64，macOS 13+ | App Stable Release；DMG、ZIP、blockmap、两个 macOS feed；保留 `cn.onepersonlab.opl` | 签名、公证、准确包首装通过后公开，再激活 GitHub Latest |
| Desktop Full Stable | macOS arm64，macOS 13+ | 同一 Stable tag 的 Full DMG 与 `opl-release-manifest.json`；安装后走 Standard 更新器 | 独立首次安装包，Standard 公开后追加；自身构建及首装合格，不重建已合格字节 |
| Desktop Linux | Linux x64 | 同一 Stable tag 的 DEB、`latest-linux.yml` 与平台 manifest | 默认附加成员；不阻塞 macOS 首次公开，不另建 Release |
| Desktop Windows | Windows x64 | 同一 Stable tag 的 NSIS EXE、blockmap、`latest.yml` 与签名状态回执；复用 WSL runtime | 默认附加成员；未签名状态必须明确，真实旧版升级认证不能由打包通过代替 |
| Docker WebUI Stable | Linux amd64、arm64 | `ghcr.io/gaofeng21cn/one-person-lab-webui:<version>`、`:stable`、`:latest` | 自动附加发布；不阻塞 macOS 首次公开，完整 Stable 交付须完成它的双架构发布与指针回读 |
| Homebrew Standard / Full | macOS arm64 | `one-person-lab` / `one-person-lab-full` Cask | 各自消费准确公开资产，独立跟随与恢复；OPL Base Formula 由 Framework 发布 |
| Desktop Nightly | macOS arm64 | App Nightly prerelease 与隔离的 updater；`one-person-lab-nightly` Cask | 不默认构建 Full、其他桌面平台或 Docker，不自动移动 Stable Latest |
| Desktop Manual Preview | macOS arm64、Linux x64 | App Preview 版本；质量与未执行的门禁显式披露 | 仅明确需要开发版时使用；Latest override 是单独的保护操作 |
| Docker WebUI Preview | Linux amd64、arm64 | 独立不可变 Preview 版本；显式 promotion 可移动 `:latest`，保留 `:stable` | 不等同于 Desktop Nightly 或历史 Studio Preview |

macOS x64/universal、Linux arm64、Windows arm64 目前只属于 `manual_all` 开发验证矩阵，
不因能构建就成为正式发布平台。Docker arm64 不表示 Linux Desktop arm64 已发布。
Docker 没有自动 Nightly 发布入口；保留标签或清理策略不能当作可执行发布路径。

查看实际生成的构建矩阵：

```bash
node --experimental-strip-types scripts/resolve-release-platform-matrix.ts --policy stable_required
node --experimental-strip-types scripts/resolve-release-platform-matrix.ts --policy stable_desktop_additional
node --experimental-strip-types scripts/resolve-release-platform-matrix.ts --policy nightly_standard
node --experimental-strip-types scripts/resolve-release-platform-matrix.ts --policy preview_standard
node --experimental-strip-types scripts/resolve-release-platform-matrix.ts --policy manual_all --platform all
```

## 正式入口和附加发布

以下为入口定位，参数从当前 CLI help 或 workflow inputs 获取，不复制旧 run 的 SHA、版本或回执。

| 需求 | 入口 | 后续执行 |
| --- | --- | --- |
| 新 Stable | `npm run release:stable-dispatch -- new-product-release` | `release-stable.yml` → `_release-bundle.yml`；同一冻结候选，Standard 公开前验收 |
| 恢复 Standard 公开 | controller 的 `publish-qualified-standard` | 消费既有准确检查点；不重新分配版本或重建 |
| 追加或恢复 Full | controller 的 `append-full`；自动 follower 的 `reconcile_full_addon` | `_release-full-addon.yml`；随后 `_release-homebrew-full-publish.yml` |
| Linux / Windows 附加发布 | `release-stable-post-success-followups.yml` | 每个平台独立执行 `_release-desktop-platform-addon.yml` → `build-manual.yml`，然后同 tag 追加 |
| 单个平台恢复 | 同一 follow-up workflow，`operation=reconcile_desktop_platform` | `source_run_id` 加准确 `desktop_platform`；已存在的不同字节必须走替换，不能当作追加覆盖 |
| 已公开的 Linux 包补安装验收 | `release-post-publication-certification.yml`，`verify_existing_desktop` | 使用原 Standard 发布 run、Linux 恢复 run 和当前主线提交验收同一 DEB [恢复与回执](stable-release-sop.md#5-修复首个断点并最小恢复) |
| Standard / Full Homebrew 恢复 | 同一 follow-up workflow，`reconcile_homebrew_standard` / `reconcile_homebrew_full` | 读取真实公开 manifest；Standard 支持同 tag 的机器版本修复；Full 保持自己的合格来源 |
| Docker 自动附加 | Stable workflow 的 WebUI source/carrier/promotion jobs | 双架构原生资格、不可变 OCI 版本、durable publication record、版本与移动标签回读 |
| Docker 单独验收、发布或修复 | `release-webui-development.yml`，`qualify` / `publish` / `promote` | 可用 `qualified_artifact_run_id` 复用合格镜像；Stable `publish` 已接续 promotion，成功后不重复 promote |
| 定时 Nightly | `release-nightly.yml` 的 schedule | 读取当前 Studio adapter，冻结源码，轻量资格后公开 prerelease；重构建分配新的 Nightly revision |
| 集中调度 Nightly | `opl-release` 日程通过 GitHub App 派发 `release-nightly.yml`，传入 `opl_release_control_run_id` | App 校验派发方和源日程，回执绑定控制 run ID，沿用定时 Nightly 的资格和发布路径。App 自有日程默认执行，切换时将 App 仓库变量 `OPL_RELEASE_CENTRAL_DAILY` 设为 `true`，由 `opl-release` 接管每日派发 |
| 手动 Nightly | 同一 workflow，准确 `publish_nonlatest_nightly` 确认 | 与 schedule 共用实现，保持非 Latest |
| Nightly 附加恢复 | `release-nightly-followups.yml` | `reconcile_homebrew` 或 `run_sampled_vm`；消费准确成功的 Nightly publication handoff |
| Manual Standard Preview / Latest 选择 | `release-manual-preview.yml` | `preview` / `resume_preview` / `move_latest_pointer`；需要明确的 Preview 或指针操作范围 |

Nightly 复用仅允许 `main` 的 `release-stable` 环境中的 App 发布凭据 `OPL_GITHUB_RELEASE_ADMIN_TOKEN`。
构建前只检查凭据是否存在。最终 GitHub 发布步骤用该凭据为冻结的 App 提交创建 tag、上传资产并发布非 Latest 的 prerelease。
常规 GitHub 查询使用只读的 `github.token`。Homebrew 附加作业使用 `release-nightly` 环境内的 Tap 部署密钥。

附加发布失败只恢复自身。已公开 Standard 不应被 Full、Docker、Windows 或 Homebrew 的失败
回写成”从未发布”；要求完整矩阵的任务也不能因为 Standard 成功就结束。

## DSH Host/Client 插件发布入口

DSH Host/Client 插件（`opl-studio/plugins/<plugin-id>/`）通过独立 CI 发布到 GitHub Packages，
与完整 App 构建解耦。设计模型见 [`docs/delivery/dsh-plugin-publication.md`](../dsh-plugin-publication.md)。

| 需求 | 入口（opl-studio CI） | 说明 |
| --- | --- | --- |
| 单个或批量插件发布 | `release-dsh-plugins.yml`，自动检测改动或传 `packages` | 构建、测试和发布到 `@gaofeng21cn` GitHub Packages |
| 插件组合兼容性测试 | `release-plugin-composition-test.yml` | 解析最新兼容版本、安装干净 DSH profile、验证 Cordis 服务和 Framework bridge；产出 composition receipt |
| 复用插件组合的 Stable | App controller 的 `new-product-release --composition-run-id <run>` | 从 Studio 的成功组合 run 获取验证过的 tarballs 和 lockfile，进入正式打包、签名、公证、首装验收和公开流程 |

插件版本和 App 版本相互独立。`opl-studio-client` 是 DSH Client Plugin，随其它
Host/Client 插件走此通道；`opl-studio` 的 PR 检查（`check:dsh-plugin-bumps`）会在插件源码、
`engines.dsh` 或传递共享包（`packages/*`）改动时要求运行 `npm run dsh:plugins:bump`
递增版本，合入 `main` 后 3～5 分钟自动完成 Track 1 发布与 Track 2 组合测试。日常仅涉及插件层
的修复通过插件快更通道交付给已安装桌面（纯前端插件 `@gaofeng21cn/opl-studio-client`、
`@gaofeng21cn/opl-runtime-status`、`@gaofeng21cn/opl-flow-workbench` 在切入 profile 覆写后
可走轻量 `renderer_reload` 免重启刷新；本机开发迭代亦可使用 `npm run manual:plugins:apply` /
`manual:plugins:link` / `manual:plugins:reset` 在 10 秒内直接应用并重启）；只有 Electron、
`desktop/`、`src/host/`、`AppWebEntry` boot shell 或上游 DSH cohort 变化（以及周期性刷新
新用户首装基线）才需要触发完整 Stable DMG/Full/Docker 发版。

### Shell-unchanged 发布入口（插件层变化，Electron/renderer/cohort 不变）

Studio 组合测试成功后，把与冻结 App、Studio 提交匹配的 run ID 交给 App controller。
App 校验组合归档的摘要和来源，并使用测试时的插件字节。参数和验收顺序见
[Stable SOP](stable-release-sop.md#3-使用所选渠道的正式入口派发)。
Studio 的 `release-dsh-plugins-stable.yml` 提供独立的 Preview 候选打包验证。

Windows 源码修复可在单平台恢复入口指定 `desktop_shell_ref`，绑定准确的 Studio canonical
main SHA；平台包记录自己的构建来源，重新执行源码质量检查，Standard 字节与来源保持独立。
已合格平台构建的追加失败可指定 `desktop_artifact_run_id`：先核对原 producer、准确 Standard
绑定、构建成功与实际 Shell/Framework 身份，再复用产物追加；聚合清单保留 Standard 身份，
独立源码记录于现有 `platform_build_provenance`。
Windows guest 的 Node/Codex 由冻结 Framework 在 Linux x64 解析一次，打包器消费该结果并校验
SHA-256、npm integrity 与实际二进制版本。Full 自动 follower 不继承 Standard 的恢复 harness；
首次 Full 使用其自身构建来源，已有 Full 恢复由 controller 读取其检查点。
Full Python 直接消费 Framework 已解析且校验过的官方 standalone 归档，并回读解释器版本；
uv 用于建立环境和安装依赖，不再用其另一个下载目录重新选择 Python。

## 修复、验证和历史入口

| 需求 | 入口与边界 |
| --- | --- |
| 同标签 macOS 产品修复 | `build-manual.yml` 的 `replacement_tag` 生成签名候选并递增机器版本；首装通过后用 `replace-same-tag-release-assets.ts` 的 `--stage` / `--promote` 按资产身份替换 |
| 复用签名修复候选 | 同一入口传 `replacement_candidate_run_id`、原 `app_ref`、原 `shell_ref`、原 `framework_ref`；无脚本修复时 `verification_app_ref` 也用原 App SHA |
| 仅改验收脚本 | 保留产物源 SHA；仅通过受限的 `verification_app_ref` / `smoke_harness_ref` 指定准确验证提交，须通过现有作用域检查，不能直接用已包含其他改动的最新 main |
| 仅修复公开安装器 | follow-up 的 `repair_additive`；只适用于合同允许的 `opl-install.sh` CAS，不替代应用或平台包替换 |
| 首装、诊断及补充认证 | `opl-first-run-vm.yml`、`release-diagnostics.yml`、`release-post-publication-certification.yml`；分别按准确候选和 profile 执行；可选公开后认证不取代 Stable 必需的公开前首装 |
| 单独复验 Full DMG | 从 App `main` 手动运行 `release-full-vm-diagnostics.yml`，传入候选标签、原构建 run、该构建 cohort 的 Bundle 摘要与精确源码，以及 App 验证器、Studio smoke harness、Framework executor 的精确 SHA。使用已有 DMG 执行 Full clean VM 验收，产出本次验收回执 |
| Windows 升级资格 | `windows-updater-upgrade-vm-preflight.yml`；隔离环境、身份、签名状态及兼容性条件按 Windows 合同读取，未验收要明确保留缺口 |
| 本地 Full App / DMG | `npm run manual:local-app` / `npm run manual:full-dmg`；Studio native Codex 与正式 Full builder 共用；前者实际替换本机 App，仅在要求本机安装时执行 |
| 本地 Full 临时公开预览 | `release-manual-full-preview.yml` 的受保护 handoff；详见 [独立手册](manual-full-preview-handoff.md)，不自动升级为 Stable 或 Full 追加 |
| 历史 Studio Preview 迁移桥 | `opl-studio` 的最终 `v0.1.19` feed；只供既有 Preview 用户迁移到正式 App，不创建新的独立桌面版本 |
| 非发布验证 | `release-source-qualification.yml`、`release-qualification.yml`、`release-bundle-canary.yml`、`build-manual.yml` 普通模式、`docker-webui-clean-vm.yml`；产物或通过结果不授予公开资格 |

## 同标签修复后的跟随关系

显示 tag 保留，机器 updater 版本递增，版本与 digest 以新公开 manifest 为准。Standard
Homebrew follower 使用最初成功 run 定位 Release，再绑定该 Release 的当前合格 manifest，
不拿最初的 DMG 摘要覆盖新包。保留仍被 Full 引用的历史 Standard attestation；保留 Preview
桥内固定 URL 和 SHA-256 的交接资产。Full、其他平台包与 Docker 各自记录真实来源，不能把
新 macOS 源 SHA 填成它们的构建来源。

## 验收与收尾

同机 Tart 同时运行数量受 macOS 限制。派发前检查现有 VM owner；只停止本任务已不需要
并已保存状态的 VM，不停止其他任务。Tart 启动错误应直接报告进程失败原因，不能靠加大
IP 等待时间掩盖。正常首装、迁移、Docker 持久化和 Homebrew 安装使用各自最窄验证。

新包首装要在公开前通过；升级修复用公开后的同一字节核对实际版本与数据延续。测试注入的
Codex 与生产由 Framework 选用的 Codex 是不同输入；涉及协议或迁移的修复应验证实际运行时，
不能只用旧测试版本证明兼容。普通后续发布无需重跑所有历史切换基线，仅覆盖本次变更影响的路径。

## 家族架构收敛路线与轻量单文件 Full DMG 目标（Wave 1 – Wave 3）

### 1. Homebrew Tap 边界对齐（Wave 1）

- `gaofeng21cn/homebrew-one-person-lab` 仅作为已发布产物的薄携带索引：保留 `Formula/opl.rb`（`opl_base`）与 `Casks/one-person-lab*.rb`（`opl_app`）。
- 全部 OPL Packages 生命周期统一归属 Framework `opl pack`；Cask 边界标记同步为 `# opl_packages_lifecycle_command: opl pack`。
- Nightly Cask 同步仅由 App `release-nightly-followups.yml` 单向推送，Tap 侧定时 `schedule` cron 已取消；`Formula/opl.rb` 移除已退役的 `temporal_dependency_scope` 注释元数据。

### 2. 轻量单文件 macOS Full DMG 目标架构（Wave 2A）

- **单文件体验不变**：对终端用户继续仅提供单一 `One-Person-Lab-Full-<version>-mac-arm64.dmg` 下载入口，严禁拆成「Standard App + 独立 Seed包」两个需用户分别下载和手动挂载的文件。
- **已落地形态（方案 A：单文件离线种子归档）**：彻底撤销二次 Electron/Studio 重编译兜底（`OPL_REQUIRE_FULL_RUNTIME`、`withShellFullRuntimeSigningExcluded`、`withShellMacosSigningFsPreload` 与 pre-build `syncRuntimePayloadToBuildRoots`），优先复用同一 cohort 已公证的 Standard `.app`（仅在独立开发构建、candidate_only 或 repair cohort 时编译纯 Standard 外壳），仅向 `.app` 内 `Contents/Resources/opl-studio-full-runtime/` 挂载 2 个文件（`opl-offline-seed.tar.zst` 与含 `offline_seed` 清单校验元数据的 `manifest/full-package-manifest.json`），消除包内散文件并由外层单次签名与公证覆盖。
- **冷启动零外部依赖解包与挂载验真**：`opl-studio` 首次启动直接以内置 `zlib.createZstdDecompress()` 管道流式解包 `opl-offline-seed.tar.zst` 至 `~/Library/Application Support/OPL/runtime/current` 并激活（无需 Clean macOS 预装 `zstd`）；工作流与 `finalize-full` 挂载验证统一通过 `scripts/materialize-mounted-full-runtime.ts` 验真后解包校验，离线包初始化与后续升级仍由 Framework `one-person-lab` 负责。

### 3. Wave 2A / Wave 2B / Wave 3 收敛边界与保留红线

- **Wave 2A（跨 `one-person-lab-app` / `opl-studio` / `one-person-lab` 联动）**：
  - 同步拆除三仓残留的 `temporal-cli`、`OPL_FAMILY_RUNTIME_PROVIDER=temporal`、`OPL_TEMPORAL_ADDRESS` 与 `@temporalio/*` 契约及 Full 打包接线，并在之后将 `temporal-cli` 从 Framework `dependency-release-sources.json` 移除。
  - 删除已退役的 Studio Preview 流水线（`_release-studio.yml`、`_release-studio-full.yml`、`opl-studio-preview-vm.yml`、`opl-studio-candidate-carriers.yml` 及 `release-stable.yml` 内 4 个 `studio-*` job，连带更新 `validate-release-boundary`）。
  - 保留 `opl-studio` 的 `studio-webui-preview.yml` 与 `studio-webui-latest.yml`（`contracts/opl-studio-cloud-workspace-image-handoff.schema.json` 强绑定 `ghcr.io/gaofeng21cn/opl-studio-webui`）。
- **Wave 2B（App / Studio / Catalog）**：
  - 在保持 `opl-studio` CI 固定 App cohort 查找与 `_build-reusable.yml` 可运行的前提下收口单壳候选脚手架（原 `contracts/app-shell-candidates.json` 与 `contracts/shell-adapters/opl-studio.json` 已合并进 `contracts/app-shell-adapter.json`，其余候选脚手架视后续收口推进）。
  - 消除 `app-product-profile.json` 等大块 JSON 互抄并精简重叠校验脚本；`opl-studio` 逐步移出 `vendor/dsh-remote/`、`vendor/dsh-superagent/` 与 DSH UI 补丁；`opl-catalog` 切换至纯净 `opl_software_catalog_index.v2`；Framework 剥离 `migrate-v1.ts` 出 `opld` 核心并退役 `opl_software_installation.v1`。
- **锁定保留或单独立项**：
  - `opl-flow`：由用户单开专题对话重理设计目标，保持能力不降级，不在本轮收口裁剪。
  - `one-person-lab-cloud`：沿既有控制面收敛重构主线独立推进（`2ba33bba`），本轮不越界改动。
  - 重型外围分支：`opl-codex-model-manager/windows`、`opl-netfleet/desktop`、`opl-link-android` 继续保留。
