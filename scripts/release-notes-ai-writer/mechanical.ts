import type { ReleaseNotesEvidence } from '../release-notes.ts';
import { extractLocalizedReleaseNotes, hasValidStableChineseOpening, stripLocalizedReleaseNotes } from './markdown-normalization.ts';

export const mechanicalNotesMarker = '<!-- OPL_RELEASE_NOTES_GENERATOR:mechanical -->';
export const stableFullCaskCommand = 'brew install --cask gaofeng21cn/one-person-lab/one-person-lab-full';
const english = (value: string) => !/[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(value);
const hasChinese = (value: string) => /[\u4e00-\u9fff]/.test(value);
const inline = (value: string) => value.replace(/\s+/g, ' ').replaceAll('<', '&lt;').replaceAll('>', '&gt;').trim();
const maxTechnicalBullets = 12;

function curateRecordedSubjects(subjects: string[]): { shown: string[]; omittedCount: number } {
  const unique = [...new Set(subjects.map((s) => s.trim()).filter(Boolean))];
  const nonNoise = unique.filter(
    (s) =>
      !/^Merge (?:pull request|commit|branch)\b/i.test(s)
      && !/^chore(?:\([^)]+\))?:\s*(?:prepare|bump|release)\b/i.test(s),
  );
  const pool = nonNoise.length > 0 ? nonNoise : unique;
  return {
    shown: pool.slice(0, maxTechnicalBullets),
    omittedCount: Math.max(0, pool.length - maxTechnicalBullets),
  };
}

export function renderUnifiedStableCompareLine(evidence: ReleaseNotesEvidence): string {
  const links: string[] = [];
  for (const item of evidence.family_repo_changes ?? []) {
    if (!item.compare_url) continue;
    const shortRange = item.previous_ref && item.current_ref
      ? `${/^v\d+\./.test(item.previous_ref) ? item.previous_ref : item.previous_ref.slice(0, 7)}...${/^v\d+\./.test(item.current_ref) ? item.current_ref : item.current_ref.slice(0, 7)}`
      : '变更对比';
    links.push(`${inline(item.label)} [\`${shortRange}\`](${item.compare_url})`);
  }
  if (links.length === 0 && evidence.full_changelog_url) {
    const tagRange = evidence.previous_tag ? `${evidence.previous_tag}...${evidence.current_tag}` : evidence.current_tag;
    links.push(`[\`${tagRange}\`](${evidence.full_changelog_url})`);
  } else if (evidence.full_changelog_url && !links.some((l) => l.includes(evidence.full_changelog_url!))) {
    links.unshift(`应用载体 [\`${evidence.previous_tag || 'prev'}...${evidence.current_tag}\`](${evidence.full_changelog_url})`);
  }
  return links.length > 0 ? `**完整变更记录**：${links.slice(0, 5).join(' · ')}` : '';
}

export function renderUnifiedStableInstallerGuide(evidence: ReleaseNotesEvidence): string {
  const ver = evidence.version.replace(/^v/, '');
  const stdCmd = evidence.install_command || 'brew install --cask gaofeng21cn/one-person-lab/one-person-lab';
  return [
    '## 安装包怎么选（新手指南）',
    '',
    `- **全新电脑 / 追求零等待开箱即用（推荐新手）**：下载 **\`One-Person-Lab-Full-${ver}-mac-arm64.dmg\`**`,
    '  完整内嵌 Python、Node.js、uv、OfficeCLI、MinerU、双引擎离线种子与全部内置领域智能体，断网或受限网络下安装即用。',
    `- **日常轻量安装或已安装用户升级**：下载 **\`One-Person-Lab-${ver}-mac-arm64.dmg\`**（已安装桌面端可直接在应用内通过自动更新器无感差分升级）。`,
    '- **Homebrew 一键安装（macOS Apple Silicon）**：',
    `  - 标准版：\`${stdCmd}\``,
    `  - 完整版：\`${stableFullCaskCommand}\``,
    `- **Windows / Linux / 容器端**：同步提供 Windows x64 安装程序（\`One-Person-Lab-${ver}-win-x64.exe\`）、Linux x64 桌面包（\`One-Person-Lab-${ver}-linux-x64.deb\`）及多架构 Docker WebUI 镜像（\`ghcr.io/gaofeng21cn/one-person-lab-webui:${ver}\`）。`,
  ].join('\n');
}

function buildUnifiedStableMechanicalNotes(evidence: ReleaseNotesEvidence): string {
  const ver = evidence.version.replace(/^v/, '');
  const rawChanges = [...evidence.app_commit_subjects, ...evidence.shell_commit_subjects];
  const curatedAll = curateRecordedSubjects(rawChanges);
  const curatedEn = curateRecordedSubjects(rawChanges.filter(english));
  const compareLine = renderUnifiedStableCompareLine(evidence);

  const zhHighlights = curatedAll.shown.length > 0
    ? curatedAll.shown.slice(0, 6).map((s) => `- ${inline(s)}`)
    : ['- 同步更新桌面端工作台、内置领域智能体（MAS、MAG、RCA、Med AutoCast、Book Forge、OPL Meta Agent）与运行时组件。'];

  const visible = [
    `One Person Lab **v${ver}** 同步更新桌面工作台与内置智能体运行时基线，已安装客户端保持本地工作区与会话配置平滑无感升级。`,
    '',
    renderUnifiedStableInstallerGuide(evidence),
    '',
    '## 核心亮点',
    '',
    ...zhHighlights,
    ...(compareLine ? ['', compareLine] : []),
  ].join('\n').trimEnd();

  const zhPopup = [
    `# ${evidence.release_title}`,
    '',
    `One Person Lab **v${ver}** 带来桌面工作台与运行时组件更新，MAS、MAG、RCA、Med AutoCast、Book Forge 与 OPL Meta Agent 等内置智能体会话保持平滑升级。`,
    '',
    '## 核心更新',
    ...zhHighlights.slice(0, 4),
    `- 支持应用内差分升级，或通过 Homebrew 安装标准版（\`${evidence.install_command}\`）与完整版（\`${stableFullCaskCommand}\`）。`,
    ...(evidence.full_changelog_url ? [`完整变更对比：${evidence.full_changelog_url}`] : []),
  ].join('\n');

  const enBullets = curatedEn.shown.length > 0
    ? curatedEn.shown.slice(0, 5).map((s) => `- ${inline(s)}`)
    : ['- Keeps built-in MAS, MAG, RCA, Med AutoCast, Book Forge, and OPL Meta Agent desktop workflows aligned with the latest runtime baseline.'];

  const enPopup = [
    `# ${evidence.release_title}`,
    '',
    `One Person Lab **v${ver}** updates the desktop workbench and runtime baseline while keeping built-in MAS, MAG, RCA, Med AutoCast, Book Forge, and OPL Meta Agent sessions seamless.`,
    '',
    '## Highlights',
    ...enBullets,
    ...(evidence.install_command ? [`- Install or upgrade via Homebrew: \`${evidence.install_command}\` (Standard) or \`${stableFullCaskCommand}\` (Full).`] : []),
    ...(evidence.full_changelog_url ? [`Full Changelog: ${evidence.full_changelog_url}`] : []),
  ].join('\n');

  return `${visible}\n\n<!-- OPL_RELEASE_NOTES:zh-CN\n${zhPopup}\n-->\n<!-- OPL_RELEASE_NOTES:en-US\n${enPopup}\n-->\n\n${mechanicalNotesMarker}\n`;
}

/** Structured, user-friendly deterministic fallback notes grounded strictly in supplied evidence. */
export function buildMechanicalReleaseNotes(evidence: ReleaseNotesEvidence): string {
  if (evidence.channel === 'stable') {
    return buildUnifiedStableMechanicalNotes(evidence);
  }

  const rawChanges = [...evidence.app_commit_subjects, ...evidence.shell_commit_subjects];
  const curatedEn = curateRecordedSubjects(rawChanges.filter(english));
  const curatedAll = curateRecordedSubjects(rawChanges);
  const groupedBullets = (evidence.grouped_changes ?? [])
    .flatMap((bucket) => (bucket.bullets ?? []).filter(english).map((bullet) => ({ title: bucket.title, bullet: inline(bullet) })));

  const highlightLines = groupedBullets.length > 0
    ? groupedBullets.slice(0, 4).map(({ bullet }) => `- ${bullet}`)
    : ['- Delivers the verified desktop workbench and runtime updates recorded below, with direct component comparison links.'];

  const improvedLines = groupedBullets.length > 0
    ? groupedBullets.map(({ title, bullet }) => `- **${inline(title)}**: ${bullet}`)
    : ['- Packaged component updates and recorded engineering changes are summarized in Technical details below.'];

  const technicalBullets = curatedEn.shown.map((value) => '- ' + inline(value));
  const visible = [
    'This release delivers the latest One Person Lab desktop workbench and runtime updates, keeping your built-in research, grant-writing, visual-deliverable, and agent-design workflows ready to use.',
    '',
    '## Highlights',
    ...highlightLines,
    '',
    '## What improved',
    ...improvedLines,
    '',
    '## Compatibility and action required',
    '- Review the channel guidance and linked changes below before installing or testing this pre-release build.',
    '',
    '## Release scope',
    `- ${evidence.release_scope}`,
    '',
    '## OPL agents and runtime payload',
    ...evidence.payload.lines.filter(english),
    '',
    '## Technical details',
    ...(technicalBullets.length > 0 ? technicalBullets : ['- Component comparison links record the exact source diff for this build.']),
    ...(evidence.full_changelog_url ? ['', `Full Changelog: ${evidence.full_changelog_url}`] : []),
  ].join('\n').trimEnd();

  const zh = [
    evidence.release_title,
    '',
    '本预发布版本包含以下桌面端与运行时变更。',
    '',
    '## 核心变更摘要',
    ...(curatedAll.shown.length > 0 ? curatedAll.shown.slice(0, 8).map((v) => '- ' + inline(v)) : ['- 详见下方变更对比链接。']),
    ...(evidence.full_changelog_url ? ['', evidence.full_changelog_url] : []),
  ].join('\n');

  return `${visible}\n\n<!-- OPL_RELEASE_NOTES:en-US\n${evidence.release_title}\n\n${visible}\n-->\n<!-- OPL_RELEASE_NOTES:zh-CN\n${zh}\n-->\n\n${mechanicalNotesMarker}\n`;
}

export function validateMechanicalReleaseNotes(notes: string, evidence: ReleaseNotesEvidence): void {
  const visible = stripLocalizedReleaseNotes(notes);
  const en = extractLocalizedReleaseNotes(notes, 'en-US');
  const zh = extractLocalizedReleaseNotes(notes, 'zh-CN');
  const validTitle = (block: string | null) => Boolean(block && new RegExp(`^#?\\s*${evidence.release_title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(block));
  if (!notes.includes(mechanicalNotesMarker) || !validTitle(en) || !validTitle(zh) || /[\u3400-\u9fff]/.test(en!) || !hasChinese(zh!)) {
    throw new Error('Mechanical release notes lack valid provenance or localized popup blocks.');
  }
  if (evidence.channel === 'stable') {
    if (
      !hasChinese(visible)
      || !hasValidStableChineseOpening(visible)
      || !visible.includes('## 安装包怎么选')
      || !visible.includes('## 核心亮点')
      || (evidence.install_command && !visible.includes(evidence.install_command))
      || (evidence.full_changelog_url && !visible.includes(evidence.full_changelog_url))
    ) {
      throw new Error('Stable mechanical release notes lack Chinese-first user guide sections or exact install/changelog facts.');
    }
    return;
  }
  if (
    !english(visible)
    || !visible.includes(evidence.release_scope)
    || evidence.payload.lines.filter(english).some((line) => !visible.includes(line))
    || (evidence.full_changelog_url && !visible.includes(evidence.full_changelog_url))
  ) {
    throw new Error('Preview/Nightly mechanical release notes lack exact disclosure or localization facts.');
  }
}
