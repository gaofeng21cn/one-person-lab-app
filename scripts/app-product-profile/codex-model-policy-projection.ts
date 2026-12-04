type JsonObject = Record<string, any>;

export type CodexConfiguredDefault = {
  model: string;
  reasoning_effort: string;
};

export type CodexModelPolicyContractBundle = {
  productProfile: JsonObject;
};

function requireNonEmptyString(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`${label} must be a non-empty string`);
  }
  return value;
}

export function readCodexConfiguredDefault(productProfile: JsonObject): CodexConfiguredDefault {
  const configuredDefault = productProfile.codex?.auto_model_policy?.configured_default;
  return {
    model: requireNonEmptyString(configuredDefault?.model, 'codex.auto_model_policy.configured_default.model'),
    reasoning_effort: requireNonEmptyString(
      configuredDefault?.reasoning_effort,
      'codex.auto_model_policy.configured_default.reasoning_effort',
    ),
  };
}

function includeReasoningEffort(values: unknown, effort: string): string[] {
  const options = Array.isArray(values) ? values.filter((value): value is string => typeof value === 'string') : [];
  return options.includes(effort) ? options : [...options, effort];
}

function friendlyModelLabel(model: string): string {
  return model.replace(/^gpt-/i, 'GPT ').replaceAll('-', ' ');
}

export function projectCodexModelPolicyContracts(
  source: CodexModelPolicyContractBundle,
): CodexModelPolicyContractBundle {
  const bundle = structuredClone(source);
  const { productProfile } = bundle;
  const configuredDefault = readCodexConfiguredDefault(productProfile);
  const { model, reasoning_effort: reasoningEffort } = configuredDefault;
  const policy = productProfile.codex.auto_model_policy;
  const home = productProfile.gui.home;
  const display = home.codex_model_display_options;
  let visibleModel = display.visible_models.find((option: JsonObject) => option.id === model);
  if (!visibleModel) {
    const label = friendlyModelLabel(model);
    visibleModel = { id: model, label_zh: label, label_en: label };
    display.visible_models.unshift(visibleModel);
  }
  if (!policy.frontier_model_preference_order.includes(model)) {
    policy.frontier_model_preference_order.unshift(model);
  }
  const displayLabelZh = visibleModel?.label_zh ?? model;
  const displayLabelEn = visibleModel?.label_en ?? model;

  productProfile.codex.default_model = model;
  productProfile.codex.default_reasoning_effort = reasoningEffort;
  productProfile.default_session_profile.model = model;
  productProfile.default_session_profile.reasoning_effort = reasoningEffort;
  home.codex_default_model = model;
  home.codex_default_reasoning_effort = reasoningEffort;
  home.codex_home_model_status_label = displayLabelZh;
  home.codex_home_model_status_label_en = displayLabelEn;
  display.default_reasoning_effort = reasoningEffort;
  display.auto_option.catalog_unavailable_fallback_model = model;
  display.auto_option.catalog_unavailable_fallback_reasoning_effort = reasoningEffort;
  display.user_reasoning_effort_options = includeReasoningEffort(
    display.user_reasoning_effort_options,
    reasoningEffort,
  );
  policy.catalog_unavailable_fallback = configuredDefault;
  const agyOverrides: Record<string, string> = {};
  const agyAdmitted = Array.isArray(productProfile.agy?.admitted_models)
    ? productProfile.agy.admitted_models
    : [];
  for (const agyModel of agyAdmitted) {
    if (!agyModel || typeof agyModel.id !== 'string' || !agyModel.id.trim()) continue;
    if (!display.visible_models.some((option: JsonObject) => option.id === agyModel.id)) {
      display.visible_models.push({
        id: agyModel.id,
        label_zh: requireNonEmptyString(agyModel.label_zh, `agy.admitted_models(${agyModel.id}).label_zh`),
        label_en: requireNonEmptyString(agyModel.label_en, `agy.admitted_models(${agyModel.id}).label_en`),
      });
    }
    if (!policy.frontier_model_preference_order.includes(agyModel.id)) {
      policy.frontier_model_preference_order.push(agyModel.id);
    }
    const effort = requireNonEmptyString(
      agyModel.default_reasoning_effort ?? productProfile.agy?.default_reasoning_effort ?? 'xhigh',
      `agy.admitted_models(${agyModel.id}).default_reasoning_effort`,
    );
    display.user_reasoning_effort_options = includeReasoningEffort(
      display.user_reasoning_effort_options,
      effort,
    );
    agyOverrides[agyModel.id] = effort;
  }
  policy.known_model_reasoning_effort_overrides = {
    ...policy.known_model_reasoning_effort_overrides,
    ...agyOverrides,
    [model]: reasoningEffort,
  };

  return bundle;
}

export function assertCodexModelPolicyProjection(bundle: CodexModelPolicyContractBundle): void {
  const projected = projectCodexModelPolicyContracts(bundle);
  if (JSON.stringify(projected) !== JSON.stringify(bundle)) {
    throw new Error('Codex model policy projections are stale; run npm run codex:model-policy:sync');
  }
}
