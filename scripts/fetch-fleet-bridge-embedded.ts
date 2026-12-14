#!/usr/bin/env node

import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

export type FleetBridgePlatform = 'darwin' | 'win32';

export type FleetBridgeAssetNames = {
  archiveName: string;
  manifestName: string;
};

export type FetchExecResult = {
  status: number | null;
  stdout?: string;
  stderr?: string;
  error?: Error;
};

export type FetchExecFn = (
  command: string,
  args: string[],
  options?: { encoding: 'utf8' },
) => FetchExecResult;

export type FleetBridgePlatformLock = {
  arch: string;
  archive_name: string;
  manifest_name: string;
  size_bytes: number;
  sha256: string;
};

export type FleetBridgeEmbeddedLock = {
  schema: 'opl_fleet_bridge_embedded_lock.v1';
  repository: string;
  tag: string;
  version: string;
  build: string;
  standalone_macos_dmg?: {
    asset: string;
    size_bytes: number;
    sha256: string;
  };
  platforms: Record<FleetBridgePlatform, FleetBridgePlatformLock>;
};

export type FleetBridgePinExpectation = {
  expectedSha256?: string;
  expectedSizeBytes?: number;
  expectedBuild?: string;
};

export type FetchFleetBridgeOptions = {
  repo: string;
  platform: FleetBridgePlatform;
  outputDir: string;
  cacheDir?: string;
  lockFile?: string;
  tag?: string;
  expectedSha256?: string;
  expectedSizeBytes?: number;
  expectedBuild?: string;
  mirrorOrigin?: string;
  maxCachedTags?: number;
  execFn?: FetchExecFn;
};

export type FetchFleetBridgeResult =
  | { status: 'cache_hit'; tag: string; archive: string; manifest: string; sha256: string }
  | { status: 'downloaded'; tag: string; archive: string; manifest: string; sha256: string; cached: boolean }
  | { status: 'unavailable'; reason: string };

const EMBEDDED_SCHEMA = 'opl_fleet_bridge_embedded_bundle.v1';
const LOCK_SCHEMA = 'opl_fleet_bridge_embedded_lock.v1';
const SHA256_PATTERN = /^(?:sha256:)?[0-9a-f]{64}$/i;
const DEFAULT_MIRROR_ORIGIN = ['https:', '', 'dl.medopl.com'].join('/');

export function fleetBridgeAssetNames(platform: FleetBridgePlatform): FleetBridgeAssetNames {
  if (platform === 'darwin') {
    return {
      archiveName: 'OPL-Fleet-Bridge-Embedded.tar.zst',
      manifestName: 'OPL-Fleet-Bridge-Embedded.manifest.json',
    };
  }
  if (platform === 'win32') {
    return {
      archiveName: 'OPL-Fleet-Bridge-Windows-Embedded.zip',
      manifestName: 'OPL-Fleet-Bridge-Windows-Embedded.manifest.json',
    };
  }
  throw new Error(`Unsupported Fleet Bridge platform: ${String(platform)}`);
}

export function sanitizeTagSegment(tag: string): string {
  const trimmed = tag.trim();
  if (!trimmed || trimmed === '.' || trimmed === '..' || trimmed.includes('/') || trimmed.includes('\\')) {
    throw new Error(`Unsafe Fleet Bridge release tag: ${JSON.stringify(tag)}`);
  }
  return trimmed.replace(/[^A-Za-z0-9._-]+/g, '_');
}

export function readFleetBridgeEmbeddedLock(lockFilePath: string): FleetBridgeEmbeddedLock {
  const resolved = path.resolve(lockFilePath);
  const raw = JSON.parse(fs.readFileSync(resolved, 'utf8')) as FleetBridgeEmbeddedLock;
  if (raw?.schema !== LOCK_SCHEMA) {
    throw new Error(`Invalid Fleet Bridge lock schema in ${resolved} (expected ${LOCK_SCHEMA})`);
  }
  if (typeof raw.repository !== 'string' || !raw.repository.includes('/')) {
    throw new Error(`Invalid Fleet Bridge lock repository in ${resolved}`);
  }
  if (typeof raw.tag !== 'string' || !/^v\d+\.\d+\.\d+$/.test(raw.tag)) {
    throw new Error(`Invalid Fleet Bridge lock tag in ${resolved}`);
  }
  if (typeof raw.build !== 'string' || !/^\d+$/.test(raw.build)) {
    throw new Error(`Invalid Fleet Bridge lock build in ${resolved}`);
  }
  for (const plat of ['darwin', 'win32'] as const) {
    const entry = raw.platforms?.[plat];
    if (
      !entry
      || typeof entry.archive_name !== 'string'
      || typeof entry.manifest_name !== 'string'
      || !Number.isSafeInteger(entry.size_bytes)
      || entry.size_bytes <= 0
      || typeof entry.sha256 !== 'string'
      || !SHA256_PATTERN.test(entry.sha256)
    ) {
      throw new Error(`Invalid Fleet Bridge lock platform "${plat}" entry in ${resolved}`);
    }
  }
  return raw;
}

export function verifyFleetBridgeArchivePair(
  archivePath: string,
  manifestPath: string,
  pin?: FleetBridgePinExpectation,
): string {
  for (const file of [archivePath, manifestPath]) {
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!stat?.isFile() || stat.size === 0) {
      throw new Error(`Fleet Bridge asset missing or empty: ${file}`);
    }
  }
  const record = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
    schema?: unknown;
    build?: unknown;
    sha256?: unknown;
    archive_sha256?: unknown;
    size_bytes?: unknown;
    archive_size_bytes?: unknown;
    archive?: { sha256?: unknown; size_bytes?: unknown };
  };
  const sha256 = record?.archive?.sha256 ?? record?.archive_sha256 ?? record?.sha256;
  const size = record?.archive?.size_bytes ?? record?.archive_size_bytes ?? record?.size_bytes;
  if (record?.schema !== EMBEDDED_SCHEMA || typeof sha256 !== 'string' || !SHA256_PATTERN.test(sha256)) {
    throw new Error(`Fleet Bridge manifest requires schema ${EMBEDDED_SCHEMA} and valid SHA-256: ${manifestPath}`);
  }
  const actualSize = fs.statSync(archivePath).size;
  if (!/^\d+$/.test(String(record.build)) || !Number.isSafeInteger(size) || size !== actualSize) {
    throw new Error(`Fleet Bridge manifest build or byte size mismatch: ${manifestPath}`);
  }
  if (pin?.expectedBuild && String(record.build) !== pin.expectedBuild) {
    throw new Error(
      `Fleet Bridge build mismatch against lock: expected ${pin.expectedBuild}, got ${String(record.build)}`,
    );
  }
  if (pin?.expectedSizeBytes !== undefined && actualSize !== pin.expectedSizeBytes) {
    throw new Error(
      `Fleet Bridge size mismatch against lock: expected ${pin.expectedSizeBytes}, got ${actualSize}`,
    );
  }
  const expected = sha256.toLowerCase().replace(/^sha256:/, '');
  if (pin?.expectedSha256) {
    const lockedSha = pin.expectedSha256.toLowerCase().replace(/^sha256:/, '');
    if (expected !== lockedSha) {
      throw new Error(`Fleet Bridge manifest SHA-256 mismatch against lock: expected ${lockedSha}, got ${expected}`);
    }
  }
  const actual = crypto.createHash('sha256').update(fs.readFileSync(archivePath)).digest('hex');
  if (actual !== expected) {
    throw new Error(`Fleet Bridge archive SHA-256 mismatch: expected ${expected}, got ${actual}.`);
  }
  return actual;
}

export function pruneCachedTags(cacheDir: string, maxKeep = 2): string[] {
  if (!fs.existsSync(cacheDir)) return [];
  const keepCount = Math.max(0, maxKeep);
  const dirs = fs.readdirSync(cacheDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.includes('.tmp.'))
    .map((entry) => {
      const fullPath = path.join(cacheDir, entry.name);
      return { name: entry.name, fullPath, mtimeMs: fs.statSync(fullPath).mtimeMs };
    })
    .sort((a, b) => b.mtimeMs - a.mtimeMs || a.name.localeCompare(b.name));

  const removed: string[] = [];
  for (const stale of dirs.slice(keepCount)) {
    fs.rmSync(stale.fullPath, { recursive: true, force: true });
    removed.push(stale.name);
  }
  return removed;
}

function defaultExec(command: string, args: string[], options?: { encoding: 'utf8' }): FetchExecResult {
  const result = spawnSync(command, args, { encoding: options?.encoding ?? 'utf8' });
  return {
    status: result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    error: result.error,
  };
}

function copyPairAtomically(
  srcArchive: string,
  srcManifest: string,
  dstDir: string,
  names: FleetBridgeAssetNames,
): { archive: string; manifest: string } {
  fs.mkdirSync(dstDir, { recursive: true });
  const dstArchive = path.join(dstDir, names.archiveName);
  const dstManifest = path.join(dstDir, names.manifestName);
  const tmpArchive = `${dstArchive}.${process.pid}.tmp`;
  const tmpManifest = `${dstManifest}.${process.pid}.tmp`;
  try {
    fs.copyFileSync(srcArchive, tmpArchive);
    fs.copyFileSync(srcManifest, tmpManifest);
    fs.renameSync(tmpArchive, dstArchive);
    fs.renameSync(tmpManifest, dstManifest);
    return { archive: dstArchive, manifest: dstManifest };
  } catch (error) {
    fs.rmSync(tmpArchive, { force: true });
    fs.rmSync(tmpManifest, { force: true });
    throw error;
  }
}

function populateTagCache(
  cacheDir: string,
  safeTag: string,
  srcArchive: string,
  srcManifest: string,
  names: FleetBridgeAssetNames,
  maxCachedTags: number,
): void {
  fs.mkdirSync(cacheDir, { recursive: true });
  const targetDir = path.join(cacheDir, safeTag);
  const stageDir = path.join(cacheDir, `${safeTag}.tmp.${process.pid}.${Date.now()}`);
  try {
    fs.mkdirSync(stageDir, { recursive: true });
    fs.copyFileSync(srcArchive, path.join(stageDir, names.archiveName));
    fs.copyFileSync(srcManifest, path.join(stageDir, names.manifestName));
    fs.rmSync(targetDir, { recursive: true, force: true });
    fs.renameSync(stageDir, targetDir);
    const now = new Date();
    fs.utimesSync(targetDir, now, now);
    pruneCachedTags(cacheDir, maxCachedTags);
  } finally {
    fs.rmSync(stageDir, { recursive: true, force: true });
  }
}

function tryDownloadFromEdgeMirror(
  mirrorOrigin: string,
  tag: string,
  names: FleetBridgeAssetNames,
  outputDir: string,
  execFn: FetchExecFn,
): boolean {
  const cleanMirror = mirrorOrigin.trim().replace(/\/+$/, '');
  if (!cleanMirror) return false;
  for (const name of [names.manifestName, names.archiveName]) {
    const url = `${cleanMirror}/fleet-bridge-releases/${encodeURIComponent(tag)}/${encodeURIComponent(name)}`;
    const dest = path.join(outputDir, name);
    const res = execFn(
      'curl',
      ['--http1.1', '-fsSL', '--connect-timeout', '10', '--max-time', '180', '--retry', '2', '--retry-delay', '1', url, '-o', dest],
      { encoding: 'utf8' },
    );
    if (res.error || res.status !== 0 || !fs.existsSync(dest)) {
      fs.rmSync(path.join(outputDir, names.manifestName), { force: true });
      fs.rmSync(path.join(outputDir, names.archiveName), { force: true });
      return false;
    }
  }
  return true;
}

export function fetchFleetBridgeEmbedded(options: FetchFleetBridgeOptions): FetchFleetBridgeResult {
  const usingCustomExec = Boolean(options.execFn);
  const execFn = options.execFn ?? defaultExec;
  let names = fleetBridgeAssetNames(options.platform);
  const outputDir = path.resolve(options.outputDir);
  const cacheDir = options.cacheDir?.trim() ? path.resolve(options.cacheDir.trim()) : '';
  const maxCachedTags = options.maxCachedTags ?? 2;

  let pinnedTag = options.tag?.trim() || '';
  const pin: FleetBridgePinExpectation = {
    expectedSha256: options.expectedSha256?.trim() || undefined,
    expectedSizeBytes: options.expectedSizeBytes,
    expectedBuild: options.expectedBuild?.trim() || undefined,
  };

  if (options.lockFile?.trim()) {
    try {
      const lock = readFleetBridgeEmbeddedLock(options.lockFile.trim());
      const platEntry = lock.platforms[options.platform];
      names = {
        archiveName: platEntry.archive_name,
        manifestName: platEntry.manifest_name,
      };
      pinnedTag = pinnedTag || lock.tag;
      pin.expectedSha256 = pin.expectedSha256 ?? platEntry.sha256;
      pin.expectedSizeBytes = pin.expectedSizeBytes ?? platEntry.size_bytes;
      pin.expectedBuild = pin.expectedBuild ?? lock.build;
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      console.error(`Warning: failed to load Fleet Bridge lock file ${options.lockFile}: ${reason}`);
      return { status: 'unavailable', reason };
    }
  }

  let tag = pinnedTag;
  if (!tag) {
    const viewRes = execFn(
      'gh',
      ['release', 'view', '--repo', options.repo, '--json', 'tagName', '--jq', '.tagName'],
      { encoding: 'utf8' },
    );
    tag = (viewRes.stdout ?? '').trim();
    if (viewRes.error || viewRes.status !== 0 || !tag) {
      const detail = (viewRes.stderr || viewRes.error?.message || `exit ${viewRes.status}`).trim();
      console.error(`Warning: failed to resolve latest release tag for ${options.repo}: ${detail}`);
      return { status: 'unavailable', reason: detail || 'release_lookup_failed' };
    }
  }

  let safeTag: string;
  try {
    safeTag = sanitizeTagSegment(tag);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    console.error(`Warning: skipping Fleet Bridge cache for unsafe tag ${tag}: ${reason}`);
    return { status: 'unavailable', reason };
  }

  if (cacheDir) {
    const cachedDir = path.join(cacheDir, safeTag);
    const cachedArchive = path.join(cachedDir, names.archiveName);
    const cachedManifest = path.join(cachedDir, names.manifestName);
    if (fs.existsSync(cachedArchive) && fs.existsSync(cachedManifest)) {
      try {
        const sha256 = verifyFleetBridgeArchivePair(cachedArchive, cachedManifest, pin);
        const copied = copyPairAtomically(cachedArchive, cachedManifest, outputDir, names);
        const now = new Date();
        fs.utimesSync(cachedDir, now, now);
        return {
          status: 'cache_hit',
          tag,
          archive: copied.archive,
          manifest: copied.manifest,
          sha256,
        };
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        console.error(`Warning: invalidated corrupted Fleet Bridge cache for ${tag}: ${msg}`);
        fs.rmSync(cachedDir, { recursive: true, force: true });
      }
    }
  }

  fs.mkdirSync(outputDir, { recursive: true });
  const mirrorOrigin = options.mirrorOrigin !== undefined
    ? options.mirrorOrigin
    : (!usingCustomExec && options.repo.toLowerCase() === 'gaofeng21cn/opl-fleet-bridge' ? DEFAULT_MIRROR_ORIGIN : '');

  let downloadedViaMirror = false;
  if (mirrorOrigin && process.env.OPL_DISABLE_MIRROR !== '1') {
    downloadedViaMirror = tryDownloadFromEdgeMirror(mirrorOrigin, tag, names, outputDir, execFn);
  }

  if (!downloadedViaMirror) {
    const downloadRes = execFn(
      'gh',
      [
        'release',
        'download',
        tag,
        '--repo',
        options.repo,
        '--pattern',
        names.archiveName,
        '--pattern',
        names.manifestName,
        '--dir',
        outputDir,
        '--clobber',
      ],
      { encoding: 'utf8' },
    );
    if (downloadRes.error || downloadRes.status !== 0) {
      const detail = (downloadRes.stderr || downloadRes.error?.message || `exit ${downloadRes.status}`).trim();
      console.error(`Warning: failed to download Fleet Bridge assets for ${options.repo}@${tag}: ${detail}`);
      return { status: 'unavailable', reason: detail || 'release_download_failed' };
    }
  }

  const outArchive = path.join(outputDir, names.archiveName);
  const outManifest = path.join(outputDir, names.manifestName);
  let sha256: string;
  try {
    sha256 = verifyFleetBridgeArchivePair(outArchive, outManifest, pin);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    console.error(`Warning: downloaded Fleet Bridge assets failed verification for ${tag}: ${detail}`);
    fs.rmSync(outArchive, { force: true });
    fs.rmSync(outManifest, { force: true });
    return { status: 'unavailable', reason: detail };
  }

  let cached = false;
  if (cacheDir) {
    try {
      populateTagCache(cacheDir, safeTag, outArchive, outManifest, names, maxCachedTags);
      cached = true;
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      console.error(`Warning: could not update Fleet Bridge cache (${cacheDir}): ${detail}`);
    }
  }

  return {
    status: 'downloaded',
    tag,
    archive: outArchive,
    manifest: outManifest,
    sha256,
    cached,
  };
}

function main() {
  const { values } = parseArgs({
    args: process.argv.slice(2),
    options: {
      repo: { type: 'string' },
      platform: { type: 'string' },
      'output-dir': { type: 'string' },
      'cache-dir': { type: 'string' },
      'lock-file': { type: 'string' },
      tag: { type: 'string' },
    },
    strict: true,
  });
  if (!values.repo || !values.platform || !values['output-dir']) {
    throw new Error('Pass --repo <owner/repo> --platform <darwin|win32> --output-dir <dir> [--lock-file <path>].');
  }
  if (values.platform !== 'darwin' && values.platform !== 'win32') {
    throw new Error(`Unsupported platform ${values.platform}; expected darwin or win32.`);
  }
  const result = fetchFleetBridgeEmbedded({
    repo: values.repo,
    platform: values.platform,
    outputDir: values['output-dir'],
    ...(values['cache-dir'] ? { cacheDir: values['cache-dir'] } : {}),
    ...(values['lock-file'] ? { lockFile: values['lock-file'] } : {}),
    ...(values.tag ? { tag: values.tag } : {}),
  });
  process.stdout.write(`${JSON.stringify(result)}\n`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
