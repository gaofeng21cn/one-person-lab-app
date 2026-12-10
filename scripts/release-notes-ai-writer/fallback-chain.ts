import type { ReleaseNotesEvidence } from '../release-notes/types.ts';
import { writeWithReleaseNoteFallback, type WriterOptions } from '../release-note-writer-chain.ts';
import { buildAiReleaseNotesPrompt, compactArray } from './evidence-shaping.ts';
import {
  escapeRegExp,
  extractLocalizedReleaseNotes,
  extractMarkdown,
  hasValidStableChineseOpening,
  stripLocalizedReleaseNotes,
  stripVisibleReleaseTitle,
} from './markdown-normalization.ts';
import { markAiGeneratedReleaseNotes } from './provider-transport.ts';
import {
  buildMechanicalReleaseNotes,
  mechanicalNotesMarker,
  renderUnifiedStableCompareLine,
  renderUnifiedStableInstallerGuide,
  stableFullCaskCommand,
  validateMechanicalReleaseNotes,
} from './mechanical.ts';

const hasChinese = (value: string) => /[\u4e00-\u9fff]/.test(value);

export function buildUnifiedStableChinesePrompt(evidence: ReleaseNotesEvidence): string {
  const ver = evidence.version.replace(/^v/, '');
  const stdCmd = evidence.install_command || 'brew install --cask gaofeng21cn/one-person-lab/one-person-lab';
  const compactEvidence = {
    version: ver,
    release_title: evidence.release_title,
    current_tag: evidence.current_tag,
    previous_tag: evidence.previous_tag,
    ...(evidence.maintainer_summary ? { maintainer_summary: evidence.maintainer_summary } : {}),
    install_command: stdCmd,
    full_cask_command: stableFullCaskCommand,
    include_full_package: evidence.payload.include_full_package,
    grouped_changes: evidence.grouped_changes,
    app_commit_subjects: compactArray(evidence.app_commit_subjects, 16),
    shell_commit_subjects: compactArray(evidence.shell_commit_subjects, 16),
    family_repo_changes: compactArray(evidence.family_repo_changes, 8).map((c) => ({
      label: c.label,
      compare_url: c.compare_url,
      change_subjects: compactArray(c.change_subjects, 5),
    })),
    full_changelog_url: evidence.full_changelog_url,
  };

  return [
    `你是 One Person Lab 旗舰桌面产品的发布说明主笔。请严格基于下方 JSON 真实证据，为 **${evidence.release_title}** 撰写与全系 OPL 软件风格高度统一的“中文优先、面向终端用户”的 GitHub Release Notes，并在末尾附带应用内更新弹窗所需的双语 HTML 注释块。`,
    '',
    '严格格式与写作规范：',
    `1. GitHub 页面顶部已渲染大标题 ${evidence.release_title}，公开可见正文开头【不要】重复输出 \`# ${evidence.release_title}\` 标题。`,
    '2. 公开可见正文必须使用自然、亲切、专业的**简体中文**，依次包含以下四个部分：',
    '   - **首段一句话版本定位**（直接用简体中文说明本版本为用户带来的核心体验提升或工作流改进，不堆砌 CI、SHA、gate、contract 等内部工程黑话；如果输入中包含 `maintainer_summary`（哪怕其原文为英文），必须将其要点自然消化并转写进中文首段或核心亮点，严禁在公开正文开头原样照抄或直接前置英文句子）。',
    '   - **`## 安装包怎么选（新手指南）`**：清晰引导不同用户选包——',
    `     * 全新电脑 / 零等待开箱即用：下载 \`One-Person-Lab-Full-${ver}-mac-arm64.dmg\`（内嵌 Python、Node.js、uv、OfficeCLI、MinerU、双引擎离线种子与内置智能体）。`,
    `     * 日常轻量安装或已安装用户升级：下载 \`One-Person-Lab-${ver}-mac-arm64.dmg\`（支持应用内自动差分升级）。`,
    `     * Homebrew 一键安装：标准版 \`${stdCmd}\`，完整版 \`${stableFullCaskCommand}\`。`,
    `     * Windows / Linux / 容器端：说明 \`One-Person-Lab-${ver}-win-x64.exe\`、\`One-Person-Lab-${ver}-linux-x64.deb\` 与 \`ghcr.io/gaofeng21cn/one-person-lab-webui:${ver}\`。`,
    '   - **`## 核心亮点`**：提炼 3～5 条无序列表（`- **用户可感知能力或体验主题**：具体收益说明`），100% 基于给定提交事实，严禁编造未出现的特性，严禁倾倒原始英文 git commit 列表或裸 40 位 SHA。',
    '   - **`**完整变更记录**`**：单行简洁可点击的组件 `compare` 链接。',
    '3. 在公开中文正文结束后，必须在末尾紧跟以下两个隐藏本地化注释块（供应用内更新弹窗读取，块内第一行必须保留 `# ' + evidence.release_title + '`）：',
    '<!-- OPL_RELEASE_NOTES:zh-CN',
    `# ${evidence.release_title}`,
    '<3～4 条精炼中文更新摘要，适合应用内弹窗阅读>',
    '-->',
    '<!-- OPL_RELEASE_NOTES:en-US',
    `# ${evidence.release_title}`,
    '<Idiomatic English summary for the in-app update dialog, with no Chinese characters>',
    '-->',
    '4. 只输出 Markdown 原文，不要用 ```markdown 代码块包裹。',
    '',
    'release_evidence:',
    JSON.stringify(compactEvidence, null, 2),
  ].join('\n');
}

function validPopupTitle(block: string | null, releaseTitle: string): boolean {
  if (!block) return false;
  return new RegExp(`^#?\\s*${escapeRegExp(releaseTitle)}(?:\\s|$)`).test(block.trim());
}

function bindUnifiedStableChineseFacts(content: string, evidence: ReleaseNotesEvidence): string {
  const markdown = extractMarkdown(content);
  const zh = extractLocalizedReleaseNotes(markdown, 'zh-CN');
  const en = extractLocalizedReleaseNotes(markdown, 'en-US');
  if (!validPopupTitle(zh, evidence.release_title) || !validPopupTitle(en, evidence.release_title)
    || !hasChinese(zh!) || /[\u3400-\u9fff]/.test(en!)) {
    throw new Error('Writer response lacks valid bilingual popup locale blocks.');
  }

  let visible = stripVisibleReleaseTitle(stripLocalizedReleaseNotes(markdown), evidence).trim();
  if (!visible || !hasChinese(visible)) {
    throw new Error('Stable public release notes must be written in Simplified Chinese.');
  }
  if (!hasValidStableChineseOpening(visible)) {
    throw new Error('Stable public release notes must open with a Simplified Chinese summary paragraph.');
  }
  if (/chore:\s*prepare|Automatically written prose is unavailable|自动文字整理不可用/i.test(visible)) {
    throw new Error('Stable public release notes contain forbidden boilerplate or noise.');
  }
  const visibleWithoutLinks = visible.replace(/https?:\/\/\S+/g, '');
  if (/\b[0-9a-f]{40}\b/i.test(visibleWithoutLinks)) {
    throw new Error('Stable public release notes leaked a raw 40-char Git SHA outside URLs.');
  }

  if (!visible.includes('## 安装包怎么选')) {
    const idx = visible.indexOf('## 核心亮点');
    const guide = renderUnifiedStableInstallerGuide(evidence);
    visible = idx >= 0
      ? `${visible.slice(0, idx).trimEnd()}\n\n${guide}\n\n${visible.slice(idx)}`
      : `${visible}\n\n${guide}`;
  } else if (evidence.install_command && !visible.includes(evidence.install_command)) {
    visible += `\n\n- Homebrew 标准版安装：\`${evidence.install_command}\`（完整版：\`${stableFullCaskCommand}\`）`;
  }

  if (!visible.includes('## 核心亮点')) {
    if (visible.includes('## 更新亮点')) {
      visible = visible.replace('## 更新亮点', '## 核心亮点');
    } else {
      throw new Error('Stable public release notes are missing ## 核心亮点.');
    }
  }

  const compareLine = renderUnifiedStableCompareLine(evidence);
  if (compareLine && (!evidence.full_changelog_url || !visible.includes(evidence.full_changelog_url))) {
    visible = `${visible.trimEnd()}\n\n${compareLine}`;
  }

  return `${visible.trimEnd()}\n\n<!-- OPL_RELEASE_NOTES:zh-CN\n${zh!.trim()}\n-->\n<!-- OPL_RELEASE_NOTES:en-US\n${en!.trim()}\n-->\n`;
}

/** Legacy English binding retained for Preview & Nightly channels. */
function bindPreviewOrNightlyFacts(content: string, evidence: ReleaseNotesEvidence) {
  const markdown = extractMarkdown(content);
  const en = extractLocalizedReleaseNotes(markdown, 'en-US');
  const zh = extractLocalizedReleaseNotes(markdown, 'zh-CN');
  if (!validPopupTitle(en, evidence.release_title) || !validPopupTitle(zh, evidence.release_title)
    || /[\u3400-\u9fff]/.test(en!) || !hasChinese(zh!)) {
    throw new Error('Writer response lacks valid locale blocks.');
  }
  let visible = stripVisibleReleaseTitle(stripLocalizedReleaseNotes(markdown), evidence).trimEnd();
  if (!visible || /[\u3400-\u9fff]/.test(visible)) throw new Error('Invalid public writer language.');
  if (evidence.install_command && !visible.includes(evidence.install_command)) {
    visible += `\n\n## Install Stable\n\n\`${evidence.install_command}\`\n`;
  }
  if (!visible.includes(evidence.release_scope)) visible += `\n\n## Release scope\n\n- ${evidence.release_scope}\n`;
  const facts = [...evidence.payload.lines, ...(evidence.full_changelog_url ? [evidence.full_changelog_url] : [])]
    .filter((fact) => !visible.includes(fact));
  if (facts.length) visible += '\n\n## Technical details\n\n' + facts.join('\n');
  return `${visible}\n\n<!-- OPL_RELEASE_NOTES:en-US\n${evidence.release_title}\n\n${visible}\n-->\n<!-- OPL_RELEASE_NOTES:zh-CN\n${zh!.trim()}\n-->\n`;
}

export function validatePreparedReleaseNotes(notes: string, evidence: ReleaseNotesEvidence) {
  if (notes.includes(mechanicalNotesMarker)) {
    validateMechanicalReleaseNotes(notes, evidence);
    return;
  }
  const visible = stripLocalizedReleaseNotes(notes);
  const en = extractLocalizedReleaseNotes(notes, 'en-US');
  const zh = extractLocalizedReleaseNotes(notes, 'zh-CN');
  if (!visible.trim() || !validPopupTitle(en, evidence.release_title) || /[\u3400-\u9fff]/.test(en!)
    || !validPopupTitle(zh, evidence.release_title) || !hasChinese(zh!)) {
    throw new Error('Prepared release notes lack valid localized popup blocks.');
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
      throw new Error('Prepared Stable release notes lack Chinese-first user guide sections or exact install/changelog facts.');
    }
    return;
  }
  if (
    /[\u3400-\u9fff]/.test(visible)
    || !visible.includes(evidence.release_scope)
    || evidence.payload.lines.some((line) => !visible.includes(line))
    || (evidence.full_changelog_url && !visible.includes(evidence.full_changelog_url))
  ) {
    throw new Error('Prepared Preview/Nightly release notes lack exact disclosure or valid locale blocks.');
  }
}

export async function buildFallbackReleaseNotes(evidence: ReleaseNotesEvidence, options: WriterOptions = {}) {
  const prompt = evidence.channel === 'stable'
    ? buildUnifiedStableChinesePrompt(evidence)
    : buildAiReleaseNotesPrompt(evidence);
  const bind = evidence.channel === 'stable'
    ? bindUnifiedStableChineseFacts
    : bindPreviewOrNightlyFacts;

  const result = await writeWithReleaseNoteFallback(
    prompt,
    (content) => {
      if (content.includes(mechanicalNotesMarker)) throw new Error('Model output uses reserved provenance.');
      const notes = markAiGeneratedReleaseNotes(bind(content, evidence));
      validatePreparedReleaseNotes(notes, evidence);
      return notes;
    },
    () => buildMechanicalReleaseNotes(evidence),
    options,
  );
  validatePreparedReleaseNotes(result.value, evidence);
  return { notes: result.value, writer: result.writer };
}
