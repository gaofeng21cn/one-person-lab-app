import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const defaultArchiveByPlatform = {
  darwin: 'OPL-Fleet-Bridge-Embedded.tar.zst',
  win32: 'OPL-Fleet-Bridge-Windows-Embedded.zip',
} as const;
const manifestName = 'manifest.json';
const resourceDirectory = 'opl-fleet-bridge';
const schema = 'opl_fleet_bridge_embedded_bundle.v1';

function defaultArchiveName(platform: NodeJS.Platform = process.platform): string {
  return platform === 'win32' ? defaultArchiveByPlatform.win32 : defaultArchiveByPlatform.darwin;
}

function readDeclaredArchiveName(manifestPath: string, fallbackPlatform: NodeJS.Platform = process.platform): string {
  try {
    const record = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    if (typeof record?.archive_name === 'string' && record.archive_name.trim()) {
      const candidate = record.archive_name.trim();
      if (candidate.includes('/') || candidate.includes('\\') || candidate === '.' || candidate === '..') {
        throw new Error(`Invalid Fleet Bridge archive_name in manifest: ${manifestPath}`);
      }
      return candidate;
    }
    if (record?.platform === 'win32' || record?.platform === 'darwin') {
      return defaultArchiveName(record.platform);
    }
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('Invalid Fleet Bridge archive_name')) {
      throw error;
    }
  }
  return defaultArchiveName(fallbackPlatform);
}

function payloadFiles(resourcesRoot: string, archiveName = defaultArchiveName()) {
  const directory = path.join(resourcesRoot, resourceDirectory);
  return {
    directory,
    archive: path.join(directory, archiveName),
    manifest: path.join(directory, manifestName),
  };
}

function verifyPayload(archive: string, manifest: string): string {
  for (const file of [archive, manifest]) {
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!stat?.isFile() || stat.size === 0) {
      throw new Error(`Fleet Bridge payload requires a non-empty regular file: ${file}`);
    }
  }
  const record = JSON.parse(fs.readFileSync(manifest, 'utf8'));
  const sha256 = record?.archive?.sha256 ?? record?.archive_sha256 ?? record?.sha256;
  const size = record?.archive?.size_bytes ?? record?.archive_size_bytes ?? record?.size_bytes;
  if (record?.schema !== schema || typeof sha256 !== 'string' || !/^(?:sha256:)?[0-9a-f]{64}$/i.test(sha256)) {
    throw new Error(`Fleet Bridge manifest requires schema ${schema} and a valid SHA-256: ${manifest}`);
  }
  if (!/^\d+$/.test(String(record.build)) || !Number.isSafeInteger(size) || size !== fs.statSync(archive).size) {
    throw new Error(`Fleet Bridge manifest requires a build number and the exact archive size: ${manifest}`);
  }
  const expected = sha256.toLowerCase().replace(/^sha256:/, '');
  const actual = createHash('sha256').update(fs.readFileSync(archive)).digest('hex');
  if (actual !== expected) {
    throw new Error(`Fleet Bridge archive SHA-256 mismatch: expected ${expected}, got ${actual}.`);
  }
  return actual;
}

export function verifyFleetBridgePayload(
  resourcesRoot: string,
  required = false,
  platform: NodeJS.Platform = process.platform,
) {
  const initial = payloadFiles(resourcesRoot, defaultArchiveName(platform));
  const stat = fs.lstatSync(initial.directory, { throwIfNoEntry: false });
  if (!stat) {
    if (required) throw new Error(`Required Fleet Bridge payload is missing: ${initial.archive}`);
    return null;
  }
  if (!stat.isDirectory()) throw new Error(`Fleet Bridge resource path must be a directory: ${initial.directory}`);
  const archiveName = fs.lstatSync(initial.manifest, { throwIfNoEntry: false })
    ? readDeclaredArchiveName(initial.manifest, platform)
    : defaultArchiveName(platform);
  const { directory, archive, manifest } = payloadFiles(resourcesRoot, archiveName);
  if (!fs.lstatSync(archive, { throwIfNoEntry: false }) && !fs.lstatSync(manifest, { throwIfNoEntry: false })) {
    if (required) throw new Error(`Required Fleet Bridge payload is missing: ${archive}`);
    return null;
  }
  return { directory, archive, manifest, sha256: verifyPayload(archive, manifest) };
}

function materializePayload(resourcesRoot: string, archive: string, manifest: string, archiveName: string) {
  fs.mkdirSync(resourcesRoot, { recursive: true });
  const target = payloadFiles(resourcesRoot, archiveName);
  const stage = fs.mkdtempSync(path.join(resourcesRoot, '.opl-fleet-bridge-'));
  const staged = payloadFiles(stage, archiveName);
  const previous = path.join(stage, 'previous');
  let keepPrevious = false;
  try {
    fs.mkdirSync(staged.directory);
    fs.copyFileSync(archive, staged.archive);
    fs.copyFileSync(manifest, staged.manifest);
    const sha256 = verifyPayload(staged.archive, staged.manifest);
    if (fs.lstatSync(target.directory, { throwIfNoEntry: false })) {
      fs.renameSync(target.directory, previous);
    }
    try {
      fs.renameSync(staged.directory, target.directory);
    } catch (error) {
      if (fs.existsSync(previous) && !fs.existsSync(target.directory)) {
        try {
          fs.renameSync(previous, target.directory);
        } catch (restoreError) {
          keepPrevious = true;
          throw new Error(`Could not restore the previous Fleet Bridge payload at ${previous}`, { cause: restoreError });
        }
      }
      throw error;
    }
    return { ...target, sha256 };
  } finally {
    if (!keepPrevious) fs.rmSync(stage, { recursive: true, force: true });
  }
}

export function prepareFleetBridgePayload(shellRoot: string, env: NodeJS.ProcessEnv = process.env) {
  const resourcesRoot = path.join(shellRoot, 'resources');
  const archive = env.OPL_FLEET_BRIDGE_EMBEDDED_ARCHIVE?.trim();
  const manifest = env.OPL_FLEET_BRIDGE_EMBEDDED_MANIFEST?.trim();
  if (archive || manifest) {
    if (!archive || !manifest) {
      throw new Error('Set both OPL_FLEET_BRIDGE_EMBEDDED_ARCHIVE and OPL_FLEET_BRIDGE_EMBEDDED_MANIFEST.');
    }
    verifyPayload(archive, manifest);
    const resolvedArchiveName = readDeclaredArchiveName(manifest);
    return materializePayload(resourcesRoot, archive, manifest, resolvedArchiveName);
  }
  return verifyFleetBridgePayload(resourcesRoot, env.OPL_REQUIRE_FLEET_BRIDGE_PAYLOAD === 'true');
}

export function syncFleetBridgePayload(
  appPath: string,
  payload: ReturnType<typeof prepareFleetBridgePayload>,
) {
  const resourcesRoot = path.join(appPath, 'Contents', 'Resources');
  if (!payload) return verifyFleetBridgePayload(resourcesRoot);
  const existing = verifyFleetBridgePayload(resourcesRoot);
  if (existing?.sha256 === payload.sha256
    && fs.readFileSync(existing.manifest).equals(fs.readFileSync(payload.manifest))) {
    return existing;
  }
  return materializePayload(resourcesRoot, payload.archive, payload.manifest, path.basename(payload.archive));
}
