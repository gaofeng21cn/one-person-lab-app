import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  prepareFleetBridgePayload,
  syncFleetBridgePayload,
  verifyFleetBridgePayload,
} from '../../scripts/prepare-fleet-bridge-payload.ts';

function fixture(t: { after: (fn: () => void) => void }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-fleet-bridge-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const archive = path.join(root, 'input.tar.zst');
  const manifest = path.join(root, 'input.json');
  const archiveBytes = Buffer.from('fleet bridge fixture');
  const sha256 = createHash('sha256').update(archiveBytes).digest('hex');
  const writeManifest = (overrides = {}) => fs.writeFileSync(manifest, JSON.stringify({
    schema: 'opl_fleet_bridge_embedded_bundle.v1',
    build: '104',
    archive: { sha256: `sha256:${sha256}`, size_bytes: archiveBytes.length },
    future_field: true,
    ...overrides,
  }));
  fs.writeFileSync(archive, archiveBytes);
  writeManifest();
  const env = {
    OPL_FLEET_BRIDGE_EMBEDDED_ARCHIVE: archive,
    OPL_FLEET_BRIDGE_EMBEDDED_MANIFEST: manifest,
    OPL_REQUIRE_FLEET_BRIDGE_PAYLOAD: 'true',
  };
  return { root, archive, archiveBytes, manifest, sha256, writeManifest, env };
}

test('Fleet Bridge payload is optional for development and mandatory when the macOS release gate is enabled', (t) => {
  const { root, env } = fixture(t);
  const shellRoot = path.join(root, 'shell');
  assert.equal(prepareFleetBridgePayload(shellRoot, {}), null);
  assert.equal(fs.existsSync(shellRoot), false);
  fs.mkdirSync(path.join(shellRoot, 'resources', 'opl-fleet-bridge'), { recursive: true });
  assert.equal(prepareFleetBridgePayload(shellRoot, {}), null);
  assert.throws(() => prepareFleetBridgePayload(shellRoot, {
    OPL_REQUIRE_FLEET_BRIDGE_PAYLOAD: 'true',
  }), /Required Fleet Bridge payload is missing/);
  assert.throws(() => prepareFleetBridgePayload(shellRoot, {
    OPL_FLEET_BRIDGE_EMBEDDED_ARCHIVE: env.OPL_FLEET_BRIDGE_EMBEDDED_ARCHIVE,
  }), /Set both/);
});

test('Fleet Bridge payload verifies the schema and digest before publishing resources', (t) => {
  const { root, archive, archiveBytes, sha256, writeManifest, env } = fixture(t);
  const shellRoot = path.join(root, 'shell');
  const prepared = prepareFleetBridgePayload(shellRoot, env)!;
  assert.equal(prepared.directory, path.join(shellRoot, 'resources', 'opl-fleet-bridge'));
  assert.equal(prepared.sha256, sha256);
  assert.deepEqual(prepareFleetBridgePayload(shellRoot, { OPL_REQUIRE_FLEET_BRIDGE_PAYLOAD: 'true' }), prepared);
  const app = path.join(root, 'One Person Lab.app');
  const built = syncFleetBridgePayload(app, prepared)!;
  assert.deepEqual(fs.readFileSync(built.archive), archiveBytes);
  assert.deepEqual(verifyFleetBridgePayload(path.join(app, 'Contents', 'Resources'), true), built);

  fs.writeFileSync(archive, Buffer.alloc(archiveBytes.length, 1));
  assert.throws(() => prepareFleetBridgePayload(shellRoot, env), /SHA-256 mismatch/);
  assert.deepEqual(fs.readFileSync(prepared.archive), archiveBytes);
  fs.writeFileSync(archive, archiveBytes);
  writeManifest({ schema: 'other.v1' });
  assert.throws(() => prepareFleetBridgePayload(shellRoot, env), /manifest requires schema/);
  assert.equal(verifyFleetBridgePayload(path.join(shellRoot, 'resources'), true)?.sha256, sha256);
});

test('macOS Fleet Bridge provisioning honors opt-out, headless and explicit skip before touching the archive', (t) => {
  const { root, archive, archiveBytes, env } = fixture(t);
  const stage = prepareFleetBridgePayload(root, env)!;
  const app = path.join(root, 'One Person Lab.app');
  const installedPayload = syncFleetBridgePayload(app, stage)!;
  fs.writeFileSync(installedPayload.archive, Buffer.alloc(archiveBytes.length, 2));
  assert.notDeepEqual(fs.readFileSync(archive), fs.readFileSync(installedPayload.archive));
  const state = path.join(root, 'state');
  fs.mkdirSync(state);
  const receipt = path.join(state, 'fleet-bridge-bootstrap-receipt.json');
  const bridge = path.join(root, 'OPL Fleet Bridge.app');
  const install = fs.readFileSync(new URL('../../install.sh', import.meta.url), 'utf8');
  const functions = install.slice(0, install.indexOf('\nif [ "$STABLE_MACOS_INSTALL" = "1" ]; then\n'));
  const run = (extraEnv = {}) => spawnSync('bash', ['-s'], {
    input: `${functions}\nis_macos() { return 0; }\nprovision_macos_fleet_bridge_if_needed "$OPL_TEST_APP" "$OPL_TEST_BRIDGE"\n`,
    env: {
      ...process.env, OPL_TEST_APP: app, OPL_TEST_BRIDGE: bridge,
      OPL_STATE_DIR: state, OPL_INSTALL_RUNTIME_FORM: 'desktop', OPL_SKIP_FLEET_BRIDGE: '0', ...extraEnv,
    },
    encoding: 'utf8',
  });
  fs.writeFileSync(receipt, '{"build":"103"}');
  assert.equal(run().status, 0);
  assert.equal(fs.existsSync(bridge), false);
  fs.unlinkSync(receipt);
  assert.equal(run({ OPL_SKIP_FLEET_BRIDGE: '1' }).status, 0);
  assert.equal(run({ OPL_INSTALL_RUNTIME_FORM: 'headless' }).status, 0);
  const invalid = run();
  assert.match(invalid.stderr, /Fleet Bridge archive SHA256 mismatch/);
  assert.equal(invalid.status, 1);
  assert.equal(fs.existsSync(receipt), false);
});

test('Windows Fleet Bridge zip payload resolves manifest archive_name and rejects unsafe names', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-fleet-bridge-win-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const archive = path.join(root, 'source.zip');
  const manifest = path.join(root, 'source.manifest.json');
  const bytes = Buffer.from('win-zip-fixture');
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  fs.writeFileSync(archive, bytes);
  fs.writeFileSync(manifest, JSON.stringify({
    schema: 'opl_fleet_bridge_embedded_bundle.v1',
    platform: 'win32',
    arch: 'x64',
    version: '1.0.14',
    build: '1001400',
    archive_name: 'OPL-Fleet-Bridge-Windows-Embedded.zip',
    size_bytes: bytes.length,
    sha256,
  }));
  const shellRoot = path.join(root, 'shell');
  const prepared = prepareFleetBridgePayload(shellRoot, {
    OPL_FLEET_BRIDGE_EMBEDDED_ARCHIVE: archive,
    OPL_FLEET_BRIDGE_EMBEDDED_MANIFEST: manifest,
  })!;
  assert.equal(path.basename(prepared.archive), 'OPL-Fleet-Bridge-Windows-Embedded.zip');
  assert.deepEqual(verifyFleetBridgePayload(path.join(shellRoot, 'resources'), true), prepared);

  fs.writeFileSync(manifest, JSON.stringify({
    schema: 'opl_fleet_bridge_embedded_bundle.v1',
    platform: 'win32',
    build: '1001400',
    archive_name: '../escape.zip',
    size_bytes: bytes.length,
    sha256,
  }));
  assert.throws(() => prepareFleetBridgePayload(shellRoot, {
    OPL_FLEET_BRIDGE_EMBEDDED_ARCHIVE: archive,
    OPL_FLEET_BRIDGE_EMBEDDED_MANIFEST: manifest,
  }), /Invalid Fleet Bridge archive_name/);
});
