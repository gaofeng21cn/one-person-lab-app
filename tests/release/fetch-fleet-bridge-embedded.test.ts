import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  fetchFleetBridgeEmbedded,
  fleetBridgeAssetNames,
  pruneCachedTags,
  type FetchExecFn,
} from '../../scripts/fetch-fleet-bridge-embedded.ts';

function buildFixturePair(dir: string, platform: 'darwin' | 'win32', content = 'embedded-bridge-archive', build = '42') {
  fs.mkdirSync(dir, { recursive: true });
  const { archiveName, manifestName } = fleetBridgeAssetNames(platform);
  const bytes = Buffer.from(content, 'utf8');
  const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  const archivePath = path.join(dir, archiveName);
  const manifestPath = path.join(dir, manifestName);
  fs.writeFileSync(archivePath, bytes);
  fs.writeFileSync(
    manifestPath,
    JSON.stringify({
      schema: 'opl_fleet_bridge_embedded_bundle.v1',
      build,
      archive_name: archiveName,
      archive: {
        sha256,
        size_bytes: bytes.length,
      },
    }),
  );
  return { archiveName, manifestName, sha256, bytes };
}

test('fetchFleetBridgeEmbedded hits verified local cache without invoking gh release download', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-fb-cache-hit-'));
  try {
    const cacheDir = path.join(root, 'cache');
    const outputDir = path.join(root, 'out');
    const fixture = buildFixturePair(path.join(cacheDir, 'v1.0.8'), 'darwin', 'cached-zst-bytes', '108');
    const commands: string[][] = [];
    const execFn: FetchExecFn = (_cmd, args) => {
      commands.push(args);
      if (args[0] === 'release' && args[1] === 'view') {
        return { status: 0, stdout: 'v1.0.8\n', stderr: '' };
      }
      throw new Error(`Unexpected download call on cache hit: ${args.join(' ')}`);
    };

    const result = fetchFleetBridgeEmbedded({
      repo: 'gaofeng21cn/opl-fleet-bridge',
      platform: 'darwin',
      outputDir,
      cacheDir,
      execFn,
    });
    assert.equal(result.status, 'cache_hit');
    assert.equal(result.tag, 'v1.0.8');
    assert.equal(result.sha256, fixture.sha256);
    assert.equal(commands.length, 1);
    assert.equal(fs.readFileSync(path.join(outputDir, fixture.archiveName), 'utf8'), 'cached-zst-bytes');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('fetchFleetBridgeEmbedded downloads on cache miss, populates cache, and prunes to max 2 tags', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-fb-cache-miss-'));
  try {
    const cacheDir = path.join(root, 'cache');
    const outputDir = path.join(root, 'out');
    for (const [offsetSec, tag] of [[-200, 'v1.0.1'], [-100, 'v1.0.2']]) {
      const dir = path.join(cacheDir, tag);
      buildFixturePair(dir, 'darwin', `archive-${tag}`, tag.slice(1).replace(/\./g, ''));
      const t = new Date(Date.now() + offsetSec * 1000);
      fs.utimesSync(dir, t, t);
    }

    const execFn: FetchExecFn = (_cmd, args) => {
      if (args[0] === 'release' && args[1] === 'view') {
        return { status: 0, stdout: 'v1.0.3\n', stderr: '' };
      }
      if (args[0] === 'release' && args[1] === 'download') {
        const dirIdx = args.indexOf('--dir');
        buildFixturePair(args[dirIdx + 1]!, 'darwin', 'fresh-v1.0.3-archive', '103');
        return { status: 0, stdout: '', stderr: '' };
      }
      return { status: 1, stdout: '', stderr: 'unexpected' };
    };

    const result = fetchFleetBridgeEmbedded({
      repo: 'gaofeng21cn/opl-fleet-bridge',
      platform: 'darwin',
      outputDir,
      cacheDir,
      execFn,
    });
    assert.equal(result.status, 'downloaded');
    assert.equal(result.cached, true);
    const remaining = fs.readdirSync(cacheDir).sort();
    assert.deepEqual(remaining, ['v1.0.2', 'v1.0.3']);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('fetchFleetBridgeEmbedded automatically invalidates corrupted cache entry and refetches cleanly', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-fb-cache-corrupt-'));
  try {
    const cacheDir = path.join(root, 'cache');
    const outputDir = path.join(root, 'out');
    const badTagDir = path.join(cacheDir, 'v1.0.9');
    const fixture = buildFixturePair(badTagDir, 'darwin', 'valid-archive', '109');
    fs.writeFileSync(path.join(badTagDir, fixture.archiveName), 'corrupted-bytes', 'utf8');

    let downloadCalls = 0;
    const execFn: FetchExecFn = (_cmd, args) => {
      if (args[0] === 'release' && args[1] === 'view') {
        return { status: 0, stdout: 'v1.0.9\n', stderr: '' };
      }
      if (args[0] === 'release' && args[1] === 'download') {
        downloadCalls += 1;
        const dirIdx = args.indexOf('--dir');
        buildFixturePair(args[dirIdx + 1]!, 'darwin', 'valid-archive', '109');
        return { status: 0, stdout: '', stderr: '' };
      }
      return { status: 1, stdout: '', stderr: 'unexpected' };
    };

    const result = fetchFleetBridgeEmbedded({
      repo: 'gaofeng21cn/opl-fleet-bridge',
      platform: 'darwin',
      outputDir,
      cacheDir,
      execFn,
    });
    assert.equal(downloadCalls, 1);
    assert.equal(result.status, 'downloaded');
    assert.equal(result.cached, true);
    assert.equal(fs.readFileSync(path.join(badTagDir, fixture.archiveName), 'utf8'), 'valid-archive');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('pruneCachedTags removes oldest tags beyond retention limit and fails open when lookup fails', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-fb-prune-'));
  try {
    const cacheDir = path.join(root, 'cache');
    fs.mkdirSync(cacheDir, { recursive: true });
    for (const [offsetSec, tag] of [[-300, 't1'], [-200, 't2'], [-100, 't3']]) {
      const dir = path.join(cacheDir, tag);
      fs.mkdirSync(dir);
      const t = new Date(Date.now() + offsetSec * 1000);
      fs.utimesSync(dir, t, t);
    }
    assert.deepEqual(pruneCachedTags(cacheDir, 2), ['t1']);
    assert.deepEqual(fs.readdirSync(cacheDir).sort(), ['t2', 't3']);

    const unavailable = fetchFleetBridgeEmbedded({
      repo: 'gaofeng21cn/opl-fleet-bridge',
      platform: 'darwin',
      outputDir: path.join(root, 'out'),
      execFn: () => ({ status: 1, stdout: '', stderr: 'network timeout' }),
    });
    assert.equal(unavailable.status, 'unavailable');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
