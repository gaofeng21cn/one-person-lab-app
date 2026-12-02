const forbiddenKeys = new Set([
  'stable_release_state_machine',
  'cohort_prepare',
  'release_operator',
  'release_monitor',
  'gate_reuse',
  'publish_resume',
  'post_owner_receipt_fast_path',
  'broker_authority_gate',
  'promotion_saga',
  'attempt_ledger',
  'signed_mutation_authority',
]);
const forbiddenWorkflowValues = new Set([
  '.github/workflows/desktop-release.yml',
  '.github/workflows/desktop-release-promote.yml',
  '.github/workflows/desktop-release-full-addon.yml',
]);


type RetiredReleaseEntry = 'field' | 'writer workflow' | 'operator admission';

export function visitRetiredReleaseControlPlane(
  releaseContract: unknown,
  report: (kind: RetiredReleaseEntry, path: string) => void,
): void {
  const visit = (value: unknown, pathName = 'release_channel') => {
    if (Array.isArray(value)) {
      value.forEach((entry, index) => visit(entry, `${pathName}[${index}]`));
      return;
    }
    if (!value || typeof value !== 'object') return;
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      const entryPath = `${pathName}.${key}`;
      if (forbiddenKeys.has(key)) report('field', entryPath);
      if (typeof entry === 'string' && forbiddenWorkflowValues.has(entry)) {
        report('writer workflow', entryPath);
      }
      if (entry === 'release_operator_plan') report('operator admission', entryPath);
      visit(entry, entryPath);
    }
  };

  visit(releaseContract);
}

export function retiredReleaseControlPlaneViolations(releaseContract: unknown): string[] {
  const violations: string[] = [];
  visitRetiredReleaseControlPlane(releaseContract, (kind, path) => {
    violations.push(`retired ${kind} ${path}`);
  });
  return violations;
}
