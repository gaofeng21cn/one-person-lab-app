import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import {
  buildFallbackReleaseNotes,
  buildUnifiedStableChinesePrompt,
  validatePreparedReleaseNotes,
} from '../../scripts/release-notes-ai-writer/fallback-chain.ts';
import {
  extractLocalizedReleaseNotes,
  hasValidStableChineseOpening,
  stripLocalizedReleaseNotes,
} from '../../scripts/release-notes-ai-writer/markdown-normalization.ts';
import { validateMechanicalReleaseNotes } from '../../scripts/release-notes-ai-writer/mechanical.ts';
import {
  buildGenerateFullReleaseNotesArgs,
  compareStableReleaseTagOrder,
  enrichInstallerSizesInMarkdown,
} from '../../scripts/refresh-full-release-notes.ts';
import { compareReleaseVersions } from '../../scripts/release-notes/tags.ts';
import { stableInstallCommand } from './app-release-boundary-cases/release-notes-fixtures.ts';
import type { ReleaseNotesEvidence } from '../../scripts/release-notes/types.ts';

const evidence: ReleaseNotesEvidence = {
  schema: 'opl_app_release_notes_evidence.v1', version: '1.0.2', channel: 'stable',
  release_title: 'One Person Lab v1.0.2', release_repo: 'gaofeng21cn/one-person-lab-app',
  current_tag: 'v1.0.2', previous_tag: 'v1.0.1',
  app_commit_subjects: ['fix: preserve an existing draft'], shell_commit_subjects: [], grouped_changes: [],
  payload: { include_full_package: false, full_payload_authority_sha256: null, lines: ['- Standard package only.'], bundled_refs: [], updates_since_previous_stable: [] },
  agent_runtime_changes: [], family_repo_changes: [], release_scope: 'Standard macOS arm64 updater package.',
  install_command: stableInstallCommand, full_changelog_url: 'https://github.com/gaofeng21cn/one-person-lab-app/compare/v1.0.1...v1.0.2',
};

const unifiedChineseAiSample = [
  'One Person Lab **v1.0.2** 优化了草稿自动保存稳定性，让日常科研与写作工作流更加顺畅可靠。',
  '',
  '## 安装包怎么选（新手指南）',
  '',
  '- **全新电脑 / 追求零等待开箱即用（推荐新手）**：下载 **`One-Person-Lab-Full-1.0.2-mac-arm64.dmg`**',
  '- **日常轻量安装或老用户升级**：下载 **`One-Person-Lab-1.0.2-mac-arm64.dmg`**',
  '- **Homebrew 一键安装**：',
  '  - 标准版：`' + stableInstallCommand + '`',
  '  - 完整版：`brew install --cask gaofeng21cn/one-person-lab/one-person-lab-full`',
  '',
  '## 核心亮点',
  '',
  '- **草稿内容安全保留**：修复会话切换时已有草稿可能被覆盖的问题，输入记录完整保留。',
  '',
  '**完整变更记录**：[`v1.0.1...v1.0.2`](' + evidence.full_changelog_url + ')',
  '',
  '<!-- OPL_RELEASE_NOTES:zh-CN',
  '# One Person Lab v1.0.2',
  '',
  '## 核心更新',
  '- **草稿保护**：保留已有草稿内容，MAS、MAG 与 RCA 会话升级平滑无感。',
  '-->',
  '<!-- OPL_RELEASE_NOTES:en-US',
  '# One Person Lab v1.0.2',
  '',
  '## Highlights',
  '- **Draft Preservation**: Preserves existing session drafts across workbench transitions.',
  '-->',
].join('\n');

const fail = async () => { throw new Error('copilot-fixture-key'); };

test('Stable provider order stops at the first valid Chinese-first writer and falls through content errors', { skip: !process.env.OPL_RELEASE_NOTES_WRITER_MODULE }, async () => {
  const expectedOrder = ['deepseek-flash', 'gpt-6-luna', 'copilot-auto'];
  for (const winner of expectedOrder) {
    const calls: string[] = [];
    const result = await buildFallbackReleaseNotes(evidence, {
      copilotToken: 'copilot-fixture-key', apiKey: 'gateway-fixture-key',
      copilot: async () => { calls.push('copilot-auto'); return winner === 'copilot-auto' ? unifiedChineseAiSample : 'invalid'; },
      request: async (_url, options) => {
        const model = JSON.parse(String(options?.body)).model;
        calls.push(model);
        return Response.json({ choices: [{ finish_reason: 'stop', message: { content: winner === model ? unifiedChineseAiSample : 'invalid' } }] });
      },
    });
    assert.equal(result.writer.model, winner);
    assert.deepEqual(calls, expectedOrder.slice(0, expectedOrder.indexOf(winner) + 1));
    assert.match(stripLocalizedReleaseNotes(result.notes), /## 安装包怎么选（新手指南） /u.source ? /## 安装包怎么选/ : /## 安装包怎么选/);
    assert.match(stripLocalizedReleaseNotes(result.notes), /## 核心亮点/);
    validatePreparedReleaseNotes(result.notes, evidence);
  }
});

test('same-step pointer file enables deepseek-flash when $GITHUB_ENV has not taken effect yet', async (t) => {
  const sharedWriterPath = path.resolve('/Users/gaofeng/workspace/opl-release/scripts/release-note-writer/writer.mjs');
  if (!fs.existsSync(sharedWriterPath)) {
    t.skip('Local opl-release writer.mjs checkout not present');
    return;
  }
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-same-step-pointer-'));
  const prevModule = process.env.OPL_RELEASE_NOTES_WRITER_MODULE;
  const prevRunnerTemp = process.env.RUNNER_TEMP;
  t.after(() => {
    if (prevModule === undefined) delete process.env.OPL_RELEASE_NOTES_WRITER_MODULE;
    else process.env.OPL_RELEASE_NOTES_WRITER_MODULE = prevModule;
    if (prevRunnerTemp === undefined) delete process.env.RUNNER_TEMP;
    else process.env.RUNNER_TEMP = prevRunnerTemp;
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  delete process.env.OPL_RELEASE_NOTES_WRITER_MODULE;
  process.env.RUNNER_TEMP = tempDir;
  fs.writeFileSync(
    path.join(tempDir, 'opl-shared-release-note-writer.json'),
    JSON.stringify({ module: sharedWriterPath, source_commit: 'a'.repeat(40) }),
  );

  const result = await buildFallbackReleaseNotes(evidence, {
    copilotToken: '',
    apiKey: 'gateway-fixture-key',
    request: async (_url, options) => {
      const model = JSON.parse(String(options?.body)).model;
      assert.equal(model, 'deepseek-flash');
      return Response.json({ choices: [{ finish_reason: 'stop', message: { content: unifiedChineseAiSample } }] });
    },
  });
  assert.equal(result.writer.mode, 'online-ai');
  assert.equal(result.writer.model, 'deepseek-flash');
  assert.match(result.notes, /GENERATOR:online-ai/);
  validatePreparedReleaseNotes(result.notes, evidence);
});

test('Stable exhaustion produces unified Chinese-first user-friendly mechanical notes with bilingual popups', { skip: !process.env.OPL_RELEASE_NOTES_WRITER_MODULE }, async () => {
  const result = await buildFallbackReleaseNotes(evidence, {
    copilotToken: 'copilot-fixture-key', apiKey: 'gateway-fixture-key', copilot: fail,
    request: async () => new Response(null, { status: 429 }),
  });
  assert.equal(result.writer.mode, 'mechanical');
  assert.deepEqual(result.writer.attempts.map((item) => item.provider), ['deepseek-flash', 'gpt-6-luna', 'copilot-auto']);
  assert.match(result.notes, /GENERATOR:mechanical/);
  assert.doesNotMatch(result.notes, /GENERATOR:online-ai|copilot-fixture-key|gateway-fixture-key|Automatically written prose is unavailable|自动文字整理不可用/);
  assert.match(stripLocalizedReleaseNotes(result.notes), /## 安装包怎么选/);
  assert.match(stripLocalizedReleaseNotes(result.notes), /## 核心亮点/);
  assert.match(result.notes, /preserve an existing draft/);
  assert.ok(result.notes.includes(stableInstallCommand));
  assert.ok(result.notes.includes(evidence.full_changelog_url!));
  assert.match(extractLocalizedReleaseNotes(result.notes, 'zh-CN')!, /核心更新/);
  assert.doesNotMatch(extractLocalizedReleaseNotes(result.notes, 'en-US')!, /[\u3400-\u9fff]/);
  validatePreparedReleaseNotes(result.notes, evidence);
});

test('previous shell ref ignores moving main branch pointers and extracts immutable 40-char shell_sha', async () => {
  const { isImmutableShellRef } = await import('../../scripts/release-notes/tags.ts');
  const { extractShellShaFromReleaseManifest } = await import('../../scripts/release-notes/remote-manifest.ts');
  assert.equal(isImmutableShellRef('main', 'main'), false);
  assert.equal(isImmutableShellRef('master'), false);
  assert.equal(isImmutableShellRef('638d1a7d3109ad628868be70e09d524948bac5e5', 'main'), true);
  assert.equal(isImmutableShellRef('v1.0.0', 'main'), true);
  assert.equal(
    extractShellShaFromReleaseManifest({ source_cohort: { shell_sha: '638d1a7d3109ad628868be70e09d524948bac5e5' } }),
    '638d1a7d3109ad628868be70e09d524948bac5e5',
  );
  assert.equal(
    extractShellShaFromReleaseManifest({ carrier_context: { shell_sha: 'c6cd90c00f90ff152f07093a4afc7fd4354ba5b9' } }),
    'c6cd90c00f90ff152f07093a4afc7fd4354ba5b9',
  );
});

test('enrichInstallerSizesInMarkdown annotates bare installer filenames without duplicating existing sizes', () => {
  const sample = '下载 **`One-Person-Lab-Full-1.0.2-mac-arm64.dmg`** 或 **`One-Person-Lab-1.0.2-mac-arm64.dmg`（307 MiB）**';
  const enriched = enrichInstallerSizesInMarkdown(sample, '1.0.2', [
    { name: 'One-Person-Lab-Full-1.0.2-mac-arm64.dmg', size: 708_072_576 },
    { name: 'One-Person-Lab-1.0.2-mac-arm64.dmg', size: 321_560_876 },
  ]);
  assert.match(enriched, /`One-Person-Lab-Full-1\.0\.2-mac-arm64\.dmg`（675 MiB \/ 708\.07 MB）/);
  assert.match(enriched, /`One-Person-Lab-1\.0\.2-mac-arm64\.dmg`（307 MiB）/);
});

test('Stable CLI missing credentials succeeds mechanically and records truthful provenance', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-stable-note-fallback-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'evidence.json'), JSON.stringify(evidence));
  const run = spawnSync(process.execPath, ['--experimental-strip-types', 'scripts/release-notes-ai-writer.ts',
    '--evidence', path.join(root, 'evidence.json'), '--output', path.join(root, 'notes.md'),
    '--receipt-output', path.join(root, 'receipt.json')], { encoding: 'utf8',
    env: { ...process.env, RUNNER_TEMP: root, OPL_RELEASE_NOTES_PROVIDER: 'fallback_chain', GITHUB_TOKEN: '', OPL_RELEASE_NOTES_CODEX_API_KEY: '' } });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'receipt.json'), 'utf8')).writer.mode, 'mechanical');
  assert.match(fs.readFileSync(path.join(root, 'notes.md'), 'utf8'), /GENERATOR:mechanical/);
});

test('shared source unavailable still produces valid Stable mechanical copy with credentials present', async (t) => {
  const old = process.env.OPL_RELEASE_NOTES_WRITER_MODULE;
  t.after(() => { if (old === undefined) delete process.env.OPL_RELEASE_NOTES_WRITER_MODULE; else process.env.OPL_RELEASE_NOTES_WRITER_MODULE = old; });
  process.env.OPL_RELEASE_NOTES_WRITER_MODULE = '/missing-shared-note-writer/writer.mjs';
  const result = await buildFallbackReleaseNotes(evidence, {
    copilotToken: 'copilot-fixture-key', apiKey: 'gateway-fixture-key',
    copilot: async () => { assert.fail('Unavailable central source cannot call providers'); },
  });
  assert.equal(result.writer.mode, 'mechanical');
  assert.equal(result.writer.reason, 'shared_writer_unavailable');
  validatePreparedReleaseNotes(result.notes, evidence);
});

test('the shared Preview finalizer preserves mechanical provenance and excludes Stable install instructions', async () => {
  const { finalizePreviewReleaseNotesDocument } = await import('../../scripts/release-notes.ts');
  const preview = { ...evidence, channel: 'preview' as const, install_command: null,
    release_scope: 'Qualified manual Standard macOS arm64 Desktop publication. It may temporarily become Latest; the next qualified Stable reclaims Latest. Preview does not publish Homebrew, Full, Native WebUI, Container WebUI, or a production WebUI follower handoff.' };
  const result = await buildFallbackReleaseNotes(preview, { copilotToken: '', apiKey: '' });
  const finalized = finalizePreviewReleaseNotesDocument(result.notes, preview);
  assert.match(finalized, /GENERATOR:mechanical/);
  assert.doesNotMatch(finalized, /GENERATOR:online-ai|## Install Stable/);
  validatePreparedReleaseNotes(finalized, preview);
});

test('the new Stable chain fills missing installer guide and compare links when model returns minimal Chinese highlights', { skip: !process.env.OPL_RELEASE_NOTES_WRITER_MODULE }, async () => {
  const minimal = [
    'One Person Lab **v1.0.2** 修复草稿保留细节。',
    '',
    '## 核心亮点',
    '- **草稿保留**：确保切换会话时已有草稿不丢失。',
    '',
    '<!-- OPL_RELEASE_NOTES:zh-CN',
    '# One Person Lab v1.0.2',
    '- 保留已有草稿。',
    '-->',
    '<!-- OPL_RELEASE_NOTES:en-US',
    '# One Person Lab v1.0.2',
    '- Preserves existing session drafts.',
    '-->',
  ].join('\n');
  const result = await buildFallbackReleaseNotes(evidence, { copilotToken: 'copilot-fixture-key', apiKey: '', copilot: async () => minimal });
  assert.match(result.notes, /## 安装包怎么选/);
  assert.ok(result.notes.includes(stableInstallCommand));
  assert.ok(result.notes.includes(evidence.full_changelog_url!));
  validatePreparedReleaseNotes(result.notes, evidence);
});

test('refresh-full-release-notes binds --full-payload-authority, enriches 5-platform installer sizes, and orders Epoch-1 tags above calendar tags', (t) => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-refresh-notes-args-'));
  t.after(() => fs.rmSync(tempDir, { recursive: true, force: true }));

  const manifestPath = path.join(tempDir, 'opl-release-manifest.json');
  fs.writeFileSync(manifestPath, JSON.stringify({ schema: 'opl_public_release_manifest.v1', version: '1.0.2' }));
  const argsWithManifest = buildGenerateFullReleaseNotesArgs({
    version: '1.0.2',
    tag: 'v1.0.2',
    shellRoot: 'shells/opl-studio',
    appRef: 'a'.repeat(40),
    shellRef: 'b'.repeat(40),
    evidencePath: path.join(tempDir, 'evidence.json'),
    notesPath: path.join(tempDir, 'notes.md'),
    prevTag: 'v1.0.1',
    fullManifestPath: manifestPath,
    summary: 'Upgrade DSH and localize medical copy',
    tempDir,
  });
  assert.ok(argsWithManifest.includes('--full-payload-authority'));
  assert.ok(!argsWithManifest.includes('--full-package-manifest'));
  assert.equal(argsWithManifest[argsWithManifest.indexOf('--full-payload-authority') + 1], manifestPath);
  assert.equal(argsWithManifest[argsWithManifest.indexOf('--summary') + 1], 'Upgrade DSH and localize medical copy');

  const argsFallback = buildGenerateFullReleaseNotesArgs({
    version: '1.0.2',
    tag: 'v1.0.2',
    shellRoot: 'shells/opl-studio',
    appRef: 'a'.repeat(40),
    shellRef: 'b'.repeat(40),
    evidencePath: path.join(tempDir, 'evidence2.json'),
    notesPath: path.join(tempDir, 'notes2.md'),
    summary: '   ',
    tempDir,
  });
  const fallbackAuthority = argsFallback[argsFallback.indexOf('--full-payload-authority') + 1]!;
  assert.ok(fs.existsSync(fallbackAuthority));
  assert.ok(!argsFallback.includes('--summary'));

  assert.ok(compareStableReleaseTagOrder('v1.0.1', 'v26.12.5') > 0);
  assert.ok(compareStableReleaseTagOrder('v1.0.1', 'v1.0.2') < 0);
  assert.ok(compareReleaseVersions('v26.12.5', 'v1.0.0') < 0);
  assert.ok(compareReleaseVersions('v1.0.1', 'v1.0.2') < 0);

  const md = [
    '- `One-Person-Lab-Full-1.0.2-win-x64.exe`',
    '- `One-Person-Lab-Full-1.0.2-linux-x64.AppImage`',
    '- `One-Person-Lab-1.0.2-linux-x64.AppImage`',
    '- `OnePersonLab-Android-arm64.apk`',
    '- `opl-studio-android-1.0.2-linux-arm64.tar.zst`',
  ].join('\n');
  const enriched = enrichInstallerSizesInMarkdown(md, '1.0.2', [
    { name: 'One-Person-Lab-Full-1.0.2-win-x64.exe', size: 1_450_000_000 },
    { name: 'One-Person-Lab-Full-1.0.2-linux-x64.AppImage', size: 820_000_000 },
    { name: 'One-Person-Lab-1.0.2-linux-x64.AppImage', size: 210_000_000 },
    { name: 'OnePersonLab-Android-arm64.apk', size: 42_000_000 },
    { name: 'opl-studio-android-1.0.2-linux-arm64.tar.zst', size: 410_000_000 },
  ]);
  assert.match(enriched, /`One-Person-Lab-Full-1\.0\.2-win-x64\.exe`（1\.45 GB）/);
  assert.match(enriched, /`One-Person-Lab-Full-1\.0\.2-linux-x64\.AppImage`（782 MiB \/ 820\.00 MB）/);
  assert.match(enriched, /`OnePersonLab-Android-arm64\.apk`（40 MiB \/ 42\.00 MB）/);
  assert.match(enriched, /`opl-studio-android-1\.0\.2-linux-arm64\.tar\.zst`（391 MiB \/ 410\.00 MB）/);
});

test('Stable release-note prompt localizes English maintainer_summary and rejects English opening sentences', async (t) => {
  const englishSummary = 'Upgrade DSH to 0.2.3-alpha.4 and localize MAS/MAG copy in Chinese.';
  const prompt = buildUnifiedStableChinesePrompt({
    ...evidence,
    maintainer_summary: englishSummary,
  });
  assert.match(prompt, /maintainer_summary/);
  assert.match(prompt, /Upgrade DSH to 0\.2\.3-alpha\.4/);
  assert.match(prompt, /严禁在公开正文开头原样照抄或直接前置英文句子/);

  assert.equal(hasValidStableChineseOpening(unifiedChineseAiSample), true);
  assert.equal(hasValidStableChineseOpening(`${englishSummary}\n\n${unifiedChineseAiSample}`), false);
  assert.equal(hasValidStableChineseOpening(`${englishSummary}\n${unifiedChineseAiSample}`), false);
  assert.equal(hasValidStableChineseOpening('## 核心亮点\n\n- 只写标题没有开场白'), false);

  assert.throws(
    () => validatePreparedReleaseNotes(`${englishSummary}\n\n${unifiedChineseAiSample}`, evidence),
    /Chinese-first/,
  );
  assert.throws(
    () => validatePreparedReleaseNotes(`${englishSummary}\n${unifiedChineseAiSample}`, evidence),
    /Chinese-first/,
  );
  assert.throws(
    () => validateMechanicalReleaseNotes(
      `${englishSummary}\n\n${unifiedChineseAiSample}\n<!-- OPL_RELEASE_NOTES_GENERATOR:mechanical -->\n`,
      evidence,
    ),
    /Chinese-first/,
  );

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-generate-summary-evidence-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const evidenceOut = path.join(root, 'evidence.json');
  const notesOut = path.join(root, 'notes.md');
  const gen = spawnSync(process.execPath, [
    '--experimental-strip-types',
    'scripts/generate-release-notes.ts',
    '--version', '1.0.2',
    '--channel', 'stable',
    '--current-tag', 'v1.0.2',
    '--previous-tag', 'v1.0.1',
    '--summary', englishSummary,
    '--evidence-output', evidenceOut,
    '--output', notesOut,
  ], { encoding: 'utf8' });
  assert.equal(gen.status, 0, gen.stderr);
  const generatedEvidence = JSON.parse(fs.readFileSync(evidenceOut, 'utf8'));
  assert.equal(generatedEvidence.maintainer_summary, englishSummary);

  const sharedWriterPath = path.resolve('/Users/gaofeng/workspace/opl-release/scripts/release-note-writer/writer.mjs');
  if (!fs.existsSync(sharedWriterPath)) return;
  const prevModule = process.env.OPL_RELEASE_NOTES_WRITER_MODULE;
  const prevRunnerTemp = process.env.RUNNER_TEMP;
  t.after(() => {
    if (prevModule === undefined) delete process.env.OPL_RELEASE_NOTES_WRITER_MODULE;
    else process.env.OPL_RELEASE_NOTES_WRITER_MODULE = prevModule;
    if (prevRunnerTemp === undefined) delete process.env.RUNNER_TEMP;
    else process.env.RUNNER_TEMP = prevRunnerTemp;
  });
  delete process.env.OPL_RELEASE_NOTES_WRITER_MODULE;
  process.env.RUNNER_TEMP = root;
  fs.writeFileSync(
    path.join(root, 'opl-shared-release-note-writer.json'),
    JSON.stringify({ module: sharedWriterPath, source_commit: 'a'.repeat(40) }),
  );
  const calls: string[] = [];
  const fallbackResult = await buildFallbackReleaseNotes({ ...evidence, maintainer_summary: englishSummary }, {
    copilotToken: 'copilot-fixture-key',
    apiKey: 'gateway-fixture-key',
    copilot: async () => {
      calls.push('copilot-auto');
      return unifiedChineseAiSample;
    },
    request: async (_url, options) => {
      const model = JSON.parse(String(options?.body)).model;
      calls.push(model);
      if (model === 'deepseek-flash') {
        return Response.json({ choices: [{ finish_reason: 'stop', message: { content: `${englishSummary}\n\n${unifiedChineseAiSample}` } }] });
      }
      return Response.json({ choices: [{ finish_reason: 'stop', message: { content: unifiedChineseAiSample } }] });
    },
  });
  assert.deepEqual(calls, ['deepseek-flash', 'gpt-6-luna']);
  assert.equal(fallbackResult.writer.model, 'gpt-6-luna');
  assert.equal(hasValidStableChineseOpening(stripLocalizedReleaseNotes(fallbackResult.notes)), true);
});
