import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  computeFirstInstallBootstrapFingerprint,
  evaluateNightlyCarrierGate,
} from '../../scripts/evaluate-nightly-carrier-gate.ts';

const fpA = `sha256:${'a'.repeat(64)}`;
const fpB = `sha256:${'b'.repeat(64)}`;
const bootA = `sha256:${'1'.repeat(64)}`;
const bootB = `sha256:${'2'.repeat(64)}`;

test('computes deterministic bootstrap fingerprint from App first-install inputs', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-nightly-gate-boot-'));
  try {
    fs.mkdirSync(path.join(root, 'contracts'), { recursive: true });
    fs.writeFileSync(path.join(root, 'install.sh'), '#!/usr/bin/env bash\necho v1\n');
    fs.writeFileSync(path.join(root, 'contracts/app-product-profile.json'), '{"roots":[]}\n');
    const first = computeFirstInstallBootstrapFingerprint(root);
    assert.match(first, /^sha256:[0-9a-f]{64}$/);
    assert.equal(computeFirstInstallBootstrapFingerprint(root), first);

    fs.writeFileSync(path.join(root, 'install.sh'), '#!/usr/bin/env bash\necho v2\n');
    assert.notEqual(computeFirstInstallBootstrapFingerprint(root), first);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('skips Nightly carrier build when both shell and bootstrap fingerprints match published baseline', () => {
  const unchanged = evaluateNightlyCarrierGate({
    shellFingerprint: fpA,
    bootstrapFingerprint: bootA,
    previousManifest: {
      version: '26.12.4-nightly',
      release_tag: 'v26.12.4-nightly',
      shell_fingerprint: fpA,
      bootstrap_fingerprint: bootA,
    },
  });
  assert.equal(unchanged.buildRequired, false);
  assert.equal(unchanged.reason, 'shell_and_bootstrap_unchanged');
  assert.equal(unchanged.previousPublishedVersion, '26.12.4-nightly');
  assert.equal(unchanged.previousPublishedTag, 'v26.12.4-nightly');

  const forced = evaluateNightlyCarrierGate({
    shellFingerprint: fpA,
    bootstrapFingerprint: bootA,
    previousManifest: {
      version: '26.12.4-nightly',
      release_tag: 'v26.12.4-nightly',
      shell_fingerprint: fpA,
      bootstrap_fingerprint: bootA,
    },
    forceBuild: true,
  });
  assert.equal(forced.buildRequired, true);
  assert.equal(forced.reason, 'forced_by_input');
});

test('triggers Nightly carrier build when shell fingerprint, bootstrap fingerprint, or baseline is missing/changed', () => {
  assert.equal(
    evaluateNightlyCarrierGate({ shellFingerprint: fpA, bootstrapFingerprint: bootA, previousManifest: null }).reason,
    'missing_previous_manifest',
  );
  assert.equal(
    evaluateNightlyCarrierGate({
      shellFingerprint: fpA,
      bootstrapFingerprint: bootA,
      previousManifest: { version: '26.12.3-nightly', release_tag: 'v26.12.3-nightly' },
    }).reason,
    'missing_baseline_fingerprints',
  );
  assert.equal(
    evaluateNightlyCarrierGate({
      shellFingerprint: fpB,
      bootstrapFingerprint: bootA,
      previousManifest: {
        version: '26.12.4-nightly',
        release_tag: 'v26.12.4-nightly',
        shell_fingerprint: fpA,
        bootstrap_fingerprint: bootA,
      },
    }).reason,
    'shell_fingerprint_changed',
  );
  assert.equal(
    evaluateNightlyCarrierGate({
      shellFingerprint: fpA,
      bootstrapFingerprint: bootB,
      previousManifest: {
        version: '26.12.4-nightly',
        release_tag: 'v26.12.4-nightly',
        shell_fingerprint: fpA,
        bootstrap_fingerprint: bootA,
      },
    }).reason,
    'first_install_bootstrap_changed',
  );
});
