import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { parse as parseYaml } from 'yaml';
import {
  materializePinnedStandardBootstrapInstaller,
  materializeStudioStandardBootstrapPayload,
  resolveStandardFrameworkBootstrapPin,
} from '../../scripts/prepare-standard-release-payload.ts';

const appRoot = process.cwd();
const workflowPath = path.join(appRoot, '.github', 'workflows', 'release-stable.yml');
const appInstallerPath = path.join(appRoot, 'install.sh');
const frameworkRef = 'c'.repeat(40);
const installerUrl = `https://raw.githubusercontent.com/gaofeng21cn/one-person-lab/${frameworkRef}/install.sh`;
const archiveUrl = `https://github.com/gaofeng21cn/one-person-lab/archive/${frameworkRef}.tar.gz`;

function buildJob(): Record<string, any> {
  const workflow = parseYaml(fs.readFileSync(workflowPath, 'utf8')) as Record<string, any>;
  return workflow.jobs['build-macos-standard'];
}

test('release-bound Standard payload requires one exact lowercase Framework SHA', () => {
  assert.deepEqual(
    resolveStandardFrameworkBootstrapPin({
      OPL_STANDARD_PAYLOAD_RELEASE_BOUND: 'true',
      OPL_STANDARD_PAYLOAD_FRAMEWORK_REF: frameworkRef,
    }),
    { frameworkRef, installerUrl, archiveUrl },
  );
  assert.throws(
    () => resolveStandardFrameworkBootstrapPin({ OPL_STANDARD_PAYLOAD_RELEASE_BOUND: 'true' }),
    /requires an exact OPL_STANDARD_PAYLOAD_FRAMEWORK_REF/,
  );
  assert.throws(
    () => resolveStandardFrameworkBootstrapPin({
      OPL_STANDARD_PAYLOAD_RELEASE_BOUND: 'true',
      OPL_STANDARD_PAYLOAD_FRAMEWORK_REF: 'main',
    }),
    /exact lowercase 40-character Framework SHA/,
  );
  assert.throws(
    () => resolveStandardFrameworkBootstrapPin({
      OPL_STANDARD_PAYLOAD_RELEASE_BOUND: 'true',
      OPL_STANDARD_PAYLOAD_FRAMEWORK_REF: frameworkRef.toUpperCase(),
    }),
    /exact lowercase 40-character Framework SHA/,
  );
  assert.equal(resolveStandardFrameworkBootstrapPin({}), null);
});

test('materialized Standard installer binds raw installer and archive to the same exact Framework SHA', () => {
  const source = fs.readFileSync(appInstallerPath, 'utf8');
  const materialized = materializePinnedStandardBootstrapInstaller(source, {
    frameworkRef,
    installerUrl,
    archiveUrl,
  });

  assert.match(materialized, new RegExp(`OPL_FRAMEWORK_SOURCE_REF=.*${frameworkRef}`));
  assert.match(materialized, new RegExp(`OPL_INSTALL_BRANCH=.*${frameworkRef}`));
  assert.match(materialized, /OPL_INSTALL_SOURCE_MODE=.*archive/);
  assert.ok(materialized.includes(installerUrl));
  assert.ok(materialized.includes(archiveUrl));
  assert.match(
    materialized,
    /export OPL_FRAMEWORK_SOURCE_REF OPL_INSTALL_BRANCH OPL_INSTALL_SOURCE_MODE OPL_SOURCE_ARCHIVE_URL/,
  );
  assert.ok(!materialized.includes(
    'https://raw.githubusercontent.com/gaofeng21cn/one-person-lab/main/install.sh',
  ));

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-standard-bootstrap-pin-'));
  try {
    const materializedPath = path.join(tempRoot, 'opl-install.sh');
    fs.writeFileSync(materializedPath, materialized, { mode: 0o755 });
    const syntax = spawnSync('/bin/bash', ['-n', materializedPath], { encoding: 'utf8' });
    assert.equal(syntax.status, 0, syntax.stderr);
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('Standard bootstrap materialization fails closed on identity drift or source-anchor drift', () => {
  const source = fs.readFileSync(appInstallerPath, 'utf8');
  assert.throws(
    () => materializePinnedStandardBootstrapInstaller(source, {
      frameworkRef,
      installerUrl: installerUrl.replace(frameworkRef, 'd'.repeat(40)),
      archiveUrl,
    }),
    /must bind the same exact Framework SHA/,
  );
  assert.throws(
    () => materializePinnedStandardBootstrapInstaller(source.replace('set -euo pipefail\n', ''), {
      frameworkRef,
      installerUrl,
      archiveUrl,
    }),
    /Strict-mode anchor must occur exactly once/,
  );
  assert.throws(
    () => materializePinnedStandardBootstrapInstaller(
      source.replace('/one-person-lab/main/install.sh', '/one-person-lab/develop/install.sh'),
      { frameworkRef, installerUrl, archiveUrl },
    ),
    /Canonical Framework installer default must occur exactly once/,
  );
});

test('release-stable workflow passes frozen framework_ref into Standard payload materialization', () => {
  const build = buildJob();
  const prepareIndex = build.steps.findIndex(
    (step: Record<string, unknown>) => step.name === 'Install App tooling and resolve Standard dependencies',
  );
  const buildIndex = build.steps.findIndex(
    (step: Record<string, unknown>) => step.name === 'Build, notarize, staple, and verify macOS Standard bundle',
  );
  assert.ok(prepareIndex >= 0 && buildIndex > prepareIndex);
  const prepare = build.steps[prepareIndex];
  assert.equal(prepare.env.OPL_STANDARD_PAYLOAD_FRAMEWORK_REF, '${{ needs.prepare.outputs.framework_ref }}');
  assert.equal(prepare.env.OPL_STANDARD_PAYLOAD_RELEASE_BOUND, 'true');
  assert.match(
    String(prepare.run),
    /node --experimental-strip-types scripts\/prepare-standard-release-payload\.ts/,
  );
});

test('Studio packages the exact Official Profile and helper bytes with verified digests', () => {
  const targetRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-studio-profile-'));
  try {
    materializeStudioStandardBootstrapPayload({ targetRoot, frameworkPin: { frameworkRef, installerUrl, archiveUrl } });
    const directory = path.join(targetRoot, 'resources', 'opl-official-profile');
    const manifest = JSON.parse(fs.readFileSync(path.join(directory, 'manifest.json'), 'utf8'));
    assert.equal(manifest.schema, 'opl_app_official_profile_resources.v1');
    assert.equal(manifest.authority, 'one-person-lab-app');
    for (const [name, source, digest] of [
      ['official-profile-package-apply.ts', 'scripts/official-profile-package-apply.ts', 'helper_sha256'],
      ['app-product-profile.json', 'contracts/app-product-profile.json', 'profile_sha256'],
    ]) {
      const bytes = fs.readFileSync(path.join(directory, name));
      assert.deepEqual(bytes, fs.readFileSync(path.join(appRoot, source)));
      assert.equal(manifest[digest], crypto.createHash('sha256').update(bytes).digest('hex'));
    }
  } finally { fs.rmSync(targetRoot, { recursive: true, force: true }); }
});
