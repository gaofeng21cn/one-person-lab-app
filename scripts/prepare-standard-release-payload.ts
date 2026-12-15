#!/usr/bin/env node
import { materializeStudioOfficialProfileResources } from './studio-official-profile-resources.ts';
import { prepareFleetBridgePayload, verifyFleetBridgePayload } from './prepare-fleet-bridge-payload.ts';
import { findForbiddenClientRuntimePaths } from './build-full-first-install-package/precompression.ts';
import { oplFamilyOwner } from './opl-family-owner.ts';

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { assertAppRootBoundary } from './app-root-boundary.ts';
import { syncAppProductProfileToShell } from './app-product-profile.ts';
import { resolveActiveShellPaths, resolveShellAdapterIdentity } from './app-shell-adapter.ts';
import { resolveDesktopReleaseCarrier } from './desktop-release-carrier.ts';

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const runtimeRoot = path.join(appRoot, 'packaged-runtimes', 'opl-full-runtime');
const appInstallerPath = path.join(appRoot, 'install.sh');
const frameworkShaPattern = /^[0-9a-f]{40}$/;
const openFrameworkAliases = new Set(['main', 'open', 'latest']);
const frameworkInstallerDefault =
  'OPL_INSTALL_SCRIPT_URL=${OPL_INSTALL_SCRIPT_URL:-https://raw.githubusercontent.com/gaofeng21cn/one-person-lab/main/install.sh}';
const strictModeAnchor = 'set -euo pipefail\n';

export type StandardFrameworkBootstrapPin = {
  frameworkRef: string;
  installerUrl: string;
  archiveUrl: string;
  compositionMode?: 'open';
};

export type StudioStandardBootstrapManifest = {
  schema: 'opl_studio_standard_framework_bootstrap.v1';
  composition_mode: 'open';
  framework_ref: string;
  installer_url: string;
  archive_url: string;
  installer_path: string;
  installer_sha256: string;
  installer_size_bytes: number;
  source: 'one-person-lab-app/scripts/prepare-standard-release-payload.ts';
  active_shell_adopted: false;
};

export function resolveStandardFrameworkBootstrapPin(
  env: NodeJS.ProcessEnv = process.env,
): StandardFrameworkBootstrapPin | null {
  const releaseBound = env.OPL_STANDARD_PAYLOAD_RELEASE_BOUND?.trim() || 'false';
  if (releaseBound !== 'true' && releaseBound !== 'false') {
    throw new Error('OPL_STANDARD_PAYLOAD_RELEASE_BOUND must be true or false.');
  }

  const rawRef = env.OPL_STANDARD_PAYLOAD_FRAMEWORK_REF?.trim() ?? '';
  const owner = oplFamilyOwner(env);
  if (!rawRef) {
    if (releaseBound !== 'true') {
      return null;
    }
    return {
      frameworkRef: 'main',
      installerUrl: `https://raw.githubusercontent.com/${owner}/one-person-lab/main/install.sh`,
      archiveUrl: `https://github.com/${owner}/one-person-lab/archive/refs/heads/main.tar.gz`,
      compositionMode: 'open',
    };
  }
  if (openFrameworkAliases.has(rawRef)) {
    return {
      frameworkRef: 'main',
      installerUrl: `https://raw.githubusercontent.com/${owner}/one-person-lab/main/install.sh`,
      archiveUrl: `https://github.com/${owner}/one-person-lab/archive/refs/heads/main.tar.gz`,
      compositionMode: 'open',
    };
  }
  if (!frameworkShaPattern.test(rawRef)) {
    throw new Error(
      'OPL_STANDARD_PAYLOAD_FRAMEWORK_REF must be main/open/latest or an exact lowercase 40-character Framework SHA.',
    );
  }

  return {
    frameworkRef: rawRef,
    installerUrl: `https://raw.githubusercontent.com/${owner}/one-person-lab/${rawRef}/install.sh`,
    archiveUrl: `https://github.com/${owner}/one-person-lab/archive/${rawRef}.tar.gz`,
    compositionMode: 'open',
  };
}

function replaceUnique(source: string, anchor: string, replacement: string, label: string): string {
  const first = source.indexOf(anchor);
  if (first < 0 || source.indexOf(anchor, first + anchor.length) >= 0) {
    throw new Error(`${label} must occur exactly once in the App installer.`);
  }
  return `${source.slice(0, first)}${replacement}${source.slice(first + anchor.length)}`;
}

export function materializePinnedStandardBootstrapInstaller(
  source: string,
  pin: StandardFrameworkBootstrapPin,
): string {
  const owner = oplFamilyOwner();
  if (openFrameworkAliases.has(pin.frameworkRef)) {
    const expectedInstallerUrl = `https://raw.githubusercontent.com/${owner}/one-person-lab/main/install.sh`;
    const expectedArchiveUrl = `https://github.com/${owner}/one-person-lab/archive/refs/heads/main.tar.gz`;
    if (pin.installerUrl !== expectedInstallerUrl || pin.archiveUrl !== expectedArchiveUrl) {
      throw new Error('Open Standard bootstrap installer and archive URLs must target canonical main endpoints.');
    }
    let materialized = replaceUnique(
      source,
      frameworkInstallerDefault,
      `OPL_INSTALL_SCRIPT_URL=\${OPL_INSTALL_SCRIPT_URL:-${expectedInstallerUrl}}`,
      'Canonical Framework installer default',
    );
    const strictModePrelude = [
      strictModeAnchor.trimEnd(),
      'OPL_INSTALL_BRANCH=${OPL_INSTALL_BRANCH:-main}',
      'OPL_INSTALL_SOURCE_MODE=${OPL_INSTALL_SOURCE_MODE:-archive}',
      'export OPL_INSTALL_BRANCH OPL_INSTALL_SOURCE_MODE',
      '',
    ].join('\n');
    materialized = replaceUnique(materialized, strictModeAnchor, strictModePrelude, 'Strict-mode anchor');
    return materialized;
  }

  if (!frameworkShaPattern.test(pin.frameworkRef)) {
    throw new Error(
      'Standard bootstrap ref must be main/open/latest or an exact lowercase 40-character Framework SHA.',
    );
  }
  const expectedInstallerUrl =
    `https://raw.githubusercontent.com/${owner}/one-person-lab/${pin.frameworkRef}/install.sh`;
  const expectedArchiveUrl =
    `https://github.com/${owner}/one-person-lab/archive/${pin.frameworkRef}.tar.gz`;
  if (pin.installerUrl !== expectedInstallerUrl || pin.archiveUrl !== expectedArchiveUrl) {
    throw new Error('Standard bootstrap installer and archive URLs must bind the same Framework ref.');
  }

  let materialized = replaceUnique(
    source,
    frameworkInstallerDefault,
    `OPL_INSTALL_SCRIPT_URL=\${OPL_INSTALL_SCRIPT_URL:-${pin.installerUrl}}`,
    'Canonical Framework installer default',
  );
  const strictModePrelude = [
    strictModeAnchor.trimEnd(),
    `OPL_FRAMEWORK_SOURCE_REF=\${OPL_FRAMEWORK_SOURCE_REF:-${pin.frameworkRef}}`,
    `OPL_INSTALL_BRANCH=\${OPL_INSTALL_BRANCH:-${pin.frameworkRef}}`,
    'OPL_INSTALL_SOURCE_MODE=${OPL_INSTALL_SOURCE_MODE:-archive}',
    `OPL_SOURCE_ARCHIVE_URL=\${OPL_SOURCE_ARCHIVE_URL:-${pin.archiveUrl}}`,
    'export OPL_FRAMEWORK_SOURCE_REF OPL_INSTALL_BRANCH OPL_INSTALL_SOURCE_MODE OPL_SOURCE_ARCHIVE_URL',
    '',
  ].join('\n');
  materialized = replaceUnique(materialized, strictModeAnchor, strictModePrelude, 'Strict-mode anchor');

  if (materialized.includes(frameworkInstallerDefault)) {
    throw new Error('Explicit SHA Standard bootstrap retained the mutable Framework main installer default.');
  }
  for (const required of [pin.frameworkRef, pin.installerUrl, pin.archiveUrl]) {
    if (!materialized.includes(required)) {
      throw new Error(`Standard bootstrap omitted Framework seed identity: ${required}`);
    }
  }
  return materialized;
}

export const materializeOpenStandardBootstrapInstaller = materializePinnedStandardBootstrapInstaller;

function sha256Bytes(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function writeJsonAtomic(filePath: string, value: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const temporaryPath = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(temporaryPath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  fs.renameSync(temporaryPath, filePath);
}

export function materializeStudioStandardBootstrapPayload(input: {
  targetRoot: string;
  frameworkPin: StandardFrameworkBootstrapPin;
}): StudioStandardBootstrapManifest {
  const targetRoot = path.resolve(input.targetRoot);
  const installerSource = fs.readFileSync(appInstallerPath, 'utf8');
  const installerPayload = materializePinnedStandardBootstrapInstaller(installerSource, input.frameworkPin);
  const installerPath = path.join(targetRoot, 'resources', 'opl-framework-bootstrap', 'opl-install.sh');
  const manifestPath = path.join(targetRoot, 'resources', 'opl-framework-bootstrap', 'manifest.json');
  fs.mkdirSync(path.dirname(installerPath), { recursive: true });
  fs.writeFileSync(installerPath, installerPayload, { mode: 0o755 });
  fs.chmodSync(installerPath, 0o755);
  const normalizedRef = openFrameworkAliases.has(input.frameworkPin.frameworkRef)
    ? 'main'
    : input.frameworkPin.frameworkRef;
  const manifest: StudioStandardBootstrapManifest = {
    schema: 'opl_studio_standard_framework_bootstrap.v1',
    composition_mode: 'open',
    framework_ref: normalizedRef,
    installer_url: input.frameworkPin.installerUrl,
    archive_url: input.frameworkPin.archiveUrl,
    installer_path: 'resources/opl-framework-bootstrap/opl-install.sh',
    installer_sha256: sha256Bytes(installerPayload),
    installer_size_bytes: Buffer.byteLength(installerPayload),
    source: 'one-person-lab-app/scripts/prepare-standard-release-payload.ts',
    active_shell_adopted: false,
  };
  writeJsonAtomic(manifestPath, manifest);
  materializeStudioOfficialProfileResources(targetRoot, appRoot);
  return manifest;
}

export function prepareStandardReleasePayload(env: NodeJS.ProcessEnv = process.env): Record<string, unknown> {
  const frameworkPin = resolveStandardFrameworkBootstrapPin(env);
  const shellPaths = resolveActiveShellPaths();
  const shellRuntimeRoot = shellPaths.packagedRuntimeRoot;
  const shellBootstrapInstallerPath = shellPaths.contract.shell_contract.paths.standard_bootstrap_installer
    ? path.join(shellPaths.shellRoot, shellPaths.contract.shell_contract.paths.standard_bootstrap_installer)
    : path.join(shellPaths.shellRoot, 'resources', 'opl-install.sh');

  assertAppRootBoundary({ phase: 'before standard payload preparation' });
  if (shellPaths.contract.release_role === 'experimental_candidate_shell') {
    return {
      status: 'standard_release_payload_skipped_for_candidate_shell',
      reason: 'Experimental candidate shells do not consume Stable payload preparation before active-shell adoption',
      shell_root: shellPaths.shellRootForDisplay,
      candidate_shell: resolveShellAdapterIdentity(shellPaths.contract),
    };
  }
  const releaseCarrier = resolveDesktopReleaseCarrier({
    contract: shellPaths.contract,
    shellRoot: shellPaths.shellRoot,
  });
  const fleetBridgePayload = process.platform === 'darwin'
    || process.platform === 'win32'
    || env.OPL_REQUIRE_FLEET_BRIDGE_PAYLOAD === 'true'
    ? prepareFleetBridgePayload(shellPaths.shellRoot, env)
    : null;
  if (resolveShellAdapterIdentity(shellPaths.contract) === 'opl-studio') {
    const effectivePin = frameworkPin ?? resolveStandardFrameworkBootstrapPin({
      ...env,
      OPL_STANDARD_PAYLOAD_RELEASE_BOUND: 'true',
      OPL_STANDARD_PAYLOAD_FRAMEWORK_REF: 'main',
    })!;
    const manifest = materializeStudioStandardBootstrapPayload({
      targetRoot: shellPaths.shellRoot,
      frameworkPin: effectivePin,
    });
    const profileSync = syncAppProductProfileToShell(shellPaths.shellRoot);
    assertAppRootBoundary({ phase: 'after Studio standard payload preparation' });
    return {
      status: 'standard_release_payload_ready',
      shell_root: shellPaths.shellRootForDisplay,
      framework_bootstrap: manifest,
      fleet_bridge_payload: fleetBridgePayload,
      product_profile_synced: profileSync.synced,
      desktop_release_carrier: releaseCarrier.carrierId,
    };
  }
  fs.rmSync(path.join(runtimeRoot, 'runtime'), { recursive: true, force: true });
  fs.rmSync(path.join(runtimeRoot, 'manifest'), { recursive: true, force: true });
  fs.mkdirSync(runtimeRoot, { recursive: true });
  fs.rmSync(path.join(shellRuntimeRoot, 'runtime'), { recursive: true, force: true });
  fs.rmSync(path.join(shellRuntimeRoot, 'manifest'), { recursive: true, force: true });
  const profileSync = syncAppProductProfileToShell(shellPaths.shellRoot, { optional: true });
  fs.mkdirSync(path.dirname(shellBootstrapInstallerPath), { recursive: true });
  const installerSource = fs.readFileSync(appInstallerPath, 'utf8');
  const installerPayload = frameworkPin
    ? materializePinnedStandardBootstrapInstaller(installerSource, frameworkPin)
    : installerSource;
  fs.writeFileSync(shellBootstrapInstallerPath, installerPayload, { mode: 0o755 });
  fs.chmodSync(shellBootstrapInstallerPath, 0o755);
  assertAppRootBoundary({ phase: 'after standard payload preparation' });

  return {
    status: 'standard_release_payload_ready',
    removed_full_runtime_payload: true,
    standard_bootstrap_installer: shellBootstrapInstallerPath,
    fleet_bridge_payload: fleetBridgePayload,
    framework_bootstrap: frameworkPin
      ? {
          composition_mode: 'open',
          framework_ref: frameworkPin.frameworkRef,
          installer_url: frameworkPin.installerUrl,
          archive_url: frameworkPin.archiveUrl,
          install_source_mode: 'archive',
        }
      : null,
    product_profile_synced: profileSync.synced,
    product_profile_target: profileSync.targetPath,
    runtime_root: runtimeRoot,
    shell_runtime_root: shellRuntimeRoot,
    shell_root: shellPaths.shellRootForDisplay,
    desktop_release_carrier: {
      carrier_id: releaseCarrier.carrierId,
      owner_repo: releaseCarrier.ownerRepo,
      release_role: releaseCarrier.releaseRole,
      bundle_id: releaseCarrier.bundleId,
      release_repository: releaseCarrier.releaseRepository,
      toolchain: releaseCarrier.toolchain,
      manifest_path: releaseCarrier.manifestPath,
    },
  };
}

function main(): void {
  const { positionals, values } = parseArgs({
    args: process.argv.slice(2),
    allowPositionals: true,
    strict: true,
    options: {
      'target-root': { type: 'string' },
      'framework-ref': { type: 'string' },
      'verify-macos-app': { type: 'string' },
    },
  });
  if (values['verify-macos-app']) {
    const app = path.resolve(values['verify-macos-app']);
    if (!fs.statSync(app, { throwIfNoEntry: false })?.isDirectory()) {
      throw new Error(`Built Standard macOS App is missing: ${app}`);
    }
    const shell = resolveActiveShellPaths();
    const required = process.env.OPL_REQUIRE_FLEET_BRIDGE_PAYLOAD === 'true';
    const prepared = verifyFleetBridgePayload(path.join(shell.shellRoot, 'resources'), required);
    const packaged = verifyFleetBridgePayload(path.join(app, 'Contents', 'Resources'), required || Boolean(prepared));
    if (prepared && (!packaged || packaged.sha256 !== prepared.sha256
      || !fs.readFileSync(packaged.manifest).equals(fs.readFileSync(prepared.manifest)))) {
      throw new Error('Packaged Fleet Bridge payload differs from the prepared Standard payload.');
    }
    const forbiddenPaths = findForbiddenClientRuntimePaths(app);
    if (forbiddenPaths.length) {
      throw new Error(`Standard App contains Bun or local MinerU/model payloads:\n${forbiddenPaths.join('\n')}`);
    }
    return;
  }
  if (positionals.length === 0) {
    console.log(JSON.stringify(prepareStandardReleasePayload(), null, 2));
    return;
  }
  if (positionals.length !== 1 || positionals[0] !== 'studio') {
    throw new Error('Usage: prepare-standard-release-payload.ts [--verify-macos-app <app> | studio --target-root <path> [--framework-ref <sha|main>]]');
  }
  const targetRoot = values['target-root']?.trim();
  const frameworkRef = values['framework-ref']?.trim() || 'main';
  if (!targetRoot) {
    throw new Error('Studio Standard bootstrap requires --target-root.');
  }
  const frameworkPin = resolveStandardFrameworkBootstrapPin({
    OPL_STANDARD_PAYLOAD_RELEASE_BOUND: 'true',
    OPL_STANDARD_PAYLOAD_FRAMEWORK_REF: frameworkRef,
  });
  if (!frameworkPin) throw new Error('Studio Standard bootstrap could not resolve Framework configuration.');
  console.log(JSON.stringify(materializeStudioStandardBootstrapPayload({ targetRoot, frameworkPin }), null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
