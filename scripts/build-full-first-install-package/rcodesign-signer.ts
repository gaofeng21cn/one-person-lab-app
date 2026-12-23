import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, type SpawnSyncReturns } from 'node:child_process';

import {
  extractMachOEmbeddedCodeSignature,
  isMachOFile,
} from './macho-inspect.ts';

type CaptureResult = Pick<SpawnSyncReturns<string>, 'status' | 'stdout' | 'stderr' | 'error'>;
export type CommandCapture = (command: string, args: string[], options?: { timeout?: number }) => CaptureResult;

const DEFAULT_SIGN_TIMEOUT_MS = 5 * 60_000;
const DEFAULT_NOTARIZE_WAIT_SECONDS = 30 * 60;
const NESTED_BUNDLE_SUFFIXES = ['.app', '.framework', '.xpc', '.appex', '.bundle', '.plugin'];

export function isCrossTargetMacosBuild(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): boolean {
  return platform !== 'darwin'
    && (env.OPL_FULL_TARGET_PLATFORM === 'darwin' || env.OPL_MACOS_SIGNER === 'rcodesign');
}

export function isRcodesignConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.OPL_MACOS_SIGNER === 'rcodesign'
    && Boolean(env.OPL_RCODESIGN_P12_FILE?.trim())
    && Boolean(env.OPL_RCODESIGN_P12_PASSWORD_FILE?.trim());
}

export function rcodesignBinary(env: NodeJS.ProcessEnv = process.env): string {
  return env.OPL_RCODESIGN_BIN?.trim() || 'rcodesign';
}

function defaultRunCapture(command: string, args: string[], options: { timeout?: number } = {}): CaptureResult {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    stdio: 'pipe',
    timeout: options.timeout ?? DEFAULT_SIGN_TIMEOUT_MS,
    maxBuffer: 16 * 1024 * 1024,
  });
  return {
    status: result.status,
    stdout: result.stdout || '',
    stderr: result.stderr || '',
    error: result.error,
  };
}

function writeSecretFile(filePath: string, content: string | Buffer): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, { mode: 0o600 });
}

function sha256File(filePath: string): string {
  const hash = crypto.createHash('sha256');
  const buf = Buffer.allocUnsafe(8 * 1024 * 1024);
  const fd = fs.openSync(filePath, 'r');
  try {
    let read = 0;
    do {
      read = fs.readSync(fd, buf, 0, buf.length, null);
      if (read > 0) hash.update(buf.subarray(0, read));
    } while (read > 0);
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

function sleepMs(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function runWithTransientRetry(
  command: string,
  args: string[],
  capture: CommandCapture,
  options: { attempts?: number; timeout?: number; label: string },
): CaptureResult {
  const attempts = options.attempts ?? 2;
  let last: CaptureResult | null = null;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const result = capture(command, args, { timeout: options.timeout ?? DEFAULT_SIGN_TIMEOUT_MS });
    if (result.status === 0) return result;
    last = result;
    const output = `${result.stdout || ''}\n${result.stderr || ''}\n${result.error?.message || ''}`;
    const transient = /timeout|ETIMEDOUT|time-stamp|timestamp|502|503|504|connection reset|temporar/i.test(output);
    if (!transient || attempt === attempts) break;
    sleepMs(2000 * attempt);
  }
  const detail = [
    `${options.label} failed`,
    last?.error?.message ? `error: ${last.error.message}` : '',
    last?.stdout?.trim() ? `stdout:\n${last.stdout.trim().slice(0, 4000)}` : '',
    last?.stderr?.trim() ? `stderr:\n${last.stderr.trim().slice(0, 4000)}` : '',
  ].filter(Boolean).join('\n');
  throw new Error(detail);
}

function requireCredentialPaths(env: NodeJS.ProcessEnv = process.env) {
  const p12File = env.OPL_RCODESIGN_P12_FILE?.trim() || '';
  const p12PasswordFile = env.OPL_RCODESIGN_P12_PASSWORD_FILE?.trim() || '';
  if (!p12File || !p12PasswordFile) {
    throw new Error('rcodesign requires OPL_RCODESIGN_P12_FILE and OPL_RCODESIGN_P12_PASSWORD_FILE.');
  }
  const expectedTeamId = env.EXPECTED_TEAM_ID?.trim() || env.teamId?.trim() || env.TEAM_ID?.trim() || '';
  return {
    rcodesign: rcodesignBinary(env),
    p12File,
    p12PasswordFile,
    expectedTeamId,
  };
}

function writeJsonAtomic(filePath: string, value: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, filePath);
}

function readMainExecutablePath(appPath: string): string {
  const infoPlistPath = path.join(appPath, 'Contents', 'Info.plist');
  if (fs.existsSync(infoPlistPath)) {
    const raw = fs.readFileSync(infoPlistPath, 'utf8');
    const match = raw.match(/<key>CFBundleExecutable<\/key>\s*<string>([^<]+)<\/string>/);
    if (match?.[1]) {
      const candidate = path.join(appPath, 'Contents', 'MacOS', match[1].trim());
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  const macosDir = path.join(appPath, 'Contents', 'MacOS');
  const entries = fs.existsSync(macosDir)
    ? fs.readdirSync(macosDir).filter((name) => fs.statSync(path.join(macosDir, name)).isFile())
    : [];
  if (entries.length === 1) {
    return path.join(macosDir, entries[0]);
  }
  throw new Error(`Could not determine main executable inside app bundle: ${appPath}`);
}

function isInsideNestedBundle(relativeFromResources: string): boolean {
  const segments = relativeFromResources.split('/');
  return segments.slice(0, -1).some((segment) => NESTED_BUNDLE_SUFFIXES.some((suffix) => segment.endsWith(suffix)));
}

function listInnerResourceMachOs(appPath: string): Array<{ absolutePath: string; bundleRelativePath: string }> {
  const resourcesDir = path.join(appPath, 'Contents', 'Resources');
  if (!fs.existsSync(resourcesDir)) return [];
  const results: Array<{ absolutePath: string; bundleRelativePath: string }> = [];
  const walk = (current: string) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const abs = path.join(current, entry.name);
      if (entry.isSymbolicLink()) continue;
      const relFromResources = path.relative(resourcesDir, abs).split(path.sep).join('/');
      if (entry.isDirectory()) {
        if (NESTED_BUNDLE_SUFFIXES.some((suffix) => entry.name.endsWith(suffix))) continue;
        walk(abs);
      } else if (entry.isFile() && !isInsideNestedBundle(relFromResources) && isMachOFile(abs)) {
        results.push({
          absolutePath: abs,
          bundleRelativePath: `Contents/Resources/${relFromResources}`,
        });
      }
    }
  };
  walk(resourcesDir);
  return results.sort((a, b) => a.bundleRelativePath.localeCompare(b.bundleRelativePath));
}

export function buildRcodesignMachOArgs(input: {
  p12File: string;
  p12PasswordFile: string;
  filePath: string;
  entitlementsPath?: string | null;
  binaryIdentifier?: string | null;
}): string[] {
  return [
    'sign',
    '--p12-file', input.p12File,
    '--p12-password-file', input.p12PasswordFile,
    '--code-signature-flags', 'runtime',
    '--for-notarization',
    ...(input.entitlementsPath ? ['--entitlements-xml-file', input.entitlementsPath] : []),
    ...(input.binaryIdentifier ? ['--binary-identifier', input.binaryIdentifier] : []),
    input.filePath,
  ];
}

export function signMachOBinaryWithRcodesign(
  filePath: string,
  options: {
    env?: NodeJS.ProcessEnv;
    runCapture?: CommandCapture;
    skipPostVerify?: boolean;
    label?: string;
  } = {},
) {
  const env = options.env ?? process.env;
  const capture = options.runCapture ?? defaultRunCapture;
  const creds = requireCredentialPaths(env);
  const preSig = extractMachOEmbeddedCodeSignature(filePath);
  const fileStat = fs.statSync(filePath);
  if ((fileStat.mode & 0o200) === 0) {
    fs.chmodSync(filePath, fileStat.mode | 0o200);
  }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-rcodesign-bin-'));
  try {
    let entitlementsPath: string | null = null;
    if (preSig.entitlementsXml) {
      entitlementsPath = path.join(tmpDir, 'entitlements.plist');
      writeSecretFile(entitlementsPath, preSig.entitlementsXml);
    }
    const args = buildRcodesignMachOArgs({
      p12File: creds.p12File,
      p12PasswordFile: creds.p12PasswordFile,
      filePath,
      entitlementsPath,
      binaryIdentifier: preSig.identifier,
    });
    runWithTransientRetry(creds.rcodesign, args, capture, {
      attempts: 2,
      label: options.label || `rcodesign sign ${path.basename(filePath)}`,
    });
    if (!options.skipPostVerify) {
      const postSig = extractMachOEmbeddedCodeSignature(filePath);
      if (!postSig.signed || !postSig.hasCmsSignature || !postSig.hardenedRuntime) {
        throw new Error(`rcodesign post-sign check failed for ${filePath}: missing CMS signature or Hardened Runtime.`);
      }
      if (creds.expectedTeamId && postSig.teamIdentifier !== creds.expectedTeamId) {
        throw new Error(
          `rcodesign TeamIdentifier mismatch for ${filePath}: expected ${creds.expectedTeamId}, got ${postSig.teamIdentifier || 'missing'}.`,
        );
      }
      if (preSig.entitlementsXml && !postSig.entitlementsXml) {
        throw new Error(`rcodesign stripped existing entitlements from ${filePath}.`);
      }
      return postSig;
    }
    return null;
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

export function signAppBundleShallowWithRcodesign(
  appPath: string,
  options: {
    env?: NodeJS.ProcessEnv;
    runCapture?: CommandCapture;
    skipPostVerify?: boolean;
    label?: string;
  } = {},
) {
  const env = options.env ?? process.env;
  const capture = options.runCapture ?? defaultRunCapture;
  const creds = requireCredentialPaths(env);
  const mainExecutable = readMainExecutablePath(appPath);
  const mainPreSig = extractMachOEmbeddedCodeSignature(mainExecutable);
  const innerMachOs = listInnerResourceMachOs(appPath);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-rcodesign-app-'));
  const signedBundleTmp = `${appPath}.rcodesign-signed`;
  const backupBundleTmp = `${appPath}.rcodesign-prev`;
  try {
    fs.rmSync(signedBundleTmp, { recursive: true, force: true });
    fs.rmSync(backupBundleTmp, { recursive: true, force: true });
    const scopedEntitlementArgs: string[] = [];
    const scopedIdentifierArgs: string[] = [];
    const scopedFlagArgs: string[] = [];
    if (mainPreSig.entitlementsXml) {
      const mainEntPath = path.join(tmpDir, 'main-entitlements.plist');
      writeSecretFile(mainEntPath, mainPreSig.entitlementsXml);
      scopedEntitlementArgs.push('--entitlements-xml-file', mainEntPath);
    }
    if (mainPreSig.identifier) {
      scopedIdentifierArgs.push('--binary-identifier', mainPreSig.identifier);
    }
    const innerEntitlementExpected = new Set<string>();
    innerMachOs.forEach((entry, index) => {
      const sig = extractMachOEmbeddedCodeSignature(entry.absolutePath);
      if (sig.entitlementsXml) {
        innerEntitlementExpected.add(entry.bundleRelativePath);
      }
      // rcodesign 0.29.0's bundle signer calls import_settings_from_macho() for every inner
      // Mach-O automatically, preserving entitlements/identifier/flags. Passing npm scoped paths
      // containing '@' (e.g. @deepseek-ai/...) triggers rcodesign's '@' scope-expression parser bug.
      if (entry.bundleRelativePath.includes('@')) {
        return;
      }
      if (sig.entitlementsXml) {
        const entPath = path.join(tmpDir, `inner-${index}.plist`);
        writeSecretFile(entPath, sig.entitlementsXml);
        scopedEntitlementArgs.push('--entitlements-xml-file', `${entry.bundleRelativePath}:${entPath}`);
      }
      if (sig.identifier) {
        scopedIdentifierArgs.push('--binary-identifier', `${entry.bundleRelativePath}:${sig.identifier}`);
      }
      if (sig.hardenedRuntime) {
        scopedFlagArgs.push('--code-signature-flags', `${entry.bundleRelativePath}:runtime`);
      }
    });

    const args = [
      'sign',
      '--shallow',
      '--p12-file', creds.p12File,
      '--p12-password-file', creds.p12PasswordFile,
      '--code-signature-flags', 'runtime',
      '--for-notarization',
      ...scopedFlagArgs,
      ...scopedEntitlementArgs,
      ...scopedIdentifierArgs,
      appPath,
      signedBundleTmp,
    ];
    runWithTransientRetry(creds.rcodesign, args, capture, {
      attempts: 2,
      timeout: 15 * 60_000,
      label: options.label || `rcodesign shallow-sign ${path.basename(appPath)}`,
    });

    if (!options.skipPostVerify) {
      const codeResources = path.join(signedBundleTmp, 'Contents', '_CodeSignature', 'CodeResources');
      if (!fs.existsSync(codeResources)) {
        throw new Error(`rcodesign did not emit Contents/_CodeSignature/CodeResources for ${appPath}.`);
      }
      const signedMainExe = readMainExecutablePath(signedBundleTmp);
      const postMainSig = extractMachOEmbeddedCodeSignature(signedMainExe);
      if (!postMainSig.signed || !postMainSig.hasCmsSignature || !postMainSig.hardenedRuntime) {
        throw new Error(`rcodesign post-sign check failed for app bundle main executable: ${signedMainExe}`);
      }
      if (creds.expectedTeamId && postMainSig.teamIdentifier !== creds.expectedTeamId) {
        throw new Error(
          `rcodesign app TeamIdentifier mismatch: expected ${creds.expectedTeamId}, got ${postMainSig.teamIdentifier || 'missing'}.`,
        );
      }
      if (mainPreSig.entitlementsXml && !postMainSig.entitlementsXml) {
        throw new Error(`rcodesign stripped existing entitlements from app bundle main executable.`);
      }
      for (const rel of innerEntitlementExpected) {
        const signedInner = path.join(signedBundleTmp, ...rel.split('/'));
        if (fs.existsSync(signedInner) && !extractMachOEmbeddedCodeSignature(signedInner).entitlementsXml) {
          throw new Error(`rcodesign stripped existing entitlements from inner Mach-O: ${rel}`);
        }
      }
    }

    fs.renameSync(appPath, backupBundleTmp);
    try {
      fs.renameSync(signedBundleTmp, appPath);
    } catch (swapError) {
      if (fs.existsSync(backupBundleTmp) && !fs.existsSync(appPath)) {
        fs.renameSync(backupBundleTmp, appPath);
      }
      throw swapError;
    }
    fs.rmSync(backupBundleTmp, { recursive: true, force: true });
  } finally {
    fs.rmSync(signedBundleTmp, { recursive: true, force: true });
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

export function extractSubmissionId(output: string): string | null {
  const labeled = output.match(/(?:submission(?:\s+id)?|created submission)\s*[:=]?\s*([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i);
  if (labeled?.[1]) return labeled[1];
  const anyUuid = output.match(/\b([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b/i);
  return anyUuid?.[1] ?? null;
}

export function notarizeDmgWithRcodesign(options: {
  dmgPath: string;
  outputPath: string;
  operationDeadlineAt?: string;
  env?: NodeJS.ProcessEnv;
  runCapture?: CommandCapture;
}) {
  const env = options.env ?? process.env;
  const capture = options.runCapture ?? defaultRunCapture;
  const creds = requireCredentialPaths(env);
  const apiKeyBase64 = env.APPLE_API_KEY_BASE64?.trim() || '';
  const apiKeyId = env.APPLE_API_KEY_ID?.trim() || '';
  const apiIssuerId = env.APPLE_API_ISSUER_ID?.trim() || '';
  if (!apiKeyBase64 || !apiKeyId || !apiIssuerId) {
    throw new Error('rcodesign notarization requires APPLE_API_KEY_BASE64, APPLE_API_KEY_ID, and APPLE_API_ISSUER_ID.');
  }
  if (!fs.existsSync(options.dmgPath)) {
    throw new Error(`DMG not found: ${options.dmgPath}`);
  }

  const maxWaitSeconds = options.operationDeadlineAt && Number.isFinite(Date.parse(options.operationDeadlineAt))
    ? Math.max(60, Math.min(DEFAULT_NOTARIZE_WAIT_SECONDS, Math.floor((Date.parse(options.operationDeadlineAt) - Date.now() - 10 * 60_000) / 1000)))
    : DEFAULT_NOTARIZE_WAIT_SECONDS;
  const candidateDmg = path.join(
    path.dirname(options.dmgPath),
    `.${path.basename(options.dmgPath, '.dmg')}.${process.pid}.rcodesign.dmg`,
  );
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-rcodesign-notary-'));
  const p8Path = path.join(tempRoot, `AuthKey_${apiKeyId}.p8`);
  const apiKeyJsonPath = path.join(tempRoot, 'api-key.json');

  const evidence: Record<string, any> = {
    schema: 'opl_apple_notarized_dmg_receipt.v1',
    status: 'failed',
    signer: 'rcodesign',
    artifact: path.basename(options.dmgPath),
    operation_deadline_at: options.operationDeadlineAt || null,
    team_identifier: creds.expectedTeamId || null,
    signing_identity: env.OPL_RUNTIME_CODESIGN_IDENTITY?.trim() || env.IDENTITY?.trim() || 'rcodesign_p12',
    credential_mode: 'app_store_connect_api_key_rcodesign',
    notarization: {
      id: null,
      status: null,
      submitted_at: null,
      last_observed_at: null,
      observation_deadline_at: null,
      maximum_observation_seconds: maxWaitSeconds,
      wait_timeout_seconds: maxWaitSeconds,
      info_poll_attempts: 0,
      info_poll_interval_seconds: 15,
    },
    failure: null,
  };
  let stage = 'sign_dmg';
  try {
    fs.copyFileSync(options.dmgPath, candidateDmg);
    runWithTransientRetry(
      creds.rcodesign,
      [
        'sign',
        '--p12-file', creds.p12File,
        '--p12-password-file', creds.p12PasswordFile,
        '--for-notarization',
        candidateDmg,
      ],
      capture,
      { attempts: 2, timeout: 10 * 60_000, label: 'rcodesign sign DMG' },
    );
    const signedDmgSha256 = sha256File(candidateDmg);
    evidence.signed_dmg_sha256_before_staple = signedDmgSha256;
    evidence.submitted_candidate = {
      sha256: signedDmgSha256,
      size_bytes: fs.statSync(candidateDmg).size,
      retained_for_reconcile: false,
    };

    stage = 'encode_api_key';
    writeSecretFile(p8Path, Buffer.from(apiKeyBase64, 'base64'));
    try {
      runWithTransientRetry(
        creds.rcodesign,
        ['encode-app-store-connect-api-key', '-o', apiKeyJsonPath, apiIssuerId, apiKeyId, p8Path],
        capture,
        { attempts: 1, timeout: 30_000, label: 'rcodesign encode-app-store-connect-api-key' },
      );
      fs.chmodSync(apiKeyJsonPath, 0o600);
    } finally {
      fs.rmSync(p8Path, { force: true });
    }

    stage = 'submit_and_wait';
    evidence.notarization.submitted_at = new Date().toISOString();
    writeJsonAtomic(options.outputPath, evidence);
    const submitResult = runWithTransientRetry(
      creds.rcodesign,
      [
        'notary-submit',
        '--api-key-path', apiKeyJsonPath,
        '--wait',
        '--max-wait-seconds', String(maxWaitSeconds),
        '--staple',
        candidateDmg,
      ],
      capture,
      { attempts: 1, timeout: (maxWaitSeconds + 180) * 1000, label: 'rcodesign notary-submit --wait --staple' },
    );
    const combinedOutput = `${submitResult.stdout || ''}\n${submitResult.stderr || ''}`;
    evidence.notarization.id = extractSubmissionId(combinedOutput);
    evidence.notarization.status = 'Accepted';
    evidence.notarization.last_observed_at = new Date().toISOString();

    stage = 'finalize_dmg';
    fs.renameSync(candidateDmg, options.dmgPath);
    Object.assign(evidence, {
      status: 'passed',
      stapler_validate_status: 'stapled_by_rcodesign_pending_macos_vm_verify',
      dmg_spctl_status: 'deferred_to_macos_vm_smoke',
      app_spctl_status: 'deferred_to_macos_vm_smoke',
      final_stapled_dmg_sha256: sha256File(options.dmgPath),
      final_stapled_dmg_size_bytes: fs.statSync(options.dmgPath).size,
      failure: null,
    });
    writeJsonAtomic(options.outputPath, evidence);
    return evidence;
  } catch (error) {
    evidence.status = 'failed';
    evidence.failure = {
      code: 'rcodesign_notarization_failed',
      stage,
      message: error instanceof Error ? error.message : String(error),
      retry_disposition: 'inspect_error_and_retry_when_safe',
    };
    writeJsonAtomic(options.outputPath, evidence);
    throw error;
  } finally {
    fs.rmSync(candidateDmg, { force: true });
    fs.rmSync(p8Path, { force: true });
    fs.rmSync(apiKeyJsonPath, { force: true });
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}
