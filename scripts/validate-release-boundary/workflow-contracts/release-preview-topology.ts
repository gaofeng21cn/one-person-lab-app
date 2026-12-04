import {
  exactObject,
  failIf,
  hasStableMutationMutex,
  workflowJobs,
  needsExactly,
  parseWorkflow,
  sameJson,
  validateWorkflowActionPins,
} from './report.ts';
import {
  exactReadPermissions,
  exactStableEntryPermissions,
  exactWebUiCompileCeilingPermissions,
  webuiDevelopmentWorkflowPath,
  validateExactActionPins,
} from './workflow-policy.ts';

export function validateIndependentWebuiPreviewTopology(appRoot: string): number {
  const id = 'independent_webui_publication_topology';
  const operations = parseWorkflow(appRoot, webuiDevelopmentWorkflowPath, id);
  if (!operations) return 1;
  const workflow = operations.workflow;
  const jobs = workflowJobs(workflow);
  const expectedCarrierCommonWith = {
    authority_mode: '${{ needs.source-authority.outputs.authority_mode }}',
    app_ref: '${{ needs.source-authority.outputs.app_ref }}',
    shell_ref: '${{ needs.source-authority.outputs.shell_ref }}',
    framework_ref: '${{ needs.source-authority.outputs.framework_ref }}',
    opl_version: '${{ needs.source-authority.outputs.version }}',
    release_bundle_digest: '${{ needs.source-authority.outputs.build_bundle_digest }}',
    release_cohort_ref: '${{ needs.source-authority.outputs.build_cohort_ref }}',
    source_artifact_run_id: '${{ needs.source-authority.outputs.source_run_id }}',
    source_authority_artifact_name: '${{ needs.source-authority.outputs.source_authority_artifact_name }}',
    source_cutoff_observed_at: '${{ needs.source-authority.outputs.source_cutoff_observed_at }}',
  };

  let failures = failIf(
    id,
    !sameJson(Object.keys(workflow.on ?? {}), ['workflow_dispatch']) ||
      !sameJson(Object.keys(workflow.on?.workflow_dispatch?.inputs ?? {}).sort(), [
        'app_ref', 'channel', 'framework_ref', 'operation', 'operator_confirmation',
        'publication_record_ref', 'qualified_artifact_run_id', 'shell_ref', 'version',
      ]) ||
      !sameJson(workflow.on?.workflow_dispatch?.inputs?.operation?.options, ['qualify', 'publish', 'promote']) ||
      !sameJson(workflow.on?.workflow_dispatch?.inputs?.channel?.options, ['stable', 'preview']) ||
      !exactObject(workflow.permissions, exactReadPermissions) || workflow.concurrency !== undefined ||
      !sameJson(Object.keys(jobs).sort(), ['promote-webui-latest', 'source-authority', 'webui-carrier', 'webui-carrier-qualification']),
    'WebUI must expose one qualify, publish, or promote entry with one channel and exact operation inputs',
  );

  const { 'source-authority': sourceAuthority, 'webui-carrier': carrier, 'webui-carrier-qualification': qualification, 'promote-webui-latest': promotion } = jobs;
  failures += failIf(
    id,
    !sourceAuthority || Object.prototype.hasOwnProperty.call(sourceAuthority, 'needs') ||
      sourceAuthority.if !== "${{ inputs.operation == 'qualify' || inputs.operation == 'publish' }}" ||
      !exactObject(sourceAuthority.permissions, exactReadPermissions) ||
      !carrier || !needsExactly(carrier, ['source-authority']) || carrier.uses !== './.github/workflows/_release-webui-carrier.yml' ||
      !exactObject(carrier.permissions, exactWebUiCompileCeilingPermissions) ||
      !exactObject(carrier.with, {
        ...expectedCarrierCommonWith,
        mode: "${{ inputs.qualified_artifact_run_id != '' && 'publish-prequalified' || 'execute' }}",
        qualified_artifact_run_id: '${{ inputs.qualified_artifact_run_id }}',
      }) ||
      carrier.if !== "${{ inputs.operation == 'publish' }}" ||
      !qualification || !needsExactly(qualification, ['source-authority']) || qualification.uses !== './.github/workflows/_release-webui-carrier.yml' ||
      !exactObject(qualification.permissions, exactWebUiCompileCeilingPermissions) ||
      qualification.if !== "${{ inputs.operation == 'qualify' }}" ||
      !exactObject(qualification.with, { ...expectedCarrierCommonWith, mode: 'qualify' }) ||
      !promotion || !String(promotion.if).includes("inputs.operation == 'publish'") ||
      !String(promotion.if).includes("needs.webui-carrier.result == 'success'") ||
      !needsExactly(promotion, ['source-authority', 'webui-carrier']) ||
      promotion.uses !== './.github/workflows/release-webui-stable.yml' ||
      !exactObject(promotion.permissions, exactWebUiCompileCeilingPermissions) ||
      !exactObject(promotion.with, {
        authority_mode: "${{ inputs.channel == 'stable' && 'independent_stable' || 'independent_preview' }}",
        publication_record_ref: "${{ inputs.operation == 'publish' && needs.webui-carrier.outputs.publication_record_ref || inputs.publication_record_ref }}",
        operator_confirmation: "${{ inputs.operation == 'publish' && format('move-docker-stable-and-latest:{0}', needs.source-authority.outputs.version) || inputs.operator_confirmation }}",
      }),
    'WebUI operations must route mutually exclusive qualification, publication, and moving-tag promotion calls',
  );
  failures += failIf(
    id,
    /_release-webui-carrier\.yml|webui-source-authority\.ts/.test(JSON.stringify(promotion)),
    'WebUI source authority and promotion leaves must not absorb each other or Desktop Stable authority',
  );
  return failures;
}
