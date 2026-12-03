import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { parse } from 'yaml';
import { validateCompositeActionExpressionPolicy } from '../../scripts/validate-release-boundary/workflow-contracts.ts';
import { updateElectronUpdaterMetadataForArtifact } from '../../scripts/update-electron-updater-metadata.ts';

const root = path.resolve(import.meta.dirname, '../..');
const read = (file: string) => parse(fs.readFileSync(path.join(root, file), 'utf8'));
const build = read('.github/workflows/_build-reusable.yml').jobs;
const checks = ['workflow-lint', 'lint-format', 'typecheck', 'release-boundary', 'active-shell-tests', 'build'];
const gate = build['build-summary'].steps.find((step: any) => step.name === 'Require every applicable source and artifact gate');
function runGate(results: Record<string, string>, skip = false) {
  return spawnSync('bash', ['-c', gate.run], {
    encoding: 'utf8',
    env: { ...process.env, NEEDS_JSON: JSON.stringify(Object.fromEntries(Object.entries(results).map(([key, result]) => [key, { result }]))), SKIP_CODE_QUALITY: String(skip) },
  });
}

test('parallel artifact build cannot turn failed, skipped, missing or cancelled source checks into reusable success', () => {
  for (const check of checks) assert.ok(build['build-summary'].needs.includes(check));
  for (const check of checks.filter(check => check !== 'build')) assert.ok(!build.build.needs.includes(check));
  const passed = Object.fromEntries(checks.map(check => [check, 'success']));
  assert.equal(runGate(passed).status, 0);
  for (const check of checks) {
    for (const result of ['failure', 'skipped', 'cancelled', 'unknown']) {
      const execution = runGate({ ...passed, [check]: result });
      assert.equal(execution.status, 1, `${check}: ${result}`);
      assert.ok(execution.stderr.includes(check));
    }
    const missing = { ...passed };
    delete missing[check];
    assert.equal(runGate(missing).status, 1);
  }
  assert.equal(runGate({ build: 'success' }, true).status, 0);
  assert.equal(runGate({ build: 'failure' }, true).status, 1);
});

test('fresh Standard forwards its same-run checkpoint only after unchanged Framework admission', () => {
  const steps = read('.github/workflows/_release-standard-publish.yml').jobs.restore.steps;
  const operation = steps.find((step: any) => step.id === 'operation');
  const selection = operation.run.slice(operation.run.indexOf('reuse_source_checkpoint=false'));
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-standard-checkpoint-test-'));
  const output = path.join(workspace, 'outputs');
  const cases = [
    { reuse: true },
    { operation: 'resume_standard' },
    { channel: 'preview' },
    { sourceRun: '89' },
    { sourceArtifact: 'opl-release-standard-bound-42' },
    { markers: '1' },
    { admission: 'complete' },
  ];
  try {
    for (const {
      reuse = false, operation: requested = 'standard', channel = 'stable', sourceRun = '42',
      sourceArtifact = `opl-release-standard-checkpoint-${sourceRun}`, markers = '0', admission = 'idempotent',
    } of cases) {
      fs.writeFileSync(path.join(workspace, 'operation-admit-result.json'), JSON.stringify({
        release_bundle_operation_admit: { status: admission },
      }));
      fs.writeFileSync(output, '');
      const result = spawnSync('bash', [
        '-eu', '-c',
        'requested_operation=$1; marker_count=$2; operation_id=frozen; release_operation=$1; '
          + 'operation_started_at=2026-11-20T05:08:04Z; operation_deadline_at=2026-11-20T06:38:04Z\n'
          + selection.replace('${{ inputs.publication_channel }}', channel),
        '--', requested, markers,
      ], {
        cwd: workspace, encoding: 'utf8', env: {
          ...process.env, GITHUB_RUN_ID: '42', GITHUB_OUTPUT: output,
          SOURCE_RUN_ID: sourceRun, SOURCE_ARTIFACT: sourceArtifact,
        },
      });
      assert.equal(result.status, 0, result.stderr);
      const outputs = Object.fromEntries(fs.readFileSync(output, 'utf8').trim().split('\n').map(line => line.split('=')));
      assert.equal(outputs.reuse_source_checkpoint, String(reuse));
      assert.equal(outputs.source_run_id, '42');
      assert.equal(outputs.source_artifact, reuse ? sourceArtifact : 'opl-release-standard-operation-checkpoint-42');
      assert.equal(outputs.operation_id, 'frozen');
    }
  } finally {
    fs.rmSync(workspace, { recursive: true, force: true });
  }
  for (const name of ['Export reconciled operation checkpoint', 'Upload reconciled operation checkpoint']) {
    assert.equal(steps.find((step: any) => step.name === name).if,
      "${{ steps.operation.outputs.reuse_source_checkpoint == 'false' }}");
  }
});

test('Full qualification starts from verified build and publication still joins both independent gates', () => {
  const jobs = read('.github/workflows/_release-full-addon.yml').jobs;
  const vm = jobs['full-clean-vm-qualification'];
  assert.ok(!vm.needs.includes('full-qualification'));
  assert.ok(vm.needs.includes('full-build'));
  assert.match(vm.if, /!cancelled\(\)/);
  assert.match(vm.if, /needs\.full-build\.result == 'success' \|\| needs\.materialize-full-build\.result == 'success'/);
  // Evaluate the workflow's actual eligibility expression over fresh, recovery and rejected states.
  const eligible = (stage: string, built: string, restored: string, cancelled = false) => {
    const expression = vm.if.slice(3, -2)
      .replaceAll('!cancelled()', String(!cancelled))
      .replaceAll('needs.restore-standard.result', JSON.stringify('success'))
      .replaceAll('needs.restore-standard.outputs.completed_stage', JSON.stringify(stage))
      .replaceAll('needs.full-build.result', JSON.stringify(built))
      .replaceAll('needs.materialize-full-build.result', JSON.stringify(restored));
    return Function(`return (${expression});`)();
  };
  assert.equal(eligible('standard_qualified', 'success', 'skipped'), true);
  assert.equal(eligible('full_built', 'skipped', 'success'), true);
  assert.equal(eligible('full_qualified', 'skipped', 'success'), false);
  assert.equal(eligible('full_published', 'skipped', 'success'), false);
  assert.equal(eligible('unknown', 'success', 'success'), false);
  assert.equal(eligible('full_built', 'failure', 'skipped'), false);
  assert.equal(eligible('full_built', 'success', 'skipped', true), false);
  const checkpoint = jobs['checkpoint-full'];
  assert.ok(checkpoint.needs.includes('full-qualification'));
  assert.ok(checkpoint.needs.includes('full-clean-vm-qualification'));
  const bind = checkpoint.steps.find((step: any) => step.name === 'Bind Full bytes and export additive checkpoint');
  assert.equal(bind.env.QUALIFICATION_COMPLETE, "${{ needs.full-qualification.result == 'success' && needs.full-clean-vm-qualification.result == 'success' }}");
});

test('early account preflight uses private files and removes credentials on success and failure', () => {
  const action = read('.github/actions/release-gateway-preflight/action.yml');
  const run = action.runs.steps[0].run;
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-gateway-preflight-test-'));
  try {
    // A process stand-in verifies the real action transport; account semantics have their own HTTP tests.
    fs.writeFileSync(path.join(temp, 'node'), `#!/bin/bash
set -euo pipefail
test -z "\${GATEWAY_ACCOUNT_EMAIL:-}" && test -z "\${GATEWAY_ACCOUNT_PASSWORD:-}"
exec python3 - "$@" <<'PY'
import sys, os, stat
args=sys.argv[1:]
for flag in ['--email-file','--password-file']:
 p=args[args.index(flag)+1]
 assert stat.S_IMODE(os.stat(p).st_mode)==0o600
 assert len(open(p).read())>0
sys.exit(int(os.environ['PROBE_EXIT']))
PY
`, { mode: 0o755 });
    for (const status of [0, 1]) {
      const result = spawnSync('bash', ['-c', run], { encoding: 'utf8', env: {
        ...process.env, PATH: `${temp}:${process.env.PATH}`, RUNNER_TEMP: temp,
        EXECUTOR_ROOT: root, GATEWAY_ACCOUNT_EMAIL: 'test@example.invalid',
        GATEWAY_ACCOUNT_PASSWORD: 'test-only-password', PROBE_EXIT: String(status),
      } });
      assert.equal(result.status, status, result.stderr);
      assert.ok(!`${result.stdout}${result.stderr}`.includes('test-only-password'));
      assert.deepEqual(fs.readdirSync(temp), ['node']);
    }
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('Standard and fresh Full run preflight before packaging; final clean VM still logs in', () => {
  const standard = read('.github/workflows/release-stable.yml').jobs['stable-admission-manifest'].steps;
  assert.ok(standard.findIndex((s: any) => s.name === 'Verify Gateway account before Standard freeze and build') < standard.findIndex((s: any) => s.id === 'manifest'));
  const full = read('.github/workflows/full-first-install-release.yml').jobs['full-first-install'].steps;
  const preflight = full.find((s: any) => s.name === 'Verify Gateway account before release-bound Full build');
  assert.equal(preflight.if, "${{ inputs.operation == 'append_full' && !inputs.cache_only }}");
  assert.ok(full.indexOf(preflight) < full.findIndex((s: any) => s.name === 'Install App shell dependencies'));
  const vm = Object.values(read('.github/workflows/opl-first-run-vm.yml').jobs).flatMap((j: any) => j.steps ?? []);
  assert.ok(vm.some((s: any) => s.name === 'Verify dedicated non-admin Gateway release-test account'));
});

test('composite actions forbid vars.* expressions and stable admission bounds macOS queue dead-wait', () => {
  assert.equal(validateCompositeActionExpressionPolicy(root), 0);
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-composite-vars-policy-'));
  try {
    const actionDir = path.join(tempRoot, '.github', 'actions', 'bad-action');
    fs.mkdirSync(actionDir, { recursive: true });
    fs.writeFileSync(
      path.join(actionDir, 'action.yml'),
      [
        'name: Bad Composite Action',
        'runs:',
        '  using: composite',
        '  steps:',
        '    - run: echo "${{ vars.OPL_FAMILY_OWNER }}"',
        '      shell: bash',
      ].join('\n'),
      'utf8',
    );
    assert.equal(validateCompositeActionExpressionPolicy(tempRoot), 1);
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
  const stable = read('.github/workflows/release-stable.yml');
  assert.ok(stable.jobs['stable-admission-manifest']['timeout-minutes'] <= 8);
});

test('Standard macOS build notarizes and staples App before DMG packaging and verifies stapled mounted App', () => {
  const steps = build.build.steps as any[];
  const defenderIndex = steps.findIndex((s) => s.name === 'Exclude build workspace from Windows Defender scanning (hosted Windows)');
  const installIndex = steps.findIndex((s) => s.name === 'Install dependencies');
  assert.notEqual(defenderIndex, -1);
  assert.ok(defenderIndex < installIndex);
  const defender = steps[defenderIndex];
  assert.equal(defender.if, "startsWith(matrix.platform, 'windows') && runner.environment == 'github-hosted'");
  assert.equal(defender['continue-on-error'], true);
  assert.match(defender.run, /Add-MpPreference -ExclusionPath/);

  const macBuild = steps.find((s) => s.name === 'Build with electron-builder (macOS)');
  assert.equal(macBuild.env.OPL_MACOS_DEFER_NOTARIZATION, undefined);
  for (const key of ['appleId', 'appleIdPassword', 'teamId', 'identity']) {
    assert.ok(macBuild.env[key], `must retain ${key} env mapping`);
  }

  const finalize = steps.find((s) => s.name === 'Finalize Standard Developer ID signing and notarization');
  assert.match(finalize.run, /xcrun stapler staple "\$app_path"/);
  assert.match(finalize.run, /--mac zip/);
  assert.match(finalize.run, /--prepackaged "\$app_abs_path"/);
  const finalZipCleanupIndex = finalize.run.indexOf('rm -f "$zip_path" "${zip_path}.blockmap"');
  const finalZipBuildIndex = finalize.run.indexOf('node node_modules/electron-builder/cli.js');
  assert.ok(finalZipCleanupIndex >= 0 && finalZipCleanupIndex < finalZipBuildIndex,
    'must remove the pre-staple ZIP and blockmap before rebuilding from the stapled App');
  assert.match(finalize.run, /--config\.mac\.notarize=false/);
  assert.match(finalize.run, /--artifact "\$zip_path"/);
  assert.match(finalize.run, /--artifact "\$dmg_path"/);

  const rebuildMissingZip = steps.find((s) => s.name === 'Ensure macOS standard updater ZIP distributable');
  assert.match(rebuildMissingZip.run, /rm -f "out\/\$\{expected_zip\}" "out\/\$\{expected_zip_blockmap\}"\s+bunx electron-builder/);

  const verify = steps.find((s) => s.name === 'Verify Standard final distribution trust');
  assert.match(verify.run, /xcrun stapler validate "\$app_path"/);
  assert.match(verify.run, /hdiutil attach "\$dmg_path"/);
  assert.match(verify.run, /xcrun stapler validate "\$verify_mount\/One Person Lab\.app"/);

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-mac-updater-metadata-sync-'));
  try {
    const zipFile = path.join(tempDir, 'One-Person-Lab-26.12.2-mac-arm64.zip');
    const dmgFile = path.join(tempDir, 'One-Person-Lab-26.12.2-mac-arm64.dmg');
    fs.writeFileSync(zipFile, 'stapled-zip-bytes');
    fs.writeFileSync(dmgFile, 'notarized-dmg-bytes');
    const initial = [
      'version: 26.12.291',
      'files:',
      '  - url: One-Person-Lab-26.12.2-mac-arm64.zip',
      '    sha512: stale-zip',
      '    size: 1',
      '  - url: One-Person-Lab-26.12.2-mac-arm64.dmg',
      '    sha512: stale-dmg',
      '    size: 1',
      'path: One-Person-Lab-26.12.2-mac-arm64.zip',
      'sha512: stale-zip',
      'releaseDate: "2026-12-01T17:32:12.815Z"',
      '',
    ].join('\n');
    fs.writeFileSync(path.join(tempDir, 'latest-mac.yml'), initial);
    fs.writeFileSync(path.join(tempDir, 'latest-arm64-mac.yml'), initial);
    updateElectronUpdaterMetadataForArtifact(zipFile, tempDir);
    updateElectronUpdaterMetadataForArtifact(dmgFile, tempDir);
    const macYaml = fs.readFileSync(path.join(tempDir, 'latest-mac.yml'), 'utf8');
    const arm64Yaml = fs.readFileSync(path.join(tempDir, 'latest-arm64-mac.yml'), 'utf8');
    assert.equal(macYaml, arm64Yaml);
    const parsed = parse(macYaml);
    assert.equal(parsed.files[0].size, Buffer.byteLength('stapled-zip-bytes'));
    assert.equal(parsed.files[1].size, Buffer.byteLength('notarized-dmg-bytes'));
    assert.equal(parsed.sha512, parsed.files[0].sha512);
    assert.equal(parsed.releaseDate, '2026-12-01T17:32:12.815Z');
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('DSH composition installs retry npm registry failures with clean manifest inputs', () => {
  for (const { job, name, prefix } of [
    { job: 'prepare-studio-wsl-host', name: 'Install tested DSH composition for the Windows guest Host', prefix: 'studio/' },
    { job: 'build', name: 'Install the tested DSH plugin composition', prefix: '' },
  ]) {
    const step = build[job].steps.find((candidate: any) => candidate.name === name);
    assert.ok(step, name);
    assert.equal(step.env.npm_config_fetch_retries, '5');
    assert.equal(step.env.npm_config_fetch_retry_mintimeout, '20000');
    assert.equal(step.env.npm_config_fetch_retry_maxtimeout, '120000');
    assert.equal(step.env.npm_config_fetch_timeout, '300000');
    assert.equal(step.env.npm_config_maxsockets, '8');

    let previous = -1;
    for (const command of [
      `cp ${prefix}package.json "$directory/backup-package.json"`,
      `cp ${prefix}package-lock.json "$directory/backup-package-lock.json"`,
      'for attempt in 1 2 3; do',
      `if node ${prefix}scripts/composition-build-input.mjs install --directory "$directory"; then`,
      'break',
      'if [ "$attempt" -eq 3 ]; then',
      'exit "$status"',
      `cp "$directory/backup-package.json" ${prefix}package.json`,
      `cp "$directory/backup-package-lock.json" ${prefix}package-lock.json`,
      `rm -f ${prefix}composition-receipt-applied.json`,
      'sleep 20',
      'done',
    ]) {
      const position = step.run.indexOf(command, previous + 1);
      assert.ok(position > previous, `${name}: expected ${command}`);
      previous = position;
    }
  }
});

test('Linux and Windows Desktop prebuilds overlap Standard without blocking publication and reuse verified receipts', () => {
  const bundle = read('.github/workflows/_release-bundle.yml').jobs;
  const prebuild = bundle['prebuild-desktop-platforms'];
  assert.ok(prebuild);
  assert.deepEqual(prebuild.needs, ['freeze']);
  assert.equal(prebuild.uses, './.github/workflows/build-manual.yml');
  assert.equal(prebuild.with.non_blocking_prebuild, true);
  assert.equal(prebuild.with.skip_code_quality, true);
  assert.equal(prebuild['continue-on-error'], undefined);
  assert.deepEqual(prebuild.permissions, { contents: 'read', actions: 'read' });
  for (const standardJob of ['standard-build', 'seal-standard-identity', 'standard-clean-vm-qualification', 'checkpoint-standard', 'publish-standard']) {
    const needs = Array.isArray(bundle[standardJob].needs) ? bundle[standardJob].needs : [bundle[standardJob].needs];
    assert.equal(needs.includes('prebuild-desktop-platforms'), false, `${standardJob} must not depend on prebuild-desktop-platforms`);
  }

  for (const jobId of ['prepare-studio-wsl-host', 'build', 'build-summary']) {
    assert.equal(build[jobId]['continue-on-error'], '${{ inputs.non_blocking_prebuild }}');
  }
  assert.ok(build.build['timeout-minutes'] <= 60);
  const writeReceipt = (build.build.steps as any[]).find((s) => s.name === 'Write Stable Desktop prebuild receipt');
  assert.ok(writeReceipt);
  assert.match(writeReceipt.run, /opl_app_stable_desktop_prebuild\.v1/);

  const manual = read('.github/workflows/build-manual.yml');
  assert.equal(manual.on.workflow_call.inputs.non_blocking_prebuild.default, false);
  assert.equal(manual.jobs['build-pipeline'].with.non_blocking_prebuild, '${{ inputs.non_blocking_prebuild }}');

  const addon = read('.github/workflows/_release-desktop-platform-addon.yml').jobs;
  assert.equal(addon['verify-standard-quality'].outputs.prebuild_artifact_run_id, '${{ steps.prebuild.outputs.prebuild_artifact_run_id }}');
  assert.equal(
    addon['build-platform'].if,
    "${{ inputs.platform_artifact_run_id == '' && needs.verify-standard-quality.outputs.prebuild_artifact_run_id == '' }}",
  );
  assert.match(addon['append-platform'].if, /needs\.verify-standard-quality\.outputs\.prebuild_artifact_run_id != ''/);
  const downloadStep = (addon['append-platform'].steps as any[]).find((s) => s.name === 'Download exact independently built Desktop platform artifact');
  assert.equal(
    downloadStep.with['run-id'],
    '${{ inputs.platform_artifact_run_id || needs.verify-standard-quality.outputs.prebuild_artifact_run_id || github.run_id }}',
  );
});

test('checkpoint-full downloads Standard checkpoint and Full package in parallel and finalize-full avoids duplicate hdiutil verify', () => {
  const fullAddon = read('.github/workflows/_release-full-addon.yml').jobs;
  const steps = fullAddon['checkpoint-full'].steps as any[];
  const parallelDownload = steps.find((s) => s.name === 'Download Standard checkpoint and Full package in parallel');
  assert.ok(parallelDownload);
  assert.match(parallelDownload.run, /download-github-artifact\.mjs/);
  assert.match(parallelDownload.run, /OPL_ARTIFACT_DEST=local-standard-checkpoint/);
  assert.match(parallelDownload.run, /OPL_ARTIFACT_DEST=full-output/);
  const restoreStep = steps.find((s) => s.name === 'Restore verified Standard checkpoint');
  assert.equal(restoreStep.with['local-checkpoint-dir'], 'local-standard-checkpoint');
  assert.equal(steps.some((s) => s.name === 'Download Full package asset set'), false);

  const finalizeAction = read('.github/actions/finalize-full/action.yml');
  const trustStep = (finalizeAction.runs.steps as any[]).find(
    (s) => s.name === 'Verify ARM-finalized Full distribution trust and bind manifest',
  );
  assert.match(trustStep.run, /if \[ '\$\{\{ steps\.retained_full\.outputs\.restored \}\}' = 'true' \]; then\s+hdiutil verify "\$dmg_path"/);
  assert.match(trustStep.run, /codesign --verify --deep --strict/);
  assert.match(trustStep.run, /xcrun stapler validate "\$dmg_path"/);
});
