# DSH Plugin Publication and Incremental Update Model

Owner: `one-person-lab-app`
Purpose: `incremental_dsh_plugin_publication_and_composition_model`
State: `active`

Defines the target and verified status for independently published DSH Host plugins,
native profile updates, and shell-unchanged Stable composition. A plugin is only
current after its published bytes pass composition testing and the installed profile
readback confirms activation.

Applies to **Layer 2** (DSH Host and Client plugins in `opl-studio/plugins/`).

- **Layer 1** (Electron + DSH cohort + the small `AppWebEntry` boot shell): Electron,
  the DSH cohort and the boot shell still require a carrier build. Product Client
  packages are loaded through DSH's official `dsh.client` graph in WebUI and the
  Electron file renderer; the desktop bridge transports only the Host-owned graph and
  bundle bytes.
- **Layer 3** (Framework capability packages): already uses independent per-owner GHCR
  publication; this model does not change that.

## Delivery Tracks

### Track 1 — Per-plugin publish

**Trigger**: a push to `opl-studio` main that adds a publishable package or changes
its version in `plugins/*/*/package.json` or `packages/*/package.json`. To prevent cohort
or source upgrades from silently skipping publication, `non-release-validation.yml` runs
`node scripts/check-plugin-version-bumps.mjs` on every PR: if a plugin's runtime source,
runtime manifest (`engines.dsh`, dependencies, exports), or a transitively imported shared
package under `packages/*` changed without incrementing `package.json` (or `package-lock.json`
is out of sync), CI blocks merge until `npm run dsh:plugins:bump` updates the affected
versions. Source changes and shared build inputs run the source validation workflow.

**CI**: `release-dsh-plugins.yml` in `opl-studio`.

Steps:
1. Compare publishable package identities and versions with the prior main revision,
   or accept explicit `packages` / `force_all` input.
2. Prepare the plugin build for the selected source revision.
3. Run the plugin's own unit/integration tests.
4. Publish to GitHub Packages under `@gaofeng21cn` scope, with provenance attestation.
5. Publish a zero-token public GitHub Release feed (`dsh-plugins-latest`) containing
   `dsh-plugin-index.json` (schema `opl_dsh_plugin_public_feed.v1`) and `.tgz` assets with
   SHA-512 integrity via `scripts/publish-dsh-plugin-feed.mjs` using `GITHUB_TOKEN`.
6. Record the published version and `engines.dsh` range as workflow output.

Result: a new `@gaofeng21cn/<plugin-id>@x.y.z` is live on both GitHub Packages and the
public release feed. Ordinary user Apps check the public feed anonymously (falling back to
GitHub Packages when a token is configured), install the new compatible version into the
native profile using the bundled `pnpm`, and surface "restart required".
No `app.asar`, desktop signature, Framework Package state, or business data is modified.

Client packages, including `@gaofeng21cn/opl-studio-client`, are included in Track 1.
Changing the carrier-owned boot shell, Electron, or the pinned DSH cohort still requires
the shell-changed path.

### Track 2 — Composition compatibility test

**Trigger**: on-demand, or automatically after Track 1 finishes publishing.

**CI**: `release-plugin-composition-test.yml` in `opl-studio`.

Steps:
1. Resolve the latest compatible published version of each OPL-owned DSH Host and Client plugin
   against the pinned DSH cohort (verify `engines.dsh` range covers the cohort tag).
2. Replace the source dependencies with exact registry versions, refresh their lock
   entries, and install the combination without an App bundle. Verify the installed
   packages' identities, registry origins, integrity and shipped Host/Client entrypoints.
3. Start the DSH Host; verify Cordis service startup, Framework bridge readiness,
   MCP Apps host availability, and a functional smoke ping of each plugin's core service.
   Install the packed OPL overrides into a fresh native profile, start the actual
   Superagent child CLI, read its management API, and stop it.
4. On pass: emit a **composition receipt** — a pinned list of Host and Client `plugin@version` entries
   plus the DSH cohort ref and App product commit used. The same job exports the tested
   registry tarballs, lockfile and receipt as `dsh-plugin-composition-build-input`, with the
   GitHub artifact archive digest. Store both artifacts for 90 days.

The composition receipt is evidence for a Stable release on the shell-unchanged path. It is
not a lockfile, Bundle Profile, runtime module registry, or list of all valid combinations;
it records one verified compatible combination. DSH's active profile and official
`clientModules` graph remain the runtime authority. The App release controller must still
admit the candidate before signing or publishing it.

### Track 3 — Low-frequency carrier release & optional baseline refresh

Because Track 1 (`dsh-plugins-latest`), Framework Base (`opl update apply`), and OPL
Packages (`opl packages update`) keep existing installations up to date continuously,
**ordinary feature, UI, and agent iterations stop at Track 2 and do NOT trigger
`release-stable.yml`**. Desktop carrier releases run at a much lower cadence under two
explicit scenarios:

#### Scenario A: Shell-changed carrier release (required for existing users)

When Electron, the pinned DSH cohort, `desktop/` main-process code, `AppWebEntry` boot
shell, or non-plugin carrier dependencies change, `oplShellFingerprint` changes:

1. Run a new Track 2 composition test if the DSH cohort or shared contracts changed.
2. Dispatch `release-stable.yml` (optionally passing `composition_run_id` when its receipt
   matches the frozen App and Studio commits).
3. Existing Desktop users detect the new `oplShellFingerprint` and upgrade via repaired
   `.blockmap` differential block downloads (`blockMapSize` synchronized post-notarization,
   `updaterCacheDirName` preserved, and cross-tag GitHub Release blockmap resolution active).

#### Scenario B: Periodic shell-unchanged baseline refresh (for first-time installers only)

**Precondition**: Electron, DSH cohort, `desktop/`, and the `AppWebEntry` boot shell are
identical to the previous Stable release (`oplShellFingerprint` unchanged), and a passing
composition receipt from Track 2 exists. Dispatched occasionally (e.g., at major milestones)
so brand-new DMG/EXE first-time installers start with pre-bundled current plugins.

Steps:
1. Pass the successful Studio composition run to
   `release-stable.yml` (`composition_run_id=<run>`). The App source gate records
   the exact producer run and build-input archive digest in its operation fingerprint.
2. Download the input, verify the producer workflow, App/Studio commits, archive digest and
   receipt, then install the tested tarballs with the receipt lockfile without creating a
   second runtime Bundle Profile.
3. Build the versioned carrier bundle using the published Host and Client plugin bytes and
   stamp the unchanged `oplShellFingerprint` into `package.json`, `latest*.yml`, and
   `opl-app-component-manifest.json`.
4. Sign, notarize, synchronize post-staple ZIP `sha512`/`size`/`blockMapSize`, and validate
   via `release-stable.yml`.
5. **Existing Desktop users whose `oplShellFingerprint` already matches skip the carrier
   download completely (`shellEquivalentSkipped: true`, `0 B` carrier traffic)** and stay
   current via Track 1 plugin updates.

## Registry and Public Feed

**Public end-user feed (zero-token default)**:
- **Location**: `opl-studio` GitHub Release tag `dsh-plugins-latest`
- **Index URL**: `https://github.com/gaofeng21cn/opl-studio/releases/download/dsh-plugins-latest/dsh-plugin-index.json` (`opl_dsh_plugin_public_feed.v1`, overridable via `OPL_DSH_PLUGIN_FEED_URL`)
- **Verification**: every downloaded `.tgz` URL must come from trusted GitHub release/HTTPS hosts (or explicit loopback HTTP in automated tests) and pass SHA-512/SHA-256 `integrity` verification before native `pnpm` installation.
- **Bundled `pnpm`**: `resolveBundledPnpm` locates the App's packaged `node_modules/pnpm/bin/pnpm.mjs` (or falls back to `pnpm` on `PATH`), so packaged Desktop users do not need a global `pnpm` binary.

**Developer / CI npm registry (fallback and provenance archive)**:
- **Location**: GitHub Packages npm registry, `@gaofeng21cn` scope.
- **URL**: `https://npm.pkg.github.com`
- **Read access**: requires a GitHub personal access token with `read:packages` scope, or a `GITHUB_TOKEN` available in CI/developer `.npmrc`.
- **Write access**: `packages:write` permission on `gaofeng21cn/opl-studio` (provided by `GITHUB_TOKEN` in CI), paired with `contents: write` to update the `dsh-plugins-latest` release assets. Each plugin's npm `repository` field binds the package to this repository.

The package scope matches the repository's GitHub owner. The former
`@one-person-lab` scope names a separate GitHub account, so the Studio Actions token
cannot publish there. Studio uses the same `@gaofeng21cn/*` package identity in
manifests, native profile entries, `dsh.client.inject` and client factories. This
keeps discovery and activation within DSH's standard package metadata.

The registry and public release feed are distribution channels for pre-built plugin packages.
They are not a Plugin identity authority (that belongs to the DSH npm metadata and Studio
profile), a compatibility matrix, or a lockfile replacement. The DSH profile resolution and
pnpm remain the sole runtime arbiters of what is actually installed.

### Registry and feed authentication

**In CI**: `GITHUB_TOKEN` is passed via `options.env` to `runPluginCommand` (for npm
publish) and to `publish-dsh-plugin-feed.mjs` (for GitHub Release upload), without adding
extra repository secrets.

**On ordinary end-user machines**: default plugin checks and updates read the public
`dsh-plugins-latest` index and `.tgz` assets with **no GitHub token required**.

**On developer machines (authenticated registry lane)**: optionally pass `--token` or set
`GITHUB_TOKEN` in the shell to query `npm.pkg.github.com` directly when testing unpublished
feed transitions or pre-releases. `update-registry` writes that token to the profile `.npmrc`
(mode 0600) under `//npm.pkg.github.com/:_authToken=<token>`. If neither a reachable public
feed nor a `.npmrc`/environment token exists, per-package lookups report structured reasons
such as `feed_unavailable` or `auth_required`.

## Version Strategy

Each DSH Host plugin has an independent semver version, decoupled from the App version.

- `major.minor.patch` — standard semver.
- `engines.dsh` in `package.json` declares the compatible DSH cohort range.
- `engines.opl-studio` optionally declares a minimum `opl-studio` baseline version.

The App version describes the carrier shell combination. The composition receipt describes
one tested Host/Client plugin combination. A single App shell version may correspond to many
plugin combination updates throughout its lifecycle.

A plugin bump that extends or narrows `engines.dsh` compatibility must use a new **minor**
version at minimum so that existing installs on older DSH cohorts are not silently broken.
A bump that changes public Cordis service contracts uses a new **major** version.

## Profile Resolution Model

Understanding the two independent resolution contexts is essential:

**App bundle baseline** (inside `app.asar`):
- Built from `file:plugins/<id>` deps in `opl-studio/package.json` via `npm ci`
- Results in a fixed set of plugin bytes baked into the signed bundle
- Never changes without a carrier rebuild and re-sign
- `cordis.yml` lists only plugin **names** (`id`/`name` pairs) — no version fields

**Native profile override** (`DSH_HOME/profiles/opl-studio/`):
- Managed by DSH's native pnpm outside the signed App
- Lives at `~/.dsh/profiles/opl-studio/package.json` (or the configured `DSH_HOME`)
- When a package appears here, DSH's `createRuntimeResolution` picks it over the bundle version
- `update-registry` installs **exact resolved versions** here (pnpm locks them)
- Removing an override restores the bundle baseline on next restart

The semver caret range (`^x.y.0`) is used **only during the resolution query** — when
`update-registry` calls `pnpm view @gaofeng21cn/opl-superagent@^0.1.0 version` to
find the latest compatible published release. The version actually recorded in the native
profile `package.json` is the exact resolved version, not a range.

```json
// DSH_HOME/profiles/opl-studio/package.json  (after update-registry)
{
  "name": "dsh-profile-opl-studio",
  "private": true,
  "dependencies": {
    "@gaofeng21cn/opl-superagent": "0.2.3"
  }
}
```

The compatibility boundary enforced by `engines.dsh` in each plugin's `package.json`
ensures that `update-registry` never resolves a version requiring a newer DSH cohort
than what is bundled in the running App.

## Incremental Update in the App UI

The App Updates surface renders DSH plugin freshness alongside Framework Package and
third-party extension freshness under one unified flow. Studio's `OplSoftwareUpdates.tsx`
reads `readDshPluginUpdates`, invokes `updateDshPlugins` for available updates (either
manually or from background `managed-update-maintenance`), translates failures into
localized actionable messages with a one-click re-check, and invokes `restartNativeApp`.

When only pure client-only plugins (`@gaofeng21cn/opl-studio-client`,
`@gaofeng21cn/opl-runtime-status`, `@gaofeng21cn/opl-flow-workbench`) are already
resolving from the native profile (including `link:` dev symlinks) and successfully rebuild
inside `clientModules`, `classifyAndRefreshDshPluginUpdate` returns `renderer_reload` so
the UI can refresh cleanly without restarting the Host; first-time overrides or server/mixed
batches continue to require a clean restart. When only plugins or Framework runtime changed
(no downloaded Electron shell DMG),
`desktop/relaunch.mjs` performs a safe idle-leased `hostCore.close()` followed by
`app.relaunch()` and `app.quit()` instead of rejecting with `downloaded_update_required`.

| State | Meaning |
| --- | --- |
| Current | All installed plugins are at the latest compatible published version. |
| Updates available | One or more compatible plugin updates are published. |
| Updating | DSH native profile is installing the update. |
| Restart needed | Update installed; App restart required to load the new version. |
| Unavailable | A package lookup or compatibility check could not complete; humanized failure and retry remain visible. |

The resolver selects the latest version compatible with the running DSH cohort. The
current UI does not separately list incompatible newer releases.

"Update all extensions" for the plugin layer delegates entirely to the DSH native profile
package manager. The App state machine does not manage per-plugin update lifecycle.

The projection source for plugin layer freshness: DSH native profile installed version
vs. latest compatible published version on the registry. This can be read from the DSH
profile resolution output without requiring a separate App-side catalog or mirror.

## Compatibility Gate

Before a plugin version is included in a composition receipt:

1. Its `engines.dsh` range covers the current pinned DSH cohort.
2. It passes the composition test (Track 2) alongside the current combination.
3. It does not introduce a new peer dependency outside the pinned DSH cohort.

A plugin that fails these checks is published with a pre-release suffix (`-rc.N`) and
its `^x.y.0` range will not resolve to it. Pre-release versions require an explicit native DSH package operation for local testing;
the current `update-registry` command accepts package names and resolves stable ranges.

## Rollback and Boot Quarantine

DSH's native profile mechanism: removing the profile override restores the bundled
baseline version on next App start. No App-level rollback state machine needed.

On cold desktop/host startup (`bootOplStudioHost`), if native `@gaofeng21cn/*` profile
overrides cause Host boot or `core.start()` to fail, OPL automatically quarantines those
overrides into `package.json.quarantined.<timestamp>`, records a structured recovery
marker (`opl_dsh_profile_recovery.v1`), retries boot once against the signed bundled
baseline, and surfaces a clear notice + re-check trigger in Software Center Updates until a
healthy update succeeds.

```bash
npm run manual:plugins -- remove --package @gaofeng21cn/opl-superagent
# Restart the App; the bundled baseline version loads.
```

For a composition-level rollback (e.g., a defective Track 2 release), restore the
previous composition receipt's pinned versions in the native profile. The bundled
baseline is always the floor.

## Daily update workflow

```bash
# 10-second local plugin apply for modified plugins + transitive shared packages:
npm run manual:plugins:apply          # builds affected plugins, installs tarballs into native profile, gracefully restarts One Person Lab.app
npm run manual:plugins:link           # dev symlink mode (link:<dir>) + restart; rebuild plugins and reload/restart to iterate
npm run manual:plugins:reset          # remove first-party @gaofeng21cn/opl-* profile overrides + restart to restore bundled baseline
npm run manual:plugins:bump           # increment versions for affected plugins/SDKs & sync package-lock.json before PR

# Check current profile overrides
npm run manual:plugins -- inspect

# Pull all published plugins to their latest compatible version
# (token persists in profile .npmrc after first run)
GITHUB_TOKEN=<token> npm run dsh:plugins:update

# Or update a single plugin
npm run manual:plugins -- update-registry --package opl-superagent --token <token>

# Restart the App to load the new versions.
# To revert a specific plugin to the bundled baseline:
npm run manual:plugins -- remove --package @gaofeng21cn/opl-superagent
```

## Authority Boundary

| Concern | Owner |
| --- | --- |
| Plugin source, build, and publication | `opl-studio` |
| Composition test, receipt and exact build input | `opl-studio` CI (`release-plugin-composition-test.yml`) |
| DSH profile dependency resolution and locking | DSH native pnpm |
| Stable release entry, shell signing, and notarization | `one-person-lab-app` `release-stable.yml` |
| App version and release identity | `one-person-lab-app` |
| Incremental update user experience | `one-person-lab-app` (Shell renders the projected state) |

## opl-studio Implementation

**Status: publication, registry composition, exact build-input replay and local profile
activation verified in source/CI.** Public Stable publication and ordinary-account
clean-VM acceptance remain separate owner gates.

- The active `opl-studio` cohort bundles the published OPL plugins on `DSH 0.2.3-alpha.3`
  (with `opl-studio-client`, `opl-codex-agents`, `opl-host-core`, `opl-superagent`,
  `opl-team-bots`, and the remaining five companion plugins).
- The native `add` command relies on scoped registry metadata so public dependencies keep
  their normal npm registry rather than routing globally to GitHub Packages; the Superagent
  child profile reuses the carrier DSH cohort and private Superagent engine rather than
  installing a second runtime.
- Registry authentication uses the profile `.npmrc` with mode `0600`. Source ownership
  remains transitional outside extracted shared contracts and the Host update service; see
  [plugin composition and source ownership](../product/gui/plugin-composition-map.md#源码所有权与依赖方向).

### CI: `release-dsh-plugins.yml` (Track 1)

Automatic publication selects new package identities and version changes. Bump the
affected package version when shared inputs or plugin source should ship. Source
validation still runs on those source changes. Manual dispatch accepts `packages` or
`force_all` to select an existing version for recovery.

The workflow binds the build to an App product commit, runs plugin tests, and checks
the selected version before publishing with provenance. The same-version digest
check protects immutable versions in GitHub Packages. The public feed downloads
the selected registry tarballs, verifies their integrity, and merges them into
`dsh-plugin-index.json` in the `dsh-plugins-latest` release.

### CI: `release-plugin-composition-test.yml` (Track 2)

Triggers on manual dispatch or on successful completion of `release-dsh-plugins.yml`.
Resolves latest `^x.y.0` versions, installs the exact resolved registry packages into a
clean dependency graph, runs `dsh-plugin-packages.test.mjs` and
`dsh-child-profile-packages.test.mjs` against those bytes, and emits
`composition_receipt.json` plus the exact `dsh-plugin-composition-build-input`
archive as 90-day artifacts. Applying the receipt first
clears only the selected plugins' old local lock records and installed paths; this
prevents npm from retaining a same-version `file:` link. The workflow then verifies
non-linked package directories, exact package identities, registry tarball origins,
lock integrity and shipped entrypoints before the boot test. An unpublished or
DSH-incompatible package fails the run; the receipt never falls back to a local source
baseline.

### CI: `release-dsh-plugins-stable.yml` (Track 3 candidate lane)

Candidate build via manual dispatch or reusable workflow call; requires
`composition_receipt_run_id` (a successful Track 2 run).

Steps:
1. Download `composition_receipt.json` from that run
2. `node scripts/apply-composition-receipt.mjs --receipt composition_receipt.json`  
   — patches `package.json` plugin deps from `file:plugins/` to exact registry versions
   and removes only those plugins' prior local resolutions
3. Refresh the lockfile with `npm install --package-lock-only --ignore-scripts`, then run
   `OPL_DSH_REGISTRY_PLUGINS=1 npm ci`. The root prepare hook preserves the published
   plugins; dependency lifecycle scripts still prepare Electron and native modules.
4. `verify-composition-installation.mjs` checks the same registry-origin, integrity and
   shipped-entrypoint boundary as Track 2.
5. `npm run build:desktop:receipt` — builds desktop with `--registry-plugins`; published
   Host and Client plugins are left untouched while only the boot shell and unpublished
   Superagent engine are generated.
6. `electron-builder` packages, `qualify:desktop:distribution` validates
7. Uploads candidate DMG/ZIP/blockmap/feed YAMLs + `plugin-stable-provenance.json`

The resulting artifacts have the same structure as a full carrier candidate. This lane
remains useful for inspecting a shell-unchanged candidate. The production Stable lane
uses the App-side `--composition-run-id` admission described above so the exact tested
tarballs are installed in every platform build before signing, publication and final
readback.

### Local: `dsh-profile-plugins.mjs update-registry` (developer + user update)

```bash
# Update all published plugins to their latest compatible version from a configured
# registry credential:
GITHUB_TOKEN=ghp_... npm run dsh:plugins:update

# Or via the manual:plugins alias:
npm run manual:plugins -- update-registry --all --token ghp_...

# Update a single plugin:
npm run manual:plugins -- update-registry --package opl-superagent --token ghp_...
```

Token is written to the profile `.npmrc` (mode 0600) on first use. Subsequent runs
reuse the stored token automatically.

The local operator lane (`manual:plugins:apply`, `manual:plugins:link`, `manual:plugins:reset`),
GitHub Packages publication (`release-dsh-plugins.yml`), public zero-token feed upload
(`dsh-plugins-latest`), Track 2 composition (`release-plugin-composition-test.yml` on
`DSH 0.2.3-alpha.3`), `check:dsh-plugin-bumps` PR guard, pure-client `renderer_reload`
(covering `opl-studio-client`, `opl-runtime-status`, and `opl-flow-workbench`), and
local profile activation are verified against live feeds and unit/workbench suites. Clean-VM
end-to-end auto-update acceptance on an ordinary installed machine remains a separate
qualification check. The product Client graph is loaded through
official DSH client modules; `engines.dsh` is declared in all publishable plugin manifests,
`cordis.yml` lists Host plugin names only, and DSH resolves active Host/Client package
versions at runtime.
