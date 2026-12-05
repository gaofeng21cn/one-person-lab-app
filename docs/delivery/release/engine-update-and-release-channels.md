# OPL 引擎式更新与 GitHub 发版通道演进规范（SSOT）

Owner: `one-person-lab-app`
Purpose: `engine_update_and_release_channels_ssot`
State: `active`
Effective Date: `2026-12-05`
Machine boundary: 本文定义 One Person Lab App 在“四通道正交在线更新 + 香港边缘缓存节点（`opl-dl-cache`）+ 双后端引擎（Codex CLI / AGY CLI）”架构下的 Git Tag 发版体系、`Canary` / `Stable` 通道清单晋升协议、多版本引擎槽位结构及 `Standard` / `Full` 双安装器同构演进规范。机器可校验字段以 `contracts/app-release-channel.json`、`.opl-release.json` 及 `one-person-lab` Framework 运行时实现为准。

## 1. 设计目标与核心不变量

在 OPL App 已完成四正交通道解耦（领域能力包、DSH 插件、OPL Base、Desktop 载体壳）并落地香港边缘缓存加速节点的基础上，发版与更新体系全面向 **“桌面载体壳 + 可插拔引擎槽 + 热更新能力包”** 的引擎式模型演进（对标 LM Studio Runtime Extension Packs，并吸收社区冷启动断层与热更断连教训）。

本规范确立四条不可动摇的产品与工程不变量：

1. **公开发布安装器唯一保留两款：`Standard` 与 `Full`**：
   - `Standard`（轻量在线安装版）：面向常规网络用户，体积最小，首次启动经边缘镜像节点按需流式拉取双引擎与默认能力包。
   - `Full`（单文件离线完整版）：面向受限网络、政企内网与科研离线交付场景，单文件内嵌 `codex` + `agy` 双离线种子及默认能力包种子，冷启动零外网请求即可完成安装并投入工作。
2. **首装分流、装后 100% 同构（Convergent Runtime Layout）**：
   - `Full` 安装包在首次启动时将双引擎离线种子解压激活至与 `Standard` **完全一致的用户态受管槽位**，而不是将运行时锁死在只读 App Bundle 中。
   - 激活完成后，`Full` 用户在有网环境下与 `Standard` 用户共享同一套增量热更与引擎升级通道，**终身无需为升级引擎、前端或智能体而重复下载 GB 级 `Full` 大包**；纯离线内网用户则通过 `.oplpack` 单引擎离线包按需升级。
3. **退役“安装包级 Nightly”，升级为“App 内置双通道清单流（`Stable` / `Canary`）”**：
   - 对外只分发经过完整签名与 Apple 公证的唯一桌面壳；尝鲜与灰度验证通过切换客户端订阅的通道清单指针（`Canary` vs `Stable`）实现秒级热更，而非维护未公证的独立 `Nightly` 安装包。
4. **保下限、无感切流与零断连（Fail-Open & Zero-Disruption）**：
   - 引擎升级采用多版本不可变目录槽位与会话租约（Lease）保护，绝不在活跃对话轮次中强杀或覆盖正在运行的二进制；极端网络故障或新引擎暂未落盘时，Gemini 侧由内置 `L2 EmbeddedGeminiHarness` 无缝托底，Codex 侧保留上一可用代际。

## 2. 三速解耦模型与 Git Tag 发版体系

90% 以上的日常迭代（工作台 UI、双后端路由、OPL Gateway 逻辑、Codex/AGY CLI 升级、智能体与软件中心程序更新）不再触发耗时 1～2 小时的桌面壳全量签名公证与 DMG 构建。各分发平面按变更频率分为 **低频基线层、中频引擎层、高频能力层**，各自持有清晰的版本标识与 Tag 规则：

| 速率层级 | 分发平面 | 权威仓库 / 载体 | Tag / 版本命名规范 | 发版触发条件 | 客户端生效方式 |
| --- | --- | --- | --- | --- | --- |
| **低频基线层** | **桌面载体壳与首装基线**（`Standard` + `Full`） | `one-person-lab-app`（GitHub Release） | `vYY.M.D`（同日修订 `vYY.M.D-rN`）；机器版本号 `YY.M.<D*100+offset+rev>` | 仅当 Electron 版本、原生主进程桥接、签名配置变更（`oplShellFingerprint` 变化），或按月刷新 `Full` 离线基线快照时触发 | 壳指纹变化时走 `.blockmap` 差分更新；仅刷新首装基线且壳指纹不变时，存量用户 `0 B` 跳过 |
| **低频基线层** | **Docker WebUI 载体** | `one-person-lab-app` → GHCR `one-person-lab-webui` | 跟随 `vYY.M.D` 不可变镜像标签 + `:stable` / `:latest` 指针 | 与桌面基线同步或独立 `release-webui.yml` 触发 | 容器拉取或云端按不可变 Digest 滚动 |
| **高频能力层** | **DSH Host / Client 插件**（含工作台前端与双后端插件） | `opl-studio`（`plugins/core/*`） | 插件独立 SemVer（`package.json`），发布锚点 `dsh-plugins-vYY.M.D-N` 与 `dsh-plugins-latest` | 界面交互、路由插件、设置页等任意合并 `main` 且触发版本递增时 | 增量拉取 KB～MB 级包至 `~/.dsh/profiles/opl-studio/`；纯前端改动直接 `renderer_reload` 热刷，宿主插件在下次重启或空闲期生效 |
| **高频能力层** | **OPL Base 框架底座**（`opld` 守护进程） | `one-person-lab` | Framework SemVer（如 `v0.3.x` / `base-v0.3.x`） | 网关配钥、状态机、载体同步、Runway 调度逻辑更新时 | 后台暂存新代际，守护进程在空闲期平滑重启切换 |
| **中频引擎层** | **双 CLI 执行引擎**（`codex`、`agy` 及未来扩展引擎） | `opl-dl-cache` `/runtime-deps/*`（香港边缘缓存 + 上游官方源） | **不触发主仓 Git Tag**；沿用上游原生 SemVer（如 `codex 0.140.0`、`agy 1.5.24`）+ SHA-256 锁定 | 上游新版本发布并通过自动烟测（`--version` + 最小协议握手）后写入通道清单 | 后台静默下载至多版本引擎槽位，空闲轮次原子切换 `current` 软链 |
| **高频能力层** | **智能体与软件中心程序**（MAS/MAG/RCA/OMA/OBF/OfficeCLI 等） | 各领域仓 + `opl-catalog` 账本 | 各包独立 `opl.package.v2` SemVer + GHCR OCI / Git 不可变提交 | 单个智能体、Skill 或伴生工具升级时独立发版 | 软件中心按需/后台增量更新，与 App 主版本完全零耦合 |

### 2.1 主仓 `one-person-lab-app` Tag 约束细则

1. **保留现有日历展示版 + 单调递增机器版双轨制**：继续由 `scripts/release-version.ts` 生成 `vYY.M.D[-rN]` 展示标签与严格递增的 `updater_version`，保证现有 Electron `autoUpdater` 升级链零破坏。
2. **禁止为非壳层改动强行打主仓 Tag**：若本次迭代仅涉及 DSH 插件、OPL Base、引擎版本或智能体能力包，严禁为了“让用户拿到更新”而在 `one-person-lab-app` 打新 `vYY.M.D` Tag，应直接发布对应模块并更新通道清单指针。
3. **`Standard` 与 `Full` 资产挂载规则**：
   - 同一个 `vYY.M.D` GitHub Release 下，始终只呈现 `Standard`（macOS arm64 DMG/ZIP、Windows x64 NSIS EXE、Linux x64 DEB、统一安装脚本 `opl-install.sh`）与 `Full`（macOS arm64 Full DMG 与 `opl-release-manifest.json`）两套安装产品。
   - 若某次壳层小修补未改变离线大包基线，允许先发 `Standard` 并沿用 `targets=full` 按双周/按月节奏刷新 `Full` 离线种子快照；一旦触发 `Full` 构建，必须在 `full-package-manifest.json` 中同时锁定最新已验证的 `codex_offline_seed` 与 `agy_offline_seed`。

## 3. `Canary` / `Stable` 通道清单晋升协议（替代安装包级 Nightly）

### 3.1 退役重型安装包级 Nightly 的边界

- **退役对象**：每日定时构建的未公证 macOS Nightly DMG、独立 `One Person Lab Nightly` 产物命名与 Homebrew `one-person-lab-nightly` Cask。
- **保留的按需预发布能力**：仅当 Electron 主版本升级或 `desktop/` 原生壳层发生破坏性重构需要跨机实测时，由维护者手动触发一次性 `prerelease` 构建（`vYY.M.D-preview.rN`），不再每日定时空跑。
- **用户侧统一入口**：所有用户统一安装经过签名与公证的正式版 OPL App，在“设置 - 应用与更新”中通过单选开关选择更新通道：
  - **`稳定版（Stable，默认）`**：仅订阅通过完整验证并正式晋升的通道清单。
  - **`先行版（Canary）`**：订阅每日最新通过自动化烟测的插件、Base、引擎与目录快照；切回 `Stable` 时，系统自动对齐至最近一次稳定的受管槽位。

### 3.2 统一通道清单 Schema（`opl_channel_manifest.v1`）

由 `opl-release` 控制面生成，经香港边缘节点 `opl-dl-cache` 缓存分发（`Canary` TTL `120s`，`Stable` TTL `300s`，支持 `ETag` / `If-None-Match` 304 零流量轮询与 `STALE` 断网兜底）：

- 稳定通道路由：`/channels/stable/manifest.json`
- 先行通道路由：`/channels/canary/manifest.json`
- 历史不可变快照路由：`/channels/snapshots/<snapshot_id>.json`

标准结构示例：

```json
{
  "schema": "opl_channel_manifest.v1",
  "channel": "stable",
  "snapshot_id": "2026-12-05T06-00-00Z-a1b2c3d4",
  "published_at": "2026-12-05T06:00:00Z",
  "promoted_from": "2026-12-05T02-00-00Z-canary",
  "min_shell_abi": 2,
  "desktop_carrier": {
    "display_version": "26.12.5",
    "updater_version": "26.12.590",
    "shell_fingerprint": "sha256:...",
    "standard_release_tag": "v26.12.5",
    "full_baseline_tag": "v26.12.5",
    "mirror_base_path": "/releases/one-person-lab-app/v26.12.5"
  },
  "opl_base": {
    "version": "0.3.37",
    "commit": "17d63e8b1...",
    "archive_path": "/base/opl-framework-0.3.37.tar.zst",
    "sha256": "...",
    "min_shell_abi": 2
  },
  "dsh_plugins": {
    "composition_id": "dsh-26.12.5-3",
    "manifest_path": "/dsh-plugins/dsh-26.12.5-3/index.json",
    "sha256": "...",
    "reload_mode": "renderer_reload"
  },
  "runtime_engines": {
    "codex_cli": {
      "version": "0.140.0",
      "min_base_version": "0.3.35",
      "platforms": {
        "darwin-arm64": {
          "path": "/runtime-deps/codex/codex-0.140.0-darwin-arm64.tgz",
          "sha256": "...",
          "integrity": "sha512-..."
        }
      }
    },
    "agy_cli": {
      "version": "1.5.24",
      "min_base_version": "0.3.36",
      "fallback_harness": "embedded_gemini_l2",
      "platforms": {
        "darwin-arm64": {
          "path": "/runtime-deps/agy/darwin-arm64/<sha256>/agy-darwin-arm64.tar.gz",
          "sha256": "..."
        }
      }
    }
  },
  "catalog_snapshot": {
    "commit": "...",
    "index_path": "/catalog/official-software-catalog.json",
    "sha256": "..."
  }
}
```

### 3.3 零重编晋升（Promote）与秒级回滚（Rollback）协议

1. **Canary 准入（自动）**：任一子模块（DSH 插件、OPL Base、Codex/AGY 引擎或目录索引）通过自身单元与烟测门禁后，`opl-release` 生成新的不可变快照文件 `<snapshot_id>.json`，先更新 `/channels/canary/manifest.json` 指针并校验 `min_shell_abi` 兼容约束。
2. **Stable 晋升（原子指针切换，无需重新构建）**：当某个 `Canary` 快照经过内部实机或 Tart Clean-VM 回归验证无异常，维护者执行单一晋升动作，将 `/channels/stable/manifest.json` 原子指向同一份已校验的 `<snapshot_id>.json`（记录 `promoted_from` 与审批回执），存量 `Stable` 客户端在下次心跳即开始按需增量更新。
3. **秒级回滚（Rollback）**：若上线后发现某子模块回归，只需将 `/channels/stable/manifest.json` 中对应模块的条目回指上一个不可变版本或整体回指前一个 `<snapshot_id>.json`，客户端即可在本地槽位中秒级回切 `previous` 指针，无需重新发版或重签安装包。
4. **壳层 ABI 兼容防线**：当某次新插件或新 Base 依赖更新的桌面原生桥接能力时，必须在清单中提升 `min_shell_abi`。旧壳客户端读取清单后若发现 `local_shell_abi < target.min_shell_abi`，自动暂缓拉取不兼容的热模块，先提示或静默完成低频桌面壳升级，再自动接续热模块更新，杜绝“半更新白屏”。

## 4. 多版本引擎槽位结构与无感热切协议

借鉴 LM Studio 的 `runtime` 独立包目录模型，Framework（`one-person-lab` `runway`）对所有受管外部引擎（`codex`、`agy`，以及未来纳入的轻量工具引擎）实行统一的多版本不可变槽位管理。

### 4.1 标准化目录布局（`Standard` 与 `Full` 激活后完全一致）

```text
<OPL_RUNTIME_ROOT>/                      # macOS: ~/Library/Application Support/OPL/runtime
├── engines/
│   ├── codex/
│   │   ├── versions/
│   │   │   ├── 0.139.0/                 # 不可变版本目录（只读校验通过后才改名入槽）
│   │   │   │   ├── bin/codex
│   │   │   │   └── engine-receipt.json  # version, sha256, source, installed_at, verified_at
│   │   │   └── 0.140.0/
│   │   │       ├── bin/codex
│   │   │       └── engine-receipt.json
│   │   ├── current -> versions/0.140.0  # 原子切换的当前生效软链
│   │   └── previous -> versions/0.139.0 # 一键回滚软链
│   └── agy/
│       ├── versions/
│       │   ├── 1.5.17/
│       │   └── 1.5.24/
│       │       ├── bin/agy
│       │       └── engine-receipt.json
│       ├── current -> versions/1.5.24
│       └── previous -> versions/1.5.17
├── current/bin/                         # 兼容既有稳定入口薄垫片（转发至 engines/<id>/current/bin/<id>）
│   ├── codex -> ../../engines/codex/current/bin/codex
│   └── agy   -> ../../engines/agy/current/bin/agy
├── staging/                             # 下载与解压临时区（按 PID + 随机后缀隔离，失败自动清理）
└── active-leases/                       # 活跃进程租约文件（<engine>-<version>-<pid>.lease）
```

### 4.2 四级来源解析与校验流

引擎安装与升级统一经过 `ensureEngineRuntime(engineId, targetSpec)` 状态机，按以下严格顺序解析（全程强制 SHA-256 校验，拒绝未登记摘要）：

1. **L0 离线种子直装（仅首装 / `Full` 包）**：检测 `OPL_FULL_RUNTIME_HOME` 下是否存在匹配的 `codex_offline_seed` / `agy_offline_seed`，零外网请求校验并原子解包入槽。
2. **L1 香港边缘加速镜像（默认在线通道）**：请求边缘镜像 `/runtime-deps/*`（支持 HTTP `Range` 断点续传与 3 秒快速失败探测），流式校验摘要后落盘 `staging/`。
3. **L2 上游官方源回退**：当边缘镜像不可达或用户显式禁用镜像（`OPL_DL_MIRROR_DISABLED=1`）时，自动回退上游官方注册表/发布源并校验同等摘要。
4. **L3 本地 `.oplpack` 离线导入与内置回退核**：无外网环境支持用户通过设置页或 CLI 导入预校验的 `.oplpack` 单引擎包；在 `agy` 二进制暂未就绪期间，`opl-agy-native` 自动启用零外部二进制依赖的 `L2 EmbeddedGeminiHarness` 保障 Gemini 对话立即可用。

### 4.3 空闲期无感热切与租约保护（杜绝活跃任务断连）

1. **后台静默预热（Stage & Verify）**：新版本引擎在后台下载至 `staging/`，解压后执行冷启动烟测（`--version` 返回预期 SemVer，且禁止触发自更新联网：`AGY_CLI_DISABLE_AUTO_UPDATE=true`、`NO_UPDATE_NOTIFIER=1`），校验通过后原子 `rename` 移入 `engines/<id>/versions/<new_ver>/`。
2. **租约检查与原子切流（Lease-Safe Switch）**：
   - 每次 `codex app-server` 或 `agy` 轮次进程启动时，在 `active-leases/` 写入带自身 PID 的租约文件；结束时删除（孤儿 PID 通过 `kill(pid, 0)` 自动清理）。
   - 指针切换将 `previous` 指向旧 `current`，再通过临时软链 + `rename` 原子覆盖 `current` 指向 `<new_ver>`。
   - **已启动的活跃会话继续在旧不可变目录中平稳跑完当前轮次**，绝不强杀子进程；下一个新轮次或新会话自然从 `current` 指针拉起新引擎，实现真正无感热切。
3. **自动健康退避与 GC 清理**：
   - 若新引擎入槽后的首次真实会话握手在 10 秒内连续异常退出 2 次，`opld` 自动将 `current` 原子回退至 `previous` 并标记该 `<new_ver>` 为 `quarantined`（避免反复重下损坏版本）。
   - GC 策略固定保留 `current`、`previous` 以及任意仍持有存活 `active-leases` 的版本目录，自动清理其余更早版本以控制磁盘占用。

## 5. 分阶段演进路线图与验收门禁

为确保存量用户零中断平滑过渡，建议按四个独立阶段推进落地：

| 阶段 | 核心改造内容 | 涉及仓库 | 关键验收门禁 |
| --- | --- | --- | --- |
| **Phase 1：通道清单与边缘路由** | 在 `opl-dl-cache` 新增 `/channels/{stable,canary}/manifest.json` 与 `/channels/snapshots/*` 路由；在 `opl-release` 增加 `promote-channel` 原子晋升动作 | `opl-instance-gaofeng`、`opl-release` | 单元测试覆盖 304 ETag、STALE 兜底、`min_shell_abi` 校验及零重编 Promote / Rollback 回执 |
| **Phase 2：多版本引擎槽位与租约切流** | 升级 `one-person-lab` `runway` 为 `engines/<id>/versions/<ver>/` 槽位布局，接入 `active-leases/` 租约、自动健康回退与两代 GC | `one-person-lab` | 模拟活跃会话并发升级：旧轮次零中断完成、新轮次命中新版本、注入故障二进制 2 次失败自动回滚 `previous` |
| **Phase 3：工作台通道开关与引擎视图** | 在 `opl-studio` 设置页增加 `Stable / Canary` 更新通道切换器、双引擎槽位版本展示与一键导入 `.oplpack` 入口 | `opl-studio` | `build:plugins` + 前端单测验证通道切换即时重载清单、ABI 不兼容时自动优先引导更新壳层 |
| **Phase 4：退役每日重型 Nightly 构建** | 关闭 `release-nightly.yml` 每日 cron 重型 DMG 构建与 `one-person-lab-nightly` Cask，仅保留按需 `workflow_dispatch` 壳层预发布能力；同步更新 `release-paths.md` 与 `stable-release-sop.md` | `one-person-lab-app` | `npm run test:source`、`npm run validate:workflows` 与 `release-stable.yml` `Standard` / `Full` 双资产交付校验全绿 |
