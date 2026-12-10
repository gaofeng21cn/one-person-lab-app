#!/usr/bin/env node
/**
 * Refresh published Stable GitHub Release notes after `publish-full` uploads
 * `One-Person-Lab-Full-<version>-mac-arm64.dmg` and `opl-release-manifest.json`,
 * ensuring full-platform scope and measured installer sizes are accurately reflected.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { prepareSharedReleaseNoteWriter } from './prepare-shared-release-note-writer.mjs';

function formatBytes(bytes: number): string {
  const mib = Math.round(bytes / (1024 * 1024));
  const mb = (bytes / 1_000_000).toFixed(2);
  if (bytes >= 1_000_000_000) {
    return `${(bytes / 1_000_000_000).toFixed(2)} GB`;
  }
  return `${mib} MiB / ${mb} MB`;
}

export function enrichInstallerSizesInMarkdown(markdown: string, version: string, assets: Array<{ name?: string; size?: number }>): string {
  const sizeByName = new Map<string, number>();
  for (const asset of assets) {
    if (typeof asset?.name === 'string' && typeof asset?.size === 'number' && asset.size > 0) {
      sizeByName.set(asset.name, asset.size);
    }
  }
  let enriched = markdown;
  const targets = [
    `One-Person-Lab-Full-${version}-mac-arm64.dmg`,
    `One-Person-Lab-${version}-mac-arm64.dmg`,
    `One-Person-Lab-Full-${version}-win-x64.exe`,
    `One-Person-Lab-${version}-win-x64.exe`,
    `One-Person-Lab-Full-${version}-linux-x64.AppImage`,
    `One-Person-Lab-${version}-linux-x64.AppImage`,
    `One-Person-Lab-${version}-linux-x64.deb`,
    'OnePersonLab-Android-arm64.apk',
    `opl-studio-android-${version}-linux-arm64.tar.zst`,
    'opl-wsl-base-x64.tar.zst',
  ];
  for (const fileName of targets) {
    const size = sizeByName.get(fileName);
    if (!size) continue;
    const label = formatBytes(size);
    const bareCode = `\`${fileName}\``;
    // Only append size annotation when not already followed by a parenthetical size
    const pattern = new RegExp(`${bareCode.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?!\\s*[（(])`, 'g');
    enriched = enriched.replace(pattern, `${bareCode}（${label}）`);
  }
  return enriched;
}

export function compareStableReleaseTagOrder(leftTag: string, rightTag: string): number {
  const parse = (raw: string) => {
    const m = raw.trim().match(/^v?(\d+)\.(\d+)\.(\d+)$/);
    if (!m) return null;
    const major = Number(m[1]);
    const minor = Number(m[2]);
    const patch = Number(m[3]);
    const epoch = major >= 1 && major < 20 ? 1 : 0;
    return [epoch, major, minor, patch] as const;
  };
  const l = parse(leftTag);
  const r = parse(rightTag);
  if (!l || !r) return 0;
  for (let i = 0; i < l.length; i += 1) {
    if (l[i] !== r[i]) return l[i]! - r[i]!;
  }
  return 0;
}

export function buildGenerateFullReleaseNotesArgs(options: {
  version: string;
  tag: string;
  shellRoot: string;
  appRef: string;
  shellRef: string;
  evidencePath: string;
  notesPath: string;
  prevTag?: string;
  fullManifestPath?: string;
  summary?: string;
  tempDir: string;
}): string[] {
  let authorityPath = options.fullManifestPath?.trim() || '';
  if (!authorityPath || !fs.existsSync(authorityPath)) {
    authorityPath = path.join(options.tempDir, 'fallback-full-payload-authority.json');
    fs.writeFileSync(authorityPath, '{}\n', 'utf8');
  }
  const genArgs = [
    '--experimental-strip-types',
    'scripts/generate-release-notes.ts',
    '--version', options.version,
    '--channel', 'stable',
    '--current-tag', options.tag,
    '--shell-root', options.shellRoot,
    '--current-app-ref', options.appRef,
    '--current-shell-ref', options.shellRef,
    '--full-payload-authority', authorityPath,
    '--evidence-output', options.evidencePath,
    '--output', options.notesPath,
  ];
  if (options.prevTag) genArgs.push('--previous-tag', options.prevTag);
  if (options.summary?.trim()) genArgs.push('--summary', options.summary.trim());
  return genArgs;
}

async function main() {
  const { values } = parseArgs({
    options: {
      repo: { type: 'string', default: process.env.GITHUB_REPOSITORY || 'gaofeng21cn/one-person-lab-app' },
      version: { type: 'string' },
      tag: { type: 'string' },
      'shell-root': { type: 'string', default: 'shells/opl-studio' },
      'app-ref': { type: 'string' },
      'shell-ref': { type: 'string' },
      'full-manifest': { type: 'string', default: '' },
      summary: { type: 'string', default: '' },
    },
    strict: true,
  });

  const version = values.version?.trim();
  const tag = values.tag?.trim();
  if (!version || !tag || !values['app-ref'] || !values['shell-ref']) {
    throw new Error('Usage: refresh-full-release-notes.ts --version <X.Y.Z> --tag <vX.Y.Z> --app-ref <sha> --shell-ref <sha>');
  }

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-refresh-full-notes-'));
  try {
    await prepareSharedReleaseNoteWriter();

    let prevTag = '';
    try {
      const rawReleases = execFileSync(
        'gh',
        ['release', 'list', '--repo', values.repo!, '--limit', '40', '--json', 'tagName,isDraft,isPrerelease'],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
      );
      const parsed = JSON.parse(rawReleases) as Array<{ tagName: string; isDraft: boolean; isPrerelease: boolean }>;
      prevTag = parsed
        .filter((r) => !r.isDraft && !r.isPrerelease && r.tagName !== tag && /^v\d+\.\d+\.\d+$/.test(r.tagName))
        .filter((r) => compareStableReleaseTagOrder(r.tagName, tag) < 0)
        .sort((a, b) => compareStableReleaseTagOrder(b.tagName, a.tagName))[0]?.tagName ?? '';
    } catch {
      prevTag = '';
    }

    const evidencePath = path.join(tempDir, 'full-notes-evidence.json');
    const notesPath = path.join(tempDir, 'full-notes.md');
    const receiptPath = path.join(tempDir, 'full-notes-receipt.json');

    const genArgs = buildGenerateFullReleaseNotesArgs({
      version,
      tag,
      shellRoot: values['shell-root']!,
      appRef: values['app-ref']!,
      shellRef: values['shell-ref']!,
      evidencePath,
      notesPath,
      prevTag,
      fullManifestPath: values['full-manifest'],
      summary: values.summary,
      tempDir,
    });

    const genRun = spawnSync(process.execPath, genArgs, { encoding: 'utf8' });
    if (genRun.status !== 0) {
      throw new Error(`generate-release-notes failed: ${genRun.stderr || genRun.stdout}`);
    }

    const aiRun = spawnSync(
      process.execPath,
      [
        '--experimental-strip-types',
        'scripts/release-notes-ai-writer.ts',
        '--evidence', evidencePath,
        '--output', notesPath,
        '--receipt-output', receiptPath,
      ],
      {
        encoding: 'utf8',
        env: { ...process.env, OPL_RELEASE_NOTES_PROVIDER: 'fallback_chain' },
      },
    );
    if (aiRun.status !== 0) {
      throw new Error(`release-notes-ai-writer failed: ${aiRun.stderr || aiRun.stdout}`);
    }

    let finalMarkdown = fs.readFileSync(notesPath, 'utf8');
    try {
      const releaseView = JSON.parse(
        execFileSync('gh', ['release', 'view', tag, '--repo', values.repo!, '--json', 'assets'], {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'ignore'],
        }),
      );
      if (Array.isArray(releaseView?.assets)) {
        finalMarkdown = enrichInstallerSizesInMarkdown(finalMarkdown, version, releaseView.assets);
      }
    } catch {
      // Keep unenriched filenames if release asset listing is transiently unavailable.
    }

    fs.writeFileSync(notesPath, finalMarkdown, 'utf8');

    execFileSync('gh', ['release', 'edit', tag, '--repo', values.repo!, '--notes-file', notesPath], {
      stdio: 'inherit',
    });

    if (process.env.GITHUB_STEP_SUMMARY && fs.existsSync(receiptPath)) {
      const receipt = JSON.parse(fs.readFileSync(receiptPath, 'utf8'));
      const mode = receipt?.writer?.mode || 'unknown';
      const model = receipt?.writer?.model || 'none';
      fs.appendFileSync(
        process.env.GITHUB_STEP_SUMMARY,
        `Refreshed Full Stable release notes for \`${tag}\` (writer mode=\`${mode}\`, model=\`${model}\`).\n`,
      );
    }
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
