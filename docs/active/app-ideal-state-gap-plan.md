# App Active Gaps

Owner: `one-person-lab-app`
Purpose: route unfinished implementation to its single owning plan.
State: active plan.

This page contains remaining work, not a copy of product requirements or a
second completion ledger. Current per-feature Contract, Source, Pixel, Install
and Release readings belong only to the
[shell conformance matrix](../product/gui/shell-conformance-matrix.md).
Release qualification belongs to the release operation and its exact artifacts.

## Open Implementation

| Topic | Remaining work | Owning plan and exit condition |
| --- | --- | --- |
| Package integration | Prove App/Shell user paths and installed outcomes against the current native-carrier lifecycle. Retire a residual consumer only when its actual caller is identified. | [Package integration acceptance](opl-package-platform-composition-migration.md); source checks cannot substitute for fresh carrier and persistence evidence. |
| Application management installed acceptance | Qualify `/apps` in the exact packaged Desktop/WebUI cohorts, including navigation, section deep links, owner actions, fresh readback, and failure isolation. Contract and source presence do not prove installed UI adoption. | [Shell conformance matrix](../product/gui/shell-conformance-matrix.md) and the release operation for the exact carrier; close only with launch, action/readback, and human UI evidence. |
| Shared resource projection | Complete the live projection for authorized Obsidian/personal knowledge sources, connections, and readiness without copying knowledge bodies or credential secrets into App state. | Framework knowledge-source policy, Connect owner, and App Settings (`Libraries & Connections`, with status links from Software Center); source contract remains active until fresh cross-owner readback is available. |
| Remote environment scope | Keep the first `/apps` release scoped to the current local host; add remote environments only after an explicit environment projection and selection contract exists. | Framework environment projection and App page-state contract; no inferred remote inventory or cross-host update action. |
| Dynamic Runtime | Qualify the required core route with real dynamic producers and generic views for the current consumer cohort. | [Package integration acceptance](opl-package-platform-composition-migration.md) and [Runtime reference](../product/gui/runtime-overview-redesign.md); source status stays in conformance, with unknown producer/view degradation proved separately. |
| v1.1 microkernel, dual-engine Flow & Fleet Bridge convergence | Unify dual-engine `OPL Flow` (`AGY` lead + `Codex` supervisor) across Desktop and Cloud WebUI, slim runtime payloads onto the `L0/L1/L2` single-binary architecture (`uv`, `officecli`, `xberg`, `rg/fd/jq/rtk` + `opl-dl-cache`, removing bundled local `MinerU` and runtime `Bun`), auto-install shared-Node `OPL Fleet Bridge` (signed macOS payload measured at `14.91 MB` for `1.0.5` / `1000500`, `Install-Once` + adaptive `fleet_host` + user opt-out), and retire desktop-embedded `linkInternet` and legacy `OPL Link.app` lookups. | [v1.1 convergence plan](v1.1-microkernel-dual-engine-and-fleet-bridge-plan.md); close only after `v1.1.0` passes clean-VM, full-UI walkthrough, Homebrew/release-plane cutover, and dual-engine + Fleet Bridge readback. |

OPL Link is an active native companion surface, with desktop host duties converging onto the bundled `OPL Fleet Bridge` (`fleet_link` multi-harness plugin) tracked in [v1.1 convergence plan](v1.1-microkernel-dual-engine-and-fleet-bridge-plan.md) alongside owner-specific mobile distribution gates in [OPL Link](../product/opl-link.md); this index does not create a second Link state machine or a second connector surface.

## Evidence Work

The conformance matrix records unverified pixels, installed paths and releases
for source-implemented features, including subagent activity, Scheduled Tasks,
Review, accessibility, Package contributions and Storage. Their remaining axes
do not imply missing source or justify another scheduler, client, registry,
annotation store or lifecycle service.

Computer Use Standard-online/Full-offline parity, new packaged Codex identity,
clean-host first run, App updates and public asset currentness must be qualified
for the exact release operation. Historical maintainer-host or VM receipts do not
close new cohorts. Use the [release guide](../delivery/release/README.md) and
[testing reference](../testing/README.md) for that work.

## Closure

When an implementation gap closes, update its topic reference and conformance
evidence, remove the completed row here, and retire the completed plan after
transferring unique constraints. Execution transcripts and next-agent prompts
belong in task history. Follow the [documentation lifecycle](../docs_portfolio_consolidation.md).
