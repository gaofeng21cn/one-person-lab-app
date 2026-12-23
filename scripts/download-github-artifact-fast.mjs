#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

function defaultFetch(url, options) {
  return fetch(url, options);
}

export async function resolveArtifactDownloadUrl({
  repo,
  runId,
  name,
  token,
  fetchImpl = defaultFetch,
}) {
  const headers = {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${token}`,
    'X-GitHub-Api-Version': '2022-11-28',
  };
  const listUrl = `https://api.github.com/repos/${repo}/actions/runs/${runId}/artifacts?per_page=100`;
  const listResp = await fetchImpl(listUrl, { headers });
  if (!listResp.ok) {
    throw new Error(`Artifact list failed (HTTP ${listResp.status}) for ${repo} run ${runId}`);
  }
  const listJson = await listResp.json();
  const candidates = (listJson.artifacts ?? [])
    .filter((entry) => entry && entry.name === name && !entry.expired)
    .sort((a, b) => Date.parse(b.updated_at || b.created_at || 0) - Date.parse(a.updated_at || a.created_at || 0));
  if (candidates.length === 0) {
    throw new Error(`No non-expired artifact named '${name}' found in ${repo} run ${runId}`);
  }
  const artifact = candidates[0];
  const zipApiUrl = `https://api.github.com/repos/${repo}/actions/artifacts/${artifact.id}/zip`;
  // Request redirect target without following so Authorization never leaks to Azure Blob SAS URLs.
  const redirectResp = await fetchImpl(zipApiUrl, { headers, redirect: 'manual' });
  const location = redirectResp.headers?.get?.('location') ?? '';
  if (![301, 302, 303, 307, 308].includes(redirectResp.status) || !location.startsWith('https://')) {
    throw new Error(`Expected HTTPS redirect for artifact ${artifact.id}, got HTTP ${redirectResp.status}`);
  }
  return {
    artifactId: artifact.id,
    sizeInBytes: artifact.size_in_bytes ?? 0,
    downloadUrl: location,
  };
}

export async function downloadArtifactFast({
  repo,
  runId,
  name,
  dest,
  token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN || '',
  fetchImpl = defaultFetch,
  spawnImpl = spawnSync,
  connections = 16,
} = {}) {
  if (!repo || !runId || !name || !dest) {
    throw new Error('Missing required arguments: --repo, --run-id, --name, --dest');
  }
  if (!token) {
    return { hit: false, reason: 'missing_token' };
  }
  const ariaCheck = spawnImpl('sh', ['-c', 'command -v aria2c >/dev/null 2>&1']);
  if (ariaCheck.status !== 0) {
    return { hit: false, reason: 'aria2c_unavailable' };
  }
  const resolved = await resolveArtifactDownloadUrl({ repo, runId, name, token, fetchImpl });
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-fast-artifact-'));
  const zipPath = path.join(tempDir, 'artifact.zip');
  try {
    const aria = spawnImpl('aria2c', [
      `-x${connections}`,
      `-s${connections}`,
      '-k4M',
      '--file-allocation=none',
      '--allow-overwrite=true',
      '--max-tries=5',
      '--retry-wait=2',
      '--summary-interval=15',
      '-d', tempDir,
      '-o', 'artifact.zip',
      resolved.downloadUrl,
    ], { stdio: 'inherit', timeout: 25 * 60_000 });
    if (aria.status !== 0 || !fs.existsSync(zipPath)) {
      return { hit: false, reason: `aria2c_exit_${aria.status ?? 'error'}` };
    }
    fs.mkdirSync(dest, { recursive: true });
    const unzip = spawnImpl('unzip', ['-q', '-o', zipPath, '-d', dest], {
      stdio: 'inherit',
      timeout: 10 * 60_000,
    });
    if (unzip.status !== 0) {
      return { hit: false, reason: `unzip_exit_${unzip.status ?? 'error'}` };
    }
    return { hit: true, artifactId: resolved.artifactId, sizeInBytes: resolved.sizeInBytes };
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

async function main() {
  const { values } = parseArgs({
    options: {
      repo: { type: 'string' },
      'run-id': { type: 'string' },
      name: { type: 'string' },
      dest: { type: 'string' },
      connections: { type: 'string' },
      'github-output': { type: 'string' },
    },
    strict: true,
    allowPositionals: false,
  });
  let result;
  try {
    result = await downloadArtifactFast({
      repo: values.repo,
      runId: values['run-id'],
      name: values.name,
      dest: values.dest,
      connections: values.connections ? Number(values.connections) : 16,
    });
  } catch (error) {
    console.warn(`::warning::Fast artifact download failed for ${values.name}: ${error instanceof Error ? error.message : String(error)}; falling back to actions/download-artifact`);
    result = { hit: false, reason: 'exception' };
  }
  if (values['github-output']) {
    fs.appendFileSync(values['github-output'], `hit=${result.hit ? 'true' : 'false'}\n`);
  }
  console.log(JSON.stringify(result));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
