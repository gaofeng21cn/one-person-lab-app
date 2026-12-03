import {
  exactObject,
  failIf,
  workflowJobs,
  needsExactly,
  parseWorkflow,
  sameJson,
} from './report.ts';
import { exactReadPermissions, homebrewFullPublisherWorkflowPath } from './workflow-policy.ts';

export function validateHomebrewFullPromotionTopology(appRoot: string): number {
  const id = 'homebrew_full_promotion_topology';
  const publisher = parseWorkflow(appRoot, homebrewFullPublisherWorkflowPath, id);
  if (!publisher) return 1;
  const publisherJobs = workflowJobs(publisher.workflow);
  const publisherInputs = publisher.workflow.on?.workflow_call?.inputs ?? {};
  const prepare = publisherJobs['prepare-candidate'];
  const publish = publisherJobs['publish-cask'];
  const readback = publisherJobs.readback;

  let failures = 0;
  failures += failIf(
    id,
    !sameJson(Object.keys(publisher.workflow.on ?? {}), ['workflow_call']) ||
      !sameJson(Object.keys(publisherInputs), ['authority_run_id', 'handoff_base64', 'handoff_sha256']) ||
      !exactObject(publisher.workflow.permissions, exactReadPermissions) ||
      !sameJson(Object.keys(publisherJobs), ['prepare-candidate', 'publish-cask', 'readback']),
    'Full Homebrew reusable must expose only exact handoff inputs and candidate/publish/readback jobs',
  );
  failures += failIf(
    id,
    !prepare || prepare.if !== undefined || !exactObject(prepare.permissions, exactReadPermissions) ||
      !publish || publish.if !== undefined || !needsExactly(publish, ['prepare-candidate']) ||
      publish.environment !== 'release-stable' || !exactObject(publish.permissions, exactReadPermissions) ||
      !readback || readback.if !== undefined || !needsExactly(readback, ['prepare-candidate', 'publish-cask']) ||
      !exactObject(readback.permissions, exactReadPermissions),
    'Full Homebrew reusable must publish the exact hosted-qualified candidate before protected Tap CAS and public readback',
  );

  const tapToken = /\$\{\{\s*secrets\.OPL_HOMEBREW_TAP_(?:TOKEN|DEPLOY_KEY)\s*\}\}/;
  for (const [jobId, job] of Object.entries(publisherJobs)) {
    failures += failIf(
      id,
      jobId !== 'publish-cask' && tapToken.test(JSON.stringify(job)),
      'Full Homebrew deploy key must be scoped to the protected publish job',
    );
  }
  const publishJson = JSON.stringify(publish ?? {});
  failures += failIf(
    id,
    !/\$\{\{\s*secrets\.OPL_HOMEBREW_TAP_DEPLOY_KEY\s*\}\}/.test(publishJson) ||
      /\$\{\{\s*secrets\.OPL_HOMEBREW_TAP_TOKEN\s*\}\}/.test(publishJson),
    'Full Homebrew publish-cask job must authenticate via dedicated OPL_HOMEBREW_TAP_DEPLOY_KEY without legacy PAT',
  );
  return failures;
}
