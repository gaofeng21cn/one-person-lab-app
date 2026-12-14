#!/usr/bin/env node

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const defaultAppRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sha256Pattern = /^sha256:[0-9a-f]{64}$/;

const BOOTSTRAP_INPUT_FILES = [
  'install.sh',
  'contracts/app-product-profile.json',
  'contracts/fleet-bridge-embedded-lock.json',
  'scripts/prepare-standard-release-payload.ts',
  'scripts/studio-official-profile-resources.ts',
];

export type NightlyCarrierGateDecision = {
  schema: 'opl_nightly_carrier_gate.v1';
  buildRequired: boolean;
  reason:
    | 'forced_by_input'
    | 'missing_previous_manifest'
    | 'missing_baseline_fingerprints'
    | 'shell_fingerprint_changed'
    | 'first_install_bootstrap_changed'
    | 'shell_and_bootstrap_unchanged';
  shellFingerprint: string;
  bootstrapFingerprint: string;
  previousPublishedVersion: string | null;
  previousPublishedTag: string | null;
};

function sha256Hex(bytes: Buffer | string): string {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

export function computeFirstInstallBootstrapFingerprint(appRoot = defaultAppRoot): string {
  const root = path.resolve(appRoot);
  const entries: Array<[string, string]> = [];
  for (const rel of BOOTSTRAP_INPUT_FILES) {
    const abs = path.join(root, rel);
    if (!fs.existsSync(abs)) continue;
    entries.push([rel, sha256Hex(fs.readFileSync(abs))]);
  }
  entries.sort(([a], [b]) => a.localeCompare(b));
  return `sha256:${sha256Hex(JSON.stringify({ schema: 'opl_app_bootstrap_fingerprint.v1', entries }))}`;
}

export function evaluateNightlyCarrierGate(input: {
  shellFingerprint: string;
  bootstrapFingerprint: string;
  previousManifest?: Record<string, unknown> | null;
  forceBuild?: boolean;
}): NightlyCarrierGateDecision {
  const shellFingerprint = input.shellFingerprint.trim();
  const bootstrapFingerprint = input.bootstrapFingerprint.trim();
  if (!sha256Pattern.test(shellFingerprint)) {
    throw new Error(`Invalid shellFingerprint: ${shellFingerprint}`);
  }
  if (!sha256Pattern.test(bootstrapFingerprint)) {
    throw new Error(`Invalid bootstrapFingerprint: ${bootstrapFingerprint}`);
  }
  const previous = input.previousManifest ?? null;
  const previousPublishedVersion = typeof previous?.version === 'string' && previous.version
    ? previous.version
    : null;
  const previousPublishedTag = typeof previous?.release_tag === 'string' && previous.release_tag
    ? previous.release_tag
    : null;

  if (input.forceBuild === true) {
    return {
      schema: 'opl_nightly_carrier_gate.v1',
      buildRequired: true,
      reason: 'forced_by_input',
      shellFingerprint,
      bootstrapFingerprint,
      previousPublishedVersion,
      previousPublishedTag,
    };
  }
  if (!previous) {
    return {
      schema: 'opl_nightly_carrier_gate.v1',
      buildRequired: true,
      reason: 'missing_previous_manifest',
      shellFingerprint,
      bootstrapFingerprint,
      previousPublishedVersion: null,
      previousPublishedTag: null,
    };
  }
  const prevShell = typeof previous.shell_fingerprint === 'string' ? previous.shell_fingerprint : '';
  const prevBootstrap = typeof previous.bootstrap_fingerprint === 'string' ? previous.bootstrap_fingerprint : '';
  if (!sha256Pattern.test(prevShell) || !sha256Pattern.test(prevBootstrap) || !previousPublishedVersion || !previousPublishedTag) {
    return {
      schema: 'opl_nightly_carrier_gate.v1',
      buildRequired: true,
      reason: 'missing_baseline_fingerprints',
      shellFingerprint,
      bootstrapFingerprint,
      previousPublishedVersion,
      previousPublishedTag,
    };
  }
  if (prevShell !== shellFingerprint) {
    return {
      schema: 'opl_nightly_carrier_gate.v1',
      buildRequired: true,
      reason: 'shell_fingerprint_changed',
      shellFingerprint,
      bootstrapFingerprint,
      previousPublishedVersion,
      previousPublishedTag,
    };
  }
  if (prevBootstrap !== bootstrapFingerprint) {
    return {
      schema: 'opl_nightly_carrier_gate.v1',
      buildRequired: true,
      reason: 'first_install_bootstrap_changed',
      shellFingerprint,
      bootstrapFingerprint,
      previousPublishedVersion,
      previousPublishedTag,
    };
  }
  return {
    schema: 'opl_nightly_carrier_gate.v1',
    buildRequired: false,
    reason: 'shell_and_bootstrap_unchanged',
    shellFingerprint,
    bootstrapFingerprint,
    previousPublishedVersion,
    previousPublishedTag,
  };
}

function main() {
  const { values } = parseArgs({
    args: process.argv.slice(2),
    strict: true,
    options: {
      'app-root': { type: 'string' },
      'shell-fingerprint': { type: 'string' },
      'bootstrap-fingerprint': { type: 'string' },
      'previous-manifest': { type: 'string' },
      'force-build': { type: 'string', default: 'false' },
      'github-output': { type: 'string' },
    },
  });
  const appRoot = values['app-root'] ? path.resolve(values['app-root']) : defaultAppRoot;
  const shellFingerprint = values['shell-fingerprint']?.trim() ?? '';
  const bootstrapFingerprint = values['bootstrap-fingerprint']?.trim()
    || computeFirstInstallBootstrapFingerprint(appRoot);

  let previousManifest: Record<string, unknown> | null = null;
  if (values['previous-manifest']) {
    const manifestPath = path.resolve(values['previous-manifest']);
    if (fs.existsSync(manifestPath)) {
      previousManifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as Record<string, unknown>;
    }
  }
  const forceBuild = values['force-build']?.trim().toLowerCase() === 'true';
  const decision = evaluateNightlyCarrierGate({
    shellFingerprint,
    bootstrapFingerprint,
    previousManifest,
    forceBuild,
  });

  if (values['github-output']) {
    const lines = [
      `build_required=${decision.buildRequired ? 'true' : 'false'}`,
      `gate_reason=${decision.reason}`,
      `shell_fingerprint=${decision.shellFingerprint}`,
      `bootstrap_fingerprint=${decision.bootstrapFingerprint}`,
      `previous_published_version=${decision.previousPublishedVersion ?? ''}`,
      `previous_published_tag=${decision.previousPublishedTag ?? ''}`,
    ];
    fs.appendFileSync(values['github-output'], `${lines.join('\n')}\n`);
  }
  process.stdout.write(`${JSON.stringify(decision, null, 2)}\n`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
