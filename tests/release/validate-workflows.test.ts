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
