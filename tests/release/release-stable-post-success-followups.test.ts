import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { parse as parseYaml } from 'yaml';

const appRoot = path.resolve(import.meta.dirname, '../..');
const workflowPath = path.join(appRoot, '.github/workflows/release-stable-post-success-followups.yml');
const platformWorkflowPath = path.join(appRoot, '.github/workflows/_release-desktop-platform-addon.yml');
const source = fs.readFileSync(workflowPath, 'utf8');
const platformSource = fs.readFileSync(platformWorkflowPath, 'utf8');
const workflow = parseYaml(source) as Record<string, any>;
const platformWorkflow = parseYaml(platformSource) as Record<string, any>;

test('one Stable follow-up hub owns routing while each side effect remains an independent lane', () => {
  assert.equal(workflow.name, 'OPL Stable Follow-ups');
  assert.deepEqual(Object.keys(workflow.on), ['workflow_call', 'workflow_run', 'workflow_dispatch']);
  assert.deepEqual(workflow.on.workflow_run.workflows, ['OPL Stable Release Bundle']);
  assert.deepEqual(workflow.permissions, { contents: 'read', actions: 'read' });
  assert.equal(workflow.concurrency, undefined);
  assert.deepEqual(Object.keys(workflow.jobs), [
    'route',
    'observe',
    'reconcile-full-addon',
    'publish-standard-cask',
    'resolve-homebrew-full',
    'publish-homebrew-full',
    'admit',
    'reconcile-desktop-platforms',
    'receipt',
    'repair-admit',
    'repair-additive',
  ]);
  assert.deepEqual(workflow.on.workflow_dispatch.inputs.operation.options, [
    'reconcile_full_addon',
    'reconcile_homebrew_standard',
    'reconcile_homebrew_full',
    'reconcile_desktop_platform',
    'repair_additive',
  ]);
  assert.deepEqual(workflow.on.workflow_dispatch.inputs.desktop_platform.options, [
    'linux-x64',
    'windows-x64',
  ]);
  for (const input of ['repair_source_commit', 'expected_old_asset_id', 'expected_old_asset_digest', 'operator_confirmation']) {
    assert.equal(workflow.on.workflow_dispatch.inputs[input].required, false);
  }
  for (const retired of [
    'release-attempt-observability.yml',
    'release-full-addon-follower.yml',
    'release-homebrew-standard-follower.yml',
    'release-homebrew-full-follower.yml',
  ]) {
    assert.equal(fs.existsSync(path.join(appRoot, '.github/workflows', retired)), false);
  }
});

test('automatic routing does not couple independent follower outcomes', () => {
  const route = workflow.jobs.route;
  assert.deepEqual(Object.keys(route.outputs), [
    'source_run_id',
    'source_operation',
    'observe',
    'full_addon',
    'homebrew_standard',
    'homebrew_full',
    'desktop_platforms',
    'repair_additive',
  ]);
  assert.equal(workflow.jobs.observe.if, "${{ needs.route.outputs.observe == 'true' }}");
  assert.equal(workflow.jobs['reconcile-full-addon'].if, "${{ needs.route.outputs.full_addon == 'true' }}");
  assert.equal(workflow.jobs['publish-standard-cask'].if, "${{ needs.route.outputs.homebrew_standard == 'true' }}");
  assert.equal(workflow.jobs['resolve-homebrew-full'].if, "${{ needs.route.outputs.homebrew_full == 'true' }}");
  assert.equal(workflow.jobs['reconcile-full-addon'].outputs.owner_run_id, '${{ steps.full.outputs.owner_run_id }}');
  assert.equal(workflow.jobs['reconcile-full-addon'].steps.at(-1).with.smoke_harness_ref,
    "${{ github.event_name == 'workflow_dispatch' && inputs.operation == 'reconcile_full_addon' && inputs.smoke_harness_ref || '' }}");
  assert.equal(workflow.jobs.admit.if, "${{ needs.route.outputs.desktop_platforms == 'true' }}");
  assert.equal(workflow.jobs['repair-admit'].if, "${{ needs.route.outputs.repair_additive == 'true' }}");
  assert.deepEqual(workflow.jobs['publish-homebrew-full'].needs, ['resolve-homebrew-full']);
  assert.equal(workflow.jobs['publish-homebrew-full'].uses, './.github/workflows/_release-homebrew-full-publish.yml');
});

test('Standard preparation overlaps build while Full VM reuses its native cohort prefetch', () => {
  const read = (name: string) => parseYaml(fs.readFileSync(path.join(appRoot, '.github/workflows', name), 'utf8'));
  const standard = read('_release-bundle.yml').jobs;
  assert.deepEqual(standard['prepare-standard-vm-inputs'].needs, ['freeze']);
  assert.ok(!standard['standard-build'].needs.includes('prepare-standard-vm-inputs'));
  assert.ok(standard['standard-clean-vm-qualification'].needs.includes('seal-standard-identity'));
  const full = read('_release-full-addon.yml').jobs;
  assert.equal(full['prepare-full-vm-inputs'], undefined);
  assert.ok(!full['full-build'].needs.includes('prepare-full-vm-inputs'));
  assert.ok(!full['full-clean-vm-qualification'].needs.includes('prepare-full-vm-inputs'));
  assert.equal(full['full-clean-vm-qualification'].with.prepared_inputs_artifact, undefined);
  assert.ok(!full['full-clean-vm-qualification'].needs.includes('full-qualification'));
  assert.ok(full['checkpoint-full'].needs.includes('full-qualification'));
  assert.ok(full['checkpoint-full'].needs.includes('full-clean-vm-qualification'));
  const prepare = read('_prepare-clean-vm-inputs.yml').jobs.prepare;
  assert.equal(prepare['continue-on-error'], true);
  assert.ok(prepare['timeout-minutes'] <= 10);
  const vmSteps = Object.values(read('opl-first-run-vm.yml').jobs).flatMap((job: any) => job.steps ?? []);
  const restore = vmSteps.find((step: any) => step.name === 'Restore prepared install tarballs');
  assert.equal(restore['continue-on-error'], true);
  assert.ok(vmSteps.indexOf(restore) < vmSteps.findIndex((step: any) => step.name === 'Prefetch Codex package install assets'));
});

test('admission binds the exact published mutable Stable source without requiring Latest', () => {
  const admit = workflow.jobs.admit;
  const sourceStep = admit.steps.find((step: Record<string, any>) => step.name === 'Validate successful Stable source run');
  assert.equal(admit.if, "${{ needs.route.outputs.desktop_platforms == 'true' }}");
  assert.equal(
    sourceStep.env.SOURCE_HEAD_SHA,
    "${{ github.event_name == 'workflow_run' && github.event.workflow_run.head_sha || '' }}",
  );
  assert.match(source, /opl-release-operation-admission-\$SOURCE_RUN_ID/);
  assert.match(source, /opl-release-standard-checkpoint-\$SOURCE_RUN_ID/);
  assert.match(source, /opl-release-standard-operation-checkpoint-\$SOURCE_RUN_ID/);
  assert.match(source, /\.desktop_additional_platforms/);
  assert.match(source, /platforms="\$\(jq -cn --arg platform/);
  assert.match(source, /\.immutable == false/);
  assert.doesNotMatch(source, /releases\/latest/);
});

test('Linux and Windows build and append independently with only public mutation globally locked', () => {
  const reconcile = workflow.jobs['reconcile-desktop-platforms'];
  assert.equal(reconcile.strategy['fail-fast'], false);
  assert.equal(reconcile.strategy.matrix.platform_id, '${{ fromJSON(needs.admit.outputs.desktop_platforms) }}');
  assert.match(reconcile.concurrency.group, /matrix\.platform_id/);
  assert.equal(reconcile.uses, './.github/workflows/_release-desktop-platform-addon.yml');

  assert.deepEqual(Object.keys(platformWorkflow.jobs), [
    'verify-standard-quality',
    'build-platform',
    'append-platform',
    'receipt',
  ]);
  assert.equal(platformWorkflow.jobs['build-platform'].uses, './.github/workflows/build-manual.yml');
  assert.deepEqual(platformWorkflow.jobs['build-platform'].needs, ['verify-standard-quality']);
  assert.equal(
    platformWorkflow.jobs['build-platform'].with.skip_code_quality,
    '${{ fromJSON(needs.verify-standard-quality.outputs.skip_code_quality) }}',
  );
  assert.match(platformWorkflow.jobs['build-platform'].with.platform_ids, /inputs\.platform_id/);
  const append = platformWorkflow.jobs['append-platform'];
  assert.deepEqual(append.needs, ['verify-standard-quality', 'build-platform']);
  assert.equal(append.environment, 'release-stable');
  assert.equal(append.concurrency.group, 'opl-release-bundle-global');
  assert.deepEqual(append.permissions, { contents: 'write', actions: 'read' });
  const install = append.steps.find(
    (step: Record<string, any>) => step.name === 'Install App release tooling dependencies',
  );
  const installIndex = platformSource.indexOf('name: Install App release tooling dependencies');
  const materializeIndex = platformSource.indexOf('name: Materialize one exact Desktop platform append');
  assert.equal(install.run, 'npm ci --ignore-scripts --no-audit --no-fund');
  assert.notEqual(installIndex, -1);
  assert.ok(installIndex < materializeIndex);
  assert.match(platformSource, /--platform-manifest desktop-platform-manifest\.json/);
  assert.match(platformSource, /opl_app_desktop_platform_manifest\.v1/);
  assert.match(platformSource, /opl-stable-desktop-append-\$\{\{ inputs\.source_run_id \}\}-\$\{\{ inputs\.platform_id \}\}/);
});

function selectDesktopPlatforms(platforms: unknown, requestedPlatform = '') {
  const bind = workflow.jobs.admit.steps.find((step: Record<string, any>) => step.id === 'bind');
  const script = String(bind.run);
  const start = script.indexOf('platforms="$(jq -cer .desktop_additional_platforms "$control")"');
  const end = script.indexOf('test "$(jq -er .cohort.app_sha "$control")"', start);
  assert.ok(start >= 0 && end > start);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-desktop-selection-'));
  try {
    fs.writeFileSync(path.join(root, 'control.json'), JSON.stringify({ desktop_additional_platforms: platforms }));
    return spawnSync('bash', ['-c', `set -euo pipefail\ncontrol=control.json\n${script.slice(start, end)}\nprintf '%s\\n' "$platforms" "$applicable"`], {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, REQUESTED_PLATFORM: requestedPlatform },
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test('an empty authorized Desktop selection skips the platform matrix', () => {
  const result = selectDesktopPlatforms([]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, '[]\nfalse\n');
  assert.equal(workflow.jobs.admit.outputs.applicable, '${{ steps.bind.outputs.applicable }}');
  assert.equal(workflow.jobs['reconcile-desktop-platforms'].if, "${{ needs.admit.outputs.applicable == 'true' }}");
  const bind = workflow.jobs.admit.steps.find((step: Record<string, any>) => step.id === 'bind');
  assert.match(bind.run, /echo "applicable=\$applicable"/);
});

test('Desktop followers preserve selected supported platforms and narrow explicit recovery', () => {
  for (const platforms of [['linux-x64'], ['windows-x64'], ['linux-x64', 'windows-x64']]) {
    const result = selectDesktopPlatforms(platforms);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, `${JSON.stringify(platforms)}\ntrue\n`);
  }
  const result = selectDesktopPlatforms(['linux-x64', 'windows-x64'], 'windows-x64');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, '["windows-x64"]\ntrue\n');
});

test('Desktop followers reject invalid selections and unselected explicit recovery', () => {
  for (const platforms of [null, 'linux-x64', {}, ['macos-arm64'], ['linux-x64', 'linux-x64'], [1]]) {
    assert.notEqual(selectDesktopPlatforms(platforms).status, 0, JSON.stringify(platforms));
  }
  assert.notEqual(selectDesktopPlatforms([], 'linux-x64').status, 0);
  assert.notEqual(selectDesktopPlatforms(['linux-x64'], 'windows-x64').status, 0);
  assert.notEqual(selectDesktopPlatforms(['linux-x64'], 'unknown').status, 0);
});

test('aggregate manifest is the last platform append and no Desktop lane owns Full or Latest', () => {
  assert.match(platformSource, /Append or reconcile only this Desktop platform/);
  assert.match(platformSource, /scripts\/append-stable-desktop-assets\.ts/);
  assert.doesNotMatch(source + platformSource, /operation:"append_full"|release-stable\.yml\/dispatches/);
  assert.doesNotMatch(source + platformSource, /gh release create|make_latest/);
});

test('Desktop receipt reports the selected platform set without becoming a Standard gate', () => {
  const receipt = workflow.jobs.receipt;
  assert.equal(receipt.if, "${{ always() && needs.admit.result == 'success' }}");
  assert.deepEqual(receipt.needs, ['admit', 'reconcile-desktop-platforms']);
  assert.match(source, /opl_app_stable_desktop_followup\.v1/);
  assert.match(source, /platform_reconcile:\$result/);
  assert.match(source, /required_for_standard_or_latest:false/);
});

function desktopQualityVerifyScript(): string {
  const step = platformWorkflow.jobs['verify-standard-quality'].steps.find(
    (entry: Record<string, any>) => entry.name === 'Verify exact Standard cohort identity',
  );
  assert.equal(step?.id, 'verify');
  return String(step.run);
}

function standardIdentityReceipt(input: {
  runId: string;
  digest: string;
  app: string;
  shell: string;
  framework: string;
  status?: string;
  runAttempt?: number;
}): Record<string, unknown> {
  return {
    schema: 'opl_standard_release_identity_receipt.v2',
    status: input.status ?? 'passed',
    source: {
      repository: 'gaofeng21cn/one-person-lab-app',
      run_id: input.runId,
      run_attempt: input.runAttempt ?? 1,
    },
    release: {
      channel: 'stable',
      bundle_digest: input.digest,
    },
    cohort: {
      app_sha: input.app,
      shell_sha: input.shell,
      framework_sha: input.framework,
    },
  };
}

function standardQualificationReceipt(input: {
  producerRunId: string;
  digest: string;
  app: string;
  shell: string;
  framework: string;
}): Record<string, unknown> {
  return {
    schema: 'opl_app_artifact_qualification_receipt.v1',
    status: 'passed',
    package_profile: 'standard',
    release_cohort_ref: input.digest,
    qualification: {
      source_artifact_run_id: input.producerRunId,
      source_artifact_name: `opl-release-standard-vm-bound-${input.producerRunId}`,
      result: 'passed',
    },
    cohort: {
      app_sha: input.app,
      shell_sha: input.shell,
      framework_sha: input.framework,
    },
  };
}

function standardBuildReceipt(producerRunId: string): Record<string, unknown> {
  return {
    surface_kind: 'opl_release_bundle_executor_receipt.v1',
    track: 'standard',
    outcome: 'complete',
    remote_target: `github-actions:gaofeng21cn/one-person-lab-app/runs/${producerRunId}/standard-build`,
  };
}

function runDesktopQualityVerify(input: {
  digest?: string;
  app?: string;
  shell?: string;
  framework?: string;
  stage?: string;
  bundleDigest?: string;
  controlApp?: string;
  identity?: Record<string, unknown> | false;
  runId?: string;
  identityRunId?: string;
  operationKind?: string;
  producerRunId?: string;
  qualificationProducerRunId?: string;
  platformShell?: string;
  canonicalShell?: string;
  compositionFingerprint?: string;
  sourceGateDigest?: string;
}): { status: number | null; admitted: boolean; fingerprint?: string } {
  const app = input.app ?? 'a'.repeat(40);
  const shell = input.shell ?? 'c'.repeat(40);
  const framework = input.framework ?? 'd'.repeat(40);
  const digest = input.digest ?? `sha256:${'b'.repeat(64)}`;
  const runId = input.runId ?? '30230000001';
  const operationKind = input.operationKind ?? 'standard';
  const producerRunId = input.producerRunId ?? runId;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-desktop-quality-'));
  const checkpointRoot = path.join(root, 'standard-checkpoint');
  const output = path.join(root, 'github-output');
  fs.mkdirSync(checkpointRoot, { recursive: true });
  fs.writeFileSync(output, '');
  const bin = path.join(root, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'gh'), `#!/bin/sh\nprintf '%s' '${JSON.stringify({ merge_base_commit: { sha: input.canonicalShell ?? input.platformShell }, status: 'ahead' })}'\n`, { mode: 0o755 });
  fs.writeFileSync(
    path.join(checkpointRoot, 'checkpoint.json'),
    JSON.stringify({ checkpoint_stage: input.stage ?? 'standard_built' }),
  );
  fs.writeFileSync(
    path.join(checkpointRoot, 'bundle.json'),
    JSON.stringify({
      release: { channel: 'stable', prerelease: false },
      bundle_digest: input.bundleDigest ?? digest,
      sources: {
        app: { source_commit: app },
        shell: { source_commit: shell },
        framework: { source_commit: framework },
      },
    }),
  );
  const sourceGate = JSON.stringify({
    operation_fingerprint: input.compositionFingerprint ?? 'opl-desktop-stable-release',
  });
  fs.writeFileSync(path.join(checkpointRoot, 'source-gate.json'), sourceGate);
  fs.writeFileSync(
    path.join(checkpointRoot, 'stable-operation-control.json'),
    JSON.stringify({
      source_gate_digest: input.sourceGateDigest ?? `sha256:${createHash('sha256').update(sourceGate).digest('hex')}`,
      cohort: {
        app_sha: input.controlApp ?? app,
        shell_sha: shell,
        framework_sha: framework,
      },
    }),
  );
  if (input.identity !== false) {
    fs.writeFileSync(
      path.join(checkpointRoot, 'standard-identity-receipt.json'),
      `${JSON.stringify(input.identity ?? standardIdentityReceipt({
        runId: input.identityRunId ?? producerRunId,
        digest,
        app,
        shell,
        framework,
      }))}\n`,
    );
  }
  if (operationKind === 'resume_standard') {
    fs.writeFileSync(
      path.join(checkpointRoot, 'standard-clean-vm-qualification-receipt.json'),
      `${JSON.stringify(standardQualificationReceipt({
        producerRunId: input.qualificationProducerRunId ?? producerRunId,
        digest,
        app,
        shell,
        framework,
      }))}\n`,
    );
    fs.writeFileSync(
      path.join(checkpointRoot, 'standard-build-receipt.json'),
      `${JSON.stringify(standardBuildReceipt(input.qualificationProducerRunId ?? producerRunId))}\n`,
    );
  }
  try {
    const result = spawnSync('bash', ['-c', desktopQualityVerifyScript().replaceAll('${{ inputs.platform_id }}', 'windows-x64')], {
      cwd: root,
      encoding: 'utf8',
      env: {
        ...process.env,
        OPL_FAMILY_OWNER: 'gaofeng21cn',
        OPERATION_KIND: operationKind,
        SOURCE_RUN_ID: runId,
        SOURCE_BUNDLE_DIGEST: digest,
        APP_REF: app,
        SHELL_REF: shell,
        FRAMEWORK_REF: framework,
        PLATFORM_SHELL_REF: input.platformShell ?? '',
        STAGE_DIR: root,
        PATH: `${bin}${path.delimiter}${process.env.PATH}`,
        GITHUB_OUTPUT: output,
      },
    });
    const lines = fs.readFileSync(output, 'utf8').split('\n');
    const admitted = lines.includes('skip_code_quality=true');
    const fingerprint = lines.find(line => line.startsWith('stable_composition_fingerprint='))?.split('=')[1];
    const requiresPlatformComposition = lines.includes('requires_platform_composition=true');
    return {
      status: result.status,
      admitted,
      ...(fingerprint ? { fingerprint } : {}),
      ...(requiresPlatformComposition ? { requiresPlatformComposition } : {}),
    };
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test('Desktop add-on skip_code_quality requires the Standard checkpoint identity', () => {
  const resolve = platformWorkflow.jobs['verify-standard-quality'].steps.find(
    (entry: Record<string, any>) => entry.id === 'source',
  );
  const verify = platformWorkflow.jobs['verify-standard-quality'].steps.find(
    (entry: Record<string, any>) => entry.id === 'verify',
  );
  assert.match(String(resolve?.run), /echo "operation_kind=\$operation_kind"/);
  assert.equal(verify?.env?.OPERATION_KIND, '${{ steps.source.outputs.operation_kind }}');

  assert.equal(runDesktopQualityVerify({}).status, 0);
  assert.equal(runDesktopQualityVerify({}).admitted, true);
  const fingerprint = `opl-desktop-stable-release:dsh-composition:123:${'b'.repeat(64)}`;
  assert.deepEqual(runDesktopQualityVerify({ compositionFingerprint: fingerprint }), { status: 0, admitted: true, fingerprint });
  assert.equal(runDesktopQualityVerify({ compositionFingerprint: fingerprint, sourceGateDigest: `sha256:${'0'.repeat(64)}` }).admitted, false);
  assert.equal(runDesktopQualityVerify({ stage: 'standard_qualified' }).admitted, true);
  assert.deepEqual(runDesktopQualityVerify({ platformShell: 'f'.repeat(40) }), { status: 0, admitted: false });
  assert.deepEqual(
    runDesktopQualityVerify({ compositionFingerprint: fingerprint, platformShell: 'f'.repeat(40) }),
    { status: 0, admitted: false, requiresPlatformComposition: true },
  );
  assert.equal(
    platformWorkflow.jobs['verify-standard-quality'].outputs.stable_composition_fingerprint,
    '${{ steps.platform-composition.outputs.stable_composition_fingerprint || steps.verify.outputs.stable_composition_fingerprint }}',
  );
  const platformComposition = platformWorkflow.jobs['verify-standard-quality'].steps.find(
    (entry: Record<string, any>) => entry.id === 'platform-composition',
  );
  assert.match(String(platformComposition?.run), /stable-dsh-composition\.mjs resolve/);
  assert.match(String(platformComposition?.run), /awk 'NF \{ line = \$0 \} END \{ print line \}'/);
  assert.match(String(platformComposition?.run), /\^opl-desktop-stable-release:dsh-composition:\[1-9\]\[0-9\]\*:\[0-9a-f\]\{64\}\$/);
  assert.notEqual(runDesktopQualityVerify({ platformShell: 'f'.repeat(40), canonicalShell: 'e'.repeat(40) }).status, 0);
  assert.equal(
    runDesktopQualityVerify({
      operationKind: 'resume_standard',
      runId: '88888888888',
      producerRunId: '11111111111',
    }).admitted,
    true,
  );
  assert.equal(runDesktopQualityVerify({ stage: 'standard_published' }).admitted, false);
  assert.equal(runDesktopQualityVerify({ bundleDigest: `sha256:${'e'.repeat(64)}` }).admitted, false);
  assert.equal(runDesktopQualityVerify({ controlApp: 'f'.repeat(40) }).admitted, false);
  assert.equal(runDesktopQualityVerify({ identity: false }).admitted, false);
  assert.equal(runDesktopQualityVerify({ identity: {} }).admitted, false);
  assert.equal(runDesktopQualityVerify({ identityRunId: '9' }).admitted, false);
  assert.equal(runDesktopQualityVerify({
    identity: standardIdentityReceipt({
      runId: '30230000001',
      digest: `sha256:${'e'.repeat(64)}`,
      app: 'a'.repeat(40),
      shell: 'c'.repeat(40),
      framework: 'd'.repeat(40),
    }),
  }).admitted, false);
  assert.equal(runDesktopQualityVerify({
    identity: standardIdentityReceipt({
      runId: '30230000001',
      digest: `sha256:${'b'.repeat(64)}`,
      app: 'f'.repeat(40),
      shell: 'c'.repeat(40),
      framework: 'd'.repeat(40),
    }),
  }).admitted, false);
  assert.equal(runDesktopQualityVerify({
    identity: standardIdentityReceipt({
      runId: '30230000001',
      digest: `sha256:${'b'.repeat(64)}`,
      app: 'a'.repeat(40),
      shell: 'c'.repeat(40),
      framework: 'd'.repeat(40),
      status: 'failed',
    }),
  }).admitted, false);
  assert.equal(runDesktopQualityVerify({
    identity: standardIdentityReceipt({
      runId: '30230000001',
      digest: `sha256:${'b'.repeat(64)}`,
      app: 'a'.repeat(40),
      shell: 'c'.repeat(40),
      framework: 'd'.repeat(40),
      runAttempt: 2,
    }),
  }).admitted, false);
  assert.equal(
    runDesktopQualityVerify({
      operationKind: 'resume_standard',
      runId: '88888888888',
      producerRunId: '22222222222',
      qualificationProducerRunId: '11111111111',
    }).admitted,
    false,
  );
  assert.equal(runDesktopQualityVerify({ digest: '' }).admitted, false);
  assert.equal(runDesktopQualityVerify({ app: 'main' }).admitted, false);
});

test('additive installer repair remains one same-tag protected compare-and-swap path', () => {
  const admit = workflow.jobs['repair-admit'];
  const repair = workflow.jobs['repair-additive'];
  assert.equal(admit.if, "${{ needs.route.outputs.repair_additive == 'true' }}");
  assert.equal(repair.if, "${{ needs.repair-admit.result == 'success' }}");
  assert.equal(repair.concurrency.group, 'opl-release-bundle-global');
  assert.deepEqual(repair.permissions, { contents: 'write', actions: 'read' });
  assert.match(source, /test "\$OPERATOR_CONFIRMATION" = 'REPAIR ADDITIVE INSTALLER'/);
  assert.match(source, /--repair-additive/);
  assert.match(source, /--expected-old-asset-id/);
  assert.doesNotMatch(source, /--clobber|gh run rerun|gh run cancel/);
});
