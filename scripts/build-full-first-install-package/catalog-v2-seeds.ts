import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { readAppProductProfile } from '../app-product-profile/profile-contract.ts';
import { officialSoftwareCatalogIndexUrl, readOfficialSoftwareCatalog } from '../official-software-catalog.mjs';
import { directorySizeBytes } from './filesystem.ts';

type SelectedPackage = { package_id: string; source_commit: string };

export function catalogV2SeedInputs(index: any, selected: readonly SelectedPackage[]) {
  return selected.flatMap(({ package_id: packageId, source_commit: commit }) => {
    const entry = index.packages.find(pkg => pkg.package_id === packageId);
    const release = entry?.manifest?.v2_release;
    if (!release) return [];
    if (entry.visibility !== 'public' || entry.manifest.package_id !== packageId
      || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(packageId)
      || !/^\d+\.\d+\.\d+$/.test(release.version)
      || release.source_commit !== commit
      || release.payload_manifest_ref !== `payloads/${packageId}-${release.version}.json`
      || !/^sha256:[a-f0-9]{64}$/.test(release.payload_sha256)) {
      throw new Error(`Full has an invalid public Catalog v2 release for ${packageId} at ${commit}.`);
    }
    return [{ packageId, entry, release, archiveName: `${packageId}-${release.version}.tar.gz` }];
  });
}

async function loadPack(runtimeRoot: string) {
  const require = createRequire(path.resolve(runtimeRoot, 'opl', 'package.json'));
  return import(pathToFileURL(require.resolve('@opl/pack')).href);
}

export async function stageCatalogV2Seeds(runtimeRoot: string, indexPath: string, selected: readonly SelectedPackage[]) {
  const inputs = catalogV2SeedInputs(readOfficialSoftwareCatalog(fs.readFileSync(indexPath)), selected);
  if (!inputs.length) return;
  const pack = await loadPack(runtimeRoot);
  const seedRoot = path.join(runtimeRoot, 'opl', 'catalog-seed');
  const cacheRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-full-v2-seeds-'));
  const preferDirectUpstream = !process.env.OPL_MIRROR_BASE_URL && process.env.GITHUB_ACTIONS === 'true';
  try {
    for (const { packageId, entry, release, archiveName } of inputs) {
      const payloadRelativePath = `packages/${release.payload_manifest_ref}`;
      const response = await fetch(
        new URL(payloadRelativePath, officialSoftwareCatalogIndexUrl()),
        { signal: AbortSignal.timeout(420_000) },
      );
      if (!response.ok) throw new Error(`Full Catalog v2 payload for ${packageId} returned HTTP ${response.status}.`);
      const bytes = Buffer.from(await response.arrayBuffer());
      if (pack.sha256Payload(bytes) !== release.payload_sha256) {
        throw new Error(`Full Catalog v2 payload digest differs for ${packageId}.`);
      }
      const payload = JSON.parse(bytes.toString('utf8'));
      if (payload.package_format !== 'v2' || payload.package_id !== packageId
        || payload.package_version !== release.version || payload.source_commit !== release.source_commit
        || payload.source_repo !== entry.manifest.source_repo || !/^sha256:[a-f0-9]{64}$/.test(payload.archive_sha256)) {
        throw new Error(`Full Catalog v2 payload identity differs for ${packageId}.`);
      }
      let artifact: any = null;
      let archive: string | null = null;
      let lastError: unknown = null;
      for (let attempt = 1; attempt <= 2; attempt += 1) {
        const useDirect = attempt === 2 || preferDirectUpstream;
        const signal = AbortSignal.timeout(420_000);
        try {
          artifact = await pack.resolveOciArtifact({
            ociRef: `ghcr.io/gaofeng21cn/one-person-lab-packages/${packageId}`,
            version: release.version,
            signal,
            ...(useDirect ? { mirrorOrigin: null } : {}),
          });
          if (artifact.digest !== payload.archive_sha256 || !artifact.layers.some(layer =>
            layer.digest === artifact.digest && layer.mediaType === 'application/vnd.onepersonlab.package.source.v2+gzip')) {
            throw new Error(`Full Catalog v2 OCI source layer differs for ${packageId}.`);
          }
          archive = await pack.downloadPackageArchive({
            url: artifact.blob_url, token: artifact.token, digest: artifact.digest, size: artifact.size,
            packageId, cacheRoot, signal,
          });
          break;
        } catch (error) {
          lastError = error;
          if (attempt < 2) {
            console.warn(`Retrying Full Catalog v2 source ${packageId}@${release.version} directly from GHCR after attempt ${attempt} failed: ${error instanceof Error ? error.message : String(error)}`);
          }
        }
      }
      if (!artifact || !archive) {
        throw lastError instanceof Error ? lastError : new Error(`Failed to stage Full Catalog v2 source ${packageId}@${release.version}.`);
      }
      const payloadPath = path.join(seedRoot, payloadRelativePath);
      const archivePath = path.join(seedRoot, 'archives', archiveName);
      fs.mkdirSync(path.dirname(payloadPath), { recursive: true });
      fs.mkdirSync(path.dirname(archivePath), { recursive: true });
      fs.writeFileSync(payloadPath, bytes);
      fs.copyFileSync(archive, archivePath);
      console.log(`Staged Full Catalog v2 source ${packageId}@${release.version} (${artifact.size} bytes).`);
    }
  } finally {
    fs.rmSync(cacheRoot, { recursive: true, force: true });
  }
}

export async function verifyCatalogV2Seeds(
  runtimeRoot: string,
  selected: readonly SelectedPackage[],
  sizesOut?: Map<string, number>,
) {
  const indexPath = path.join(runtimeRoot, 'opl', 'catalog-seed', 'catalog-index.json');
  if (!fs.existsSync(indexPath)) return null;
  const inputs = catalogV2SeedInputs(readOfficialSoftwareCatalog(fs.readFileSync(indexPath)), selected);
  if (!inputs.length) return null;
  const pack = await loadPack(runtimeRoot);
  const resolve = pack.createOfficialPackageResolver({
    runtimeRoot,
    fetchImpl: async () => { throw new Error('Full v2 seed verification is offline.'); },
  });
  const mediaPolicy = readAppProductProfile().official_profile.distribution_forms.full.catalog_media_dependency;
  let mediaBytes: number | null = null;
  for (const { packageId, release } of inputs) {
    const staged = await resolve(packageId);
    try {
      if (staged.manifest.identity.version !== release.version) {
        throw new Error(`Full v2 seed resolved a different version for ${packageId}.`);
      }
      const size = directorySizeBytes(staged.source.path);
      sizesOut?.set(packageId, size);
      if (packageId === mediaPolicy.package_id) {
        const storage = JSON.parse(fs.readFileSync(path.join(staged.source.path, 'catalog', 'media-storage.json'), 'utf8'));
        if (storage.profile !== mediaPolicy.default_profile || size > mediaPolicy.max_unpacked_bytes) {
          throw new Error('Full v2 catalog media seed does not fit the declared catalog profile and byte budget.');
        }
        mediaBytes = size;
      }
    } finally {
      staged.dispose();
    }
  }
  return mediaBytes;
}
