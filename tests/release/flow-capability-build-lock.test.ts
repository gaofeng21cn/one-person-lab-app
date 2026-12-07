import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  assertMaterializedFlowCapabilityBuildLock,
  compileFlowCapabilityBuildLock,
  flowCapabilityBuildLockCacheInput,
  materializeFlowCapabilityBuildLock,
  selectedFlowFullCliIds,
} from '../../scripts/build-full-first-install-package/flow-capability-build-lock.ts';
import { forbiddenFrameworkCodexPaths } from '../../scripts/full-first-install-package.ts';
import { findForbiddenClientRuntimePaths } from '../../scripts/build-full-first-install-package/precompression.ts';
import { resolveFlowRuntimeSources, resolveRuntimeSources } from '../../scripts/build-full-first-install-package/runtime-sources.ts';
import { listFullRuntimeNativeExecutables } from '../../scripts/build-full-first-install-package/runtime-native-trust.ts';

test('Framework Full selection resolves, locks and materializes the L0 CLIs', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-l0-carrier-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const tools = ['xberg', 'rg', 'fd', 'jq', 'rtk', 'officecli', 'mineru-open-api'];
  const sourceKeys = ['xbergBin', 'rgBin', 'fdBin', 'jqBin', 'rtkBin', 'officeCliBin', 'mineruOpenApiBin'];
  const options = Object.fromEntries(tools.map((name, index) => {
    if (name === 'xberg') {
      const sourceDir = path.join(root, 'xberg-source');
      fs.mkdirSync(path.join(sourceDir, 'lib'), { recursive: true });
      const launcher = path.join(sourceDir, 'xberg');
      fs.writeFileSync(launcher, '#!/bin/sh\n# lib/libonnxruntime is adjacent\nprintf \'xberg 1.0.0\\n\'\n', { mode: 0o755 });
      fs.writeFileSync(path.join(sourceDir, 'xberg.bin'), 'native xberg', { mode: 0o755 });
      fs.writeFileSync(path.join(sourceDir, 'lib/libonnxruntime.1.32.0.dylib'), 'runtime library');
      fs.symlinkSync('libonnxruntime.1.32.0.dylib', path.join(sourceDir, 'lib/libonnxruntime.dylib'));
      return [sourceKeys[index], launcher];
    }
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
  const companionPath = path.join(path.dirname(options.xbergBin), 'xberg.bin');
  const originalCompanion = fs.readFileSync(companionPath);
  const originalCacheInput = flowCapabilityBuildLockCacheInput(lock, options);
  fs.writeFileSync(companionPath, 'updated native xberg');
  assert.notDeepEqual(flowCapabilityBuildLockCacheInput(lock, options), originalCacheInput);
  fs.writeFileSync(companionPath, originalCompanion, { mode: 0o755 });
  assert.deepEqual(lock.items.map((item) => item.capability_ref), tools.map((name) => `cli:${name}`));
  for (const name of tools) {
    const item = assembly.items.find((entry) => entry.capability_ref === `cli:${name}`)!;
    assert.equal(item.runtime_relative_path, `bin/${name}`);
    assert.equal(item.version, `${name} 1.0.0`);
    assert.equal(item.payload_sha256, item.source_sha256);
  }
  const xbergLauncher = path.join(root, 'runtime-7/bin/xberg');
  const xbergBinary = path.join(root, 'runtime-7/bin/xberg.bin');
  const runtimeLib = path.join(root, 'runtime-7/bin/lib/libonnxruntime.1.32.0.dylib');
  assert.equal(fs.readFileSync(xbergLauncher, 'utf8'), fs.readFileSync(options.xbergBin, 'utf8'));
  assert.equal(fs.readlinkSync(path.join(root, 'runtime-7/bin/lib/libonnxruntime.dylib')), 'libonnxruntime.1.32.0.dylib');
  assert.equal(fs.lstatSync(path.join(root, 'runtime-7/bin/lib/libonnxruntime.dylib')).isSymbolicLink(), true);
  assert.ok(fs.statSync(xbergBinary).mode & 0o111);
  assert.equal(fs.readFileSync(runtimeLib, 'utf8'), 'runtime library');
  const nativePaths = listFullRuntimeNativeExecutables(path.join(root, 'runtime-7')).map((entry) => entry.relative_path);
  assert.ok(nativePaths.includes('runtime/current/bin/xberg.bin'));
  assert.ok(nativePaths.includes('runtime/current/bin/lib/libonnxruntime.1.32.0.dylib'));
  assert.ok(!nativePaths.includes('runtime/current/bin/xberg'));
  assert.ok(!forbiddenFrameworkCodexPaths({ flow_capability_assembly: assembly }).includes('bin/rg'));
  const old = compile(['officecli', 'mineru-open-api']);
  assert.equal(fs.existsSync(path.join(old.layer, 'bin', 'rg')), false);
  assert.equal(fs.existsSync(path.join(old.layer, 'bin', 'xberg.bin')), false);
  assert.equal(fs.existsSync(path.join(old.layer, 'bin', 'lib')), false);
  assert.ok(forbiddenFrameworkCodexPaths({ flow_capability_assembly: old.assembly }).includes('bin/rg'));
  fs.copyFileSync(options.rgBin, path.join(old.layer, 'bin', 'rg'));
  assert.throws(() => assertMaterializedFlowCapabilityBuildLock(old.layer), /unselected Flow capability payload: cli:rg/);
});

test('selected xberg also supports a standalone native binary source', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-xberg-single-file-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = path.join(root, 'xberg');
  const bytes = Buffer.from('native xberg executable');
  fs.writeFileSync(source, bytes, { mode: 0o755 });
  const digest = crypto.createHash('sha256').update(bytes).digest('hex');
  const layer = path.join(root, 'runtime');
  const lock = {
    lock_digest: '3'.repeat(64),
    items: [{ capability_ref: 'cli:xberg', source_ref: 'fixture@1.0.0', source_sha256: digest, version: '1.0.0' }],
  };
  materializeFlowCapabilityBuildLock(layer, { xbergBin: source }, lock);
  assert.deepEqual(fs.readFileSync(path.join(layer, 'bin/xberg')), bytes);
  assert.equal(fs.existsSync(path.join(layer, 'bin/xberg.bin')), false);
  assert.equal(fs.existsSync(path.join(layer, 'bin/lib')), false);
  assert.equal(assertMaterializedFlowCapabilityBuildLock(layer).items.length, 1);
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
