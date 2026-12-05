import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { assertPinnedArchive, withVerifiedPinnedArchive } from './archive-output.ts';
import { copySingleFile, directorySizeBytes, requirePath } from './filesystem.ts';
import { findExecutable, run, runCapture } from './process.ts';

export const FULL_AGY_OFFLINE_SEED_SCHEMA = 'opl_full_agy_offline_seed.v1';
export const AGY_OPLPACK_MANIFEST_SCHEMA = 'opl_agy_oplpack_manifest.v1';

function sha256OfFile(filePath: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function packDirectoryAsTarZst(sourceDir: string, archivePath: string, entries: string[] = ['.']) {
  fs.mkdirSync(path.dirname(archivePath), { recursive: true });
  fs.rmSync(archivePath, { force: true });
  const tarPath = `${archivePath}.tar`;
  fs.rmSync(tarPath, { force: true });
  try {
    run('tar', ['-cf', tarPath, '-C', sourceDir, ...entries], {
      env: { ...process.env, COPYFILE_DISABLE: '1' },
    });
    const zstdPath = findExecutable('zstd');
    if (zstdPath) {
      run(zstdPath, ['-q', '-3', '-T0', '-f', tarPath, '-o', archivePath]);
    } else {
      fs.writeFileSync(archivePath, zlib.zstdCompressSync(fs.readFileSync(tarPath)));
    }
  } finally {
    fs.rmSync(tarPath, { force: true });
  }
}

function detectAgyBinaryVersion(binaryPath: string): string {
  const probe = runCapture(binaryPath, ['--version']);
  if (probe.status !== 0) {
    throw new Error(`Unable to inspect Antigravity CLI version from ${binaryPath}`);
  }
  const combined = `${probe.stdout ?? ''}\n${probe.stderr ?? ''}`.trim();
  const match = combined.match(/(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/);
  if (!match) {
    throw new Error(`Could not parse SemVer from Antigravity CLI output: ${combined}`);
  }
  return match[1];
}

function readManifestAgyIdentity(env = process.env): Record<string, any> | null {
  const manifestFile = env.OPL_RELEASE_DEPENDENCY_MANIFEST?.trim() || '';
  if (!manifestFile || !fs.existsSync(manifestFile)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
    return parsed?.runtime_payloads?.agy_cli ?? null;
  } catch {
    return null;
  }
}

export function agySeedArchiveDescriptor(identity: Record<string, any>, defaultPlatform = 'darwin-arm64') {
  const version = String(identity?.version ?? '').trim();
  const platform = String(identity?.platform_id ?? identity?.platform ?? defaultPlatform).trim();
  if (!/^\d+\.\d+\.\d+/.test(version) || !platform) {
    throw new Error('Full Antigravity seed requires a valid SemVer version and platform identifier.');
  }
  const archiveUrl = String(identity?.archive_url ?? identity?.tarball_url ?? '').trim();
  const sha256 = String(identity?.archive_sha256 ?? identity?.tarball_sha256 ?? '').trim().toLowerCase();
  const sizeBytes = Number(identity?.archive_size_bytes ?? identity?.tarball_size_bytes ?? 0);
  if (!/^[a-f0-9]{64}$/.test(sha256) || !Number.isSafeInteger(sizeBytes) || sizeBytes <= 0) {
    throw new Error('Full Antigravity seed requires verified sha256 and size_bytes metadata.');
  }
  const ext = String(identity?.format ?? '').trim() === 'tar.gz' ? 'tar.gz' : 'tar.zst';
  return {
    version,
    platform,
    path: `runtime-payloads/agy-cli/${version}/agy-${platform}.${ext}`,
    url: archiveUrl,
    sha256,
    sizeBytes,
  };
}

function updateManifestWithAgySeed(prepared: Record<string, any>, seed: Record<string, any>, payloadEntry: Record<string, any>) {
  const manifestPath = path.join(prepared.runtimeRoot, 'manifest', 'full-package-manifest.json');
  const previous = prepared.manifest;
  let manifest: Record<string, any> = {
    ...previous,
    agy_offline_seed: seed,
    runtime_assertions: {
      ...previous.runtime_assertions,
      offline_required_payloads: [
        ...(previous.runtime_assertions?.offline_required_payloads ?? []).filter(
          (item: Record<string, any>) => !String(item?.path ?? '').startsWith('runtime-payloads/agy-cli/'),
        ),
        payloadEntry,
      ],
    },
  };
  fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
  for (let attempt = 0; attempt < 8; attempt += 1) {
    fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
    const size = directorySizeBytes(prepared.runtimeRoot);
    manifest = {
      ...manifest,
      size_breakdown: {
        ...manifest.size_breakdown,
        total_runtime_uncompressed_bytes: size,
        offline_seeds: {
          ...manifest.size_breakdown?.offline_seeds,
          size_bytes: directorySizeBytes(path.join(prepared.runtimeRoot, 'runtime-payloads')),
          agy: {
            version: seed.version,
            size_bytes: payloadEntry.size_bytes,
          },
        },
      },
    };
    fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
    if (directorySizeBytes(prepared.runtimeRoot) === size) {
      prepared.manifest = manifest;
      return seed;
    }
  }
  throw new Error('Full manifest size did not stabilize after adding the Antigravity offline seed.');
}

export function materializeFullAgyOfflineSeed(
  prepared: Record<string, any>,
  input: Record<string, any> = {},
) {
  const env = input.env ?? process.env;
  const binaryPath = String(input.binaryPath ?? env.OPL_FULL_AGY_BINARY_PATH ?? '').trim();
  const sourceArchivePath = String(input.sourcePath ?? env.OPL_FULL_AGY_SEED_SOURCE_PATH ?? '').trim();
  const manifestIdentity = input.identity ?? readManifestAgyIdentity(env);
  const platform = String(input.platform ?? manifestIdentity?.platform_id ?? 'darwin-arm64').trim();

  if (!manifestIdentity && !binaryPath && !sourceArchivePath) {
    if (env.OPL_FULL_REQUIRE_AGY_SEED === '1') {
      throw new Error(
        'Full Antigravity offline seed is required (OPL_FULL_REQUIRE_AGY_SEED=1), but no runtime_payloads.agy_cli or OPL_FULL_AGY_BINARY_PATH was provided.',
      );
    }
    return null;
  }

  if (binaryPath && !manifestIdentity && !sourceArchivePath) {
    requirePath(binaryPath, 'Full Antigravity source binary');
    const version = String(input.version ?? env.OPL_FULL_AGY_VERSION ?? '').trim() || detectAgyBinaryVersion(binaryPath);
    const relativeArchivePath = `runtime-payloads/agy-cli/${version}/agy-${platform}.tar.zst`;
    const destinationArchive = path.join(prepared.runtimeRoot, relativeArchivePath);
    const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-full-agy-seed-stage-'));
    try {
      const binDir = path.join(stageDir, 'bin');
      fs.mkdirSync(binDir, { recursive: true });
      const binName = platform.startsWith('win32') ? 'agy.exe' : 'agy';
      const stagedBin = path.join(binDir, binName);
      copySingleFile(binaryPath, stagedBin);
      if (!platform.startsWith('win32')) {
        fs.chmodSync(stagedBin, 0o755);
      }
      packDirectoryAsTarZst(stageDir, destinationArchive, ['bin']);
    } finally {
      fs.rmSync(stageDir, { recursive: true, force: true });
    }
    const stat = fs.statSync(destinationArchive);
    const sha256 = sha256OfFile(destinationArchive);
    const seed = {
      schema: FULL_AGY_OFFLINE_SEED_SCHEMA,
      version,
      platform,
      selection_policy: 'latest_stable_at_operation_start',
      materialization_role: 'studio_owned_first_install_seed',
      installation_owner: 'one-person-lab',
      archive: {
        path: relativeArchivePath,
        sha256,
        size_bytes: stat.size,
      },
    };
    return updateManifestWithAgySeed(prepared, seed, {
      path: relativeArchivePath,
      exists: true,
      size_bytes: stat.size,
      archive_sha256: sha256,
      role: 'studio_owned_first_install_seed',
    });
  }

  const resolvedIdentity = manifestIdentity ?? {
    version: String(input.version ?? env.OPL_FULL_AGY_VERSION ?? '').trim(),
    platform_id: platform,
    archive_sha256: String(input.sha256 ?? env.OPL_FULL_AGY_SEED_SHA256 ?? '').trim() || (sourceArchivePath ? sha256OfFile(sourceArchivePath) : ''),
    archive_size_bytes: Number(input.sizeBytes ?? env.OPL_FULL_AGY_SEED_SIZE_BYTES ?? (sourceArchivePath ? fs.statSync(sourceArchivePath).size : 0)),
    archive_url: String(input.url ?? '').trim(),
  };
  const archive = agySeedArchiveDescriptor(resolvedIdentity, platform);
  const payloadEntry = withVerifiedPinnedArchive(
    {
      ...archive,
      label: 'Full Antigravity offline seed',
      sourcePath: sourceArchivePath,
    },
    (verifiedSource) => {
      copySingleFile(verifiedSource, path.join(prepared.runtimeRoot, archive.path));
      return {
        path: archive.path,
        exists: true,
        size_bytes: archive.sizeBytes,
        archive_sha256: archive.sha256,
        role: 'studio_owned_first_install_seed',
      };
    },
  );
  const seed = {
    schema: FULL_AGY_OFFLINE_SEED_SCHEMA,
    version: archive.version,
    platform: archive.platform,
    selection_policy: 'latest_stable_at_operation_start',
    materialization_role: 'studio_owned_first_install_seed',
    installation_owner: 'one-person-lab',
    archive: {
      path: archive.path,
      sha256: archive.sha256,
      size_bytes: archive.sizeBytes,
    },
  };
  return updateManifestWithAgySeed(prepared, seed, payloadEntry);
}

export function assertFullAgyOfflineSeed(runtimeRoot: string, seed: Record<string, any>) {
  if (
    seed?.schema !== FULL_AGY_OFFLINE_SEED_SCHEMA
    || !/^\d+\.\d+\.\d+/.test(seed.version ?? '')
    || seed.installation_owner !== 'one-person-lab'
  ) {
    throw new Error('Full package Antigravity offline seed metadata is invalid.');
  }
  const archive = seed.archive;
  if (
    typeof archive?.path !== 'string'
    || !archive.path.startsWith(`runtime-payloads/agy-cli/${seed.version}/`)
  ) {
    throw new Error('Full Antigravity seed archive path is invalid.');
  }
  assertPinnedArchive(path.join(runtimeRoot, archive.path), {
    label: 'Full Antigravity offline seed',
    sha256: archive.sha256,
    sizeBytes: archive.size_bytes,
  });
  return true;
}

export function createStandaloneAgyOplpack(input: {
  binaryPath: string;
  outputPath: string;
  version?: string;
  platform?: string;
}) {
  requirePath(input.binaryPath, 'Antigravity CLI binary');
  const platform = (input.platform || 'darwin-arm64').trim();
  const version = (input.version || '').trim() || detectAgyBinaryVersion(input.binaryPath);
  const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-agy-oplpack-'));
  try {
    const binDir = path.join(stageDir, 'bin');
    fs.mkdirSync(binDir, { recursive: true });
    const binName = platform.startsWith('win32') ? 'agy.exe' : 'agy';
    const stagedBin = path.join(binDir, binName);
    copySingleFile(input.binaryPath, stagedBin);
    if (!platform.startsWith('win32')) {
      fs.chmodSync(stagedBin, 0o755);
    }
    const binarySha256 = sha256OfFile(stagedBin);
    const binarySizeBytes = fs.statSync(stagedBin).size;
    const packManifest = {
      schema: AGY_OPLPACK_MANIFEST_SCHEMA,
      component: 'agy-cli',
      version,
      platform,
      binary_relative_path: `bin/${binName}`,
      binary_sha256: binarySha256,
      binary_size_bytes: binarySizeBytes,
      created_at: new Date().toISOString(),
    };
    fs.writeFileSync(
      path.join(stageDir, 'oplpack-manifest.json'),
      `${JSON.stringify(packManifest, null, 2)}\n`,
      'utf8',
    );
    packDirectoryAsTarZst(stageDir, input.outputPath, ['oplpack-manifest.json', 'bin']);
    const archiveSha256 = sha256OfFile(input.outputPath);
    const archiveSizeBytes = fs.statSync(input.outputPath).size;
    return {
      output_path: input.outputPath,
      version,
      platform,
      archive_sha256: archiveSha256,
      archive_size_bytes: archiveSizeBytes,
      manifest: packManifest,
    };
  } finally {
    fs.rmSync(stageDir, { recursive: true, force: true });
  }
}
