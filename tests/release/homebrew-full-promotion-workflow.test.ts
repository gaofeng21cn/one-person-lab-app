import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { parse as parseYaml } from 'yaml';

const workflowRoot = path.join(process.cwd(), '.github', 'workflows');
const g32HandoffPath = path.join(process.cwd(), 'tests', 'release', 'fixtures', 'homebrew-full-handoff-g32.json');
const read = (name: string) => fs.readFileSync(path.join(workflowRoot, name), 'utf8');
const parse = (name: string) => parseYaml(read(name)) as Record<string, any>;

test('Full recovery resolves independent exact executor and retains original build provenance', (t) => {
  const admission = parse('release-stable.yml').jobs.admission.steps.find((step: any) => step.id === 'admission').run as string;
  const binding = admission.slice(admission.indexOf('FRAMEWORK_EXECUTOR_REF="$REQUESTED_FRAMEWORK_REF"'), admission.indexOf('if [ "$OPERATION" = resume_standard ]; then'));
  for (const requested of ['a'.repeat(40), JSON.stringify({ source_ref: 'a'.repeat(40), executor_ref: 'b'.repeat(40) })]) {
    const result = spawnSync('bash', ['-c', `set -euo pipefail\n${binding}\nprintf '%s %s' "$FRAMEWORK_SOURCE_REF" "$FRAMEWORK_EXECUTOR_REF"`], {
      encoding: 'utf8', env: { ...process.env, OPERATION: 'append_full', REQUESTED_FRAMEWORK_REF: requested, REQUESTED_APP_REF: 'c'.repeat(40), SHELL_REF: 'd'.repeat(40) },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, `${'a'.repeat(40)} ${requested.startsWith('{') ? 'b'.repeat(40) : 'a'.repeat(40)}`);
  }
  const result = spawnSync('bash', ['-c', `set -euo pipefail\n${binding}`], {
    encoding: 'utf8', env: { ...process.env, OPERATION: 'append_full', REQUESTED_FRAMEWORK_REF: JSON.stringify({ source_ref: 'a'.repeat(40), executor_ref: 'main' }) },
  });
  assert.notEqual(result.status, 0);
  const restore = parse('_release-full-addon.yml').jobs['restore-standard'].steps.find((step: any) => step.id === 'operation').run as string;
  const receiptCheck = restore.slice(restore.indexOf('full_artifact_producer_run_id="$(')).split(/\n\s*;;/)[0];
  const fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-full-recovery-'));
  t.after(() => fs.rmSync(fixtureRoot, { recursive: true, force: true }));
  const originalFullReceipt = path.join(fixtureRoot, 'original-full-receipt.json');
  const receipt = { surface_kind: 'opl_release_bundle_executor_receipt.v1', operation: 'build', executor: 'remote', bundle_digest: 'sha256:test', track: 'full', outcome: 'complete', release_operation: 'append_full', operation_id: 'gha-123-append-full', attempt_id: 'gha-123-full-build', remote_target: 'github-actions:owner/repo/runs/123/full-build' };
  const checkReceipt = (candidate: typeof receipt, importedOperation: string, currentOperation: string) => {
    fs.writeFileSync(originalFullReceipt, JSON.stringify(candidate));
    return spawnSync('bash', ['-c', `set -euo pipefail\n${receiptCheck}\nprintf '%s' "$full_artifact_producer_run_id"`], {
      encoding: 'utf8', env: { ...process.env, BUNDLE_DIGEST: 'sha256:test', GITHUB_REPOSITORY: 'owner/repo', operation_id: currentOperation, imported_operation_id: importedOperation, original_full_receipt: originalFullReceipt },
    });
  };
  for (const [importedOperation, currentOperation] of [
    ['gha-123-append-full', 'gha-234-append-full'],
    ['gha-234-append-full', 'gha-234-append-full'],
    ['gha-234-append-full', 'gha-345-append-full'],
  ]) {
    const checked = checkReceipt(receipt, importedOperation, currentOperation);
    assert.equal(checked.status, 0, checked.stderr);
    assert.equal(checked.stdout, '123');
  }
  for (const invalid of [
    { operation_id: 'gha-234-append-full' },
    { attempt_id: 'gha-456-full-build' },
    { remote_target: 'github-actions:owner/repo/runs/456/full-build' },
    { bundle_digest: 'sha256:other-bundle' },
  ]) {
    assert.notEqual(checkReceipt({ ...receipt, ...invalid }, 'gha-234-append-full', 'gha-345-append-full').status, 0);
  }
});

const g32Predicate = `
  def opl_fromdateiso8601:
    if type == "string" and test("^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]+)?Z$")
    then sub("[.][0-9]+Z$"; "Z") | fromdateiso8601
    else error("invalid timestamp") end;
  .schema == "opl_homebrew_full_follower_handoff.v1"
  and ((.operation_control.operation_started_at | opl_fromdateiso8601) > 0)
  and ((.operation_control.operation_deadline_at | opl_fromdateiso8601) > (.operation_control.operation_started_at | opl_fromdateiso8601))
  and .release.standard_tag == .release.target_standard.tag
  and (.release.target_standard.tag | test("^v[0-9]+[.][0-9]+[.][0-9]+(-r[1-9][0-9]*)?$"))
  and (.release.target_standard.target_commitish | test("^[0-9a-f]{40}$"))
  and .release.target_standard.immutable == false
  and .release.target_standard.full_asset_append_allowed == true
  and .release.target_standard.standard_asset_overwrite_or_delete_allowed == false
  and .release.standard_attestation.name == "opl-release-attestation.json"
  and (.release.standard_attestation.sha256 | test("^sha256:[0-9a-f]{64}$"))
  and ((.release | has("base_tag")) | not)
  and ((.release | has("bundle_digest")) | not)
  and ((.release | has("cohort")) | not)
  and .build_provenance.admission_role == "observational_only"
  and .build_provenance.may_gate_install_or_runtime == false
  and (.build_provenance.bundle_digest | test("^sha256:[0-9a-f]{64}$"))
  and (.build_provenance.app_sha | test("^[0-9a-f]{40}$"))
  and (.build_provenance.shell_sha | test("^[0-9a-f]{40}$"))
  and (.build_provenance.framework_sha | test("^[0-9a-f]{40}$"))
  and (.artifact.sha256 | test("^sha256:[0-9a-f]{64}$"))
  and (.manifest.sha256 | test("^sha256:[0-9a-f]{64}$"))
`;

function validateG32(handoff: Record<string, any>) {
  return spawnSync('jq', ['-e', g32Predicate], { input: JSON.stringify(handoff), encoding: 'utf8' });
}

test('G32 Full handoff accepts fractional UTC timestamps and canonical producer fields', () => {
  const handoff = JSON.parse(fs.readFileSync(g32HandoffPath, 'utf8')) as Record<string, any>;
  assert.equal(validateG32(handoff).status, 0);
  assert.equal(handoff.operation_control.operation_started_at, '2026-08-03T00:08:08.000Z');
  assert.equal(handoff.release.standard_tag, 'v26.8.1-r5');
  assert.equal(handoff.release.target_standard.tag, 'v26.8.1-r5');
  assert.equal(handoff.build_provenance.admission_role, 'observational_only');
  assert.equal(handoff.build_provenance.may_gate_install_or_runtime, false);
});

test('Full handoff rejects retired, missing, and hostile producer shapes', () => {
  const current = JSON.parse(fs.readFileSync(g32HandoffPath, 'utf8')) as Record<string, any>;
  const retired = structuredClone(current);
  retired.release.base_tag = retired.release.target_standard.tag;
  delete retired.release.target_standard;
  const missing = structuredClone(current);
  delete missing.build_provenance.bundle_digest;
  const hostile = structuredClone(current);
  hostile.operation_control.operation_started_at = '2026-08-03T00:08:08.000Z; touch /tmp/unsafe';
  for (const candidate of [retired, missing, hostile]) assert.notEqual(validateG32(candidate).status, 0);
});

test('append_full exports exact qualification-bound handoff without mutating Homebrew', () => {
  const source = read('_release-full-addon.yml');
  for (const required of [
    'opl_homebrew_full_follower_handoff.v1',
    'operation_control',
    'operation_id',
    'operation_started_at',
    'operation_deadline_at',
    'checkpoint_transport_executor',
    'transport_run_id',
    'completed_stage:"full_qualified"',
    'qualification_receipt_sha256',
    'version:$version',
    'standard_tag:$standard_tag',
    'immutable:false',
    'full_asset_append_allowed:true',
    'standard_asset_overwrite_or_delete_allowed:false',
    'standard_attestation:{name:"opl-release-attestation.json"',
    'manifest:{name:$manifest_name,sha256:$manifest_sha,size_bytes:$manifest_size}',
    'artifact:{name:$dmg_name,sha256:$dmg_sha,size_bytes:$dmg_size}',
    'admission_role:"observational_only"',
    'may_gate_install_or_runtime:false',
    'homebrew_modified:false',
    'latest_modified:false',
    'homebrew-full-handoff.json',
  ]) assert.match(source, new RegExp(required.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.doesNotMatch(source, /base_tag:\$base_tag|cohort:\{app_sha/);
  assert.doesNotMatch(source, /OPL_HOMEBREW_TAP_TOKEN|update-homebrew-tap|git\b[^\n]*\bpush\b/);
});

test('Full owner chain calls Homebrew Full reusable after publication', () => {
  const full = parse('_release-full-addon.yml');
  const publish = full.jobs['publish-full'];
  const homebrew = full.jobs['publish-homebrew-full'];
  assert.equal(
    publish.outputs.handoff_base64,
    '${{ steps.homebrew-handoff.outputs.handoff_base64 }}',
  );
  assert.equal(
    publish.outputs.handoff_sha256,
    '${{ steps.homebrew-handoff.outputs.handoff_sha256 }}',
  );
  assert.equal(homebrew.if, "${{ always() && needs.publish-full.result == 'success' }}");
  assert.deepEqual(homebrew.needs, ['publish-full']);
  assert.equal(homebrew.uses, './.github/workflows/_release-homebrew-full-publish.yml');
  assert.equal(homebrew.with.authority_run_id, '${{ github.run_id }}');
  assert.equal(homebrew.with.handoff_base64, '${{ needs.publish-full.outputs.handoff_base64 }}');
  assert.equal(homebrew.with.handoff_sha256, '${{ needs.publish-full.outputs.handoff_sha256 }}');
  assert.deepEqual(homebrew.permissions, { contents: 'read', actions: 'read' });
  assert.doesNotMatch(read('_release-full-addon.yml'), /workflow_run:[\s\S]*homebrew/);
});

test('Full Homebrew follower permits automatic delivery or source-bound reconciliation', () => {
  const source = fs.readFileSync(path.join(process.cwd(), '.github/actions/release-followups/homebrew-full-handoff/action.yml'), 'utf8');
  const workflow = parse('release-stable-post-success-followups.yml');
  assert.deepEqual(Object.keys(workflow.on), ['workflow_call', 'workflow_run', 'workflow_dispatch']);
  assert.deepEqual(workflow.on.workflow_run.workflows, ['OPL Stable Release Bundle']);
  assert.equal(workflow.on.workflow_dispatch.inputs.source_run_id.required, true);
  assert.equal(workflow.on.workflow_dispatch.inputs.source_run_id.type, 'string');
  assert.equal(workflow.on.workflow_dispatch.inputs.operation.options.includes('reconcile_homebrew_full'), true);
  assert.deepEqual(workflow.permissions, { contents: 'read', actions: 'read' });
  assert.equal(workflow.jobs['resolve-homebrew-full'].if, "${{ needs.route.outputs.homebrew_full == 'true' }}");
  assert.equal(workflow.jobs['resolve-homebrew-full'].steps.at(-1).uses, './.github/actions/release-followups/homebrew-full-handoff');
  assert.equal(workflow.jobs['publish-homebrew-full'].uses, './.github/workflows/_release-homebrew-full-publish.yml');
  assert.match(source, /test "\$RECONCILE_CONFIRMATION" = reconcile_published_homebrew_full/);
  assert.match(source, /executor_head_sha:\$head/);
  assert.match(source, /test "\$GITHUB_REF" = refs\/heads\/main/);
  assert.match(source, /\.status == "completed"/);
  assert.match(source, /\.name == "append-full \/ publish-full" and \.status == "completed" and \.conclusion == "success"/);
  const runAdmitBlock = source.slice(source.indexOf('> authority-run.json'), source.indexOf('> authority-jobs.json'));
  assert.doesNotMatch(runAdmitBlock, /\.conclusion == "success"/);
  assert.match(source, /opl-release-full-published-\$\{AUTHORITY_RUN_ID\}/);
  assert.match(source, /test "\$count" = 1/);
  assert.match(source, /homebrew-full-handoff\.json/);
  assert.match(source, /\.operation_control\.operation_id/);
  assert.match(source, /\.operation_control\.operation_deadline_at/);
  assert.match(source, /\.source\.completed_stage == "full_qualified"/);
  assert.match(source, /\.source\.checkpoint_transport_executor == "github_actions"/);
  assert.match(source, /\.source\.transport_run_id/);
  assert.match(source, /def opl_fromdateiso8601/);
  assert.match(source, /\.head_branch == "main"/);
  assert.match(source, /\^OPL Stable append_full source:/);
  assert.match(source, /standard_tag="\$\(jq -er \.release\.standard_tag "\$handoff"\)"/);
  assert.match(source, /test "\$standard_tag" = "\$\(jq -er \.release\.target_standard\.tag "\$handoff"\)"/);
  for (const retired of [
    /failed_follower_run_id/,
    /failed_recovery_run_id/,
    /failed_recovery_v2_run_id/,
    /recovery_confirmation/,
    /recover_exact/,
    /failed-follower-run\.json/,
    /failed-recovery-run\.json/,
    /actions\/jobs\/\$[^/]+\/logs/,
    /artifact_found=false|eligible=false/,
  ]) assert.doesNotMatch(source, retired);
  assert.doesNotMatch(source, /\.release\.tag/);
  assert.doesNotMatch(source, /test "\$\(jq -er \.release\.cohort\.app_sha "\$handoff"\)" = "\$head_sha"/);
  assert.doesNotMatch(source, /\.release\.(?:base_tag|bundle_digest|cohort)/);
  assert.doesNotMatch(source, /OPL_HOMEBREW_TAP_TOKEN|git\b[^\n]*\bpush\b/);
  assert.equal(fs.existsSync(path.join(workflowRoot, 'release-homebrew-full-follower.yml')), false);
});

test('Standard Homebrew follower exposes the same source-bound reconciliation shape', () => {
  const source = fs.readFileSync(path.join(process.cwd(), '.github/actions/release-followups/homebrew-standard/action.yml'), 'utf8');
  assert.match(source, /reconcile_published_homebrew_standard/);
  assert.doesNotMatch(source, /failed_(?:follower|recovery)_run_id|recovery_generation|actions\/jobs\/.*\/logs/);
  const workflow = parse('release-stable-post-success-followups.yml');
  assert.equal(workflow.jobs['publish-standard-cask'].if, "${{ needs.route.outputs.homebrew_standard == 'true' }}");
  assert.equal(workflow.jobs['publish-standard-cask'].steps.at(-1).uses, './.github/actions/release-followups/homebrew-standard');
  assert.equal(workflow.jobs['publish-standard-cask'].steps.at(-1).with.homebrew_tap_deploy_key, '${{ secrets.OPL_HOMEBREW_TAP_DEPLOY_KEY }}');
  assert.equal(workflow.jobs['publish-standard-cask'].steps.at(-1).with.homebrew_tap_token, undefined);
  assert.match(source, /OPL_HOMEBREW_TAP_DEPLOY_KEY/);
  assert.match(source, /git@github\.com:gaofeng21cn\/homebrew-one-person-lab\.git/);
  assert.doesNotMatch(source, /OPL_HOMEBREW_TAP_TOKEN|homebrew_tap_token/);
  assert.equal(fs.existsSync(path.join(workflowRoot, 'release-homebrew-standard-follower.yml')), false);
});

test('Full Homebrew reusable publishes hosted-qualified bytes before optional physical certification', () => {
  const source = read('_release-homebrew-full-publish.yml');
  const workflow = parse('_release-homebrew-full-publish.yml');
  assert.deepEqual(Object.keys(workflow.on), ['workflow_call']);
  assert.deepEqual(Object.keys(workflow.jobs), [
    'prepare-candidate',
    'publish-cask',
    'readback',
  ]);
  assert.deepEqual(workflow.jobs['publish-cask'].needs, ['prepare-candidate']);
  assert.equal(workflow.jobs['publish-cask'].environment, 'release-stable');
  assert.match(source, /def opl_fromdateiso8601/);
  assert.match(source, /standard_tag="\$\(jq -er \.release\.standard_tag handoff\.json\)"/);
  assert.match(source, /app_sha="\$\(jq -er \.build_provenance\.app_sha handoff\.json\)"/);
  assert.doesNotMatch(source, /\.release\.(?:base_tag|bundle_digest|cohort|updater_version)/);
  assert.doesNotMatch(source, /Restore (?:exact )?qualified Full|restore-release-checkpoint|framework-executor/);
  assert.doesNotMatch(source, /(?:opl release|release-bundle-cli\.ts) (?:operation|publish|reconcile|checkpoint)/);
  assert.match(source, /opl_homebrew_full_observational_binding\.v2/);
  assert.match(source, /authority_model:"workflow_cas_and_unified_attestation_observer"/);
  assert.match(source, /github_release_immutable_claim:false/);
  assert.match(source, /release_mutation_authority_imported:false/);
  assert.match(source, /framework_checkpoint_consumed:false/);
  assert.match(source, /max_push_attempts:1/);
  assert.match(source, /homebrew-full-follower-v3:\$\{GITHUB_RUN_ID\}/);
  assert.match(source, /t\+120\*60_000/);
  assert.doesNotMatch(source, /t\+45\*60_000/);
  assert.match(source, /release-operation-deadline\.ts check/);
  assert.match(source, /no second push was attempted/);
  assert.match(source, /opl_homebrew_full_unknown_outcome\.v2/);
  assert.match(source, /required_action:"read_only_reconcile"/);
  assert.match(source, /git -C shell-product cat-file -e "\$shell_sha:desktop\/runtime-bootstrap\.mjs"/);
  assert.doesNotMatch(source, /merge-base --is-ancestor "\$embedded_base_floor" "\$shell_sha"/);
  assert.match(source, /standard_manifest_url=.*opl-app-component-manifest\.json/);
  assert.match(source, /--expected-source-commit "\$base_target_commitish"/);
  assert.doesNotMatch(source, /\.target_standard\.target_commitish == \.build_provenance\.app_sha/);
  assert.doesNotMatch(source, /--expected-source-commit "\$app_sha"/);
  assert.doesNotMatch(source, /\.source_cohort == \{app_sha:\$app,shell_sha:\$shell,framework_sha:\$framework\}/);
  assert.match(source, /git -C tap-source push --no-force origin "\$result_commit:refs\/heads\/main"/);
  assert.equal((source.match(/git -C tap-source push --no-force/g) ?? []).length, 1);
  assert.match(source, /git -C tap-source ls-remote origin refs\/heads\/main/);
  assert.match(source, /git -C tap-source fetch --no-tags --depth=1 origin "\$remote_commit"/);
  assert.match(source, /git -C tap-source show 'FETCH_HEAD:Casks\/one-person-lab-full\.rb'/);
  assert.match(source, /OPL_HOMEBREW_TAP_DEPLOY_KEY: \$\{\{ secrets\.OPL_HOMEBREW_TAP_DEPLOY_KEY \}\}/);
  assert.match(source, /git@github\.com:gaofeng21cn\/homebrew-one-person-lab\.git/);
  assert.doesNotMatch(source, /OPL_HOMEBREW_TAP_TOKEN/);
  assert.doesNotMatch(source, /contents\/Casks\/one-person-lab-full\.rb\?ref=main/);
  assert.doesNotMatch(
    source,
    /qualify-candidate|opl-first-run-vm\.yml|tart-smoke-summary\.json|smoke_harness_sha|shell-harness|opl-first-run-tart-smoke|--homebrew-cask-file|clean_vm_receipt_sha256|formula_opl_installed_before|official_profile_first_install/,
  );
  assert.match(source, /standard_tag="\$\(jq -er \.release\.standard_tag handoff\.json\)"/);
  assert.match(source, /releases\/tags\/\$standard_tag/);
  assert.match(source, /\.tag_name == \$tag/);
  assert.match(source, /base_target_commitish="\$\(jq -er \.release\.target_standard\.target_commitish handoff\.json\)"/);
  assert.match(source, /\.target_commitish == \$target/);
  assert.match(source, /\.browser_download_url == \$dmg_url/);
  assert.match(source, /\.browser_download_url == \$manifest_url/);
  assert.match(source, /\.target_commitish == \$target/);
  assert.match(source, /needs\.prepare-candidate\.outputs\.standard_tag/);
  assert.doesNotMatch(source, /adjunct_tag|immutable_public_artifact_observer/);
  assert.doesNotMatch(source, /jq -er \.release\.tag handoff\.json/);
  assert.doesNotMatch(source, /depends_on formula: "opl"|github-activate-latest|make_latest/);
});

test('append_full resume recognizes only exact GitHub Full or Full Cask unknown targets', () => {
  const source = read('_release-full-addon.yml');
  const workflow = parse('_release-full-addon.yml');
  const reconcileStep = workflow.jobs['restore-standard'].steps.find(
    (step: Record<string, unknown>) => step.name === 'Reconcile imported outcome and admit same-tag Full control',
  );
  const reconcileRun = String(reconcileStep?.run ?? '');
  assert.match(source, /case "\$target" in/);
  assert.match(source, /github-release:\*\)/);
  assert.match(source, /homebrew:\*\)/);
  assert.match(source, /Casks\/one-person-lab-full\.rb\/\$\{expected_cask_sha\}/);
  assert.match(source, /test "\$publication_scope" = external_target/);
  assert.match(source, /Unsupported append_full portable unknown target/);
  assert.match(source, /publication-scope "\$publication_scope"/);
  assert.match(source, /test "\$\(jq -r \.operation_id <<<"\$marker"\)" = "\$operation_id"/);
  assert.match(source, /git -C full-resume-tap fetch --no-tags --depth=1 origin "\$remote_commit"/);
  assert.match(source, /git -C full-resume-tap show 'FETCH_HEAD:Casks\/one-person-lab-full\.rb'/);
  assert.doesNotMatch(source, /contents\/Casks\/one-person-lab-full\.rb\?ref=main/);
  assert.doesNotMatch(source, /git\b[^\n]*\bpush\b/);
  assert.match(reconcileRun, /tracks\/full\/assets\.json/);
  assert.match(reconcileRun, /full-resume-reconcile-plan\.json/);
  assert.match(reconcileRun, /framework-release-adapter\.ts github-apply/);
  assert.match(reconcileRun, /--standard-attestation "\$standard_attestation"/);
  assert.match(reconcileRun, /\.reconciliation\.classification full-resume-reconcile-inspection\.json/);
  assert.match(reconcileRun, /\.mutation_attempted full-resume-reconcile-inspection\.json\)" = false/);
  assert.match(reconcileRun, /incomplete\|conflict\|unknown\)/);
  assert.doesNotMatch(reconcileRun, /github-inspect[\s\S]*outcome=complete/);
});

test('Studio VM fails closed for an unsupported Full Homebrew installation outside the publication DAG', () => {
  const source = read('opl-first-run-vm.yml');
  assert.match(source, /homebrew_candidate_artifact/);
  assert.match(source, /package_profile=homebrew-full requires an exact pre-publication Cask artifact/);
  assert.match(source, /Studio Homebrew VM qualification requires a dedicated Cask installation harness/);
  assert.match(source, /install_mode \}\}" = dmg/);
  assert.match(source, /--product-profile "\$\{\{ github\.workspace \}\}\/\.opl-vm-product\/app-product-profile\.json"/);
  assert.match(source, /inputs\.package_profile != 'homebrew-full'/);
});
