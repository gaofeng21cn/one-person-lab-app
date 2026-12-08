import type { ReleaseNotesEvidence } from '../release-notes.ts';
import { extractLocalizedReleaseNotes, stripLocalizedReleaseNotes } from './markdown-normalization.ts';

export const mechanicalNotesMarker = '<!-- OPL_RELEASE_NOTES_GENERATOR:mechanical -->';
const english = (value: string) => !/[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(value);
const inline = (value: string) => value.replace(/\s+/g, ' ').replaceAll('<', '&lt;').replaceAll('>', '&gt;').trim();
const maxTechnicalBullets = 20;

function curateRecordedSubjects(subjects: string[]): { shown: string[]; omittedCount: number } {
  const unique = [...new Set(subjects.map((s) => s.trim()).filter(Boolean))];
  const nonMerge = unique.filter((s) => !/^Merge (?:pull request|commit|branch)\b/i.test(s));
  const pool = nonMerge.length > 0 ? nonMerge : unique;
  return {
    shown: pool.slice(0, maxTechnicalBullets),
    omittedCount: Math.max(0, pool.length - maxTechnicalBullets),
  };
}

/** Structured, user-friendly deterministic fallback notes grounded strictly in supplied evidence. */
export function buildMechanicalReleaseNotes(evidence: ReleaseNotesEvidence): string {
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

  const installSection = evidence.install_command
    ? [
        '## Install Stable',
        '- **Standard lightweight install or upgrade (Homebrew Cask)**: `' + evidence.install_command + '`',
        '- **Full zero-wait offline installer (Homebrew Cask)**: `brew install --cask gaofeng21cn/one-person-lab/one-person-lab-full`',
        '- Existing desktop users can also upgrade directly from the in-app updater, or download the platform installer assets attached to this release.',
        '',
      ]
    : [];

  const technicalBullets = curatedEn.shown.map((value) => '- ' + inline(value));
  if (curatedEn.omittedCount > 0) {
    technicalBullets.push(`- Plus ${curatedEn.omittedCount} additional commits available in the comparison links below.`);
  }

  const visible = [
    'This release delivers the latest One Person Lab desktop workbench and runtime updates, keeping your built-in research, grant-writing, visual-deliverable, and agent-design workflows ready to use.',
    '',
    '## Highlights',
    ...highlightLines,
    '',
    '## What improved',
    ...improvedLines,
    '',
    ...installSection,
    '## Compatibility and action required',
    '- Existing desktop installations can upgrade through the in-app updater or Homebrew Cask while preserving local workspaces and account sessions. Review the linked changes below if your setup pins custom CLI or runtime overrides.',
    '',
    '## Release scope',
    `- ${evidence.release_scope}`,
    '',
    '## OPL agents and runtime payload',
    ...evidence.payload.lines.filter(english),
    '',
    ...(evidence.family_repo_changes.length
      ? [
          '## OPL family updates',
          ...evidence.family_repo_changes.flatMap((change) => [
            `- **${inline(change.label)}**${change.compare_url ? ': [Compare changes](' + change.compare_url + ')' : ''}`,
            ...curateRecordedSubjects(change.change_subjects.filter(english)).shown.slice(0, 5).map((value) => '  - ' + inline(value)),
          ]),
          '',
        ]
      : []),
    '## Technical details',
    ...(technicalBullets.length > 0 ? technicalBullets : ['- Component comparison links above record the exact source diff for this release.']),
    ...(evidence.full_changelog_url ? ['', `Full Changelog: ${evidence.full_changelog_url}`] : []),
  ].join('\n').trimEnd();

  const zhInstallLines = evidence.install_command
    ? [
        '- **已安装桌面端用户**：直接在应用内通过自动更新器无感升级，本地工作区与会话配置完整保留。',
        '- **标准轻量版（Homebrew）**：`' + evidence.install_command + '`',
        '- **完整离线版（推荐新电脑开箱即用）**：`brew install --cask gaofeng21cn/one-person-lab/one-person-lab-full`（或前往发布页下载 Full DMG / Windows / Linux 安装包）',
      ]
    : ['- 请按当前通道说明完成安装或更新，升级前可核对下方变更对比链接。'];

  const zhChanges = curatedAll.shown.slice(0, 8).map((value) => '- ' + inline(value));
  if (curatedAll.shown.length > 8 || curatedAll.omittedCount > 0) {
    zhChanges.push(`- 其余 ${Math.max(0, curatedAll.shown.length - 8) + curatedAll.omittedCount} 项提交详见下方完整变更链接。`);
  }

  const zh = [
    evidence.release_title,
    '',
    '本版本带来 One Person Lab 桌面工作台与运行时组件更新，内置智能体与本地工作区配置保持平滑升级。',
    '',
    '## 安装与升级指南',
    ...zhInstallLines,
    '',
    '## 核心变更摘要',
    ...(zhChanges.length > 0 ? zhChanges : ['- 详见下方各组件完整变更对比链接。']),
    '',
    '## 组件与版本溯源',
    ...evidence.payload.lines.map(inline),
    ...evidence.family_repo_changes.map((change) => `- ${inline(change.label)}${change.compare_url ? ': ' + change.compare_url : ''}`),
    ...(evidence.full_changelog_url ? [`完整变更对比：${evidence.full_changelog_url}`] : []),
  ].join('\n');

  return `${visible}\n\n<!-- OPL_RELEASE_NOTES:en-US\n${evidence.release_title}\n\n${visible}\n-->\n<!-- OPL_RELEASE_NOTES:zh-CN\n${zh}\n-->\n\n${mechanicalNotesMarker}\n`;
}

export function validateMechanicalReleaseNotes(notes: string, evidence: ReleaseNotesEvidence): void {
  const visible = stripLocalizedReleaseNotes(notes);
  const en = extractLocalizedReleaseNotes(notes, 'en-US');
  const zh = extractLocalizedReleaseNotes(notes, 'zh-CN');
  if (
    !notes.includes(mechanicalNotesMarker)
    || !english(visible)
    || !en?.startsWith(evidence.release_title)
    || !zh?.startsWith(evidence.release_title)
    || (evidence.install_command && !visible.includes(evidence.install_command))
    || !visible.includes(evidence.release_scope)
    || evidence.payload.lines.filter(english).some((line) => !visible.includes(line))
    || (evidence.full_changelog_url && !visible.includes(evidence.full_changelog_url))
  ) {
    throw new Error('Mechanical release notes lack exact disclosure or localization facts.');
  }
}
