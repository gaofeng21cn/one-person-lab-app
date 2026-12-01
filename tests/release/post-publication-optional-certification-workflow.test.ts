import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import YAML from 'yaml';

const appRoot = path.resolve(import.meta.dirname, '../..');
const workflowPath = path.join(appRoot, '.github/workflows/release-post-publication-certification.yml');

function readWorkflow(): { source: string; workflow: Record<string, any> } {
  const source = fs.readFileSync(workflowPath, 'utf8');
  return { source, workflow: YAML.parse(source) };
}

test('Desktop artifact certification follows the one Stable follow-up hub', () => {
  const { source, workflow } = readWorkflow();
  assert.deepEqual(Object.keys(workflow.on), ['workflow_run', 'workflow_dispatch']);
  assert.deepEqual(workflow.on.workflow_run.workflows, ['OPL Stable Follow-ups']);
  assert.deepEqual(workflow.on.workflow_run.types, ['completed']);
  assert.deepEqual(Object.keys(workflow.jobs), [
    'resolve-app-release',
    'certify-linux-x64',
    'admit-macos-vm',
    'certify-standard-vm',
    'receipt',
  ]);
  assert.deepEqual(workflow.permissions, { contents: 'read', actions: 'read' });
  assert.doesNotMatch(source, /optional[_-]platform|adjunct|release-stable-optional-existing-base/);
  assert.doesNotMatch(source, /contents: write|packages: write|gh release (?:create|edit|upload|delete)/);
  assert.deepEqual(Object.keys(workflow.on.workflow_dispatch.inputs), [
    'operation', 'source_run_id', 'followup_run_id', 'verification_source_commit', 'operator_confirmation',
  ]);
  assert.deepEqual(workflow.on.workflow_dispatch.inputs.operation.options, ['verify_existing_repair', 'verify_existing_desktop']);
  assert.match(source, /VERIFY EXISTING ADDITIVE REPAIR/);
  assert.match(source, /existing_repair_verification/);
  assert.match(source, /current-main\.json/);
  assert.match(source, /followup_run_id/);
});

test('non-Desktop Stable operations complete certification as not applicable', () => {
  const { source, workflow } = readWorkflow();
  const resolve = workflow.jobs['resolve-app-release'];
  assert.equal(resolve.outputs.applicable, '${{ steps.authority.outputs.applicable }}');
  assert.equal(resolve.outputs.reason_code, '${{ steps.authority.outputs.reason_code }}');
  assert.equal(resolve.outputs.certification_kind, '${{ steps.authority.outputs.certification_kind }}');
  assert.equal(resolve.outputs.source_run_id, '${{ steps.authority.outputs.source_run_id }}');
  assert.match(source, /source_run_not_successful/);
  assert.match(source, /source_operation_append_full/);
  assert.match(source, /opl-stable-followup-route-\$source_run_id/);
  assert.match(source, /opl-release-operation-admission-\$source_run_id/);
  assert.ok(
    source.indexOf('opl-stable-followup-route-$source_run_id') <
      source.indexOf('opl-release-operation-admission-$source_run_id'),
    'the typed follow-up route must gate the source admission download',
  );
  assert.doesNotMatch(source, /display_title \| startswith\("OPL Stable standard/);
  assert.match(
    source,
    /status:\(if \$applicable != "true" then "not_applicable" elif \$linux != "success" then "failed" else "complete" end\)/,
  );

  for (const stepName of [
    'Download exact App release follow-up receipt',
    'Download exact Desktop append receipt',
    'Bind completed follow-up identity',
    'Bind one public Desktop artifact',
  ]) {
    const step = resolve.steps.find((candidate: Record<string, unknown>) => candidate.name === stepName);
    assert.equal(step.if, "${{ steps.authority.outputs.applicable == 'true' && steps.authority.outputs.certification_kind == 'desktop_artifacts' }}");
  }

  assert.equal(
    workflow.jobs['certify-linux-x64'].if,
    "${{ needs.resolve-app-release.outputs.applicable == 'true' }}",
  );
  assert.equal(
    workflow.jobs['admit-macos-vm'].if,
    "${{ needs.resolve-app-release.outputs.applicable == 'true' && needs.resolve-app-release.outputs.certify_macos == 'true' }}",
  );
});

test('certification downloads receipts from the resolved writer run, including inline followers', () => {
  const { source, workflow } = readWorkflow();
  const steps = workflow.jobs['resolve-app-release'].steps;
  for (const name of ['Download exact App release follow-up receipt', 'Download exact Desktop append receipt']) {
    const download = steps.find((step: Record<string, any>) => step.name === name);
    assert.equal(download.with['run-id'], '${{ steps.authority.outputs.followup_run_id }}');
  }
  assert.match(source, /FOLLOWUP_RUN_ID="\$source_run_id"\s+followup_run_id="\$source_run_id"/);
});

test('Desktop recovery consumes a completed Linux follow-up and the successful Standard publication job', () => {
  const { workflow } = readWorkflow();
  const release = JSON.parse(fs.readFileSync(path.join(appRoot, 'contracts/app-release-channel.json'), 'utf8'));
  const recovery = release.post_publication_optional_certification.producer.existing_desktop_verification;
  assert.equal(recovery.operation, 'verify_existing_desktop');
  assert.equal(recovery.platform, 'linux-x64');
  assert.equal(recovery.standard_publication_evidence, 'successful_standard_publication_job');
  assert.equal(recovery.public_mutation_allowed, false);
  assert.deepEqual(
    Object.keys(workflow.on.workflow_dispatch.inputs).filter(
      name => name !== 'operation' && workflow.on.workflow_dispatch.inputs[name].required,
    ),
    recovery.required_inputs,
  );
  const authority = workflow.jobs['resolve-app-release'].steps.find((step: Record<string, unknown>) => step.id === 'authority');
  assert.match(authority.run, /test "\$INPUT_OPERATION" = verify_existing_desktop/);
  assert.match(authority.run, /[.]event == "workflow_dispatch" and [.]conclusion == "success"\s+and [.]display_title == \("Desktop linux-x64 reconcile for Stable run " \+ \$source\)/);
  assert.match(authority.run, /if \[ "\$standard_published" = false \] && \[ "\$certification_kind" = desktop_artifacts \]/);
  assert.match(authority.run, /resume-standard \/ publish-standard-nonlatest"\)\s+and [.]status == "completed" and [.]conclusion == "success"\s+\)\] \| length == 1/);
  assert.match(authority.run, /\bcertify_macos=false\b/);
  assert.doesNotMatch(authority.run, /\bcertify_macos=true\b/);
  const receiptGate = workflow.jobs.receipt.steps.find((step: Record<string, unknown>) => step.name === 'Require the selected Linux certification');
  assert.equal(receiptGate.if, "${{ needs.resolve-app-release.outputs.applicable == 'true' }}");
});

test('Linux certification consumes the exact public same-tag Desktop assets', () => {
  const { source, workflow } = readWorkflow();
  const resolve = workflow.jobs['resolve-app-release'];
  const linux = workflow.jobs['certify-linux-x64'];
  assert.deepEqual(linux.needs, ['resolve-app-release']);
  assert.equal(linux['runs-on'], 'ubuntu-latest');
  assert.equal(linux.permissions, undefined);
  assert.deepEqual(workflow.permissions, { contents: 'read', actions: 'read' });
  assert.match(resolve.outputs.linux_artifact_name, /steps\.repair_identity\.outputs\.linux_artifact_name/);
  assert.match(resolve.outputs.linux_artifact_digest, /steps\.repair_identity\.outputs\.linux_artifact_digest/);
  assert.match(source, /opl-desktop-platforms-manifest\.json/);
  assert.match(source, /[.]platforms \| index\("linux-x64"\) != null/);
  assert.match(source, /releases\/download\/\$\{RELEASE_TAG\}/);
  assert.match(source, /opl_app_linux_same_tag_desktop_install\.v1/);
  assert.match(source, /linux-x64-same-tag-install\.json/);
  assert.match(source, /rebuilt:false/);
  assert.equal(source.includes("dpkg-query -W -f='${Version}'"), true);
  assert.equal(source.includes("dpkg-query -W -f='${Architecture}'"), true);
  assert.equal(source.includes("dpkg-query -W -f='\\${Version}'"), false);
  assert.equal(source.includes("dpkg-query -W -f='\\${Architecture}'"), false);
});

test('Desktop macOS certification remains read-only and Standard-only', () => {
  const { workflow } = readWorkflow();
  const certify = workflow.jobs['certify-standard-vm'];
  assert.deepEqual(certify.needs, ['resolve-app-release', 'admit-macos-vm']);
  assert.equal(certify.uses, './.github/workflows/opl-first-run-vm.yml');
  assert.deepEqual(certify.permissions, { contents: 'read', actions: 'read' });
  assert.equal(certify.with.release_tag, '${{ needs.resolve-app-release.outputs.tag }}');
  assert.equal(certify.with.release_cohort_artifact_name, "${{ format('opl-release-standard-vm-bound-{0}-cohort', needs.admit-macos-vm.outputs.cohort_run_id) }}");
  assert.equal(certify.with.release_artifact_run_id, '${{ needs.admit-macos-vm.outputs.cohort_run_id }}');
  assert.equal(certify.with.release_cohort_ref, '${{ needs.admit-macos-vm.outputs.cohort_ref }}');
  assert.equal(certify.with.package_profile, 'standard');
  assert.equal(workflow.jobs['certify-full-vm'], undefined);
});

test('additive repair certification binds public receipt and old/new installer digests', () => {
  const { source, workflow } = readWorkflow();
  const resolve = workflow.jobs['resolve-app-release'];
  for (const stepName of [
    'Download exact additive repair receipt',
    'Download original Stable source bundle',
    'Bind public additive repair and installer digest chain',
  ]) {
    const step = resolve.steps.find((candidate: Record<string, unknown>) => candidate.name === stepName);
    assert.equal(step.if, "${{ steps.authority.outputs.applicable == 'true' && steps.authority.outputs.certification_kind == 'repair_additive' }}");
  }
  assert.match(source, /certification_kind=repair_additive/);
  assert.match(source, /cmp "\$receipt" public-repair-receipt\.json/);
  assert.match(source, /\.replacement\.previous\.digest != \.replacement\.next\.digest/);
  assert.match(source, /installer_digest_chain/);
  assert.match(source, /then \["linux_clean_install"\] else \[\] end/);
  assert.match(source, /Require the selected Linux certification/);
  assert.equal(
    workflow.jobs['admit-macos-vm'].if,
    "${{ needs.resolve-app-release.outputs.applicable == 'true' && needs.resolve-app-release.outputs.certify_macos == 'true' }}",
  );
});
