import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { appRoot } from '../../scripts/app-product-profile/paths.ts';
import {
  AGY_OPLPACK_MANIFEST_SCHEMA,
  FULL_AGY_OFFLINE_SEED_SCHEMA,
  assertFullAgyOfflineSeed,
  createStandaloneAgyOplpack,
  materializeFullAgyOfflineSeed,
} from '../../scripts/build-full-first-install-package/agy-offline-seed.ts';

test('SSOT document defines four-layer acceleration, dual offline seeds, deterministic isolation, and L2/L3 fallback', () => {
  const ssotPath = path.join(appRoot, 'docs', 'product', 'gui', 'dual-backend-model-routing.md');
  const content = fs.readFileSync(ssotPath, 'utf8');
  assert.match(content, /opl_full_agy_offline_seed\.v1/);
  assert.match(content, /agy-plugin-marketplaces/);
  assert.match(content, /enable-marketplace-search-tool/);
  assert.match(content, /EmbeddedGeminiHarness/);
  assert.match(content, /agy_import/);
  assert.match(content, /\/runtime-deps\/manifest\.json/);
});

test('materializeFullAgyOfflineSeed, assertFullAgyOfflineSeed, and createStandaloneAgyOplpack package and verify AGY payloads', (t) => {
  const scratchRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-app-agy-seed-test-'));
  t.after(() => fs.rmSync(scratchRoot, { recursive: true, force: true }));

  const runtimeRoot = path.join(scratchRoot, 'runtime', 'current');
  fs.mkdirSync(path.join(runtimeRoot, 'manifest'), { recursive: true });

  const prepared: Record<string, any> = {
    runtimeRoot,
    manifest: {
      version: '2026.12.4',
      runtime_assertions: {
        offline_required_payloads: [],
      },
      size_breakdown: {},
    },
  };

  // 1. Optional backward-compatibility when no AGY seed inputs are configured
  const skipped = materializeFullAgyOfflineSeed(prepared, { env: {} });
  assert.equal(skipped, null);

  // 2. Strict requirement throws when OPL_FULL_REQUIRE_AGY_SEED=1 and no inputs exist
  assert.throws(
    () => materializeFullAgyOfflineSeed(prepared, { env: { OPL_FULL_REQUIRE_AGY_SEED: '1' } }),
    /OPL_FULL_REQUIRE_AGY_SEED=1/,
  );

  // 3. Materialize from binaryPath and verify manifest + archive integrity
  const fakeAgyBinary = path.join(scratchRoot, 'fake-agy-binary');
  fs.writeFileSync(fakeAgyBinary, Buffer.from('mach-o-stub-agy-1.5.24-payload'), { mode: 0o755 });

  const seed = materializeFullAgyOfflineSeed(prepared, {
    binaryPath: fakeAgyBinary,
    version: '1.5.24',
    platform: 'darwin-arm64',
    env: {},
  });
  assert.ok(seed);
  assert.equal(seed.schema, FULL_AGY_OFFLINE_SEED_SCHEMA);
  assert.equal(seed.version, '1.5.24');
  assert.equal(seed.archive.path, 'runtime-payloads/agy-cli/1.5.24/agy-darwin-arm64.tar.zst');
  assert.equal(assertFullAgyOfflineSeed(runtimeRoot, seed), true);
  assert.equal(
    prepared.manifest.runtime_assertions.offline_required_payloads.some(
      (entry: Record<string, any>) => entry.path === seed.archive.path,
    ),
    true,
  );
  assert.equal(prepared.manifest.size_breakdown.offline_seeds.agy.version, '1.5.24');

  // 4. Standalone .oplpack generation for L3 manual offline import
  const oplpackPath = path.join(scratchRoot, 'agy-cli-1.5.24-darwin-arm64.oplpack');
  const packResult = createStandaloneAgyOplpack({
    binaryPath: fakeAgyBinary,
    version: '1.5.24',
    platform: 'darwin-arm64',
    outputPath: oplpackPath,
  });
  assert.equal(packResult.manifest.schema, AGY_OPLPACK_MANIFEST_SCHEMA);
  assert.equal(packResult.version, '1.5.24');
  assert.equal(fs.existsSync(oplpackPath), true);
  assert.ok(packResult.archive_size_bytes > 0);
});
