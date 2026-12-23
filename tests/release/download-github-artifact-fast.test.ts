import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  downloadArtifactFast,
  resolveArtifactDownloadUrl,
} from '../../scripts/download-github-artifact-fast.mjs';

test('resolveArtifactDownloadUrl picks newest non-expired artifact and keeps Authorization off redirect', async () => {
  const calls: Array<{ url: string; options: any }> = [];
  const fetchImpl = async (url: string, options: any) => {
    calls.push({ url, options });
    if (url.endsWith('/artifacts?per_page=100')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          artifacts: [
            { id: 101, name: 'full-dmg', expired: true, updated_at: '2026-12-23T05:00:00Z' },
            { id: 102, name: 'full-dmg', expired: false, updated_at: '2026-12-23T04:00:00Z', size_in_bytes: 100 },
            { id: 103, name: 'full-dmg', expired: false, updated_at: '2026-12-23T06:00:00Z', size_in_bytes: 200 },
          ],
        }),
      };
    }
    if (url.endsWith('/artifacts/103/zip')) {
      return {
        ok: false,
        status: 302,
        headers: new Map([['location', 'https://blob.example.test/archive.zip?sig=secret']]),
      };
    }
    throw new Error(`Unexpected fetch ${url}`);
  };
  const resolved = await resolveArtifactDownloadUrl({
    repo: 'gaofeng21cn/one-person-lab-app',
    runId: '51244726588',
    name: 'full-dmg',
    token: 'ghp_test',
    fetchImpl,
  });
  assert.equal(resolved.artifactId, 103);
  assert.equal(resolved.downloadUrl, 'https://blob.example.test/archive.zip?sig=secret');
  assert.equal(calls[1].options.redirect, 'manual');
});

test('downloadArtifactFast fails open when aria2c is missing and succeeds when aria2c+unzip pass', async () => {
  const dest = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-fast-dl-test-'));
  try {
    const miss = await downloadArtifactFast({
      repo: 'o/r',
      runId: '1',
      name: 'a',
      dest,
      token: 't',
      spawnImpl: () => ({ status: 1 }),
    });
    assert.deepEqual(miss, { hit: false, reason: 'aria2c_unavailable' });

    const seenCommands: string[] = [];
    const ok = await downloadArtifactFast({
      repo: 'o/r',
      runId: '1',
      name: 'a',
      dest,
      token: 't',
      fetchImpl: async (url: string) => url.includes('/artifacts?')
        ? { ok: true, status: 200, json: async () => ({ artifacts: [{ id: 7, name: 'a', expired: false, size_in_bytes: 42 }] }) }
        : { ok: false, status: 302, headers: new Map([['location', 'https://blob.example.test/a.zip']]) },
      spawnImpl: (cmd: string, args: string[]) => {
        seenCommands.push(cmd);
        if (cmd === 'aria2c') {
          const dirIdx = args.indexOf('-d');
          fs.writeFileSync(path.join(args[dirIdx + 1], 'artifact.zip'), 'zip');
        }
        return { status: 0 };
      },
    });
    assert.deepEqual(ok, { hit: true, artifactId: 7, sizeInBytes: 42 });
    assert.deepEqual(seenCommands, ['sh', 'aria2c', 'unzip']);
  } finally {
    fs.rmSync(dest, { recursive: true, force: true });
  }
});
