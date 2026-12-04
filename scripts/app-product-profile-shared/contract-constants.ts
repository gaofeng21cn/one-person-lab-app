export const appOwnedOplStandardAgentMembershipPolicy = {
  ownership_source_fields: [
    "official",
    "publisher",
  ],
  ownership_match_policy:
    "official_equals_true_or_publisher_equals_one-person-lab",
  required_package_role: "standard_agent",
  required_readiness: "selectable",
  required_codex_route: {
    source: "home_shortcuts[].route",
    route_kind: "agent_package_shortcut",
    executor: "codex_cli",
    codex_visible_entry: "non_empty",
  },
  generic_skills_plugins_connections_group_policy:
    "separate_never_in_opl_standard_agent_group",
  package_id_allowlist_allowed: false,
};

export const appOwnedActiveStudioPrimaryNavigation = {
  "scope": "active_opl_studio_current_product_only",
  "ordered_entry_ids": [
    "new_task",
    "app_management",
    "runtime",
    "app_workspace",
    "more",
    "archived"
  ],
  "app_management_entry": {
    "route": "/apps",
    "label_i18n": {
      "zh-CN": "软件中心",
      "en-US": "Software Center"
    },
    "placement": "after_new_task_before_runtime",
    "visibility": "user_pinned_or_reachable_in_more",
    "expanded_behavior": "icon_and_label",
    "collapsed_behavior": "icon_only_with_tooltip_and_accessible_name",
    "narrow_drawer_behavior": "icon_and_label",
    "keyboard_reachable": true,
    "home_content_effect": "navigation_only_no_dashboard",
    "route_gate_boundary": "default_release_gate_requires_framework_app_state_and_package_projection"
  },
  "runtime_entry": {
    "route": "/runtime",
    "label_i18n": {
      "zh-CN": "运行状态",
      "en-US": "Runtime status"
    },
    "placement": "after_new_task_before_scheduled_tasks",
    "visibility": "user_pinned_or_reachable_in_more",
    "expanded_behavior": "icon_and_label",
    "collapsed_behavior": "icon_only_with_tooltip_and_accessible_name",
    "narrow_drawer_behavior": "icon_and_label",
    "keyboard_reachable": true,
    "home_content_effect": "navigation_only_no_dashboard",
    "route_gate_boundary": "default_release_gate_requires_opl_studio_runtime"
  },
  "customization": {
    "default_pinned_panel_ids": [
      "applications",
      "runtime",
      "materials",
      "workspace"
    ],
    "default_unpinned_panel_ids": [
      "schedules",
      "opl-flow",
      "teams",
      "superagent"
    ],
    "preference_identity": "registered_sidebar_panel_id",
    "user_override_precedes_default": true,
    "persistence": "current_carrier_local_profile",
    "new_panel_default": "unpinned",
    "more_visibility": "registered_unpinned_entries_only",
    "active_unpinned_panel": "mark_more_and_selected_menu_entry_without_auto_pin",
    "unpin_available_when_more_hidden": true
  }
};

export const appOwnedTranscriptExport = {
  scope: "current_conversation_transcript_only",
  history_loading_policy: "load_all_pages_before_export",
  incomplete_history_policy: "explicit_error_no_partial_export",
  silent_truncation_allowed: false,
  shareable_roles: ["user", "assistant"],
  shareable_message_types: ["text"],
  excluded_content: [
    "system_messages",
    "hidden_messages",
    "tool_calls",
    "runtime_events",
    "provider_payloads",
    "receipts",
  ],
  default_format: "markdown",
  allowed_formats: ["markdown", "json"],
  strict_json_document_fields: ["title", "exported_at", "messages", "redacted"],
  strict_json_message_fields: ["role", "content"],
  redaction_required: true,
  explicit_directory_required: true,
  explicit_filename_required: true,
  filename_extension_follows_format: true,
  errors_visible: true,
  workspace_bundle_authorized: false,
};

export const appOwnedRightContextInspectorPolicy = {
  compatibility_name: "right_context_inspector",
  product_role: "on_demand_advanced_workspace_and_task_evidence_host",
  placement: "right_or_mobile_overlay",
  surface_kind: "on_demand_workspace_surface",
  default_state: "closed",
  default_third_column_visible: false,
  opens_on_user_or_task_request_only: true,
  chat_canvas_remains_primary: true,
  scope: "selected_workspace_and_conversation",
  toggle_ownership: {
    visible_toggle_count_per_viewport_state: 1,
    collapsed_owner: "conversation_header",
    expanded_owner: "workspace_panel_header",
    global_titlebar_duplicate_allowed: false,
    floating_handle_duplicate_allowed: false,
  },
  workspace_surface: {
    id: "files_changes",
    label: "Files / Changes",
    default_state: "closed",
    opens_when: [
      "user_requests_files_or_changes",
      "task_requires_workspace_inspection",
    ],
  },
  preview_surface: {
    id: "preview",
    independent: true,
    default_state: "closed",
    opens_for: ["artifact", "file", "url", "result"],
  },
  review_surface: {
    host_surface: "existing_files_changes_diff_surface",
    default_state: "closed",
    opens_on_user_request: true,
    review_targets: ["uncommitted", "base_branch", "commit", "custom"],
    delivery_modes: ["inline", "detached"],
    default_section: "unstaged",
    sections: ["unstaged", "staged", "commit", "branch", "last_turn"],
    capabilities: [
      "pull_request_context",
      "inline_comments",
      "stage",
      "commit",
      "push",
    ],
    pull_request_context_dependency: "gh",
    pull_request_context_unavailable_policy: "show_explicit_unavailable_state",
    git_authority: "existing_codex_git_integration",
    shell_role: "thin_adapter_only",
    duplicate_git_store_allowed: false,
    legacy_equal_weight_review_tab_allowed: false,
  },
  on_demand_task_tools: {
    terminal: {
      entry_points: ["environment", "task_need"],
      default_state: "closed",
    },
    browser: {
      entry_points: ["environment", "task_need"],
      default_state: "closed",
    },
  },
  equal_weight_tool_taxonomy_allowed: false,
  legacy_taxonomy_ids_forbidden: [
    "review",
    "terminal",
    "browser",
    "files",
    "artifacts",
    "runtime",
    "actions",
    "memory",
  ],
  runtime_duplicate_allowed: false,
  environment_popover_ref:
    "interaction_baseline.context_surfaces.environment_popover",
};

export const appOwnedRightContextInspectorForbiddenOwners = [
  "runtime truth",
  "domain truth",
  "artifact body",
  "memory body",
  "backend selection authority",
];

export const appOwnedSendFailureInputPolicy = {
  must_preserve_send_scoped_local_inputs: true,
  failure_scopes: [
    "conversation_creation",
    "initial_message_send",
    "in_conversation_send",
  ],
  preserved_inputs: ["prompt", "attachments"],
  success_consumption_policy: "clear_only_the_accepted_send_snapshot",
  failure_restore_policy:
    "restore_failed_send_snapshot_to_the_current_composer",
  concurrent_edit_merge_policy:
    "prepend_failed_prompt_before_post_submit_user_input_without_overwriting_it_and_union_attachments_by_path",
  initial_message_handoff_policy:
    "consume_single_attempt_storage_before_send_and_restore_to_composer_on_failure",
};

export const appOwnedCodexSubagentActivityPolicy = {
  feature_id: "B0-11",
  product_role: "read_only_delegated_execution_projection",
  source:
    "existing_codex_acp_tool_call_metadata_and_single_codex_app_server_adapter",
  metadata_authority: {
    collaboration: "_meta.codex.collaboration",
    subagent: "_meta.codex.subagent",
  },
  state_mapping: {
    active_agent_states: ["pendingInit", "running"],
    done_agent_states: [
      "interrupted",
      "completed",
      "errored",
      "shutdown",
      "notFound",
    ],
    active_tool_call_statuses: ["pending", "in_progress"],
    done_tool_call_statuses: ["completed", "failed"],
    unknown_or_malformed: "generic_tool_call_fallback",
    canonical_child_thread_status_not_loaded_is_not_activity_state: true,
  },
  display: {
    groups: ["active", "done"],
    read_only: true,
    detail_fields: [
      "prompt",
      "message",
      "result",
      "model",
      "reasoning_effort",
      "agent_path",
      "thread_id",
    ],
    open_thread_action:
      "canonical_conversation_route_after_existing_projection_or_thread_read_materialization",
    open_failure_policy: "non_blocking_keep_current_conversation_usable",
  },
  forbidden_layers: [
    "second_app_server_client",
    "background_subagent_poller",
    "aionui_team_store",
    "shell_subagent_scheduler",
    "shell_owned_subagent_execution_authority",
    "bespoke_direct_subagent_control_buttons",
  ],
};

export const appOwnedSessionWorkspaceModel = {
  primary_unit: "session_backed_by_codex_thread_id",
  identity_authority: "codex_core_app_server_thread_id",
  project_affinity_states: ["unbound", "bound"],
  project_affinity_cardinality: "zero_or_one",
  projectless_session_semantics:
    "no_user_selected_project_affinity_not_no_runtime_cwd",
  projectless_detection:
    "explicit_project_id_absent_defines_unbound_identity_while_managed_scratch_recorded_cwd_including_user_documents_codex_and_user_codex_worktrees_never_creates_directory_group",
  recorded_cwd_role:
    "canonical_runtime_workspace_and_derived_directory_group_fallback_when_explicit_project_id_absent_and_not_managed_scratch",
  project_affinity_source: "opl_studio_versioned_ui_metadata_keyed_by_canonical_thread_id",
  project_affinity_role:
    "explicit_project_id_wins_for_sidebar_grouping_non_managed_scratch_recorded_cwd_only_supplies_derived_directory_group",
  managed_scratch_presentation:
    "user_documents_codex_and_user_codex_worktrees_subtrees_preserve_recorded_cwd_and_render_unbound_without_leaf_directory_project_groups",
  workspace_binding_role:
    "new_session_initial_cwd_and_explicit_project_affinity_assignment_are_distinct",
  workspace_path_projection: {
    picker_result: "host_path_and_canonical_runtime_path",
    host_path_role: "native_picker_display_only_not_conversation_payload",
    runtime_path_role:
      "canonical_new_session_cwd_recent_workspace_value_and_backend_payload",
    windows_projection: "opl_linux_distribution_bound_wslpath",
    non_windows_projection: "host_path_equals_runtime_path",
    native_windows_backend_fallback_allowed: false,
    generic_local_picker_projection_allowed: false,
  },
  runtime_pwd_role:
    "turn_cwd_or_command_pwd_execution_context_not_persisted_as_project_affinity",
  turn_cwd_override_allowed: true,
  writable_roots_role:
    "sandbox_permission_surface_independent_of_project_affinity",
  core_workspace_application:
    "thread_resume_or_turn_start_cwd_records_runtime_workspace_only",
  runtime_pwd_changes_project_affinity: false,
  project_affinity_changes_writable_roots: false,
  project_adoption_transition:
    "unbound_to_bound_once_via_versioned_ui_metadata_assignment",
  bound_project_reassignment: "not_exposed",
  workspace_owns_session: false,
  workspace_owns_context: false,
  workspace_owns_artifacts: false,
  workspace_group_cascade_session_delete_allowed: false,
};

export const appOwnedExplicitSessionInputPolicy = {
  scope: "current_session_composer",
  surfaces: [
    "attachments",
    "local_file_picker",
    "local_directory_picker",
    "paste",
    "drop",
    "/open",
  ],
  selection_scope: "any_user_selected_local_file_or_directory",
  workspace_required: false,
  access_authority: "codex_permission_approval_and_sandbox_only",
  shell_extra_path_authorization_allowed: false,
  user_initiated_only: true,
  workspace_preload_allowed: false,
  workspace_scoped_persistence_allowed: false,
  implicit_workspace_context_injection_allowed: false,
  composer_consumption: "current_send_only",
  composer_persistence_after_send: "none",
  workspace_readiness_boundary: {
    gates: ["project_selection", "opl_workspace_controls"],
    plain_local_conversation_requires_workspace_root: false,
    send_scoped_local_file_inputs_require_workspace_root: false,
    agent_package_workspace_requirement_policy:
      "package_manifest_declared_workspace_or_managed_target_only",
    ordinary_codex_conversation_independent_of_agent_package_readiness: true,
    codex_and_model_prerequisites_unchanged: true,
  },
};

export const appOwnedUnifiedContextMenu = {
  trigger: "+",
  placement: "composer_leading_action",
  trigger_dispatch_policy:
    "always_open_palette_never_directly_invoke_file_picker",
  direct_file_picker_fallback_allowed: false,
  shared_desktop_mobile_content: true,
  presentation: "searchable_grouped_scrollable_capability_palette",
  searchable: true,
  search_field_policy:
    "visible_top_field_filters_name_description_and_aliases",
  keyboard_navigation: true,
  keyboard_commands: ["ArrowDown", "ArrowUp", "Home", "End", "Enter", "Escape"],
  escape_focus_return: "plus_trigger",
  query_fields: ["localized_name", "localized_description", "aliases"],
  desktop_panel_width_policy: "match_composer_outer_width",
  desktop_panel_max_width_px: 736,
  desktop_panel_alignment: "above_composer_with_outer_edges_aligned",
  mobile_panel_policy: "viewport_bounded_sheet_with_safe_area",
  item_content_policy:
    "stable_icon_slot_localized_name_and_optional_localized_description",
  group_heading_policy: "localized_heading_for_each_rendered_group",
  viewport_policy: "bounded_height_with_internal_scroll_and_no_composer_overlap",
  scroll_region_policy:
    "single_internal_vertical_scroll_region_with_stable_scrollbar_gutter",
  empty_state_policy:
    "keep_real_local_input_actions_visible_and_never_fabricate_capabilities",
  capability_catalog_empty_policy:
    "open_palette_with_local_inputs_and_truthful_management_fallbacks",
  groups: [
    {
      id: "local_inputs",
      scope: "current_send_only",
      source: "user_selected_local_paths",
      surface_actions: {
        home_new_session: ["attach_file", "attach_folder"],
        existing_conversation: ["attach_file", "attach_folder"],
      },
    },
    {
      id: "agent_packages",
      scope: "new_session_configuration_or_existing_turn_invocation",
      label_i18n: {
        "zh-CN": "OPL 标准智能体",
        "en-US": "OPL standard agents",
      },
      source_ref:
        "app_state.agent_packages.directory.entries",
      catalog_membership_source_ref:
        "app_state.agent_packages.directory.entries",
      opl_standard_agent_membership_policy: appOwnedOplStandardAgentMembershipPolicy,
      status_source_ref: "app_state.agent_packages.status_index.packages[]",
      catalog_order_policy:
        "home_shortcut_preferences_sort_order_then_localized_display_name",
      home_shortcut_independence_policy:
        "render_the_complete_opl_standard_agent_catalog_regardless_of_home_shortcut_visibility_or_order",
      availability_policy:
        "render_only_membership_matches_and_join_by_package_id_for_fresh_readiness_without_app_allowlist",
      action_policy:
        "render_only_directory_available_actions_and_recommended_action_ref",
      unknown_standard_agent_policy:
        "include_unknown_package_ids_only_when_they_match_opl_standard_agent_membership",
      existing_session_rebinding_allowed: false,
      existing_conversation_invocation_policy:
        "invoke_selected_standard_agent_for_current_turn_without_rebinding_the_codex_thread",
      surface_actions: {
        home_new_session: ["select_new_session_agent_package"],
        existing_conversation: ["invoke_agent_package_for_current_turn"],
      },
    },
    {
      id: "opl_capabilities",
      scope: "current_turn_invocation_only",
      label_i18n: {
        "zh-CN": "OPL 能力",
        "en-US": "OPL capabilities",
      },
      source_ref:
        "app_state.agent_packages.directory.entries + ordinary_capability_selector_policy",
      membership_policy:
        "official_OPL_non_standard_agent_packages_with_enabled_required_skills_projected_by_the_active_adapter",
      package_entry_cardinality:
        "one_shortcut_per_package_using_first_enabled_required_skill",
      duplicate_package_entries_for_multiple_required_skills: false,
      availability_policy:
        "render_only_owner_or_carrier_projected_skill_matches_without_app_package_allowlist",
      activation_policy:
        "skill_injection_for_current_turn_only_no_package_activation_or_lifecycle_mutation",
      thread_ownership_policy:
        "does_not_change_codex_thread_agent_identity_or_create_a_second_scheduler",
      existing_session_rebinding_allowed: false,
      surface_actions: {
        home_new_session: ["invoke_opl_capability_for_current_turn"],
        existing_conversation: ["invoke_opl_capability_for_current_turn"],
      },
    },
    {
      id: "skills",
      scope: "surface_specific_configuration_or_invocation",
      source_ref: "ordinary_capability_selector_policy",
      availability_policy:
        "show_owner_or_carrier_projected_skills_without_an_agent_then_scope_to_the_selected_agent_package_projection",
      agent_owned_skill_deduplication_policy:
        "on_home_new_session_exclude_required_skill_ids_owned_by_rendered_professional_agents_from_the_standalone_skills_group",
      existing_session_rebinding_allowed: false,
      surface_actions: {
        home_new_session: ["configure_new_session_scoped_skill"],
        existing_conversation: ["invoke_loaded_owner_or_carrier_projected_skill"],
      },
    },
    {
      id: "session_modes",
      scope: "active_session_mode_only",
      source_ref: "active_adapter.session_modes",
      availability_policy:
        "hide_group_when_no_adapter_reported_nonduplicate_mode_is_available",
      mode_deduplication_policy: "exclude_permission_access_equivalent_modes",
      surface_actions: {
        home_new_session: ["select_active_adapter_reported_mode"],
        existing_conversation: ["select_active_adapter_reported_mode"],
      },
    },
  ],
  interactive_mini_app_policy: {
    selection_surface: "current_thread_workspace_mini_app_switcher",
    management_surface: "/apps",
    composer_group_allowed: false,
    connection_status_surface: "host_and_application_management",
    raw_mcp_server_or_provider_id_visible: false,
  },
  selected_context_presentation: {
    workspace_or_initial_cwd: "not_rendered_palette_context_bar_owned",
    attachments: "existing_send_scoped_attachment_chips",
    agent_packages_skills_modes_and_connections:
      "compact_session_context_chips_only_when_selected",
  },
  surface_behavior: {
    home_new_session:
      "configure_only_real_new_session_capabilities_supported_by_the_active_adapter",
    existing_conversation:
      "attach_local_inputs_invoke_loaded_skills_change_adapter_reported_nonduplicate_modes_without_rebinding;_open_interactive_mini_apps_from_the_current_thread_workspace_switcher",
    settings_route_policy:
      "management_entries_are_explicit_fallbacks_not_fake_session_selection",
  },
  authority_policy:
    "render_only_real_picker_actions_owner_or_carrier_projected_skills_and_non_forbidden_configured_session_connections_supported_by_the_active_adapter",
  forbidden_entries: [
    "project_object",
    "workspace_or_initial_cwd",
    "backend",
    "provider",
    "team",
    "raw_mcp",
    "arbitrary_skills",
    "unavailable_or_synthetic_plugins",
  ],
};
