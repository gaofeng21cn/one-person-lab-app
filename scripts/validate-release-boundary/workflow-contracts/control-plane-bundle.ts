import {
  exactObject,
  failIf,
  hasStableMutationMutex,
  workflowJobs,
  needsExactly,
  parseWorkflow,
  reportFailure,
  sameJson,
  validateReusableCall,
} from './report.ts';
import { exactReadPermissions } from './workflow-policy.ts';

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
    !sealStandardIdentity ||
      !needsExactly(sealStandardIdentity, ['freeze', 'standard-build']) ||
      !exactObject(sealStandardIdentity.permissions, exactReadPermissions) ||
      !Array.isArray(sealStandardIdentity.steps),
    'seal-standard-identity must bind the signed build to one immutable read-only identity',
  );
  failures += failIf(
    id,
    Boolean(bundleJobs['standard-qualification']),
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

  const standardJobs = workflowJobs(standard.workflow);
  failures += failIf(
    id,
    Boolean(standardJobs['nightly-terminal']),
    'Standard publisher must admit only Stable or Manual Preview checkpoints and expose no scheduled Nightly terminal',
  );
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
      !String(standardJobs['remote-digest-verify']?.if ?? '').includes("needs.restore.outputs.channel != 'stable'"),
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
  const originalFullCohortDownload = fullJobs['materialize-full-build']?.steps?.find(
    (step: Record<string, unknown>) => step.name === 'Download original Full build cohort identity',
  );
  failures += failIf(
    id,
    restoreStandard?.outputs?.full_artifact_producer_run_id !== '${{ steps.operation.outputs.full_artifact_producer_run_id }}' ||
      originalFullCohortDownload?.with?.['run-id'] !== '${{ needs.restore-standard.outputs.full_artifact_producer_run_id }}',
    'Full checkpoint recovery must derive the original artifact producer run from its Bundle-bound build receipt',
  );
  if (fullJobs['full-qualification']) {
    const fullQualification = fullJobs['full-qualification'];
    failures += failIf(
      id,
      fullQualification['runs-on'] !== '${{ needs.restore-standard.outputs.macos_release_runner }}' ||
      fullQualification.uses !== undefined ||
      !needsExactly(fullQualification, ['restore-standard', 'full-build', 'materialize-full-build']) ||
      !exactObject(fullQualification.permissions, exactReadPermissions) ||
      !Array.isArray(fullQualification.steps),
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
  failures += failIf(id, Boolean(fullJobs['publish-full']) && fullJobs['publish-full'].environment !== 'release-stable', 'publish-full must use the release-stable environment');
  failures += failIf(id, !hasStableMutationMutex(fullJobs['publish-full']), 'publish-full must acquire the public mutation mutex only after Full qualification');
  return failures;
}
