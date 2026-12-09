import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { parse as parseYaml } from 'yaml';

import {
  expectedUniversalSeedPackageIds,
  verifyUniversalCatalogSeedDirectory,
} from '../../scripts/stage-universal-catalog-seed.ts';
import { appRoot } from './app-release-boundary-cases/helpers.ts';

function sha256Hex(input: string | Buffer): string {
  return crypto.createHash('sha256').update(input).digest('hex');
}

test('Five-platform packaging SSOT aligns Official Profile roots, 11-command L0 microkernel, and companion modes', () => {
  const ssotPath = path.join(appRoot, 'contracts/app-five-platform-packaging-ssot.json');
  const profilePath = path.join(appRoot, 'contracts/app-product-profile.json');
  const winPinsPath = path.join(appRoot, 'contracts/app-windows-bootstrap-pins.json');
  const humanSsotPath = path.join(
    appRoot,
    'docs/delivery/five-platform-packaging-and-experience-ssot.md',
  );

  assert.equal(fs.existsSync(ssotPath), true);
  assert.equal(fs.existsSync(humanSsotPath), true);

  const ssot = JSON.parse(fs.readFileSync(ssotPath, 'utf8'));
  const profile = JSON.parse(fs.readFileSync(profilePath, 'utf8'));
  const winPins = JSON.parse(fs.readFileSync(winPinsPath, 'utf8'));

  assert.equal(ssot.schema, 'opl_app_five_platform_packaging_ssot.v1');
  assert.deepEqual(
    ssot.shared_product_soul.desired_root_package_ids,
    profile.official_profile.desired_root_package_ids,
  );
  assert.deepEqual(ssot.universal_l0_microkernel.required_commands, [
    'node',
    'opl',
    'codex',
    'agy',
    'uv',
    'officecli',
    'xberg',
    'rg',
    'fd',
    'jq',
    'rtk',
  ]);
  assert.deepEqual(
    ssot.universal_catalog_seed.package_ids,
    expectedUniversalSeedPackageIds(appRoot),
  );
  assert.deepEqual(Object.keys(ssot.five_platforms).sort(), [
    'android-arm64',
    'docker-webui',
    'linux-x64',
    'macos-arm64',
    'windows-x64',
  ]);

  // Linux desktop must keep embedded OPL Link fallback enabled when standalone daemon is absent.
  assert.equal(ssot.five_platforms['macos-arm64'].disable_desktop_embedded_link_internet, true);
  assert.equal(ssot.five_platforms['windows-x64'].disable_desktop_embedded_link_internet, true);
  assert.equal(ssot.five_platforms['linux-x64'].disable_desktop_embedded_link_internet, false);
  assert.equal(ssot.five_platforms['linux-x64'].remote_companion_mode, 'adaptive_systemd_or_embedded');

  // Windows WSL2 bootstrap pins must declare dual engines and the 7 L0 tools.
  assert.equal(winPins.agy?.dependency_id, 'agy-cli');
  assert.deepEqual(
    (winPins.l0_tools ?? []).map((entry: { dependency_id: string }) => entry.dependency_id),
    ['uv', 'officecli', 'xberg', 'rg', 'fd', 'jq', 'rtk'],
  );
});

test('Release workflows enforce Windows WSL2 L0+AGY parity and Docker WebUI universal catalog-seed staging', () => {
  const stable = parseYaml(
    fs.readFileSync(path.join(appRoot, '.github/workflows/release-stable.yml'), 'utf8'),
  ) as any;
  const webui = parseYaml(
    fs.readFileSync(path.join(appRoot, '.github/workflows/release-webui.yml'), 'utf8'),
  ) as any;

  const wslJob = stable.jobs['prepare-wsl-host'];
  assert.ok(wslJob);
  const wslResolveStep = wslJob.steps.find((step: any) =>
    String(step.name).includes('resolve Linux bootstrap'),
  );
  assert.ok(wslResolveStep);
  for (const dep of ['node', 'codex-cli', 'agy-cli', 'uv', 'officecli', 'xberg', 'rg', 'fd', 'jq', 'rtk']) {
    assert.match(String(wslResolveStep.run), new RegExp(`--dependency\\s+${dep}\\b`));
  }

  const webuiBuildJob = webui.jobs['build-and-smoke'];
  assert.ok(webuiBuildJob);
  const buildStep = webuiBuildJob.steps.find((step: any) => step.name === 'Build WebUI container image');
  const smokeStep = webuiBuildJob.steps.find(
    (step: any) => step.name === 'Smoke test WebUI container and HTTP readiness',
  );
  assert.ok(buildStep && smokeStep);
  assert.match(String(buildStep.run), /stage-catalog-seed\.mjs/);
  assert.match(String(smokeStep.run), /command -v agy/);
  assert.match(String(smokeStep.run), /command -v xberg/);
});

test('Universal catalog seed verifier validates digest-locked seeds and fails closed on tampering', (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-universal-seed-test-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const seedDir = path.join(tmp, 'opl', 'catalog-seed');
  fs.mkdirSync(path.join(seedDir, 'archives'), { recursive: true });

  const catalogBytes = Buffer.from(
    JSON.stringify({ schema_version: 'opl_software_catalog_index.v1', packages: [] }),
    'utf8',
  );
  fs.writeFileSync(path.join(seedDir, 'catalog-index.json'), catalogBytes);
  const catalogSha = `sha256:${sha256Hex(catalogBytes)}`;

  const packageIds = expectedUniversalSeedPackageIds(appRoot);
  const packages = packageIds.map((pkgId) => {
    const archiveBytes = Buffer.from(`archive-bytes-for-${pkgId}`, 'utf8');
    const rel = `archives/${pkgId}-1.0.0.tar.gz`;
    fs.writeFileSync(path.join(seedDir, rel), archiveBytes);
    return {
      package_id: pkgId,
      version: '1.0.0',
      payload_manifest_ref: `payloads/${pkgId}-1.0.0.json`,
      payload_sha256: `sha256:${sha256Hex(`payload-${pkgId}`)}`,
      archive: rel,
      archive_sha256: `sha256:${sha256Hex(archiveBytes)}`,
      archive_size_bytes: archiveBytes.byteLength,
    };
  });

  const unsigned = {
    schema: 'opl_universal_catalog_seed.v1' as const,
    platform_agnostic: true as const,
    catalog_index_sha256: catalogSha,
    packages,
  };
  const manifest = {
    ...unsigned,
    seed_digest: `sha256:${sha256Hex(Buffer.from(JSON.stringify(unsigned), 'utf8'))}`,
  };
  fs.writeFileSync(path.join(seedDir, 'seed-manifest.json'), JSON.stringify(manifest, null, 2));

  const verified = verifyUniversalCatalogSeedDirectory(tmp, packageIds);
  assert.equal(verified.packages.length, packageIds.length);

  // Tampering with an archive byte must fail closed.
  fs.writeFileSync(path.join(seedDir, packages[0].archive), 'tampered');
  assert.throws(() => verifyUniversalCatalogSeedDirectory(tmp, packageIds), /mismatch/i);
});
