#!/usr/bin/env node

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function parsePushArgs(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      channel: { type: 'string' },
      'package-kind': { type: 'string' },
      cask: { type: 'string' },
      version: { type: 'string' },
      'updater-version': { type: 'string' },
      'download-url': { type: 'string' },
      'checksum-sha256': { type: 'string' },
      'manifest-url': { type: 'string' },
      'component-manifest': { type: 'string' },
      'tap-repo': { type: 'string', default: 'gaofeng21cn/homebrew-one-person-lab' },
      'dry-run': { type: 'boolean', default: false },
    },
    strict: true,
    allowPositionals: false,
  });

  const channel = values.channel?.trim();
  if (channel !== 'stable' && channel !== 'nightly') {
    throw new Error(`Invalid --channel: ${channel ?? '(missing)'}`);
  }
  const packageKind = values['package-kind']?.trim();
  if (packageKind !== 'app_standard' && packageKind !== 'app_full_first_install') {
    throw new Error(`Invalid --package-kind: ${packageKind ?? '(missing)'}`);
  }
  const cask = values.cask?.trim() || '';
  const version = values.version?.trim() ?? '';
  const updaterVersion = values['updater-version']?.trim() ?? '';
  const downloadUrl = values['download-url']?.trim() ?? '';
  const checksumRaw = (values['checksum-sha256']?.trim() ?? '').replace(/^sha256:/i, '').toLowerCase();
  const manifestUrl = values['manifest-url']?.trim() ?? '';
  const tapRepo = values['tap-repo']?.trim() || 'gaofeng21cn/homebrew-one-person-lab';

  if (!cask || !version || !updaterVersion || !downloadUrl || !manifestUrl) {
    throw new Error('Missing required flags (--cask, --version, --updater-version, --download-url, --manifest-url).');
  }
  if (!/^[a-f0-9]{64}$/.test(checksumRaw)) {
    throw new Error(`Invalid --checksum-sha256: ${values['checksum-sha256'] ?? '(missing)'}`);
  }

  return {
    channel,
    packageKind,
    cask,
    version,
    updaterVersion,
    downloadUrl,
    checksumSha256: checksumRaw,
    manifestUrl,
    componentManifest: values['component-manifest']?.trim() || undefined,
    tapRepo,
    dryRun: Boolean(values['dry-run']),
  };
}

export function tapRemoteUrl(tapRepo, useSsh) {
  if (/^(?:file:\/\/|\/|\.\.?\/)/.test(tapRepo)) return tapRepo;
  return useSsh ? `git@github.com:${tapRepo}.git` : `https://github.com/${tapRepo}.git`;
}

export function buildSshEnv(deployKeyPath, baseEnv = process.env) {
  return {
    ...baseEnv,
    GIT_TERMINAL_PROMPT: '0',
    GIT_SSH_COMMAND: `ssh -i ${deployKeyPath} -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new`,
  };
}

function runOrThrow(cmd, args, opts = {}) {
  const result = spawnSync(cmd, args, {
    cwd: opts.cwd ?? appRoot,
    env: opts.env ?? process.env,
    encoding: 'utf8',
    maxBuffer: 8 * 1024 * 1024,
  });
  if (result.status !== 0) {
    throw new Error(`${opts.label ?? cmd} failed (${cmd} ${args.join(' ')}):\n${result.stderr || result.stdout}`);
  }
  return result.stdout.trim();
}

export function pushHomebrewCask(options, deployKey = process.env.OPL_HOMEBREW_TAP_DEPLOY_KEY?.trim() || '') {
  const workDir = fs.mkdtempSync(path.join(process.env.RUNNER_TEMP || os.tmpdir(), 'opl-brew-push-'));
  try {
    const tapDir = path.join(workDir, 'tap');
    const isLocalPath = /^(?:file:\/\/|\/|\.\.?\/)/.test(options.tapRepo);
    if (!options.dryRun && !isLocalPath && !deployKey) {
      throw new Error('OPL_HOMEBREW_TAP_DEPLOY_KEY is required when pushing Homebrew tap changes.');
    }

    let gitEnv = { ...process.env, GIT_TERMINAL_PROMPT: '0' };
    if (deployKey && !isLocalPath) {
      const keyPath = path.join(workDir, 'deploy-key');
      fs.writeFileSync(keyPath, `${deployKey.replace(/\r?\n$/, '')}\n`, { mode: 0o600 });
      gitEnv = buildSshEnv(keyPath, process.env);
    }

    const remote = tapRemoteUrl(options.tapRepo, !options.dryRun && !isLocalPath && Boolean(deployKey));
    runOrThrow('git', ['clone', '--depth=1', remote, tapDir], { env: gitEnv, label: 'clone homebrew tap' });

    const renderArgs = [
      '--experimental-strip-types',
      path.join(appRoot, 'scripts', 'update-homebrew-tap.ts'),
      '--channel', options.channel,
      '--package-kind', options.packageKind,
      '--version', options.version,
      '--updater-version', options.updaterVersion,
      '--tap-root', tapDir,
      '--cask', options.cask,
      '--manifest-url', options.manifestUrl,
      '--checksum-sha256', options.checksumSha256,
      '--download-url', options.downloadUrl,
      ...(options.componentManifest ? ['--component-manifest', options.componentManifest] : []),
      ...(options.dryRun ? ['--dry-run'] : ['--write']),
    ];
    runOrThrow(process.execPath, renderArgs, { cwd: appRoot, label: 'render homebrew cask' });

    if (options.dryRun) {
      return { status: 'dry_run', cask: options.cask, version: options.version };
    }

    const dirty = runOrThrow('git', ['-C', tapDir, 'status', '--porcelain', '--', options.cask], { env: gitEnv, label: 'check cask status' });
    if (!dirty) {
      return { status: 'unchanged', cask: options.cask, version: options.version };
    }

    runOrThrow('git', ['-C', tapDir, 'config', 'user.name', 'github-actions[bot]'], { env: gitEnv, label: 'set git user.name' });
    runOrThrow('git', ['-C', tapDir, 'config', 'user.email', 'github-actions[bot]@users.noreply.github.com'], { env: gitEnv, label: 'set git user.email' });
    runOrThrow('git', ['-C', tapDir, 'add', '--', options.cask], { env: gitEnv, label: 'stage cask' });
    const label = options.packageKind === 'app_full_first_install' ? 'One Person Lab Full' : options.channel === 'nightly' ? 'One Person Lab Nightly' : 'One Person Lab';
    runOrThrow('git', ['-C', tapDir, 'commit', '-m', `chore(cask): update ${label} ${options.version}`], { env: gitEnv, label: 'commit cask' });

    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const push = spawnSync('git', ['-C', tapDir, 'push', 'origin', 'HEAD'], { env: gitEnv, encoding: 'utf8' });
      if (push.status === 0) {
        return { status: 'updated', cask: options.cask, version: options.version };
      }
      if (attempt === 3) {
        throw new Error(`git push homebrew tap failed after ${attempt} attempts:\n${push.stderr || push.stdout}`);
      }
      runOrThrow('git', ['-C', tapDir, 'pull', '--rebase', 'origin', 'HEAD'], { env: gitEnv, label: 'rebase homebrew tap' });
    }
    return { status: 'updated', cask: options.cask, version: options.version };
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const opts = parsePushArgs(process.argv.slice(2));
    const result = pushHomebrewCask(opts);
    process.stdout.write(`${JSON.stringify(result)}\n`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
