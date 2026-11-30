# GUI Shell Candidates

Owner: `one-person-lab-app`
Purpose: `gui_shell_candidate_map`
State: `active`
Machine boundary: Human-readable map for active and candidate GUI shells.
Machine truth lives in consolidated `contracts/app-shell-adapter.json`,
package scripts, validation output, and candidate package artifacts.

## 正式 App 与本地开发

`opl-studio` 是基于 DSH/Cordis 的 One Person Lab App 实现。默认启动命令与显式指定
`--shell opl-studio` 都打开已安装的 `One Person Lab.app`。从源码启动时使用开发模式。

```bash
npm run gui
npm run gui -- --mode dev
```

### 本地候选验证

开发者通过 `--candidate` 启动 Studio 构建目录中的候选包。启动器注入本机 Codex 和
Framework executable、工作目录与候选动作权限，默认使用 dry-run。使用
`--allow-actions` 可显式测试真实动作。切换权限前先退出已运行的候选进程，再重新启动。

```bash
npm run gui -- --candidate --plan
npm run gui -- --candidate --rebuild
npm run gui -- --candidate --workspace /path/to/project
```

候选包的独立 Bundle ID 用于本地隔离，`--candidate` 只针对本次启动。
既有独立 Preview 安装的迁移见 [分发与安装说明](../../delivery/distribution-and-install-ssot.md)。
App 的实现和验收分别见 [Studio 产品边界](opl-studio-plan.md) 与
[Shell conformance](shell-conformance-matrix.md)。

### Validation and packaging

Validate the default active GUI:

```bash
npm run validate:active-shell -- --quick
```

Validate the fixed role registry, then select candidate detail explicitly
without changing the active GUI:

```bash
npm run validate:shell-candidates
npm run validate:candidate:studio
```

Build the local test candidate through the App wrapper. Full Studio evidence is
owned by the OPL Studio candidate path. The wrapper injects the current App
checkout as an absolute `OPL_APP_REPO_ROOT`; Studio then requires committed,
tracked-clean source and produces the Electron, standalone WebUI, Docker smoke,
and exact-commit carrier manifest required by the App contract:

```bash
npm run package:candidate:studio
```

If the candidate checkout is a sibling repo instead of `shells/<candidate>`,
set `OPL_APP_SHELL_ROOT` for that command:

```bash
OPL_APP_SHELL_ROOT=../opl-studio npm run package:candidate:studio
```

The generated carrier manifest is ignored candidate evidence. It does not
change `app-shell-adapter.json`, wire any distribution/update channel, or prove
signing, notarization, public publication, release admission, or adoption.

## 验收边界

候选证据绑定 App 合同与 Studio 源码版本。正式发布的构建、签名和验收沿用
[App 发布流程](../../delivery/release/README.md)。
