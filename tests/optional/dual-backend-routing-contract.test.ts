import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { readAppProductProfile } from '../../scripts/app-product-profile/profile-contract.ts';
import { appRoot } from '../../scripts/app-product-profile/paths.ts';
import { projectBundledCodexModels } from '../../scripts/codex-bundled-models.ts';
import { readAppShellAdapterContract } from '../../scripts/app-shell-adapter.ts';
import { buildNativeCandidateOpenArgs, resolveGuiRuntimeIdentity } from '../../scripts/gui-launcher.ts';

test('app product profile enforces dual-backend model routing without exposing backend selectors', () => {
  const profile = readAppProductProfile();

  assert.equal(profile.delivery_topology.runtime.supported_backend_scope, 'codex_and_agy_cli');
  assert.equal(profile.gui.home.home_executor_selector_visible, false);
  assert.equal(profile.gui.home.conversation_backend_selector_visible, false);
  assert.equal(profile.gui.ordinary_conversation.backend_selector_visible, false);
  assert.equal(profile.delivery_topology.shared_host_core.second_session_store_or_action_bus_allowed, false);

  const visibleModels = profile.gui.home.codex_model_display_options.visible_models;
  assert.equal(
    visibleModels.some((entry) => /^gemini(?:-|$)/i.test(entry.id)),
    false,
    "static visible_models must not hardcode gemini-*; Gemini models are discovered dynamically from upstream",
  );
  assert.equal(
    profile.codex.auto_model_policy.frontier_model_preference_order.some((id) => /^gemini(?:-|$)/i.test(id)),
    false,
    "static frontier_model_preference_order must contain only bundled Codex models",
  );
  assert.equal(
    profile.codex.auto_model_policy.known_model_reasoning_effort_overrides["gemini-4-neon"],
    "xhigh",
  );

  assert.ok(profile.agy, "app-product-profile must declare agy configuration");
  assert.equal(profile.agy.executor_id, "agy_cli");
  assert.equal(profile.agy.binary_name, "agy");
  assert.equal(profile.agy.default_model, "gemini-4-neon");
  assert.equal(profile.agy.default_reasoning_effort, "xhigh");
  assert.equal(profile.agy.gateway_group_id, "gemini");
  assert.equal((profile.agy as Record<string, unknown>).model_discovery_policy, "upstream_dynamic_fail_open");
  assert.equal((profile.agy as Record<string, unknown>).fail_open_on_missing_permission, true);
  assert.deepEqual(profile.agy.model_family_prefixes, ["gemini-"]);
  assert.deepEqual(profile.agy.admitted_models[0]?.supported_reasoning_efforts, [
    "low",
    "medium",
    "high",
    "xhigh",
  ]);
  assert.equal(profile.agy.gateway_env_policy.base_url_strip_v1_suffix, true);
  assert.equal(profile.agy.gateway_env_policy.scrubbed_env_vars.length, 11);
  assert.equal(profile.agy.app_runtime_home.baseline_profile_source, "opl-flow/templates/antigravity/GEMINI.md");
  assert.deepEqual(profile.agy.app_runtime_home.managed_plugins, ["agy-fast", "codex-supervisor"]);
  assert.equal(profile.agy.app_runtime_home.codex_delegation_fail_open_env, "OPL_CODEX_DELEGATION_UNAVAILABLE");
});

test("projectBundledCodexModels keeps static visible_models purely Codex while preserving gemini-4-neon xhigh override", () => {
  const profile = readAppProductProfile();
  const projected = projectBundledCodexModels(profile as unknown as Record<string, any>, [
    { slug: "gpt-6.3-astra", display_name: "GPT-6.3 Astra", visibility: "list" },
    { slug: "gpt-6.2-sol", display_name: "GPT-6.2 Sol", visibility: "list" },
  ]);

  const visibleIds = projected.gui.home.codex_model_display_options.visible_models.map((item: { id: string }) => item.id);
  assert.deepEqual(visibleIds, ["gpt-6.3-astra", "gpt-6.2-sol"]);
  assert.deepEqual(projected.codex.auto_model_policy.frontier_model_preference_order, [
    "gpt-6.3-astra",
    "gpt-6.2-sol",
  ]);
  assert.equal(
    projected.codex.auto_model_policy.known_model_reasoning_effort_overrides["gemini-4-neon"],
    "xhigh",
  );
});

test('shell adapter, SSOT documentation, and launcher optional AGY discovery stay aligned', () => {
  const adapter = readAppShellAdapterContract() as Record<string, any>;
  assert.ok(adapter.application_host.studio_plugins.includes('opl-agy-native'));
  assert.ok(adapter.shell_contract.capabilities.includes('opl_agy_native_plugin'));
  assert.ok(
    adapter.interactive_launcher_policy.launch_profiles['opl-studio'].launcher_env_abi.includes('OPL_AGY_BIN'),
  );

  const ssotPath = path.join(appRoot, 'docs', 'product', 'gui', 'dual-backend-model-routing.md');
  const productIndex = fs.readFileSync(path.join(appRoot, 'docs', 'product', 'README.md'), 'utf8');
  assert.equal(fs.existsSync(ssotPath), true);
  assert.equal(productIndex.includes('gui/dual-backend-model-routing.md'), true);

  const scratchBin = path.join(appRoot, 'out-dual-cli-fixture-bin');
  fs.mkdirSync(scratchBin, { recursive: true });
  try {
    for (const [name, version] of [
      ['opl', 'opl-framework 2.2.0'],
      ['codex', 'codex-cli 0.140.0'],
      ['agy', '1.5.24'],
    ] as const) {
      fs.writeFileSync(path.join(scratchBin, name), `#!/bin/sh\nprintf '%s\\n' '${version}'\n`, { mode: 0o755 });
    }

    const withAgy = resolveGuiRuntimeIdentity({ env: { PATH: scratchBin } });
    assert.equal(withAgy.agy_path, path.join(scratchBin, 'agy'));
    assert.equal(withAgy.agy_version, '1.5.24');
    const openArgs = buildNativeCandidateOpenArgs({
      appPath: '/Applications/One Person Lab Preview.app',
      runtimeIdentity: withAgy,
      workspace: appRoot,
      allowActions: false,
      env: { PATH: scratchBin },
    });
    assert.equal(openArgs.includes(`OPL_AGY_BIN=${path.join(scratchBin, 'agy')}`), true);

    fs.rmSync(path.join(scratchBin, 'agy'), { force: true });
    const withoutAgy = resolveGuiRuntimeIdentity({ env: { PATH: scratchBin } });
    assert.equal(withoutAgy.agy_path, null);
    assert.equal(withoutAgy.agy_version, null);
  } finally {
    fs.rmSync(scratchBin, { recursive: true, force: true });
  }
});
