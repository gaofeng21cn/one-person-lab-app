import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { parse as parseYaml } from 'yaml';
import { validateWorkflows } from '../../scripts/validate-workflows.ts';

const appRoot = path.resolve(import.meta.dirname, '../..');

test('repository ships exactly the 4 flat workflows and all local references are valid', () => {
  const issues = validateWorkflows(appRoot);
  assert.deepEqual(issues, []);
});

test('.opl-release.json lanes match actual flat workflow files and run-name patterns', () => {
  const config = JSON.parse(fs.readFileSync(path.join(appRoot, '.opl-release.json'), 'utf8'));
  const laneNames = config.lanes.map((lane: any) => lane.lane);
  assert.deepEqual(laneNames, ['nightly', 'stable', 'stable-full']);

  const stableWf = parseYaml(fs.readFileSync(path.join(appRoot, '.github/workflows/release-stable.yml'), 'utf8')) as any;
  assert.equal(typeof stableWf['run-name'], 'string');
  const stableLane = config.lanes.find((l: any) => l.lane === 'stable');
  const fullLane = config.lanes.find((l: any) => l.lane === 'stable-full');
  assert.match('OPL Stable Release 26.12.4 [targets:all]', new RegExp(stableLane.title_pattern));
  assert.match('OPL Stable Release 26.12.4 [targets:standard]', new RegExp(stableLane.title_pattern));
  assert.match('OPL Stable Release 26.12.4 [targets:all]', new RegExp(fullLane.title_pattern));
  assert.match('OPL Stable Release 26.12.4 [targets:full]', new RegExp(fullLane.title_pattern));
});
