import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  assertMaterializedFlowCapabilityBuildLock,
  compileFlowCapabilityBuildLock,
  materializeFlowCapabilityBuildLock,
  selectedFlowFullCliIds,
} from '../../scripts/build-full-first-install-package/flow-capability-build-lock.ts';
import { forbiddenFrameworkCodexPaths } from '../../scripts/full-first-install-package.ts';
import { findForbiddenClientRuntimePaths } from '../../scripts/build-full-first-install-package/precompression.ts';
import { resolveFlowRuntimeSources, resolveRuntimeSources } from '../../scripts/build-full-first-install-package/runtime-sources.ts';

test('Framework Full selection resolves, locks and materializes the L0 CLIs', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-l0-carrier-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const tools = ['xberg', 'rg', 'fd', 'jq', 'rtk', 'officecli', 'mineru-open-api'];
  const sourceKeys = ['xbergBin', 'rgBin', 'fdBin', 'jqBin', 'rtkBin', 'officeCliBin', 'mineruOpenApiBin'];
  const options = Object.fromEntries(tools.map((name, index) => {
    const file = path.join(root, name);
    fs.writeFileSync(file, `#!/bin/sh\nprintf '%s\\n' '${name} 1.0.0'\n`, { mode: 0o755 });
    return [sourceKeys[index], file];
  }));
  const compile = (selected: string[]) => {
    const strategy = {
      surface_kind: 'opl_flow_capability_strategy_projection.v1',
      authority: 'opl-flow',
      policy_schema: 'opl_flow_workflow_policy.v4',
      strategy_digest: '1'.repeat(64),
      full_distribution_plan: {
        target: 'full_offline_seed',
        items: selected.map((name) => ({ capability_ref: `cli:${name}`, id: name })),
      },
    };
    const scripts = path.join(root, 'scripts');
    fs.mkdirSync(scripts, { recursive: true });
    fs.writeFileSync(path.join(scripts, 'compile-opl-flow-capability-projections.mjs'), `
      import fs from 'node:fs';
      const strategy = ${JSON.stringify(strategy)};
      const items = JSON.parse(fs.readFileSync(process.argv[process.argv.indexOf('--resolutions') + 1], 'utf8'));
      console.log(JSON.stringify({ strategy, build_lock: {
        surface_kind: 'opl_flow_capability_build_lock.v1',
        authority: 'opl-framework', target: 'full_offline_seed',
        lock_digest: '2'.repeat(64), flow_package: { strategy_digest: strategy.strategy_digest }, items,
      } }));
    `);
    const sources = resolveFlowRuntimeSources(options, selectedFlowFullCliIds(strategy));
    assert.equal(Object.keys(sources).length, selected.length);
    const lock = compileFlowCapabilityBuildLock({ frameworkRoot: root, flowRoot: root, strategy, sources });
    const layer = path.join(root, `runtime-${selected.length}`);
    materializeFlowCapabilityBuildLock(layer, sources, lock);
    return { lock, layer, assembly: assertMaterializedFlowCapabilityBuildLock(layer) };
  };

  const { lock, assembly } = compile(tools);
  assert.deepEqual(lock.items.map((item) => item.capability_ref), tools.map((name) => `cli:${name}`));
  for (const name of tools) {
    const item = assembly.items.find((entry) => entry.capability_ref === `cli:${name}`)!;
    assert.equal(item.runtime_relative_path, `bin/${name}`);
    assert.equal(item.version, `${name} 1.0.0`);
    assert.equal(item.payload_sha256, item.source_sha256);
  }
  assert.ok(!forbiddenFrameworkCodexPaths({ flow_capability_assembly: assembly }).includes('bin/rg'));
  const old = compile(['officecli', 'mineru-open-api']);
  assert.equal(fs.existsSync(path.join(old.layer, 'bin', 'rg')), false);
  assert.ok(forbiddenFrameworkCodexPaths({ flow_capability_assembly: old.assembly }).includes('bin/rg'));
  fs.copyFileSync(options.rgBin, path.join(old.layer, 'bin', 'rg'));
  assert.throws(() => assertMaterializedFlowCapabilityBuildLock(old.layer), /unselected Flow capability payload: cli:rg/);
});

test('client runtime rejects local MinerU, Torch, large model weights and Bun', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-runtime-payload-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const dir of ['bin', 'site-packages/magic_pdf', 'site-packages/torch']) {
    fs.mkdirSync(path.join(root, dir), { recursive: true });
  }
  for (const file of ['bin/bun', 'bin/mineru-open-api', 'weights.safetensors']) {
    fs.writeFileSync(path.join(root, file), '');
  }
  fs.truncateSync(path.join(root, 'weights.safetensors'), 1024 ** 3);
  assert.deepEqual(findForbiddenClientRuntimePaths(root), [
    'bin/bun', 'site-packages/magic_pdf', 'site-packages/torch', 'weights.safetensors',
  ]);
  assert.throws(() => resolveRuntimeSources({ includeBunRuntime: true }, []), /Bun is build-only/);
});
