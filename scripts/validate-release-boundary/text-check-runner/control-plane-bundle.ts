import {
  exactObject,
  failIf,
  hasStableMutationMutex,
  jobRuns,
  jobEvidenceText,
  workflowJobs,
  needsExactly,
  parseWorkflow,
  reportFailure,
  requireSubstrings,
  sameJson,
  validateReusableCall,
} from './report.ts';
import { exactReadPermissions } from './workflow-policy.ts';
import { retiredLiveAuthorityPattern, standardUpdaterOrLatest } from './mutation-policy.ts';

function validateReusablePermissionInheritance(
  id: string,
  name: string,
  workflow: Record<string, any>,
  inheritedMutationJobs: string[],
): number {
  let failures = failIf(
    id,
    workflow.permissions !== undefined,
    `${name} must inherit its caller permission ceiling so read-only Canary and Stable use the same graph`,
  );
  const mutationJobs = new Set(inheritedMutationJobs);
  for (const [jobId, job] of Object.entries(workflowJobs(workflow))) {
    if (mutationJobs.has(jobId)) {
      failures += failIf(
        id,
        job.permissions !== undefined,
        `${name}:${jobId} must inherit the admitted caller permission instead of statically requesting write`,
      );
      continue;
    }
    const expectedPermissions = name === 'bundle' && jobId === 'webui-qualify'
      ? { contents: 'read', actions: 'read', packages: 'read' }
      : name === 'bundle' && jobId === 'freeze'
        ? { ...exactReadPermissions, 'copilot-requests': 'write' }
        : exactReadPermissions;
    failures += failIf(
      id,
      !exactObject(job.permissions, expectedPermissions),
      jobId === 'webui-qualify'
        ? `${name}:${jobId} must remain packages:read for qualify-only`
        : `${name}:${jobId} must explicitly downgrade to contents:read/actions:read`,
    );
  }
  return failures;
}

export function validateReleaseBundleTopology(appRoot: string): number {
  const id = 'release_bundle_topology';
  const bundle = parseWorkflow(appRoot, '.github/workflows/_release-bundle.yml', id);
  const standard = parseWorkflow(appRoot, '.github/workflows/_release-standard-publish.yml', id);
  const full = parseWorkflow(appRoot, '.github/workflows/_release-full-addon.yml', id);
  if (!bundle || !standard || !full) return [bundle, standard, full].filter((value) => !value).length;

  let failures = 0;
  for (const [name, parsed] of Object.entries({ bundle, standard, full })) {
    failures += failIf(id, !sameJson(Object.keys(parsed.workflow.on ?? {}), ['workflow_call']), `${name} workflow must expose only workflow_call`);
    failures += failIf(id, retiredLiveAuthorityPattern.test(parsed.text), `${name} workflow still depends on retired broker/session/lease authority`);
    failures += failIf(
      id,
      parsed.workflow.on?.workflow_call?.inputs?.mode !== undefined || Boolean(parsed.workflow.jobs?.['startup-canary']),
      `${name} workflow must not retain the retired reusable Canary control plane`,
    );
  }
  failures += validateReusablePermissionInheritance(id, 'bundle', bundle.workflow, ['publish-standard']);
  failures += validateReusablePermissionInheritance(id, 'standard', standard.workflow, ['publish-standard-nonlatest', 'activate-latest']);
  failures += validateReusablePermissionInheritance(id, 'full', full.workflow, ['publish-full']);

  const bundleJobs = workflowJobs(bundle.workflow);
  failures += failIf(
    id,
    !sameJson(Object.keys(bundleJobs), [
      'resolve-platform-matrix', 'admission', 'freeze', 'webui-source-authority', 'webui-qualify',
      'prebuild-desktop-platforms', 'prepare-standard-vm-inputs', 'standard-build', 'seal-standard-identity',
      'full-candidate', 'standard-clean-vm-qualification', 'checkpoint-standard', 'publish-standard',
    ]),
    'Bundle jobs must contain only the single Desktop Standard publication topology',
  );
  failures += failIf(id, bundle.workflow.on?.workflow_call?.inputs?.operation?.default !== 'standard', 'Bundle workflow operation must be standard');
  failures += failIf(
    id,
    !bundle.text.includes('stable:stable|preview:preview') || /nightly:nightly|resolveNightlyReleaseVersion|nightly-operation-request/.test(bundle.text),
    'Bundle execute mode must admit Stable or Manual Preview while excluding scheduled Nightly allocation',
  );
  for (const [jobId, command] of [
    ['freeze', 'release-bundle-cli.ts freeze'],
    ['checkpoint-standard', 'release-bundle-cli.ts build'],
    ['checkpoint-standard', 'release-bundle-cli.ts checkpoint export'],
  ]) {
    failures += failIf(id, !jobRuns(bundleJobs[jobId]).includes(command), `_release-bundle.yml ${jobId} is missing ${command}`);
  }
  failures += validateReusableCall(id, bundleJobs, 'standard-build', './.github/workflows/_build-reusable.yml');
  failures += validateReusableCall(id, bundleJobs, 'webui-qualify', './.github/workflows/_release-webui-carrier.yml', { contents: 'read', actions: 'read', packages: 'read' });
  failures += validateReusableCall(id, bundleJobs, 'prebuild-desktop-platforms', './.github/workflows/build-manual.yml', exactReadPermissions);
  failures += validateReusableCall(id, bundleJobs, 'full-candidate', './.github/workflows/full-first-install-release.yml', exactReadPermissions);

  const prebuildDesktop = bundleJobs['prebuild-desktop-platforms'];
  failures += failIf(
    id,
    !prebuildDesktop || prebuildDesktop.with?.invocation_mode !== 'stable_app_build' ||
      prebuildDesktop.with?.platform_policy !== 'stable_desktop_additional' ||
      prebuildDesktop.with?.skip_code_quality !== true || prebuildDesktop.with?.non_blocking_prebuild !== true ||
      prebuildDesktop['continue-on-error'] !== undefined || !needsExactly(prebuildDesktop, ['freeze']) ||
      prebuildDesktop.secrets !== 'inherit',
    'prebuild-desktop-platforms must run non-blocking optional Desktop prebuilds after freeze with read-only permissions',
  );
  for (const standardJobId of ['standard-build', 'seal-standard-identity', 'standard-clean-vm-qualification', 'checkpoint-standard', 'publish-standard']) {
    const needsRaw = bundleJobs[standardJobId]?.needs;
    const needsList = Array.isArray(needsRaw) ? needsRaw : typeof needsRaw === 'string' ? [needsRaw] : [];
    failures += failIf(
      id,
      needsList.includes('prebuild-desktop-platforms'),
      `Bundle:${standardJobId} must not depend on non-blocking prebuild-desktop-platforms`,
    );
  }
  const reusableBuild = parseWorkflow(appRoot, '.github/workflows/_build-reusable.yml', id);
  const reusableJobs = reusableBuild ? workflowJobs(reusableBuild.workflow) : {};
  for (const innerJobId of ['prepare-studio-wsl-host', 'build', 'build-summary']) {
    failures += failIf(
      id,
      reusableJobs[innerJobId]?.['continue-on-error'] !== '${{ inputs.non_blocking_prebuild }}',
      `_build-reusable.yml:${innerJobId} must bind continue-on-error to inputs.non_blocking_prebuild`,
    );
  }

  const webuiQualify = bundleJobs['webui-qualify'];
  failures += failIf(
    id,
    !webuiQualify || webuiQualify.with?.mode !== 'qualify-only' || webuiQualify.with?.authority_mode !== 'independent_stable' ||
      webuiQualify['continue-on-error'] !== undefined || !needsExactly(webuiQualify, ['freeze', 'webui-source-authority']) || webuiQualify.secrets !== 'inherit',
    'webui-qualify must run qualify-only after freeze without GHCR write',
  );
  const webuiBuilder = parseWorkflow(appRoot, '.github/workflows/_release-webui-carrier.yml', id);
  const webuiBuild = webuiBuilder?.workflow?.jobs?.['build-and-qualify'];
  const webuiReceipt = webuiBuilder?.workflow?.jobs?.['qualify-receipt'];
  failures += failIf(
    id,
    !webuiBuild || webuiBuild['continue-on-error'] !== "${{ inputs.mode == 'qualify-only' }}" ||
      !webuiReceipt || webuiReceipt.if !== "${{ always() && inputs.mode == 'qualify-only' }}" || !needsExactly(webuiReceipt, ['build-and-qualify']),
    'qualify-only WebUI isolation must continue-on-error on the inner builder and emit an explicit receipt',
  );

  const fullCandidate = bundleJobs['full-candidate'];
  failures += failIf(
    id,
    !fullCandidate || fullCandidate.with?.candidate_only !== true || fullCandidate.with?.upload_full_package_artifact !== true ||
      Boolean(fullCandidate.with?.target_standard_release_id) || fullCandidate['continue-on-error'] !== undefined ||
      fullCandidate.if !== "${{ always() && inputs.include_full && inputs.channel == 'stable' && needs.freeze.result == 'success' && needs.seal-standard-identity.result == 'success' }}" ||
      !needsExactly(fullCandidate, ['freeze', 'seal-standard-identity']) || fullCandidate.secrets !== 'inherit',
    'legacy full-candidate must run only when explicitly requested and build signed bytes after Standard identity without public Release mutation',
  );
  const candidateBuilder = parseWorkflow(appRoot, '.github/workflows/full-first-install-release.yml', id);
  const candidateJob = candidateBuilder?.workflow?.jobs?.['full-first-install'];
  failures += failIf(
    id,
    !candidateJob || candidateJob['continue-on-error'] !== '${{ inputs.candidate_only }}' ||
      candidateJob['runs-on'] !== "${{ vars.OPL_FULL_BUILD_RUNNER == 'macos-15-xlarge' && 'macos-15-xlarge' || inputs.macos_release_runner || 'macos-latest' }}" ||
      !Array.isArray(candidateJob.steps),
    'candidate-only Full isolation must continue-on-error on the regular inner builder, not the reusable caller',
  );

  const sealStandardIdentity = bundleJobs['seal-standard-identity'];
  failures += failIf(
    id,
    !sealStandardIdentity || !needsExactly(sealStandardIdentity, ['freeze', 'standard-build']) ||
      !exactObject(sealStandardIdentity.permissions, exactReadPermissions) || !Array.isArray(sealStandardIdentity.steps) ||
      !jobRuns(sealStandardIdentity).includes('bind-standard-release-track.ts') || !jobRuns(sealStandardIdentity).includes('standard_identity_sha256'),
    'seal-standard-identity must bind the signed build to one immutable read-only identity',
  );
  failures += failIf(
    id,
    Boolean(bundleJobs['standard-qualification']) || /(?:\bopl\s+release|release-bundle-cli\.ts)\s+verify\b/.test(jobRuns(bundleJobs['checkpoint-standard'])),
    'Bundle publication must consume sealed identity without reintroducing the retired inline qualification gate',
  );
  failures += validateReusableCall(id, bundleJobs, 'standard-clean-vm-qualification', './.github/workflows/opl-first-run-vm.yml', exactReadPermissions);

  const standardCleanVm = bundleJobs['standard-clean-vm-qualification'];
  failures += failIf(
    id,
    !standardCleanVm || !needsExactly(standardCleanVm, ['freeze', 'seal-standard-identity', 'prepare-standard-vm-inputs']) ||
      standardCleanVm.if !== "${{ always() && inputs.channel == 'stable' && needs.freeze.result == 'success' && needs.seal-standard-identity.result == 'success' }}" ||
      Object.prototype.hasOwnProperty.call(standardCleanVm, 'continue-on-error') ||
      standardCleanVm.with?.release_artifact_name !== '${{ needs.seal-standard-identity.outputs.standard_vm_artifact_name }}' ||
      standardCleanVm.with?.release_artifact_run_id !== '${{ needs.seal-standard-identity.outputs.standard_artifact_run_id }}' ||
      standardCleanVm.with?.package_profile !== 'standard' || standardCleanVm.with?.diagnostic_scope !== 'release_gate' ||
      standardCleanVm.with?.require_macos_gatekeeper !== true || standardCleanVm.secrets !== 'inherit',
    'Standard clean-install qualification must consume the exact sealed candidate before publication',
  );
  failures += validateReusableCall(id, bundleJobs, 'publish-standard', './.github/workflows/_release-standard-publish.yml');
  failures += failIf(id, !hasStableMutationMutex(bundleJobs['publish-standard']), 'publish-standard must acquire the public mutation mutex after build and qualification');
  failures += failIf(
    id,
    !needsExactly(bundleJobs['checkpoint-standard'], ['admission', 'freeze', 'seal-standard-identity', 'standard-clean-vm-qualification']) ||
      !needsExactly(bundleJobs['publish-standard'], ['freeze', 'checkpoint-standard']),
    'Standard checkpoint must require protected clean-VM qualification before publication',
  );
  failures += failIf(id, /(?:\bopl\s+release|release-bundle-cli\.ts)\s+(?:publish|reconcile|status)\b/.test(bundle.text), '_release-bundle.yml must delegate publish/reconcile/status to Standard publish');

  const standardJobs = workflowJobs(standard.workflow);
  failures += failIf(
    id,
    Boolean(standardJobs['nightly-terminal']) || !standard.text.includes('reason=unsupported_publication_channel') ||
      !standard.text.includes('preview)') || standard.text.includes('nightly)'),
    'Standard publisher must admit only Stable or Manual Preview checkpoints and expose no scheduled Nightly terminal',
  );
  failures += requireSubstrings(id, standard.text, ['release-bundle-cli.ts publish', 'release-bundle-cli.ts reconcile', 'release-bundle-cli.ts status'], '_release-standard-publish.yml is missing');
  failures += failIf(id, /(?:\bopl\s+release|release-bundle-cli\.ts)\s+(?:freeze|build|verify)\b/.test(standard.text), '_release-standard-publish.yml must not rebuild or reverify Bundle bytes');
  for (const jobId of ['updater-upgrade-qualification', 'updater-upgrade-qualification-highest', 'homebrew-standard-vm']) {
    failures += failIf(id, Boolean(standardJobs[jobId]), `_release-standard-publish.yml must not restore retired inline VM job ${jobId}`);
  }
  for (const jobId of ['publish-standard-nonlatest', 'activate-latest']) {
    failures += failIf(id, !standardJobs[jobId], `_release-standard-publish.yml is missing ${jobId}`);
  }
  for (const jobId of ['publish-homebrew-standard', 'homebrew-standard-readback']) {
    failures += failIf(id, Boolean(standardJobs[jobId]), `_release-standard-publish.yml must not retain blocking Homebrew job ${jobId}`);
  }
  failures += failIf(
    id,
    !needsExactly(standardJobs['activate-latest'], ['restore', 'remote-digest-verify']) ||
      !String(standardJobs['activate-latest']?.if ?? '').includes("needs.restore.outputs.channel != 'stable'") ||
      !String(standardJobs['remote-digest-verify']?.if ?? '').includes("needs.restore.outputs.channel != 'stable'") ||
      !jobEvidenceText(standardJobs['publish-standard-nonlatest']).includes('Read back exact remote Standard digests') ||
      !jobEvidenceText(standardJobs['publish-standard-nonlatest']).includes('Activate Latest after exact remote parity') ||
      !jobRuns(standardJobs['publish-standard-nonlatest']).includes('homebrew-standard-handoff.json') ||
      /OPL_HOMEBREW_TAP_TOKEN|git -C tap-source push/.test(standard.text),
    'Standard Release and Latest must emit a handoff without depending on or writing Homebrew',
  );
  for (const [jobId, expectedEnvironment] of Object.entries({
    'publish-standard-nonlatest': "${{ needs.restore.outputs.channel == 'stable' && 'release-stable' || 'release-preview' }}",
    'activate-latest': 'release-preview-latest',
  })) {
    const job = standardJobs[jobId];
    failures += failIf(id, Boolean(job) && job.environment !== expectedEnvironment, `${jobId} must select the exact Stable or protected Preview environment`);
  }

  const fullJobs = workflowJobs(full.workflow);
  failures += failIf(id, full.workflow.on?.workflow_call?.inputs?.operation?.default !== 'append_full', 'Full add-on workflow operation must be append_full');
  for (const jobId of ['restore-standard', 'full-build', 'full-qualification', 'full-clean-vm-qualification', 'checkpoint-full', 'publish-full', 'publish-homebrew-full']) {
    failures += failIf(id, !fullJobs[jobId], `_release-full-addon.yml is missing ${jobId}`);
  }
  for (const jobId of ['homebrew-full-vm', 'homebrew-full-readback']) {
    failures += failIf(id, Boolean(fullJobs[jobId]), `_release-full-addon.yml must not retain ${jobId}`);
  }
  failures += validateReusableCall(id, fullJobs, 'publish-homebrew-full', './.github/workflows/_release-homebrew-full-publish.yml', exactReadPermissions);
  failures += failIf(
    id,
    !needsExactly(fullJobs['publish-homebrew-full'], ['publish-full']) || fullJobs['publish-homebrew-full']?.secrets !== 'inherit',
    'Full owner must publish Homebrew Full through the existing reusable after publish-full',
  );
  if (fullJobs['full-build']) {
    failures += validateReusableCall(id, fullJobs, 'full-build', './.github/workflows/full-first-install-release.yml', exactReadPermissions);
  }

  const restoreStandard = fullJobs['restore-standard'];
  const restoreStandardRuns = jobRuns(restoreStandard);
  const originalFullCohortDownload = fullJobs['materialize-full-build']?.steps?.find(
    (step: Record<string, unknown>) => step.name === 'Download original Full build cohort identity',
  );
  failures += failIf(
    id,
    restoreStandard?.outputs?.full_artifact_producer_run_id !== '${{ steps.operation.outputs.full_artifact_producer_run_id }}' ||
      ['opl_release_bundle_executor_receipt.v1', '.bundle_digest == $bundle', '.track == "full"', '.release_operation == "append_full"', 'A completed Full build checkpoint must contain its executor receipt']
        .some((needle) => !restoreStandardRuns.includes(needle)) ||
      originalFullCohortDownload?.with?.['run-id'] !== '${{ needs.restore-standard.outputs.full_artifact_producer_run_id }}',
    'Full checkpoint recovery must derive the original artifact producer run from its Bundle-bound build receipt',
  );
  if (fullJobs['full-qualification']) {
    const fullQualification = fullJobs['full-qualification'];
    const qualificationRuns = jobRuns(fullQualification);
    failures += failIf(
      id,
      fullQualification['runs-on'] !== '${{ needs.restore-standard.outputs.macos_release_runner }}' ||
        fullQualification.uses !== undefined ||
        !needsExactly(fullQualification, ['restore-standard', 'full-build', 'materialize-full-build']) ||
        !exactObject(fullQualification.permissions, exactReadPermissions) || !Array.isArray(fullQualification.steps) ||
        ['hdiutil attach "$dmg_path" -nobrowse -readonly', 'codesign --verify --deep --strict', 'xcrun stapler validate', 'spctl --assess', 'opl_app_hosted_full_core_qualification.v1']
          .some((needle) => !qualificationRuns.includes(needle)) ||
        /opl-first-run-vm|tart\\b/i.test(qualificationRuns),
      'full-qualification must perform the exact read-only Full package trust checks on the selected ARM Mac',
    );
  }
  failures += validateReusableCall(id, fullJobs, 'full-clean-vm-qualification', './.github/workflows/opl-first-run-vm.yml', exactReadPermissions);
  const fullCleanVm = fullJobs['full-clean-vm-qualification'];
  failures += failIf(
    id,
    !fullCleanVm || !needsExactly(fullCleanVm, ['restore-standard', 'full-build', 'materialize-full-build']) ||
      fullCleanVm.with?.release_artifact_run_id !== '${{ needs.materialize-full-build.outputs.artifact_producer_run_id || github.run_id }}' ||
      fullCleanVm.with?.verification_app_ref !== '${{ inputs.verification_app_ref || inputs.full_content_app_ref }}' ||
      fullCleanVm.with?.smoke_harness_ref !== '${{ inputs.smoke_harness_ref || inputs.full_content_shell_ref }}' ||
      fullCleanVm.with?.package_profile !== 'full' || fullCleanVm.with?.diagnostic_scope !== 'release_gate' ||
      fullCleanVm.with?.require_macos_gatekeeper !== true || fullCleanVm.secrets !== 'inherit',
    'Full clean-VM qualification must parallel hosted validation after a verified build and consume the exact original Full artifact run',
  );
  const checkpointFullRuns = jobRuns(fullJobs['checkpoint-full']);
  failures += failIf(
    id,
    ['--hosted-core-qualification "$hosted_receipt"', 'full-clean-vm-qualification-receipt.json', 'standard-clean-vm-qualification-receipt.json',
      "--arg source_artifact_run_id '${{ needs.materialize-full-build.outputs.artifact_producer_run_id || github.run_id }}'",
      '.qualification.source_artifact_run_id == $source_artifact_run_id']
      .some((needle) => !checkpointFullRuns.includes(needle)) || checkpointFullRuns.includes('--legacy-qualification'),
    'checkpoint-full must consume hosted Full trust plus Standard and Full protected clean-VM sidecars',
  );
  failures += failIf(id, Boolean(fullJobs['publish-full']) && fullJobs['publish-full'].environment !== 'release-stable', 'publish-full must use the release-stable environment');
  failures += failIf(id, !hasStableMutationMutex(fullJobs['publish-full']), 'publish-full must acquire the public mutation mutex only after Full qualification');
  failures += failIf(id, standardUpdaterOrLatest(full.text), 'append_full must not qualify Standard updater or activate Latest');
  failures += failIf(
    id,
    /update-homebrew-tap|OPL_HOMEBREW_TAP_TOKEN|tap-source|Casks\/one-person-lab\.rb|git\b[^\n]*\bpush\b/.test(full.text),
    'append_full must not directly mutate Homebrew or touch the Standard Cask',
  );
  failures += requireSubstrings(id, full.text, [
    'opl_homebrew_full_follower_handoff.v1', 'homebrew_modified:false', 'latest_modified:false',
    'completed_stage:"full_qualified"', 'qualification_receipt_sha256',
    'operation_control', 'operation_id', 'operation_started_at', 'operation_deadline_at',
  ], 'append_full handoff is missing');
  return failures;
}
