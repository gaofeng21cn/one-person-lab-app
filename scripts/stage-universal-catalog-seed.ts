#!/usr/bin/env node

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { resolveActiveShellPaths } from './app-shell-adapter.ts';

export type UniversalCatalogSeedPackageEntry = {
  package_id: string;
  version: string;
  payload_manifest_ref: string;
  payload_sha256: string;
  archive: string;
  archive_sha256: string;
  archive_size_bytes: number;
};

export type UniversalCatalogSeedManifest = {
  schema: 'opl_universal_catalog_seed.v1';
  platform_agnostic: true;
  catalog_index_sha256: string;
  packages: UniversalCatalogSeedPackageEntry[];
  seed_digest: string;
};

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sha256Prefixed = /^sha256:[0-9a-f]{64}$/;

function sha256Hex(bytes: Buffer): string {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

export function expectedUniversalSeedPackageIds(rootDir = appRoot): string[] {
  const ssotPath = path.join(rootDir, 'contracts', 'app-five-platform-packaging-ssot.json');
  if (fs.existsSync(ssotPath)) {
    const ssot = JSON.parse(fs.readFileSync(ssotPath, 'utf8')) as {
      universal_catalog_seed?: { package_ids?: string[] };
    };
    const seedIds = ssot.universal_catalog_seed?.package_ids;
    if (Array.isArray(seedIds) && seedIds.length > 0) {
      return [...new Set(seedIds)];
    }
  }
  const profile = JSON.parse(
    fs.readFileSync(path.join(rootDir, 'contracts', 'app-product-profile.json'), 'utf8'),
  ) as {
    official_profile?: {
      desired_root_package_ids?: string[];
      distribution_forms?: {
        full?: { catalog_media_dependency?: { package_id?: string } };
      };
    };
  };
  const roots = profile.official_profile?.desired_root_package_ids ?? [];
  const mediaId =
    profile.official_profile?.distribution_forms?.full?.catalog_media_dependency?.package_id ??
    'mac-media-assets';
  return [...new Set([...roots, 'mas-scholar-skills', mediaId, 'opl-autocast', 'opl-autocast-assets'])];
}

export function verifyUniversalCatalogSeedDirectory(
  seedRoot: string,
  expectedPackageIds = expectedUniversalSeedPackageIds(),
): UniversalCatalogSeedManifest {
  const resolvedSeedDir = fs.existsSync(path.join(seedRoot, 'opl', 'catalog-seed'))
    ? path.join(seedRoot, 'opl', 'catalog-seed')
    : seedRoot;
  const manifestPath = path.join(resolvedSeedDir, 'seed-manifest.json');
  const catalogIndexPath = path.join(resolvedSeedDir, 'catalog-index.json');
  if (!fs.existsSync(manifestPath) || !fs.existsSync(catalogIndexPath)) {
    throw new Error(`Universal catalog seed is incomplete at ${resolvedSeedDir}`);
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as UniversalCatalogSeedManifest;
  if (
    manifest.schema !== 'opl_universal_catalog_seed.v1' ||
    manifest.platform_agnostic !== true ||
    !sha256Prefixed.test(manifest.catalog_index_sha256 ?? '') ||
    !sha256Prefixed.test(manifest.seed_digest ?? '') ||
    !Array.isArray(manifest.packages)
  ) {
    throw new Error('Invalid opl_universal_catalog_seed.v1 manifest.');
  }
  const actualCatalogSha = `sha256:${sha256Hex(fs.readFileSync(catalogIndexPath))}`;
  if (actualCatalogSha !== manifest.catalog_index_sha256) {
    throw new Error('Universal catalog seed catalog-index.json digest mismatch.');
  }
  const { seed_digest, ...unsigned } = manifest;
  const computedSeedDigest = `sha256:${sha256Hex(Buffer.from(JSON.stringify(unsigned), 'utf8'))}`;
  if (computedSeedDigest !== seed_digest) {
    throw new Error('Universal catalog seed self-digest mismatch.');
  }
  const actualIds = manifest.packages.map((entry) => entry.package_id);
  for (const requiredId of expectedPackageIds) {
    if (!actualIds.includes(requiredId)) {
      throw new Error(`Universal catalog seed is missing official package ${requiredId}.`);
    }
  }
  for (const pkg of manifest.packages) {
    if (
      !pkg.package_id ||
      !pkg.version ||
      !sha256Prefixed.test(pkg.payload_sha256 ?? '') ||
      !sha256Prefixed.test(pkg.archive_sha256 ?? '') ||
      !pkg.archive.startsWith('archives/') ||
      pkg.archive.includes('..')
    ) {
      throw new Error(`Invalid package record in universal catalog seed: ${pkg.package_id}`);
    }
    const archivePath = path.join(resolvedSeedDir, pkg.archive);
    const bytes = fs.readFileSync(archivePath);
    if (bytes.byteLength !== pkg.archive_size_bytes) {
      throw new Error(`Archive size mismatch for ${pkg.package_id}`);
    }
    if (`sha256:${sha256Hex(bytes)}` !== pkg.archive_sha256) {
      throw new Error(`Archive SHA-256 mismatch for ${pkg.package_id}`);
    }
  }
  return manifest;
}

function main() {
  const { values } = parseArgs({
    options: {
      dest: { type: 'string' },
      verify: { type: 'string' },
      'shell-root': { type: 'string' },
    },
    strict: true,
  });
  if (values.verify) {
    const verified = verifyUniversalCatalogSeedDirectory(path.resolve(values.verify));
    process.stdout.write(`${JSON.stringify({ status: 'verified', seed_digest: verified.seed_digest, package_count: verified.packages.length })}\n`);
    return;
  }
  if (!values.dest) {
    throw new Error('Pass --dest <directory> to stage or --verify <directory> to validate.');
  }
  const shellRoot = values['shell-root']
    ? path.resolve(values['shell-root'])
    : resolveActiveShellPaths().shellRoot;
  const stagerScript = path.join(shellRoot, 'scripts', 'oci', 'stage-catalog-seed.mjs');
  const dest = path.resolve(values.dest);
  const run = spawnSync(process.execPath, [stagerScript, '--dest', dest], {
    stdio: 'inherit',
    env: { ...process.env, OPL_APP_REPO_ROOT: appRoot },
  });
  if (run.status !== 0) {
    throw new Error(`stage-catalog-seed.mjs exited with ${run.status ?? 'signal'}`);
  }
  verifyUniversalCatalogSeedDirectory(dest);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
