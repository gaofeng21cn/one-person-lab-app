import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import test from 'node:test';
import {
  expectedPrebuiltStandardBase,
  materializePrebuiltStandardZip,
  type PrebuiltStandardExpected,
} from '../../scripts/prepare-full-standard-base.ts';

const SHA_A = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const SHA_B = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const SHA_C = 'cccccccccccccccccccccccccccccccccccccccc';

function makeExpected(): PrebuiltStandardExpected {
  return {
    version: '26.12.9',
    updaterVersion: '26.12.9',
    appSha: SHA_A,
    shellSha: SHA_B,
    frameworkSha: SHA_C,
    shellFingerprint: 'fp-shell-1',
    compositionFingerprint: 'fp-comp-1',
  };
}

function writeMatchingMeta(metaPath: string, zipPath: string, expected: PrebuiltStandardExpected, overrides: Record<string, unknown> = {}) {
  const bytes = fs.readFileSync(zipPath);
  const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  fs.writeFileSync(metaPath, `${JSON.stringify({
    schema: 'opl_prebuilt_standard_base.v1',
    version: expected.version,
    updater_version: expected.updaterVersion,
    app_sha: expected.appSha,
    shell_sha: expected.shellSha,
    framework_sha: expected.frameworkSha,
    shell_fingerprint: expected.shellFingerprint,
    composition_fingerprint: expected.compositionFingerprint,
    zip_name: path.basename(zipPath),
    zip_sha256: sha256,
    zip_size_bytes: bytes.length,
    ...overrides,
  }, null, 2)}\n`);
}

test('expectedPrebuiltStandardBase maps environment variables faithfully', () => {
  const mapped = expectedPrebuiltStandardBase({
    OPL_RELEASE_VERSION: '26.12.9',
    OPL_UPDATER_VERSION: '26.12.9',
    OPL_FULL_ARTIFACT_APP_SHA: SHA_A,
    OPL_FULL_SHELL_REF: SHA_B,
    OPL_FULL_FRAMEWORK_REF: SHA_C,
    OPL_SHELL_FINGERPRINT: 'fp-1',
    OPL_DSH_COMPOSITION_FINGERPRINT: '',
  });
  assert.deepEqual(mapped, {
    version: '26.12.9',
    updaterVersion: '26.12.9',
    appSha: SHA_A,
    shellSha: SHA_B,
    frameworkSha: SHA_C,
    shellFingerprint: 'fp-1',
    compositionFingerprint: '',
  });
});

test('materializePrebuiltStandardZip rejects missing files, cohort mismatch, filename mismatch, and SHA tamper', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-prebuilt-std-fail-'));
  try {
    const expected = makeExpected();
    const zipPath = path.join(root, 'One-Person-Lab-26.12.9-mac-arm64.zip');
    const metaPath = path.join(root, 'standard-prebuilt-base-meta.json');
    const outDir = path.join(root, 'out');

    assert.throws(() => materializePrebuiltStandardZip({
      zipPath,
      metaPath,
      expected,
      outputRoot: outDir,
      bundleName: 'One Person Lab.app',
      bundleId: 'cn.onepersonlab.opl',
    }), /must both exist/);

    fs.writeFileSync(zipPath, Buffer.from('not-a-real-zip-payload'));
    writeMatchingMeta(metaPath, zipPath, expected, { app_sha: SHA_B });
    assert.throws(() => materializePrebuiltStandardZip({
      zipPath,
      metaPath,
      expected,
      outputRoot: outDir,
      bundleName: 'One Person Lab.app',
      bundleId: 'cn.onepersonlab.opl',
    }), /cohort or version metadata differs/);

    writeMatchingMeta(metaPath, zipPath, expected, { composition_fingerprint: 'different' });
    assert.throws(() => materializePrebuiltStandardZip({
      zipPath,
      metaPath,
      expected,
      outputRoot: outDir,
      bundleName: 'One Person Lab.app',
      bundleId: 'cn.onepersonlab.opl',
    }), /cohort or version metadata differs/);

    writeMatchingMeta(metaPath, zipPath, expected, { zip_name: 'other.zip' });
    assert.throws(() => materializePrebuiltStandardZip({
      zipPath,
      metaPath,
      expected,
      outputRoot: outDir,
      bundleName: 'One Person Lab.app',
      bundleId: 'cn.onepersonlab.opl',
    }), /filename mismatch/);

    writeMatchingMeta(metaPath, zipPath, expected);
    fs.writeFileSync(zipPath, Buffer.from('tampered-zip-payload'));
    assert.throws(() => materializePrebuiltStandardZip({
      zipPath,
      metaPath,
      expected,
      outputRoot: outDir,
      bundleName: 'One Person Lab.app',
      bundleId: 'cn.onepersonlab.opl',
    }), /bytes differ from metadata digest/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('materializePrebuiltStandardZip unpacks verified macOS .app bundle and enforces Info.plist identity', {
  skip: process.platform !== 'darwin',
}, () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-prebuilt-std-darwin-'));
  const previousStrict = process.env.OPL_MAC_STRICT_SIGNING_CHECKS;
  delete process.env.OPL_MAC_STRICT_SIGNING_CHECKS;
  try {
    const expected = makeExpected();
    const srcApp = path.join(root, 'src', 'One Person Lab.app');
    const macOsDir = path.join(srcApp, 'Contents', 'MacOS');
    fs.mkdirSync(macOsDir, { recursive: true });
    const binPath = path.join(macOsDir, 'Dummy');
    const cSrc = path.join(root, 'dummy.c');
    fs.writeFileSync(cSrc, 'int main(void) { return 0; }\n');
    execFileSync('cc', [cSrc, '-o', binPath]);
    const plistPath = path.join(srcApp, 'Contents', 'Info.plist');
    fs.writeFileSync(plistPath, `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleExecutable</key><string>Dummy</string>
  <key>CFBundleIdentifier</key><string>cn.onepersonlab.opl</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>26.12.9</string>
  <key>CFBundleVersion</key><string>26.12.9</string>
</dict></plist>
`);
    execFileSync('codesign', ['--force', '--deep', '--sign', '-', srcApp]);

    const zipPath = path.join(root, 'One-Person-Lab-26.12.9-mac-arm64.zip');
    const metaPath = path.join(root, 'standard-prebuilt-base-meta.json');
    execFileSync('ditto', ['-c', '-k', '--keepParent', srcApp, zipPath]);
    writeMatchingMeta(metaPath, zipPath, expected);

    const outRoot = path.join(root, 'out', 'mac-arm64');
    const materialized = materializePrebuiltStandardZip({
      zipPath,
      metaPath,
      expected,
      outputRoot: outRoot,
      bundleName: 'One Person Lab.app',
      bundleId: 'cn.onepersonlab.opl',
    });
    assert.equal(materialized, path.join(outRoot, 'One Person Lab.app'));
    assert.equal(fs.existsSync(path.join(materialized, 'Contents', 'MacOS', 'Dummy')), true);

    assert.throws(() => materializePrebuiltStandardZip({
      zipPath,
      metaPath,
      expected,
      outputRoot: outRoot,
      bundleName: 'One Person Lab.app',
      bundleId: 'cn.onepersonlab.other',
    }), /App identity differs/);
  } finally {
    if (previousStrict === undefined) delete process.env.OPL_MAC_STRICT_SIGNING_CHECKS;
    else process.env.OPL_MAC_STRICT_SIGNING_CHECKS = previousStrict;
    fs.rmSync(root, { recursive: true, force: true });
  }
});
