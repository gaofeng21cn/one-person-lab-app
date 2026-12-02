import { validateStableReleaseControlPlane } from './workflow-contracts/control-plane-stable.ts';
import { validateReleaseBundleTopology } from './workflow-contracts/control-plane-bundle.ts';
import { validateStableFollowupTopology } from './workflow-contracts/followup-stable.ts';
import { validateHomebrewFullPromotionTopology } from './workflow-contracts/followup-homebrew-full.ts';
import { validateNightlyReleaseTopology } from './workflow-contracts/followup-nightly.ts';
import {
  validatePreviewLatestPointerTopology,
  validateManualFullPreviewControlPlane,
  validateIndependentWebuiPreviewTopology,
} from './workflow-contracts/release-preview-topology.ts';
import {
  validateWorkflowTopologyPolicy,
  validateWorkflowNode24Policy,
  validateStableReleaseActionPinPolicy,
  validateCompositeActionExpressionPolicy,
  validateWorkflowDispatchWriteAuthorityForWorkflows,
} from './workflow-contracts/workflow-policy.ts';

export {
  stableReleaseActionPaths,
  isAuthorizedWebuiStablePromotionWriteJob,
} from './workflow-contracts/workflow-policy.ts';

export {
  validateStableReleaseControlPlane,
  validateReleaseBundleTopology,
  validateStableFollowupTopology,
  validateHomebrewFullPromotionTopology,
  validateNightlyReleaseTopology,
  validateWorkflowTopologyPolicy,
  validateWorkflowNode24Policy,
  validateStableReleaseActionPinPolicy,
  validateCompositeActionExpressionPolicy,
  validateManualFullPreviewControlPlane,
  validateIndependentWebuiPreviewTopology,
};

export function validateWorkflowDispatchWriteAuthority(appRoot: string): number {
  let failures = validateStableReleaseControlPlane(appRoot) +
    validateReleaseBundleTopology(appRoot) +
    validateStableFollowupTopology(appRoot) +
    validateNightlyReleaseTopology(appRoot) +
    validatePreviewLatestPointerTopology(appRoot) +
    validateIndependentWebuiPreviewTopology(appRoot) +
    validateManualFullPreviewControlPlane(appRoot) +
    validateHomebrewFullPromotionTopology(appRoot);
  failures += validateWorkflowDispatchWriteAuthorityForWorkflows(appRoot);
  return failures;
}
