import {
  exactObject,
  failIf,
  hasStableMutationMutex,
  requestsWritePermission,
  actionSteps,
  hasLocalStep,
  localActionUse,
  workflowJobs,
  needsExactly,
  parseWorkflow,
  reportFailure,
  sameJson,
} from './report.ts';
import {
  exactReadPermissions,
  exactStableEntryPermissions,
  stableReleaseControlRunner,
  stableFollowupWorkflowPath,
  stableFollowupActionPaths,
  desktopPlatformAddonWorkflowPath,
  isAuthorizedFullAddonFollowerWriteJob,
  isAuthorizedStableDesktopFollowupWriteJob,
  validateExactActionPins,
} from './workflow-policy.ts';

export function validateStableFollowupTopology(appRoot: string): number {
  const id = 'stable_followup_topology';
  const hub = parseWorkflow(appRoot, stableFollowupWorkflowPath, id);
  const actions = Object.fromEntries(
    Object.entries(stableFollowupActionPaths).map(([name, relativePath]) => [name, parseWorkflow(appRoot, relativePath, id)]),
  ) as Record<keyof typeof stableFollowupActionPaths, ReturnType<typeof parseWorkflow>>;
  const desktopPlatformAddon = parseWorkflow(appRoot, desktopPlatformAddonWorkflowPath, id);
  const missing = [hub, ...Object.values(actions), desktopPlatformAddon].filter((v) => !v).length;
  if (missing > 0 || !hub || !desktopPlatformAddon) return missing;

  let failures = 0;
  const triggers = hub.workflow.on ?? {};
  const dispatchInputs = triggers.workflow_dispatch?.inputs ?? {};
  const jobs = workflowJobs(hub.workflow);
  failures += failIf(
    id,
    !sameJson(Object.keys(triggers).sort(), ['workflow_call', 'workflow_dispatch', 'workflow_run']) ||
      !sameJson(triggers.workflow_run?.workflows, ['OPL Stable Release Bundle']) ||
      !sameJson(triggers.workflow_run?.types, ['completed']) ||
      !sameJson(Object.keys(dispatchInputs).sort(), [
        'desktop_artifact_run_id', 'desktop_platform', 'desktop_shell_ref',
        'expected_old_asset_digest', 'expected_old_asset_id', 'operation',
        'operator_confirmation', 'repair_source_commit', 'smoke_harness_ref', 'source_run_id',
      ]) ||
      !sameJson(dispatchInputs.operation?.options, [
        'reconcile_full_addon', 'reconcile_homebrew_standard', 'reconcile_homebrew_full',
        'reconcile_desktop_platform', 'repair_additive',
      ]) ||
      !exactObject(hub.workflow.permissions, exactReadPermissions) || hub.workflow.concurrency !== undefined ||
      !sameJson(Object.keys(jobs).sort(), [
        'admit', 'observe', 'publish-homebrew-full', 'publish-standard-cask', 'receipt',
        'reconcile-desktop-platforms', 'reconcile-full-addon', 'repair-additive', 'repair-admit',
        'resolve-homebrew-full', 'route',
      ]),
    'Stable follow-ups must expose one automatic/manual hub with only the five independent additive operations',
  );

  const { route, observe, 'publish-standard-cask': standard, 'resolve-homebrew-full': resolveFull, 'publish-homebrew-full': publishFull } = jobs;
  failures += failIf(
    id,
    !route ||
      route['runs-on'] !== stableReleaseControlRunner ||
      route['timeout-minutes'] !== 10 ||
      Object.prototype.hasOwnProperty.call(route, 'needs') ||
      requestsWritePermission(route.permissions),
    'Stable follow-up routing must be one read-only typed decision job',
  );
  failures += failIf(
    id,
    !observe || observe.if !== "${{ needs.route.outputs.observe == 'true' }}" || !needsExactly(observe, ['route']) ||
      !exactObject(observe.permissions, exactReadPermissions) || !hasLocalStep(observe, localActionUse(stableFollowupActionPaths.observe)) ||
      !standard || standard.if !== "${{ needs.route.outputs.homebrew_standard == 'true' }}" || !needsExactly(standard, ['route']) ||
      standard.environment !== 'release-stable' || !exactObject(standard.permissions, exactReadPermissions) ||
      !exactObject(standard.concurrency, { group: 'opl-homebrew-standard-${{ needs.route.outputs.source_run_id }}', 'cancel-in-progress': false }) ||
      !hasLocalStep(standard, localActionUse(stableFollowupActionPaths.homebrewStandard)) ||
      !resolveFull || resolveFull.if !== "${{ needs.route.outputs.homebrew_full == 'true' }}" || !needsExactly(resolveFull, ['route']) ||
      !exactObject(resolveFull.permissions, exactReadPermissions) || !hasLocalStep(resolveFull, localActionUse(stableFollowupActionPaths.homebrewFullHandoff)) ||
      !publishFull || !needsExactly(publishFull, ['resolve-homebrew-full']) ||
      publishFull.uses !== './.github/workflows/_release-homebrew-full-publish.yml' ||
      !exactObject(publishFull.permissions, exactReadPermissions) || publishFull.secrets !== 'inherit' ||
      Object.prototype.hasOwnProperty.call(publishFull, 'steps'),
    'Stable observation and Homebrew lanes must be mutually routed leaves with no second public entry',
  );
  failures += failIf(
    id,
    !isAuthorizedFullAddonFollowerWriteJob(stableFollowupWorkflowPath, 'reconcile-full-addon', jobs['reconcile-full-addon']),
    'Stable Full reconciliation must be one source-bound controller action',
  );
  failures += failIf(
    id,
    !isAuthorizedStableDesktopFollowupWriteJob(stableFollowupWorkflowPath, 'reconcile-desktop-platforms', jobs['reconcile-desktop-platforms']) ||
      !isAuthorizedStableDesktopFollowupWriteJob(stableFollowupWorkflowPath, 'repair-additive', jobs['repair-additive']),
    'Stable Desktop and additive repair writes must remain isolated protected leaves',
  );
  failures += failIf(
    id,
    jobs.admit?.if !== "${{ needs.route.outputs.desktop_platforms == 'true' }}" || !needsExactly(jobs.admit, ['route']) ||
      jobs['repair-admit']?.if !== "${{ needs.route.outputs.repair_additive == 'true' }}" || !needsExactly(jobs['repair-admit'], ['route']),
    'Stable Desktop and repair admission must be selected only by the typed router',
  );

  const { observe: observeAction, fullAddon: fullAddonAction, homebrewStandard: homebrewStandardAction, homebrewFullHandoff: homebrewFullAction } = actions;
  if ([observeAction, fullAddonAction, homebrewStandardAction, homebrewFullAction].some((a) => !a || a.workflow.runs?.using !== 'composite')) {
    failures += reportFailure(id, 'Every Stable follower implementation leaf must be a local composite action');
  } else {
    for (const [name, action] of Object.entries(actions)) {
      if (action) failures += validateExactActionPins(stableFollowupActionPaths[name as keyof typeof stableFollowupActionPaths], 'composite', actionSteps(action.workflow));
    }
  }

  const desktopAddonJobs = workflowJobs(desktopPlatformAddon.workflow);
  const { 'build-platform': desktopBuild, 'append-platform': desktopAppend, receipt: desktopReceipt } = desktopAddonJobs;
  failures += failIf(
    id,
    !sameJson(Object.keys(desktopPlatformAddon.workflow.on ?? {}), ['workflow_call']) ||
      !exactObject(desktopPlatformAddon.workflow.permissions, exactReadPermissions) ||
      !sameJson(Object.keys(desktopAddonJobs), ['verify-standard-quality', 'build-platform', 'append-platform', 'receipt']) ||
      desktopBuild?.uses !== './.github/workflows/build-manual.yml' || desktopBuild?.concurrency !== undefined ||
      typeof desktopBuild?.with?.platform_ids !== 'string' || !desktopBuild.with.platform_ids.includes('inputs.platform_id') ||
      !desktopAppend || !needsExactly(desktopAppend, ['verify-standard-quality', 'build-platform']) ||
      desktopAppend.environment !== 'release-stable' || !exactObject(desktopAppend.permissions, exactStableEntryPermissions) ||
      !hasStableMutationMutex(desktopAppend) || !desktopReceipt || desktopReceipt.if !== '${{ always() }}' ||
      !needsExactly(desktopReceipt, ['verify-standard-quality', 'build-platform', 'append-platform']),
    'Desktop add-on must keep build, same-tag append, and receipt as one reusable leaf',
  );

  return failures;
}
