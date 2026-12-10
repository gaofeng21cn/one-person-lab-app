import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { parse as parseYaml } from 'yaml';
import { validateWorkflows } from '../../scripts/validate-workflows.ts';

const appRoot = path.resolve(import.meta.dirname, '../..');

test('repository ships exactly the 5 flat workflows and all local references are valid', () => {
  const issues = validateWorkflows(appRoot);
  assert.deepEqual(issues, []);
});

test('.opl-release.json lanes match actual flat workflow files and run-name patterns', () => {
  const config = JSON.parse(fs.readFileSync(path.join(appRoot, '.opl-release.json'), 'utf8'));
  const laneNames = config.lanes.map((lane: any) => lane.lane);
  assert.deepEqual(laneNames, ['nightly', 'stable', 'stable-full', 'android']);

  const stableWf = parseYaml(fs.readFileSync(path.join(appRoot, '.github/workflows/release-stable.yml'), 'utf8')) as any;
  assert.equal(typeof stableWf['run-name'], 'string');
  const stableLane = config.lanes.find((l: any) => l.lane === 'stable');
  const fullLane = config.lanes.find((l: any) => l.lane === 'stable-full');
  assert.match('OPL Stable Release 26.12.4 [targets:all]', new RegExp(stableLane.title_pattern));
  assert.match('OPL Stable Release 26.12.4 [targets:standard]', new RegExp(stableLane.title_pattern));
  assert.match('OPL Stable Release 26.12.4 [targets:android]', new RegExp(stableLane.title_pattern));
  assert.match('OPL Stable Release 26.12.4 [targets:linux-full]', new RegExp(stableLane.title_pattern));
  assert.match('OPL Stable Release 26.12.4 [targets:windows-full]', new RegExp(stableLane.title_pattern));
  assert.match('OPL Stable Release 26.12.4 [targets:wsl-base]', new RegExp(stableLane.title_pattern));
  assert.match('OPL Stable Release 26.12.4 [targets:all]', new RegExp(fullLane.title_pattern));
  assert.match('OPL Stable Release 26.12.4 [targets:full]', new RegExp(fullLane.title_pattern));
  assert.match('OPL Stable Release 26.12.4 [targets:linux-full]', new RegExp(fullLane.title_pattern));
  assert.match('OPL Stable Release 26.12.4 [targets:windows-full]', new RegExp(fullLane.title_pattern));
});

test('validateWorkflows rejects Bash 4+ case-modification expansions incompatible with macOS /bin/bash 3.2', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-bash32-check-'));
  try {
    fs.mkdirSync(path.join(tmpDir, '.github', 'workflows'), { recursive: true });
    fs.copyFileSync(path.join(appRoot, '.opl-release.json'), path.join(tmpDir, '.opl-release.json'));
    for (const name of ['ci.yml', 'release-nightly.yml', 'release-webui.yml', 'release-android.yml']) {
      fs.writeFileSync(path.join(tmpDir, '.github', 'workflows', name), 'name: stub\non: workflow_dispatch\njobs: {}\n');
    }
    fs.writeFileSync(
      path.join(tmpDir, '.github', 'workflows', 'release-stable.yml'),
      [
        'name: stub',
        'on: workflow_dispatch',
        'jobs:',
        '  build-full:',
        '    runs-on: macos-15',
        '    steps:',
        '      - name: Bad bash4 upper',
        '        run: echo "OPL_FULL_${tool^^}_BIN=/tmp/xberg" >> "$GITHUB_ENV"',
        '',
      ].join('\n'),
    );
    const issues = validateWorkflows(tmpDir);
    assert.equal(issues.length, 1);
    assert.match(issues[0]!.message, /Bash 4\+ case expansion/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('release workflows unlock parallel WebUI/Android prebuilds, scoped concurrency, cache, and reusable VM attestation', () => {
  const stableWf = parseYaml(fs.readFileSync(path.join(appRoot, '.github/workflows/release-stable.yml'), 'utf8')) as any;
  const androidWf = parseYaml(fs.readFileSync(path.join(appRoot, '.github/workflows/release-android.yml'), 'utf8')) as any;
  const ciWf = parseYaml(fs.readFileSync(path.join(appRoot, '.github/workflows/ci.yml'), 'utf8')) as any;
  const setupDepsAction = parseYaml(fs.readFileSync(path.join(appRoot, '.github/actions/setup-active-shell-deps/action.yml'), 'utf8')) as any;

  assert.match(String(stableWf.concurrency.group), /inputs\.targets/);
  assert.deepEqual(stableWf.jobs.webui.needs, ['prepare']);
  assert.deepEqual(stableWf.jobs['build-android-early'].needs, ['prepare']);
  assert.deepEqual(stableWf.jobs.android.needs, ['prepare', 'publish-standard', 'build-android-early']);
  assert.match(String(stableWf.jobs.android.with.prebuilt_in_current_run), /build-android-early/);
  assert.ok(androidWf.on.workflow_call.inputs.prebuilt_in_current_run);
  assert.match(String(androidWf.concurrency.group), /inputs\.version/);

  const vmStep = stableWf.jobs['vm-smoke-standard'].steps.find(
    (s: any) => s.name === 'Verify live in-VM 7-Surface UI Walkthrough Atlas (Standard)',
  );
  assert.match(String(vmStep?.run), /standard-clean-vm-qualification\.json/);
  assert.match(String(vmStep?.run), /dsh_composition_id/);

  const pubStdStep = stableWf.jobs['publish-standard'].steps.find(
    (s: any) => s.name === 'Create or update GitHub Release and upload Standard manifests',
  );
  assert.match(String(pubStdStep?.run), /clean_vm_ui_qualification/);

  const restoreStep = setupDepsAction.runs.steps.find((s: any) => s.id === 'restore-shell-install-cache');
  assert.ok(restoreStep);
  assert.doesNotMatch(String(restoreStep.if), /github\.event_name == 'push'/);
  assert.match(String(restoreStep.with.path), /electron/);

  const depStep = ciWf.jobs['release-tests'].steps.find(
    (s: any) => s.name === 'Verify four-platform build dependency resolution',
  );
  assert.ok(depStep);
  assert.ok(depStep.env?.GH_TOKEN);
  assert.match(String(depStep.run), /linux arm64/);
});
