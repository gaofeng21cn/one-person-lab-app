import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import {
  readAppShellAdapterContract,
  resolveClientRendererAdmission,
} from '../../scripts/app-shell-adapter.ts';
import { appOwnedOplStandardAgentMembershipPolicy } from '../../scripts/validate-active-shell/app-contract-constants.ts';
import { validateRuntimeBridgeContract } from '../../scripts/validate-active-shell/runtime-bridge-validator.ts';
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
  const gui = readJson<any>('contracts/app-gui-product-contract.json');
  const profile = readJson<any>('contracts/app-product-profile.json');
  const runtimeBridge = readJson<any>('contracts/app-runtime-bridge.json');
  const activeAdapter = readJson<any>('contracts/app-shell-adapter.json');

  assert.equal(
    gui.framework_surfaces.package_app_contributions.standard_view_contracts.channel_access.runtime_status,
    'studio_package_source_and_host_path_present_requires_installed_live_e2e',
  );
  assert.equal(
    gui.framework_surfaces.package_app_contributions.standard_view_contracts.channel_access.migration_state,
    'studio_uses_app_owned_provider_package',
  );
  assert.equal(
    gui.framework_surfaces.package_app_contributions.standard_view_contracts.remote_companion_access.renderer_activation_policy.opl_studio
      .framework_projected_remote_companion_access_rendering_allowed,
    false,
  );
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

test('dual GUI runtime parity admits compatible capabilities and treats exact source identity as provenance', () => {
  const runtimeBridge = readJson<any>('contracts/app-runtime-bridge.json');
  const activeAdapter = readJson<any>('contracts/app-shell-adapter.json');
  const target = runtimeBridge.command_resolution_policy.shared_gui_target;
  const policy = runtimeBridge.shared_gui_runtime_resolution_policy;
  const nativeAgentLaunch = runtimeBridge.native_minimum_product_bridge.agent_conversation_launch;

  assert.doesNotThrow(() => validateRuntimeBridgeContract(runtimeBridge, activeAdapter));
  assert.equal(nativeAgentLaunch.catalog_source, 'app_state.agent_packages.directory.entries');
  assert.deepEqual(
    nativeAgentLaunch.opl_standard_agent_membership_policy,
    appOwnedOplStandardAgentMembershipPolicy,
  );
  const sourceMarkerMembershipDrift = structuredClone(runtimeBridge);
  sourceMarkerMembershipDrift.native_minimum_product_bridge.agent_conversation_launch
    .opl_standard_agent_membership_policy.ownership_match_policy =
      'source_explanation.kind_equals_first_party_framework_projection';
  assert.throws(
    () => validateRuntimeBridgeContract(sourceMarkerMembershipDrift, activeAdapter),
    /Native standard Agent membership policy/,
  );
  assert.equal('same_cohort_runtime_identity_required_for_parity' in policy, false);
  assert.equal(policy.parity_admission_basis, 'compatible_runtime_capability_and_versioned_schema_range');
  assert.equal(policy.exact_runtime_identity_equality_may_gate_install_or_runtime, false);
  assert.equal(policy.runtime_identity_owner, 'gaofeng21cn/opl-studio');
  assert.equal(policy.same_physical_runtime_currently_claimed, false);
  assert.equal(
    policy.implementation_status,
    'active_studio_native_codex_runtime',
  );
  assert.deepEqual(
    policy.runtime_identity_contract.required_fields,
    [
      'path',
      'realpath',
      'version',
      'sha256',
      'codex_home',
      'runtime_key',
      'runtime_cohort_ref',
      'carrier.external_binary_sha256',
      'carrier.external_binary_path',
      'carrier.studio_native_readback',
    ],
  );
  assert.deepEqual(
    policy.packaged_evidence_contract.required_run_ids,
    ['full_clean_install_finder', 'standard_update_after_full_finder'],
  );
  assert.equal(policy.runtime_identity_contract.carrier, 'opl_codex_native_managed_app_server_stdio');
  assert.equal(policy.packaged_evidence_contract.referenced_file_sha256_required, true);
  assert.equal(policy.packaged_evidence_contract.artifact_trigger_status, 'complete');
  assert.equal(
    policy.packaged_evidence_contract.evidence_receipt,
    'contracts/opl-codex-runtime-identity-evidence.schema.json',
  );
  assert.deepEqual(
    target.compatibility_requirements.map(({ component_id, capability_id, schema_range }: any) => ({
      component_id,
      capability_id,
      schema_range,
    })),
    [
      { component_id: 'opl_framework', capability_id: 'opl_app_state_fast', schema_range: '>=1 <2' },
      { component_id: 'opl_framework', capability_id: 'opl_app_action_execute', schema_range: '>=1 <2' },
      { component_id: 'codex_cli', capability_id: 'codex_app_server', schema_range: '>=1 <2' },
    ],
  );
  assert.deepEqual(
    target.observational_build_provenance.fields,
    ['opl_path', 'opl_version', 'codex_path', 'codex_version', 'runtime_cohort_ref'],
  );
  assert.equal(target.observational_build_provenance.may_gate_install_or_runtime, false);

  const hostPathOnly = structuredClone(runtimeBridge);
  hostPathOnly.shared_gui_runtime_resolution_policy.host_path_only_resolution_can_prove_parity = true;
  assert.throws(
    () => validateRuntimeBridgeContract(hostPathOnly, activeAdapter),
    /host_path_only_resolution_can_prove_parity must be false/,
  );

  const sameCohortGate = structuredClone(runtimeBridge);
  sameCohortGate.shared_gui_runtime_resolution_policy.same_cohort_runtime_identity_required_for_parity = true;
  assert.throws(
    () => validateRuntimeBridgeContract(sameCohortGate, activeAdapter),
    /must not retain the same_cohort_runtime_identity_required_for_parity gate/,
  );

  const exactIdentityGate = structuredClone(runtimeBridge);
  exactIdentityGate.shared_gui_runtime_resolution_policy.exact_runtime_identity_equality_may_gate_install_or_runtime =
    true;
  assert.throws(
    () => validateRuntimeBridgeContract(exactIdentityGate, activeAdapter),
    /exact_runtime_identity_equality_may_gate_install_or_runtime must be false/,
  );

  const unknownRequirement = structuredClone(runtimeBridge);
  unknownRequirement.command_resolution_policy.shared_gui_target.compatibility_requirements[0].kind =
    'exact_component_identity';
  assert.throws(
    () => validateRuntimeBridgeContract(unknownRequirement, activeAdapter),
    /compatibility requirement kind exact_component_identity is unsupported/,
  );

  const provenanceGate = structuredClone(runtimeBridge);
  provenanceGate.command_resolution_policy.shared_gui_target.observational_build_provenance.may_gate_install_or_runtime =
    true;
  assert.throws(
    () => validateRuntimeBridgeContract(provenanceGate, activeAdapter),
    /observational build provenance may_gate_install_or_runtime must be false/,
  );

  const invalidCarrier = structuredClone(runtimeBridge);
  invalidCarrier.shared_gui_runtime_resolution_policy.runtime_identity_contract.carrier =
    'legacy_runtime_carrier';
  assert.throws(
    () => validateRuntimeBridgeContract(invalidCarrier, activeAdapter),
    /Runtime bridge Codex identity contract carrier must be opl_codex_native_managed_app_server_stdio/,
  );

  const missingArtifactRun = structuredClone(runtimeBridge);
  missingArtifactRun.shared_gui_runtime_resolution_policy.packaged_evidence_contract.required_run_ids = [
    'full_clean_install_finder',
  ];
  assert.throws(
    () => validateRuntimeBridgeContract(missingArtifactRun, activeAdapter),
    /packaged evidence runs/,
  );
});

test('Runtime keeps its Framework producer and is required for every adopted shell', () => {
  const runtimeBridge = readJson<any>('contracts/app-runtime-bridge.json');
  const activeAdapter = readJson<any>('contracts/app-shell-adapter.json');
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
  assert.doesNotThrow(() => validateRuntimeBridgeContract(runtimeBridge, activeAdapter));

  const weakenedProducer = structuredClone(runtimeBridge);
  weakenedProducer.canonical_state_display_action_map.rows.find(
    (row: any) => row.semantic_area === 'runtime',
  ).producer_required = false;
  assert.throws(
    () => validateRuntimeBridgeContract(weakenedProducer, activeAdapter),
    /preserve the Framework producer/,
  );
});

test('dual GUI conversation continuity rejects shell-owned thread history', () => {
  const runtimeBridge = readJson<any>('contracts/app-runtime-bridge.json');
  const activeAdapter = readJson<any>('contracts/app-shell-adapter.json');
  const invalid = structuredClone(runtimeBridge);
  invalid.canonical_conversation_continuity_policy.shell_can_own_thread_history = true;

  assert.throws(
    () => validateRuntimeBridgeContract(invalid, activeAdapter),
    /shell_can_own_thread_history must be false/,
  );
});

test('dual GUI conversation continuity stores one-time affinity as versioned UI metadata keyed by canonical thread', () => {
  const runtimeBridge = readJson<any>('contracts/app-runtime-bridge.json');
  const activeAdapter = readJson<any>('contracts/app-shell-adapter.json');
  assert.doesNotThrow(() => validateRuntimeBridgeContract(runtimeBridge, activeAdapter));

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

  const invalid = structuredClone(runtimeBridge);
  invalid.canonical_conversation_continuity_policy.directory_group_policy
    .project_adoption_policy.bound_session_reassignment_allowed = true;

  assert.throws(
    () => validateRuntimeBridgeContract(invalid, activeAdapter),
    /Canonical conversation directory group policy/,
  );

  const missingUiThreadReadback = structuredClone(runtimeBridge);
  missingUiThreadReadback.canonical_conversation_continuity_policy.directory_group_policy
    .project_adoption_policy.versioned_ui_affinity_exact_thread_id_readback_required = false;

  assert.throws(
    () => validateRuntimeBridgeContract(missingUiThreadReadback, activeAdapter),
    /Canonical conversation directory group policy/,
  );

  const mutatesRecordedCwd = structuredClone(runtimeBridge);
  mutatesRecordedCwd.canonical_conversation_continuity_policy.directory_group_policy
    .project_adoption_policy.recorded_runtime_cwd_preservation_required = false;

  assert.throws(
    () => validateRuntimeBridgeContract(mutatesRecordedCwd, activeAdapter),
    /Canonical conversation directory group policy/,
  );

  const missingCanonicalRead = structuredClone(runtimeBridge);
  missingCanonicalRead.canonical_conversation_continuity_policy.required_operations =
    missingCanonicalRead.canonical_conversation_continuity_policy.required_operations.filter(
      (operation: string) => operation !== 'thread/read',
    );

  assert.throws(
    () => validateRuntimeBridgeContract(missingCanonicalRead, activeAdapter),
    /Canonical conversation continuity operations/,
  );
});

test('runtime bridge rejects a reintroduced managed Worktree handoff policy', () => {
  const runtimeBridge = readJson<any>('contracts/app-runtime-bridge.json');
  const activeAdapter = readJson<any>('contracts/app-shell-adapter.json');
  const invalid = structuredClone(runtimeBridge);
  invalid.codex_local_worktree_handoff_policy = {
    bridge_role: 'state_authority',
    state_authority: 'shell_owned_git_and_thread_store',
  };

  assert.throws(
    () => validateRuntimeBridgeContract(invalid, activeAdapter),
    /must not own a Local or Worktree handoff policy/,
  );
});
