import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

export function extractShellShaFromReleaseManifest(payload: any): string | null {
  if (!payload || typeof payload !== 'object') {
    return null;
  }
  const candidates = [
    payload?.source_cohort?.shell_sha,
    payload?.carrier_context?.shell_sha,
    payload?.shell_commit,
    payload?.shell?.commit,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && /^[0-9a-f]{40}$/i.test(candidate.trim())) {
      return candidate.trim().toLowerCase();
    }
  }
  return null;
}

export function readRemotePreviousShellRef(repo: string, tag: string | null): string | null {
  if (!repo || !tag || process.env.OPL_RELEASE_NOTES_SKIP_REMOTE_FAMILY_REPOS === '1') {
    return null;
  }
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-release-notes-cohort-'));
  try {
    for (const assetName of ['opl-app-component-manifest.json', 'opl-release-manifest.json']) {
      const parsed = downloadManifestAsset(repo, tag, assetName, tempRoot);
      const sha = extractShellShaFromReleaseManifest(parsed);
      if (sha) {
        return sha;
      }
    }
    return null;
  } catch {
    return null;
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}

export function readRemoteFullPackageManifest(repo: string, tag: string) {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-release-notes-manifest-'));
  try {
    const publicManifest = downloadManifestAsset(repo, tag, 'opl-release-manifest.json', tempRoot);
    const normalizedPublicManifest = normalizeFullPackageManifest(publicManifest);
    if (normalizedPublicManifest) {
      return normalizedPublicManifest;
    }
    const legacyManifest = downloadManifestAsset(repo, tag, 'full-package-manifest.json', tempRoot);
    return normalizeFullPackageManifest(legacyManifest);
  } catch {
    return null;
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}

function downloadManifestAsset(repo: string, tag: string, assetName: string, downloadDir: string) {
  const result = spawnSync('gh', [
    'release',
    'download',
    tag,
    '--repo',
    repo,
    '--pattern',
    assetName,
    '--dir',
    downloadDir,
    '--clobber',
  ], {
    encoding: 'utf8',
    stdio: 'pipe',
    env: process.env,
  });
  if (result.status !== 0) {
    return null;
  }
  const manifestPath = path.join(downloadDir, assetName);
  if (!fs.existsSync(manifestPath)) {
    return null;
  }
  return JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
}

function normalizeFullPackageManifest(releaseManifest: any) {
  if (!releaseManifest || typeof releaseManifest !== 'object') {
    return null;
  }
  if (releaseManifest.schema === 'opl_public_release_manifest.v1') {
    return releaseManifest.manifest && typeof releaseManifest.manifest === 'object'
      ? releaseManifest.manifest
      : null;
  }
  return releaseManifest.components && typeof releaseManifest.components === 'object'
    ? releaseManifest
    : null;
}
