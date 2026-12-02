import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import {
  exactObject,
  failIf,
  workflowJobs,
  needsExactly,
  parseWorkflow,
  sameJson,
} from './report.ts';
import {
  exactReadPermissions,
  exactNightlyPublishPermissions,
  nightlyReleaseWorkflowPath,
  nightlyFollowupWorkflowPath,
} from './workflow-policy.ts';

export function validateNightlyReleaseTopology(appRoot: string): number {
  const id = 'nightly_release_topology';
  const release = parseWorkflow(appRoot, nightlyReleaseWorkflowPath, id);
  const followup = parseWorkflow(appRoot, nightlyFollowupWorkflowPath, id);
  if (!release || !followup) return [release, followup].filter((value) => !value).length;

  let failures = 0;
  const scheduledNightlyDispatchers = fs.readdirSync(path.join(appRoot, '.github/workflows'))
    .filter((name) => name.endsWith('.yml'))
    .filter((name) => {
      const workflow = parseYaml(fs.readFileSync(path.join(appRoot, '.github/workflows', name), 'utf8')) as Record<string, any>;
      return typeof workflow.name === 'string' && /nightly/i.test(workflow.name) && Object.prototype.hasOwnProperty.call(workflow.on ?? {}, 'schedule');
    })
    .sort();
  failures += failIf(id, !sameJson(scheduledNightlyDispatchers, ['release-nightly.yml']), 'Nightly must have exactly one scheduled dispatcher: release-nightly.yml');

  const releaseJobs = workflowJobs(release.workflow);
  const devInputs = release.workflow.on?.workflow_dispatch?.inputs ?? {};
  const devConfirm = devInputs.operator_confirmation;
  const controlRun = devInputs.opl_release_control_run_id;
  failures += failIf(
    id,
    !sameJson(Object.keys(release.workflow.on ?? {}).sort(), ['schedule', 'workflow_dispatch']) ||
      !sameJson(release.workflow.on?.schedule, [{ cron: '17 19 * * *' }]) ||
      !sameJson(Object.keys(devInputs), ['operator_confirmation', 'opl_release_control_run_id']) ||
      devConfirm?.required !== false || devConfirm?.type !== 'string' ||
      controlRun?.required !== false || controlRun?.type !== 'string' ||
      !exactObject(release.workflow.permissions, exactReadPermissions) ||
      !exactObject(release.workflow.concurrency, {
        group: "${{ github.event_name == 'schedule' && vars.OPL_RELEASE_CENTRAL_DAILY == 'true' && format('opl-standard-nightly-disabled-{0}', github.run_id) || 'opl-standard-nightly' }}",
        'cancel-in-progress': false,
      }) ||
      !sameJson(Object.keys(releaseJobs), ['admission', 'standard-build', 'qualify-and-publish']),
    'Nightly requires the local schedule, the controller correlation input, and explicit development validation on one Standard prerelease lane',
  );

  const { admission, 'standard-build': build, 'qualify-and-publish': publish } = releaseJobs;
  const preflight = admission?.steps?.find((step: Record<string, any>) => step.name === 'Check Nightly publication credential availability');
  failures += failIf(
    id,
    !admission ||
      admission.if !== "${{ github.event_name != 'schedule' || vars.OPL_RELEASE_CENTRAL_DAILY != 'true' }}" ||
      admission.environment !== "${{ github.ref == 'refs/heads/main' && 'release-stable' || null }}" ||
      !exactObject(admission.permissions, exactReadPermissions) ||
      preflight?.env?.NIGHTLY_PUBLISHER_CONFIGURED !== "${{ secrets.OPL_GITHUB_RELEASE_ADMIN_TOKEN != '' }}" ||
      !build || build.uses !== './.github/workflows/_build-reusable.yml' || !needsExactly(build, ['admission']) ||
      !exactObject(build.permissions, exactReadPermissions) || build.secrets !== undefined ||
      build.with?.require_macos_gatekeeper !== false ||
      ['release_bundle_digest', 'release_cohort_ref', 'operation'].some((key) => Object.prototype.hasOwnProperty.call(build.with ?? {}, key)) ||
      !publish || !needsExactly(publish, ['admission', 'standard-build']) ||
      publish.environment !== 'release-stable' || !exactObject(publish.permissions, exactNightlyPublishPermissions),
    'Nightly must check the shared App Release credential before building and use it for publication',
  );

  const followupJobs = workflowJobs(followup.workflow);
  const { 'publish-nightly-cask': homebrewJob, 'resolve-sample': resolve, 'sampled-standard-vm': vm } = followupJobs;
  const followupInputs = followup.workflow.on?.workflow_dispatch?.inputs ?? {};
  failures += failIf(
    id,
    !sameJson(Object.keys(followup.workflow.on ?? {}).sort(), ['workflow_dispatch', 'workflow_run']) ||
      !sameJson(followup.workflow.on?.workflow_run?.workflows, ['OPL Standard Nightly Release']) ||
      !sameJson(followup.workflow.on?.workflow_run?.types, ['completed']) ||
      !sameJson(Object.keys(followupInputs), ['operation', 'source_run_id', 'smoke_harness_ref', 'framework_executor_ref']) ||
      !sameJson(followupInputs.operation?.options, ['reconcile_homebrew', 'run_sampled_vm']) ||
      followupInputs.source_run_id?.required !== true || followupInputs.source_run_id?.type !== 'string' ||
      followupInputs.smoke_harness_ref?.required !== false || followupInputs.smoke_harness_ref?.type !== 'string' ||
      followupInputs.framework_executor_ref?.required !== false || followupInputs.framework_executor_ref?.type !== 'string' ||
      !exactObject(followup.workflow.permissions, exactReadPermissions) || followup.workflow.concurrency !== undefined ||
      !sameJson(Object.keys(followupJobs), ['publish-nightly-cask', 'resolve-sample', 'sampled-standard-vm']) ||
      !homebrewJob || homebrewJob.if !== "${{ (github.event_name == 'workflow_run' && github.event.workflow_run.conclusion == 'success') || (github.event_name == 'workflow_dispatch' && inputs.operation == 'reconcile_homebrew') }}" ||
      homebrewJob.environment !== 'release-nightly' || !exactObject(homebrewJob.permissions, exactReadPermissions) ||
      !resolve || resolve.if !== "${{ (github.event_name == 'workflow_run' && github.event.workflow_run.conclusion == 'success') || (github.event_name == 'workflow_dispatch' && inputs.operation == 'run_sampled_vm') }}" ||
      !exactObject(resolve.permissions, exactReadPermissions) ||
      !vm || vm.if !== "${{ needs.resolve-sample.outputs.sampled == 'true' }}" ||
      vm.uses !== './.github/workflows/opl-first-run-vm.yml' || !needsExactly(vm, ['resolve-sample']) ||
      !exactObject(vm.permissions, exactReadPermissions) || vm.with?.package_profile !== 'standard' ||
      vm.with?.framework_executor_ref !== "${{ inputs.framework_executor_ref || '' }}" ||
      vm.with?.require_macos_gatekeeper !== false ||
      ['release_bundle_digest', 'operation'].some((key) => Object.prototype.hasOwnProperty.call(vm.with ?? {}, key)),
    'Nightly follow-ups must expose one hub with mutually exclusive Homebrew and sampled VM lanes',
  );


  return failures;
}
