import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { parse } from 'yaml';

test('Standard and Full macOS jobs unlock the signing keychain and stop before notarization if unlock fails', () => {
  const workflow = parse(fs.readFileSync('.github/workflows/release-stable.yml', 'utf8'));
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-full-keychain-'));
  try {
    const trace = path.join(root, 'trace');
    fs.writeFileSync(path.join(root, 'security'), '#!/bin/sh\nprintf "%s\\n" "$1" >> "$KEYCHAIN_TEST_TRACE"\nif [ "$1" = unlock-keychain ] && [ "$KEYCHAIN_TEST_FAIL" = 1 ]; then exit 7; fi\n', { mode: 0o755 });
    for (const [jobId, stepName, expectedPassCalls] of [
      ['build-macos-standard', 'Build, notarize, staple, and verify macOS Standard bundle', ['unlock-keychain', 'default-keychain', 'list-keychains', 'notarize']],
      ['build-full', 'Build, notarize, and verify Full macOS DMG', ['unlock-keychain', 'notarize']],
    ] as const) {
      const job = workflow.jobs[jobId];
      const setup = job.steps.find((step: any) => step.run?.includes('security create-keychain'));
      assert.ok(setup, jobId);
      assert.match(setup.run, /security set-keychain-settings -lut 21600 .*opl-build\.keychain-db/);
      const finalizer = job.steps.find((step: any) => step.name === stepName);
      assert.ok(finalizer.env.KEYCHAIN_PASSWORD, jobId);
      const startMarker = 'security unlock-keychain -p "$KEYCHAIN_PASSWORD"';
      const stopMarker = 'printf \'%s\\n\' "$appleIdPassword" | xcrun notarytool store-credentials';
      const startIdx = finalizer.run.indexOf(startMarker);
      const stopIdx = finalizer.run.indexOf(stopMarker);
      assert.ok(startIdx >= 0 && stopIdx > startIdx, jobId);
      const prefix = finalizer.run.slice(startIdx, stopIdx);
      for (const fail of ['0', '1']) {
        fs.writeFileSync(trace, '');
        const result = spawnSync('bash', ['-e', '-c', `${prefix}\nprintf 'notarize\\n' >> "$KEYCHAIN_TEST_TRACE"`], {
          encoding: 'utf8',
          env: {
            ...process.env,
            PATH: `${root}:${process.env.PATH}`,
            KEYCHAIN_PASSWORD: 'test-only',
            KEYCHAIN_TEST_TRACE: trace,
            KEYCHAIN_TEST_FAIL: fail,
            RUNNER_TEMP: root,
            RUNNER_ENVIRONMENT: 'github-hosted',
          },
        });
        const calls = fs.readFileSync(trace, 'utf8').trim().split('\n').filter(Boolean);
        assert.equal(result.status, fail === '1' ? 7 : 0, result.stderr);
        assert.deepEqual(calls, fail === '1' ? ['unlock-keychain'] : [...expectedPassCalls]);
      }
    }
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('Full release job verifies embedded signatures and outer Gatekeeper trust consistently', () => {
  const workflow = parse(fs.readFileSync('.github/workflows/release-stable.yml', 'utf8'));
  const verification = workflow.jobs['build-full'].steps.find(
    (step: any) => step.name === 'Build, notarize, and verify Full macOS DMG',
  );
  assert.ok(verification);
  assert.equal(verification.env.OPL_MAC_STRICT_SIGNING_CHECKS, 'true');
  const nativeCall = verification.run.match(/node --experimental-strip-types [^\n]*verify-full-runtime-native-trust\.ts[\s\S]*?--output [^\n]+/);
  assert.ok(nativeCall);
  assert.match(nativeCall[0], /--expected-team-id/);
  assert.doesNotMatch(nativeCall[0], /--require-spctl/);
  assert.match(verification.run, /codesign --verify --deep --strict/);
  assert.match(verification.run, /stapler validate/);
  assert.match(verification.run, /spctl --assess --type execute --verbose=4 "\$mounted_app"/);
});

test('Standard notarization stores credentials in the temporary build keychain before waiting', () => {
  const workflow = parse(fs.readFileSync('.github/workflows/release-stable.yml', 'utf8'));
  const finalizer = (workflow.jobs['build-macos-standard'].steps as any[]).find(
    (step) => step.name === 'Build, notarize, staple, and verify macOS Standard bundle',
  );
  assert.equal(finalizer.env.OPL_NOTARYTOOL_KEYCHAIN_PROFILE, 'opl-release-notary');
  assert.equal(finalizer.env.OPL_NOTARYTOOL_KEYCHAIN, '${{ runner.temp }}/opl-build.keychain-db');
  assert.match(finalizer.run, /printf '%s\\n' "\$appleIdPassword" \| xcrun notarytool store-credentials/);
  assert.match(finalizer.run, /xcrun notarytool store-credentials "\$OPL_NOTARYTOOL_KEYCHAIN_PROFILE"/);
  assert.match(finalizer.run, /--keychain "\$RUNNER_TEMP\/opl-build\.keychain-db"/);
  assert.match(finalizer.run, /--no-validate/);
  assert.doesNotMatch(finalizer.run, /--password "\$appleIdPassword"/);
  assert.match(finalizer.run, /unset appleId appleIdPassword/);
  assert.match(finalizer.run, /node --experimental-strip-types scripts\/notarize-macos-dmg\.ts/);
});

test('Standard and Full macOS jobs restore self-hosted keychain cleanly and upload artifacts', () => {
  const workflow = parse(fs.readFileSync('.github/workflows/release-stable.yml', 'utf8'));
  for (const [jobId, uploadName, expectedIfNoFiles, expectedCompressionLevel] of [
    ['build-macos-standard', 'Upload macOS Standard DMG artifacts', 'error', 0],
    ['build-macos-standard', 'Upload macOS Standard updater artifacts', 'warn', 0],
    ['build-full', 'Upload Full DMG artifacts', 'error', 0],
  ] as const) {
    const steps = workflow.jobs[jobId].steps as any[];
    const restore = steps.find((step) => step.name === 'Restore macOS keychain on self-hosted runner');
    const upload = steps.find((step) => step.name === uploadName);
    assert.ok(restore && upload, `${jobId}:${uploadName}`);
    assert.match(String(restore.if), /always\(\)/);
    assert.match(String(restore.if), /self-hosted/);
    assert.equal(upload.with['if-no-files-found'], expectedIfNoFiles);
    assert.equal(upload.with['compression-level'], expectedCompressionLevel);
  }
});
