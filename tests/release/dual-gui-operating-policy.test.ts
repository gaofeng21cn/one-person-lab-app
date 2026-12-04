import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import {
  readAppShellAdapterContract,
  resolveClientRendererAdmission,
} from '../../scripts/app-shell-adapter.ts';
const readJson = <T>(relativePath: string): T => JSON.parse(fs.readFileSync(relativePath, 'utf8')) as T;

test('explicit Studio adapter keeps its active implementation role and preserves candidate admission check', () => {
  const contract = readAppShellAdapterContract('contracts/app-shell-adapter.json');
  const activeAdmission = resolveClientRendererAdmission(contract);
  const candidateContract = structuredClone(contract) as any;
  delete candidateContract.active_shell;
  candidateContract.adapter_id = 'opl-studio';
  candidateContract.candidate_shell = 'opl-studio';
  candidateContract.adapter_role = 'foreground_alternative_candidate_adapter';
  candidateContract.client_renderer_admission = {
    ...candidateContract.client_renderer_admission,
    implementation_role: 'foreground_alternative_candidate_renderer',
    status: 'candidate_validation_only_not_active_shell_admitted',
  };
  const admission = resolveClientRendererAdmission(candidateContract as any);

  const adapter = readJson<any>('contracts/app-shell-adapter.json');
  assert.equal(
    adapter.gui_authority.implementation_role,
    'active_shell_implementation_carrier',
  );
  assert.deepEqual(activeAdmission && {
    rendererId: activeAdmission.rendererId,
    status: activeAdmission.status,
    selectionMode: activeAdmission.selectionMode,
  }, {
    rendererId: 'opl-studio',
    status: 'admitted_current_active_shell',
    selectionMode: 'active_release_adapter',
  });
  assert.deepEqual(admission && {
    rendererId: admission.rendererId,
    status: admission.status,
    selectionMode: admission.selectionMode,
  }, {
    rendererId: 'opl-studio',
    status: 'candidate_validation_only_not_active_shell_admitted',
    selectionMode: 'candidate_validation_only',
  });
  assert.equal(admission?.compatibility.hot_switch_without_revalidation_allowed, false);
});

test('Framework transport binding projection and renderer-specific Weixin routes stay separate', () => {
  const profile = readJson<any>('contracts/app-product-profile.json');
  const runtimeBridge = readJson<any>('contracts/app-runtime-bridge.json');
  const activeAdapter = readJson<any>('contracts/app-shell-adapter.json');

  assert.ok(profile.client_renderer_compatibility.standard_view_types.includes('channel_access'));
  assert.ok(profile.client_renderer_compatibility.standard_view_types.includes('remote_companion_access'));
  assert.equal(profile.client_renderer_compatibility.transport_binding_source, 'app_state.transport_bindings');
  assert.equal(
    profile.client_renderer_compatibility.transport_binding_migration_state,
    'framework_transport_binding_projection_and_studio_source_e2e_completed',
  );
  assert.equal(
    runtimeBridge.canonical_conversation_continuity_policy.transport_binding_projection
      .projection_runtime_status,
    'current_framework_projection_proven',
  );
  assert.equal(
    'temporary_legacy_fallback' in
      runtimeBridge.canonical_conversation_continuity_policy.transport_binding_projection,
    false,
  );
  assert.equal(
    runtimeBridge.canonical_conversation_continuity_policy.transport_binding_projection
      .cached_canonical_thread_id_binding_inference_allowed,
    false,
  );
  assert.equal(
    activeAdapter.channel_thread_binding_boundary.implementation_status,
    'framework_projection_consumer_and_exact_binding_source_e2e_completed',
  );
});

test('Runtime keeps its Framework producer and is required for every adopted shell', () => {
  const runtimeBridge = readJson<any>('contracts/app-runtime-bridge.json');
  const runtimeRow = runtimeBridge.canonical_state_display_action_map.rows.find(
    (row: any) => row.semantic_area === 'runtime',
  );

  assert.equal(runtimeRow.route_classification, 'core_dynamic_agent_runtime');
  assert.equal(runtimeRow.producer_required, true);
  assert.equal(runtimeRow.active_shell_route_required, true);
  assert.equal(runtimeRow.adopted_shell_route_required, true);
  assert.equal(
    runtimeBridge.canonical_state_display_action_map.shells.opl_studio.role,
    'active_release_shell_thin_display_consumer',
  );
});

test('dual GUI conversation continuity rejects shell-owned thread history', () => {
  const runtimeBridge = readJson<any>('contracts/app-runtime-bridge.json');
  assert.equal(
    runtimeBridge.canonical_conversation_continuity_policy.shell_can_own_thread_history,
    false,
  );
});

test('dual GUI conversation continuity stores one-time affinity as versioned UI metadata keyed by canonical thread', () => {
  const runtimeBridge = readJson<any>('contracts/app-runtime-bridge.json');

  const policy = runtimeBridge.canonical_conversation_continuity_policy.directory_group_policy
    .project_adoption_policy;
  assert.equal(policy.canonical_project_id_assignment_allowed, false);
  assert.equal(policy.canonical_project_id_exact_readback_required, false);
  assert.equal(policy.versioned_ui_affinity_writeback_allowed, true);
  assert.equal(policy.versioned_ui_affinity_exact_thread_id_readback_required, true);
  assert.equal(policy.recorded_runtime_cwd_preservation_required, true);
  assert.equal(policy.recorded_runtime_cwd_blocks_assignment, false);
  assert.equal(policy.runtime_workspace_roots_mutation_allowed, false);
  assert.equal(policy.private_pending_deferred_revision_state_allowed, false);
  assert.equal(
    policy.core_workspace_application,
    'thread_read_exact_canonical_thread_id_then_versioned_ui_metadata_projection_without_app_server_project_id_writeback',
  );
  assert.equal(
    policy.turn_or_command_pwd_requirement,
    'never_used_for_project_affinity_eligibility_or_ui_metadata_readback',
  );
  assert.equal(policy.transport, 'single_active_codex_app_server_adapter_plus_versioned_ui_metadata_store');
  assert.equal(
    runtimeBridge.canonical_conversation_continuity_policy.required_operations.includes('thread/settings/update'),
    false,
  );

});

test('runtime bridge rejects a reintroduced managed Worktree handoff policy', () => {
  const runtimeBridge = readJson<any>('contracts/app-runtime-bridge.json');
  assert.equal('codex_local_worktree_handoff_policy' in runtimeBridge, false);
});
