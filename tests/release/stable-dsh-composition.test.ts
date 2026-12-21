import assert from 'node:assert/strict';
import test from 'node:test';
import { readCompositionFingerprint, verifyCompositionReceipt } from '../../scripts/stable-dsh-composition.mjs';

const appSha = 'a'.repeat(40);
const shellSha = 'b'.repeat(40);

test('composition fingerprint binds the exact producer run and archive digest', () => {
  const fingerprint = `opl-desktop-stable-release:dsh-composition:123456:deadbeef${'0'.repeat(56)}`;
  assert.deepEqual(readCompositionFingerprint(fingerprint), {
    runId: '123456',
    digest: `sha256:${'deadbeef'}${'0'.repeat(56)}`,
  });
  assert.equal(readCompositionFingerprint('opl-desktop-stable-release'), null);
  assert.throws(() => readCompositionFingerprint('opl-desktop-stable-release:dsh-composition:123:bad'), /Malformed/);
});

test('composition receipt is bound to frozen App and Studio commits', () => {
  const receipt = {
    schema: 'opl_dsh_plugin_composition_receipt.v1',
    registry: 'https://npm.pkg.github.com',
    app_product_commit: appSha,
    tested_on_sha: shellSha,
  };
  assert.doesNotThrow(() => verifyCompositionReceipt(receipt, { appSha, shellSha }));
  assert.throws(() => verifyCompositionReceipt({ ...receipt, tested_on_sha: 'c'.repeat(40) }, { appSha, shellSha }), /differs/);
});

test('downloadArtifact honors stderr logging so composition resolve keeps stdout single-line for GITHUB_OUTPUT', async () => {
  const { execFileSync } = await import('node:child_process');
  const { createHash } = await import('node:crypto');
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { downloadArtifact } = await import('../../scripts/download-github-artifact.mjs');

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-dsh-comp-stdout-'));
  const origFetch = globalThis.fetch;
  const origLog = console.log;
  const stdoutLines: string[] = [];
  const stderrLines: string[] = [];
  try {
    const src = path.join(root, 'src');
    fs.mkdirSync(src);
    fs.writeFileSync(path.join(src, 'composition_receipt.json'), '{"ok":true}');
    const zipPath = path.join(root, 'input.zip');
    execFileSync('zip', ['-q', zipPath, 'composition_receipt.json'], { cwd: src });
    const zipBytes = fs.readFileSync(zipPath);
    const digest = `sha256:${createHash('sha256').update(zipBytes).digest('hex')}`;
    const cacheDir = path.join(root, 'cache');
    fs.mkdirSync(cacheDir);
    fs.copyFileSync(zipPath, path.join(cacheDir, `${digest.slice(7)}.zip`));

    globalThis.fetch = (async () => new Response(JSON.stringify({
      artifacts: [{ id: 42, name: 'dsh-plugin-composition-build-input', expired: false, size_in_bytes: zipBytes.length, digest }],
    }), { status: 200 })) as typeof fetch;
    console.log = (...args: unknown[]) => { stdoutLines.push(args.map(String).join(' ')); };

    await downloadArtifact({
      GITHUB_REPOSITORY: 'gaofeng21cn/opl-studio',
      OPL_ARTIFACT_RUN_ID: '50701545200',
      OPL_ARTIFACT_NAME: 'dsh-plugin-composition-build-input',
      OPL_ARTIFACT_DEST: path.join(root, 'dest'),
      OPL_ARTIFACT_CACHE: cacheDir,
      OPL_ARTIFACT_EXPECTED_DIGEST: digest,
      GH_TOKEN: 'test-token',
      OPL_ARTIFACT_LOG_STDERR: '1',
    }, { log: (...args: unknown[]) => { stderrLines.push(args.map(String).join(' ')); } });

    assert.deepEqual(stdoutLines, [], 'downloadArtifact must not pollute stdout when log is redirected');
    assert.equal(stderrLines.length, 1);
    assert.match(stderrLines[0]!, /"stage":"artifact_verified"/);
  } finally {
    console.log = origLog;
    globalThis.fetch = origFetch;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

