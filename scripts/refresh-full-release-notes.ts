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
    `One-Person-Lab-${version}-win-x64.exe`,
    `One-Person-Lab-${version}-linux-x64.deb`,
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
        ['release', 'list', '--repo', values.repo!, '--limit', '20', '--json', 'tagName,isDraft,isPrerelease'],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
      );
      const parsed = JSON.parse(rawReleases) as Array<{ tagName: string; isDraft: boolean; isPrerelease: boolean }>;
      prevTag = parsed.find((r) => !r.isDraft && !r.isPrerelease && r.tagName !== tag && /^v\d+\.\d+\.\d+$/.test(r.tagName))?.tagName ?? '';
    } catch {
      prevTag = '';
    }

    const evidencePath = path.join(tempDir, 'full-notes-evidence.json');
    const notesPath = path.join(tempDir, 'full-notes.md');
    const receiptPath = path.join(tempDir, 'full-notes-receipt.json');

    const genArgs = [
      '--experimental-strip-types',
      'scripts/generate-release-notes.ts',
      '--version', version,
      '--channel', 'stable',
      '--current-tag', tag,
      '--shell-root', values['shell-root']!,
      '--current-app-ref', values['app-ref']!,
      '--current-shell-ref', values['shell-ref']!,
      '--include-full-package',
      '--evidence-output', evidencePath,
      '--output', notesPath,
    ];
    if (prevTag) genArgs.push('--previous-tag', prevTag);
    if (values['full-manifest'] && fs.existsSync(values['full-manifest'])) {
      genArgs.push('--full-package-manifest', values['full-manifest']);
    }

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

    if (values.summary?.trim()) {
      finalMarkdown = `${values.summary.trim()}\n\n${finalMarkdown}`;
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
