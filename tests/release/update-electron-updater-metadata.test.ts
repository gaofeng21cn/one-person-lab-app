import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { parse as parseYaml } from 'yaml';
import {
  isElectronUpdaterMetadataName,
  updateElectronUpdaterMetadataForArtifact,
} from '../../scripts/update-electron-updater-metadata.ts';

test('recognizes updater metadata names without regex backtracking', () => {
  for (const name of ['latest.yml', 'latest.yaml', 'latest-mac.yml', 'LATEST-arm64-mac.YAML']) {
    assert.equal(isElectronUpdaterMetadataName(name), true, name);
  }
  for (const name of ['latest-.yml', 'latest-mac.json', 'prefix-latest.yml', `latest-${'--'.repeat(10_000)}.txt`]) {
    assert.equal(isElectronUpdaterMetadataName(name), false, name.slice(0, 80));
  }
});

test('installs App release tooling before finalized metadata is updated', () => {
  const workflowText = fs.readFileSync(
    path.join(process.cwd(), '.github', 'workflows', 'release-stable.yml'),
    'utf8',
  );
  const workflow = parseYaml(workflowText);
  const steps = workflow.jobs['build-macos-standard'].steps as Array<Record<string, unknown>>;
  const installStep = steps.find(
    (step) => step.name === 'Install App tooling and resolve Standard dependencies',
  );
  const buildStepIndex = steps.findIndex(
    (step) => step.name === 'Build, notarize, staple, and verify macOS Standard bundle',
  );
  const installIndex = steps.findIndex(
    (step) => step.name === 'Install App tooling and resolve Standard dependencies',
  );

  assert.ok(installStep);
  assert.match(String(installStep.run), /npm ci --ignore-scripts --no-audit --no-fund/);
  assert.ok(installIndex >= 0 && buildStepIndex > installIndex);
  assert.match(String(steps[buildStepIndex].run), /scripts\/update-electron-updater-metadata\.ts/);
});

test('rebinds only the finalized DMG entries in electron-updater metadata', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-updater-final-dmg-'));
  try {
    const dmgName = 'One-Person-Lab-26.7.25-mac-arm64.dmg';
    const zipName = 'One-Person-Lab-26.7.25-mac-arm64.zip';
    const dmgPath = path.join(root, dmgName);
    fs.writeFileSync(dmgPath, 'final-stapled-dmg-bytes\n');
    fs.writeFileSync(path.join(root, 'latest-mac.yml'), [
      'version: 26.7.25',
      'files:',
      `  - url: ${zipName}`,
      '    sha512: zip-sha',
      '    size: 12',
      `  - url: ${dmgName}`,
      '    sha512: stale-dmg-sha',
      '    size: 10',
      `path: ${zipName}`,
      'sha512: zip-sha',
      '',
    ].join('\n'));

    const result = updateElectronUpdaterMetadataForArtifact(dmgPath, root);
    const metadata = parseYaml(fs.readFileSync(path.join(root, 'latest-mac.yml'), 'utf8'));
    const dmg = metadata.files.find((entry: { url: string }) => entry.url === dmgName);
    const zip = metadata.files.find((entry: { url: string }) => entry.url === zipName);
    assert.equal(dmg.sha512, crypto.createHash('sha512').update(fs.readFileSync(dmgPath)).digest('base64'));
    assert.equal(dmg.size, fs.statSync(dmgPath).size);
    assert.deepEqual(zip, { url: zipName, sha512: 'zip-sha', size: 12 });
    assert.equal(metadata.path, zipName);
    assert.deepEqual(result.metadata_files, ['latest-mac.yml']);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('synchronizes finalized ZIP blockMapSize and preserves oplShellFingerprint after post-staple repackaging', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-updater-final-zip-'));
  try {
    const zipName = 'One-Person-Lab-26.12.5-mac-arm64.zip';
    const dmgName = 'One-Person-Lab-26.12.5-mac-arm64.dmg';
    const zipPath = path.join(root, zipName);
    const blockmapPath = `${zipPath}.blockmap`;
    const shellFp = `sha256:${'f'.repeat(64)}`;
    fs.writeFileSync(zipPath, 'repackaged-stapled-zip-payload-bytes\n');
    fs.writeFileSync(blockmapPath, 'new-post-staple-blockmap-payload-bytes-longer\n');
    fs.writeFileSync(path.join(root, 'latest-mac.yml'), [
      'version: 26.12.591',
      `oplShellFingerprint: ${shellFp}`,
      'files:',
      `  - url: ${zipName}`,
      '    sha512: old-zip-sha',
      '    size: 100',
      '    blockMapSize: 12',
      `  - url: ${dmgName}`,
      '    sha512: dmg-sha',
      '    size: 200',
      `path: ${zipName}`,
      'sha512: old-zip-sha',
      '',
    ].join('\n'));

    const result = updateElectronUpdaterMetadataForArtifact(zipPath, root);
    const metadata = parseYaml(fs.readFileSync(path.join(root, 'latest-mac.yml'), 'utf8'));
    const zip = metadata.files.find((entry: { url: string }) => entry.url === zipName);
    assert.equal(metadata.oplShellFingerprint, shellFp);
    assert.equal(zip.size, fs.statSync(zipPath).size);
    assert.equal(zip.blockMapSize, fs.statSync(blockmapPath).size);
    assert.equal(result.artifact.blockMapSize, fs.statSync(blockmapPath).size);
    assert.equal(metadata.sha512, zip.sha512);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('fails closed when updater metadata does not reference the finalized DMG', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-updater-missing-dmg-'));
  try {
    const dmgPath = path.join(root, 'One-Person-Lab-26.7.25-mac-arm64.dmg');
    fs.writeFileSync(dmgPath, 'dmg\n');
    fs.writeFileSync(path.join(root, 'latest-mac.yml'), 'version: 26.7.25\nfiles: []\n');
    assert.throws(
      () => updateElectronUpdaterMetadataForArtifact(dmgPath, root),
      /does not reference One-Person-Lab-26\.7\.25-mac-arm64\.dmg/,
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('upserts finalized DMG into zip-only metadata while preserving ZIP as primary updater target', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-updater-upsert-dmg-'));
  try {
    const zipName = 'One-Person-Lab-26.12.9-mac-arm64.zip';
    const dmgName = 'One-Person-Lab-26.12.9-mac-arm64.dmg';
    const dmgPath = path.join(root, dmgName);
    const blockmapPath = `${dmgPath}.blockmap`;
    const shellFp = `sha256:${'a'.repeat(64)}`;
    fs.writeFileSync(dmgPath, 'final-stapled-dmg-bytes\n');
    fs.writeFileSync(blockmapPath, 'dmg-blockmap-bytes\n');
    fs.writeFileSync(path.join(root, 'latest-mac.yml'), [
      'version: 26.12.900',
      'files:',
      `  - url: ${zipName}`,
      '    sha512: zip-sha',
      '    size: 120',
      `path: ${zipName}`,
      'sha512: zip-sha',
      '',
    ].join('\n'));

    updateElectronUpdaterMetadataForArtifact(dmgPath, root, {
      upsert: true,
      shellFingerprint: shellFp,
    });
    const metadata = parseYaml(fs.readFileSync(path.join(root, 'latest-mac.yml'), 'utf8'));
    assert.equal(metadata.path, zipName);
    assert.equal(metadata.sha512, 'zip-sha');
    assert.equal(metadata.oplShellFingerprint, shellFp);
    assert.equal(metadata.files[0].url, zipName);
    assert.equal(metadata.files[1].url, dmgName);
    assert.equal(metadata.files[1].size, fs.statSync(dmgPath).size);
    assert.equal(metadata.files[1].blockMapSize, fs.statSync(blockmapPath).size);
    assert.equal(metadata.files[1].sha512, crypto.createHash('sha512').update(fs.readFileSync(dmgPath)).digest('base64'));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
