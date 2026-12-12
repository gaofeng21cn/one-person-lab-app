#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

export const DESKTOP_DOWNLOADS_SCHEMA = 'opl_desktop_downloads_manifest.v1';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(SCRIPT_DIR, '..');

function resolveDefaultMirrorReleasesBase() {
  const ssotPath = path.join(APP_ROOT, 'contracts', 'app-five-platform-packaging-ssot.json');
  if (fs.existsSync(ssotPath)) {
    const ssot = JSON.parse(fs.readFileSync(ssotPath, 'utf8'));
    const origin = String(ssot?.shared_product_soul?.mirror_first_origin || '').replace(/\/+$/, '');
    if (origin) return `${origin}/app-releases`;
  }
  return '/app-releases';
}

/**
 * Formats byte counts into bilingual human-readable strings.
 * Uses binary thresholds (GiB >= 1024^3, else MiB) matching user expectations.
 */
export function formatArtifactSize(bytes) {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) {
    return { size: '--', sizeEn: '--', sizeBytes: 0 };
  }
  const gib = 1024 ** 3;
  const mib = 1024 ** 2;
  if (bytes >= gib) {
    const val = (bytes / gib).toFixed(2);
    return { size: `约 ${val} GB`, sizeEn: `~${val} GB`, sizeBytes: Math.round(bytes) };
  }
  const val = Math.max(1, Math.round(bytes / mib));
  return { size: `约 ${val} MB`, sizeEn: `~${val} MB`, sizeBytes: Math.round(bytes) };
}

/**
 * Computes SHA-256 via streaming ReadStream so >2 GiB Full installers never hit Node Buffer limits.
 */
export function computeSha256Stream(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

export function normalizeSha256(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim().toLowerCase().replace(/^sha256:/, '');
  return /^[0-9a-f]{64}$/.test(trimmed) ? trimmed : '';
}

/**
 * Classifies an installer filename into { platformId, slot } for Desktop Download Center.
 * Supports canonical One-Person-Lab(-Full)-<ver>-{mac-arm64,mac-x64,win-x64,linux-x64}.{dmg,exe,AppImage,deb}
 * as well as generic *-full-* / *-standard-* naming conventions, while excluding updater sidecars.
 */
export function classifyDesktopArtifact(filename) {
  if (!filename || typeof filename !== 'string') return null;
  if (/\.(blockmap|yml|yaml|sig|sha256|json|txt|zip|zst|apk|ps1|sh)$/i.test(filename)) {
    return null;
  }
  if (/submitted-for-notarization/i.test(filename)) {
    return null;
  }

  const lower = filename.toLowerCase();
  const isMacDmg = /\.(dmg|pkg)$/i.test(filename);
  const isWinExe = /\.(exe|msi)$/i.test(filename);
  const isLinuxAppImage = /\.appimage$/i.test(filename);
  const isLinuxDeb = /\.deb$/i.test(filename);

  if (!isMacDmg && !isWinExe && !isLinuxAppImage && !isLinuxDeb) {
    return null;
  }

  const isFull = /(?:^|[-_.])full(?:[-_.]|$)/i.test(filename);
  const isExplicitStandard = /(?:^|[-_.])standard(?:[-_.]|$)/i.test(filename);
  const isCanonicalOplInstaller = /^one-person-lab-[0-9]/i.test(filename);

  let edition = null;
  if (isFull) {
    edition = 'full';
  } else if (isExplicitStandard || isCanonicalOplInstaller) {
    edition = 'standard';
  }
  if (!edition) return null;

  if (isMacDmg) {
    if (/(?:arm64|aarch64|apple[-_]?silicon)/i.test(lower)) {
      return { platformId: 'macos-arm64', slot: edition };
    }
    if (/(?:x64|x86_64|intel)/i.test(lower)) {
      return { platformId: 'macos-x64', slot: edition };
    }
    return null;
  }

  if (isWinExe) {
    if (!/(?:arm64|aarch64)/i.test(lower)) {
      return { platformId: 'windows-x64', slot: edition };
    }
    return null;
  }

  if (isLinuxAppImage) {
    if (/(?:x64|x86_64|amd64)/i.test(lower)) {
      return { platformId: 'linux-x64', slot: edition };
    }
    return null;
  }

  if (isLinuxDeb && edition === 'standard') {
    if (/(?:x64|x86_64|amd64)/i.test(lower)) {
      return { platformId: 'linux-x64', slot: 'deb' };
    }
    return null;
  }

  return null;
}

function emptyArtifactSlot(ext) {
  return {
    url: '',
    filename: '',
    ext,
    size: '--',
    sizeEn: '--',
    sizeBytes: 0,
    sha256: '',
  };
}

export function createEmptyDesktopManifest({
  version = 'v0.0.0',
  releaseDate = new Date().toISOString().slice(0, 10),
  releaseNotesUrl = '',
} = {}) {
  const normalizedVersion = String(version).startsWith('v') ? String(version) : `v${version}`;
  return {
    schema: DESKTOP_DOWNLOADS_SCHEMA,
    version: normalizedVersion,
    releaseDate,
    releaseNotesUrl,
    platforms: {
      'macos-arm64': {
        full: emptyArtifactSlot('.dmg'),
        standard: emptyArtifactSlot('.dmg'),
      },
      'macos-x64': {
        full: emptyArtifactSlot('.dmg'),
        standard: emptyArtifactSlot('.dmg'),
      },
      'windows-x64': {
        full: emptyArtifactSlot('.exe'),
        standard: emptyArtifactSlot('.exe'),
      },
      'linux-x64': {
        full: emptyArtifactSlot('.AppImage'),
        standard: emptyArtifactSlot('.AppImage'),
        deb: emptyArtifactSlot('.deb'),
      },
    },
  };
}

function canonicalExtension(filename) {
  if (/\.appimage$/i.test(filename)) return '.AppImage';
  return path.extname(filename).toLowerCase();
}

/**
 * Atomically writes JSON payload via sibling temp file + fsync + rename (SM-R2).
 */
export function writeJsonAtomic(targetPath, payload) {
  const resolved = path.resolve(targetPath);
  const parentDir = path.dirname(resolved);
  fs.mkdirSync(parentDir, { recursive: true });
  const tmpPath = path.join(
    parentDir,
    `.${path.basename(resolved)}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`,
  );
  const serialized = `${JSON.stringify(payload, null, 2)}\n`;
  let fd = null;
  try {
    fd = fs.openSync(tmpPath, 'w', 0o644);
    fs.writeFileSync(fd, serialized, 'utf8');
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(tmpPath, resolved);
  } catch (err) {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {}
    }
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {}
    throw err;
  }
}

export async function buildDesktopReleaseManifest({
  artifactsDir = '',
  releaseJsonPath = '',
  version = '',
  baseUrl = resolveDefaultMirrorReleasesBase(),
  notesUrl = '',
  releaseDate = '',
} = {}) {
  let releaseDoc = null;
  if (releaseJsonPath && fs.existsSync(releaseJsonPath)) {
    releaseDoc = JSON.parse(fs.readFileSync(releaseJsonPath, 'utf8'));
  }

  const pkgJsonPath = path.join(APP_ROOT, 'package.json');
  const pkgHomepage = fs.existsSync(pkgJsonPath)
    ? String(JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8')).homepage || '').replace(/\/+$/, '')
    : '';
  const rawVersion =
    version ||
    releaseDoc?.tagName ||
    releaseDoc?.tag_name ||
    (fs.existsSync(pkgJsonPath)
      ? JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8')).version
      : '0.0.0');
  const normalizedVersion = String(rawVersion).startsWith('v')
    ? String(rawVersion)
    : `v${rawVersion}`;

  const rawPublishedAt = releaseDate || releaseDoc?.publishedAt || releaseDoc?.published_at || '';
  const resolvedDate =
    typeof rawPublishedAt === 'string' && /^\d{4}-\d{2}-\d{2}/.test(rawPublishedAt)
      ? rawPublishedAt.slice(0, 10)
      : new Date().toISOString().slice(0, 10);

  const candidateDocUrl =
    releaseDoc?.html_url ||
    (typeof releaseDoc?.url === 'string' && !releaseDoc.url.includes('/repos/')
      ? releaseDoc.url
      : '');
  const resolvedNotesUrl =
    notesUrl ||
    candidateDocUrl ||
    (pkgHomepage ? `${pkgHomepage}/releases/tag/${normalizedVersion}` : '');

  const cleanBaseUrl = String(baseUrl).replace(/\/+$/, '');
  const manifest = createEmptyDesktopManifest({
    version: normalizedVersion,
    releaseDate: resolvedDate,
    releaseNotesUrl: resolvedNotesUrl,
  });

  if (Array.isArray(releaseDoc?.assets)) {
    for (const asset of releaseDoc.assets) {
      const name = typeof asset?.name === 'string' ? asset.name : '';
      const match = classifyDesktopArtifact(name);
      if (!match) continue;
      const bytes = Number(asset?.size ?? 0);
      const { size, sizeEn, sizeBytes } = formatArtifactSize(bytes);
      const sha256 = normalizeSha256(asset?.digest || asset?.sha256 || '');
      const ext = canonicalExtension(name);
      manifest.platforms[match.platformId][match.slot] = {
        url: `${cleanBaseUrl}/${normalizedVersion}/${encodeURIComponent(name)}`,
        filename: name,
        ext,
        size,
        sizeEn,
        sizeBytes,
        sha256,
      };
    }
  }

  if (artifactsDir) {
    const resolvedDir = path.resolve(artifactsDir);
    if (fs.existsSync(resolvedDir)) {
      const entries = fs.readdirSync(resolvedDir).sort((a, b) => a.localeCompare(b));
      for (const file of entries) {
        const fullPath = path.join(resolvedDir, file);
        const stat = fs.statSync(fullPath);
        if (!stat.isFile()) continue;
        const match = classifyDesktopArtifact(file);
        if (!match) continue;
        const sha256 = await computeSha256Stream(fullPath);
        const { size, sizeEn, sizeBytes } = formatArtifactSize(stat.size);
        const ext = canonicalExtension(file);
        manifest.platforms[match.platformId][match.slot] = {
          url: `${cleanBaseUrl}/${normalizedVersion}/${encodeURIComponent(file)}`,
          filename: file,
          ext,
          size,
          sizeEn,
          sizeBytes,
          sha256,
        };
      }
    }
  }

  return manifest;
}

async function main() {
  const { values } = parseArgs({
    options: {
      dir: { type: 'string', default: process.env.ARTIFACTS_DIR || '' },
      'release-json': { type: 'string', default: process.env.RELEASE_JSON_PATH || '' },
      version: { type: 'string', default: process.env.RELEASE_VERSION || '' },
      'release-date': { type: 'string', default: process.env.RELEASE_DATE || '' },
      'base-url': {
        type: 'string',
        default: process.env.CDN_BASE_URL || resolveDefaultMirrorReleasesBase(),
      },
      'notes-url': {
        type: 'string',
        default: process.env.RELEASE_NOTES_URL || '',
      },
      out: { type: 'string', default: '' },
    },
  });

  const fallbackDir = values.dir || './release';
  const outputPath = path.resolve(
    values.out || path.join(path.resolve(fallbackDir), 'opl-desktop-downloads.json'),
  );

  const manifest = await buildDesktopReleaseManifest({
    artifactsDir: values.dir,
    releaseJsonPath: values['release-json'],
    version: values.version,
    releaseDate: values['release-date'],
    baseUrl: values['base-url'],
    notesUrl: values['notes-url'],
  });

  writeJsonAtomic(outputPath, manifest);
  console.log(`[manifest] Generated ${outputPath} for ${manifest.version}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error('[manifest] Failed to generate desktop release manifest:', err);
    process.exit(1);
  });
}
