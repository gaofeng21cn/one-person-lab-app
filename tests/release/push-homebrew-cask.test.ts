import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildSshEnv, parsePushArgs, pushHomebrewCask, tapRemoteUrl } from '../../scripts/push-homebrew-cask.mjs';
import { createAppComponentManifest } from '../../scripts/write-opl-app-component-manifest.ts';

test('parsePushArgs normalizes checksum and validates required options', () => {
  const opts = parsePushArgs([
    '--channel', 'stable',
    '--package-kind', 'app_standard',
    '--cask', 'Casks/one-person-lab.rb',
    '--version', '26.12.4',
    '--updater-version', '26.12.4',
    '--download-url', 'https://github.com/gaofeng21cn/one-person-lab-app/releases/download/v26.12.4/One-Person-Lab-26.12.4-mac-arm64.dmg',
    '--checksum-sha256', `sha256:${'A'.repeat(64)}`,
    '--manifest-url', 'https://github.com/gaofeng21cn/one-person-lab-app/releases/download/v26.12.4/opl-app-component-manifest.json',
    '--dry-run',
  ]);
  assert.equal(opts.checksumSha256, 'a'.repeat(64));
  assert.equal(opts.tapRepo, 'gaofeng21cn/homebrew-one-person-lab');
  assert.throws(() => parsePushArgs(['--channel', 'preview']), /Invalid --channel/);
  assert.throws(() => parsePushArgs([
    '--channel', 'stable', '--package-kind', 'app_standard', '--cask', 'Casks/one-person-lab.rb',
    '--version', '26.12.4', '--updater-version', '26.12.4', '--download-url', 'https://x',
    '--manifest-url', 'https://y', '--checksum-sha256', 'bad',
  ]), /Invalid --checksum-sha256/);
});

test('tapRemoteUrl and buildSshEnv construct isolated SSH git transport', () => {
  assert.equal(tapRemoteUrl('gaofeng21cn/homebrew-one-person-lab', true), 'git@github.com:gaofeng21cn/homebrew-one-person-lab.git');
  assert.equal(tapRemoteUrl('gaofeng21cn/homebrew-one-person-lab', false), 'https://github.com/gaofeng21cn/homebrew-one-person-lab.git');
  assert.equal(tapRemoteUrl('/tmp/tap', true), '/tmp/tap');
  const env = buildSshEnv('/tmp/k', {});
  assert.equal(env.GIT_TERMINAL_PROMPT, '0');
  assert.match(env.GIT_SSH_COMMAND ?? '', /ssh -i \/tmp\/k .*StrictHostKeyChecking=accept-new/);
});

test('pushHomebrewCask renders cask and pushes commit to a local bare tap repo', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-brew-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const bare = path.join(root, 'tap.git');
  const seed = path.join(root, 'seed');
  execFileSync('git', ['init', '--bare', bare]);
  execFileSync('git', ['clone', bare, seed]);
  fs.mkdirSync(path.join(seed, 'Casks'), { recursive: true });
  fs.writeFileSync(path.join(seed, 'Casks', 'one-person-lab.rb'), 'cask "one-person-lab" do\nend\n');
  execFileSync('git', ['-C', seed, 'config', 'user.name', 'tester']);
  execFileSync('git', ['-C', seed, 'config', 'user.email', 'tester@example.com']);
  execFileSync('git', ['-C', seed, 'add', '.']);
  execFileSync('git', ['-C', seed, 'commit', '-m', 'init']);
  execFileSync('git', ['-C', seed, 'push', 'origin', 'HEAD']);

  const version = '26.12.4';
  const updaterVersion = '26.12.491';
  const dmgName = `One-Person-Lab-${version}-mac-arm64.dmg`;
  const zipName = `One-Person-Lab-${version}-mac-arm64.zip`;
  const manifestPath = path.join(root, 'opl-app-component-manifest.json');
  const manifest = createAppComponentManifest({
    version,
    updaterVersion,
    sourceCommit: '1'.repeat(40),
    shellCommit: '2'.repeat(40),
    frameworkCommit: '3'.repeat(40),
    tag: `v${version}`,
    releaseUrl: `https://github.com/gaofeng21cn/one-person-lab-app/releases/tag/v${version}`,
    repo: 'gaofeng21cn/one-person-lab-app',
    assets: [
      { name: dmgName, url: `https://github.com/gaofeng21cn/one-person-lab-app/releases/download/v${version}/${dmgName}`, digest: `sha256:${'b'.repeat(64)}`, size: 123 },
      { name: zipName, url: `https://github.com/gaofeng21cn/one-person-lab-app/releases/download/v${version}/${zipName}`, digest: `sha256:${'c'.repeat(64)}`, size: 456 },
      { name: `${zipName}.blockmap`, url: `https://github.com/gaofeng21cn/one-person-lab-app/releases/download/v${version}/${zipName}.blockmap`, digest: `sha256:${'d'.repeat(64)}`, size: 78 },
      { name: 'latest-mac.yml', url: `https://github.com/gaofeng21cn/one-person-lab-app/releases/download/v${version}/latest-mac.yml`, digest: `sha256:${'e'.repeat(64)}`, size: 90 },
      { name: 'latest-arm64-mac.yml', url: `https://github.com/gaofeng21cn/one-person-lab-app/releases/download/v${version}/latest-arm64-mac.yml`, digest: `sha256:${'e'.repeat(64)}`, size: 90 },
      { name: 'opl-install.sh', url: `https://github.com/gaofeng21cn/one-person-lab-app/releases/download/v${version}/opl-install.sh`, digest: `sha256:${'f'.repeat(64)}`, size: 100 },
    ],
  });
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));

  const opts = parsePushArgs([
    '--channel', 'stable',
    '--package-kind', 'app_standard',
    '--cask', 'Casks/one-person-lab.rb',
    '--version', version,
    '--updater-version', updaterVersion,
    '--download-url', `https://github.com/gaofeng21cn/one-person-lab-app/releases/download/v${version}/One-Person-Lab-${version}-mac-arm64.dmg`,
    '--checksum-sha256', 'b'.repeat(64),
    '--manifest-url', `https://github.com/gaofeng21cn/one-person-lab-app/releases/download/v${version}/opl-app-component-manifest.json`,
    '--component-manifest', manifestPath,
    '--tap-repo', bare,
  ]);
  const first = pushHomebrewCask(opts);
  assert.equal(first.status, 'updated');
  const second = pushHomebrewCask(opts);
  assert.equal(second.status, 'unchanged');
  const rendered = execFileSync('git', ['--git-dir', bare, 'show', 'HEAD:Casks/one-person-lab.rb'], { encoding: 'utf8' });
  assert.match(rendered, /# version: 26\.12\.4/);
});
