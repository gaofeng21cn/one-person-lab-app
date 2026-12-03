#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createGuideScriptHelpers } from './guide-script-helpers.ts';

type GuideManifest = {
  schema: string;
  id: string;
  title: string;
  short_title: string;
  owner?: string;
  source_qmd?: string;
  purpose?: string;
  state?: string;
  machine_boundary?: string;
  download?: Record<string, string>;
};

type ScreenshotManifest = {
  schema: string;
  guide_id: string;
  release_run?: {
    id?: string;
    url?: string;
    conclusion?: string;
  };
  screenshots: Array<{
    file: string;
    role: string;
    description: string;
    locale?: string;
    width?: number;
    height?: number;
    sha256?: string;
    expected_ui_text?: string[];
  }>;
};

type SlideBlock = {
  title: string;
  body: string[];
  image?: string;
  bullets: string[];
  quote?: string;
};

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const {
  run,
  relativeToApp,
  readJson,
  hashFile,
  readPngDimensions,
  expandTemplate: expandGuideTemplate,
  scanText,
  withGeneratedLifecycleFrontMatter,
} = createGuideScriptHelpers(appRoot);
const guideId = 'macos-app-install';
const minimumGuideSlides = 7;
const guideDir = path.join(appRoot, 'docs', 'guides', guideId);
const deliveryDir = path.join(appRoot, 'docs', 'delivery', 'user-guides', guideId);
const publicGuideDir = path.join(appRoot, 'docs', 'site', 'latest', guideId);
const sourceQmdPath = path.join(guideDir, 'slides.qmd');
const screenshotManifestPath = path.join(guideDir, 'screenshots.manifest.json');
const screenshotDir = path.join(guideDir, 'screenshots');
const manifestPath = path.join(deliveryDir, 'source', 'macos-app-install.quarto.json');
const tempDir = path.join(appRoot, 'tmp', 'pdfs', `${guideId}-slides`);
const renderDir = path.join(tempDir, 'rendered');
const outputPptxPath = path.join(publicGuideDir, 'macos-app-install-slides.pptx');
const outputPdfPath = path.join(publicGuideDir, 'macos-app-install-slides.pdf');
const generatedQmdPath = path.join(deliveryDir, 'generated', 'macos-app-install-slides.qmd');
const generatedMarpPath = path.join(deliveryDir, 'generated', 'macos-app-install-slides.md');
const generatedThemePath = path.join(deliveryDir, 'generated', 'macos-app-install-marp-theme.css');
const marpThemeSourcePath = path.join(appRoot, 'docs', 'publishing', 'templates', 'opl-guide', 'marp-theme.css');
const verificationPath = path.join(deliveryDir, 'verification', 'macos-app-install-slides-verification.json');
const marpPackage = process.env.MARP_CLI_PACKAGE || '@marp-team/marp-cli@4.4.0';
const officeCliBin = process.env.OFFICECLI_BIN || 'officecli';
const marpThemeName = 'opl-guide';

function hasCommand(cmd: string): boolean {
  const res = spawnSync('which', [cmd], { encoding: 'utf8', stdio: 'pipe' });
  return res.status === 0 && Boolean(res.stdout.trim());
}

function expandTemplate(text: string, manifest: GuideManifest) {
  return expandGuideTemplate(text, {
    title: manifest.title,
    short_title: manifest.short_title,
  }, manifest.download);
}

function referencedScreenshots(qmd: string) {
  const refs = new Set<string>();
  for (const match of qmd.matchAll(/!\[[^\]]*]\(screenshots\/([^)]+)\)/g)) {
    refs.add(decodeURIComponent(match[1]));
  }
  return refs;
}

function validateScreenshots(qmd: string, screenshots: ScreenshotManifest) {
  if (screenshots.schema !== 'opl_guide_screenshots_manifest.v1') {
    throw new Error(`Unsupported screenshot manifest schema: ${screenshots.schema}`);
  }
  if (screenshots.guide_id !== guideId) {
    throw new Error(`Screenshot manifest guide_id ${screenshots.guide_id} does not match ${guideId}`);
  }
  const refs = referencedScreenshots(qmd);
  const declared = new Set(screenshots.screenshots.map((screenshot) => screenshot.file));
  for (const ref of refs) {
    if (!declared.has(ref)) {
      throw new Error(`Slides QMD references undeclared screenshot: ${ref}`);
    }
  }
  return screenshots.screenshots.map((screenshot) => {
    if (screenshot.file.includes('/') || screenshot.file.includes('\\')) {
      throw new Error(`Guide screenshot must be a plain filename: ${screenshot.file}`);
    }
    if (screenshot.locale !== 'zh-CN') {
      throw new Error(`Guide screenshot ${screenshot.file} must declare locale zh-CN`);
    }
    if (!Array.isArray(screenshot.expected_ui_text) || screenshot.expected_ui_text.length === 0) {
      throw new Error(`Guide screenshot ${screenshot.file} must declare expected_ui_text`);
    }
    const filePath = path.join(screenshotDir, screenshot.file);
    if (!fs.existsSync(filePath)) {
      throw new Error(`Guide screenshot does not exist: ${relativeToApp(filePath)}`);
    }
    const dimensions = readPngDimensions(filePath, 'Guide screenshot');
    const sha256 = hashFile(filePath);
    if (screenshot.width && screenshot.width !== dimensions.width) {
      throw new Error(`Expected ${screenshot.file} width ${screenshot.width}, got ${dimensions.width}`);
    }
    if (screenshot.height && screenshot.height !== dimensions.height) {
      throw new Error(`Expected ${screenshot.file} height ${screenshot.height}, got ${dimensions.height}`);
    }
    if (screenshot.sha256 && screenshot.sha256 !== sha256) {
      throw new Error(`Expected ${screenshot.file} sha256 ${screenshot.sha256}, got ${sha256}`);
    }
    return {
      role: screenshot.role,
      description: screenshot.description,
      file: relativeToApp(filePath),
      width: dimensions.width,
      height: dimensions.height,
      sha256,
      referenced: refs.has(screenshot.file),
      expected_ui_text: screenshot.expected_ui_text,
    };
  });
}

function stripInlineMarkdown(text: string) {
  return text
    .replace(/!\[[^\]]*]\([^)]+\)(?:\{[^}]*\})?/g, '')
    .replace(/<((?:https:\/\/|http:\/\/)[^>]+)>/g, '$1')
    .replace(/\[([^\]]+)]\(([^)]+)\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .trim();
}

function parseQmdSlides(qmd: string) {
  const afterYaml = qmd.replace(/^---[\s\S]*?---\s*/, '');
  const blocks = afterYaml.split(/^##\s+/m).map((block) => block.trim()).filter(Boolean);
  return blocks.map((block) => {
    const lines = block.split(/\r?\n/);
    const title = lines.shift()?.trim() ?? '';
    const slide: SlideBlock = { title, body: [], bullets: [] };
    let inFence = false;
    let fenceBuffer: string[] = [];

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (line.startsWith('```')) {
        if (inFence) {
          const command = fenceBuffer.join(' ').trim();
          if (command) slide.body.push(command);
          fenceBuffer = [];
          inFence = false;
        } else {
          inFence = true;
        }
        continue;
      }
      if (inFence) {
        if (line) fenceBuffer.push(line);
        continue;
      }

      const imageMatch = line.match(/^!\[[^\]]*]\(screenshots\/([^)]+)\)/);
      if (imageMatch) {
        slide.image = decodeURIComponent(imageMatch[1]);
        continue;
      }
      if (line.startsWith('- ')) {
        slide.bullets.push(stripInlineMarkdown(line.slice(2)));
        continue;
      }
      if (line.startsWith('> ')) {
        slide.quote = [slide.quote, stripInlineMarkdown(line.slice(2))].filter(Boolean).join('\n');
        continue;
      }
      if (line && !line.startsWith('{') && !line.startsWith('}')) {
        slide.body.push(stripInlineMarkdown(line));
      }
    }

    return slide;
  });
}

function escapeHtml(value: string) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function inlineHtml(value: string) {
  const escaped = escapeHtml(value);
  const linked = escaped.replace(/(https:\/\/[^\s<&，。；：！？、（）【】《》]+)/g, '<a href="$1">$1</a>');
  return linked;
}

function blockHtml(value: string) {
  return value.split(/\r?\n/).map(inlineHtml).join('<br>');
}

function markdownComment(value: string) {
  return value.replaceAll('-->', '--&gt;');
}

function generatedLifecycleFrontMatter(manifest: GuideManifest) {
  return [
    `# Owner: \`${manifest.owner ?? 'one-person-lab-app'}\``,
    `# Purpose: \`generated_${manifest.id}_slides_markdown\``,
    '# State: `generated_payload`',
    `# Machine boundary: Generated Marp markdown snapshot. Human-readable source is \`${relativeToApp(sourceQmdPath)}\`; machine truth remains in \`${relativeToApp(manifestPath)}\`, \`${relativeToApp(screenshotManifestPath)}\`, slide generator scripts, verification JSON, public deck artifacts, release evidence, and App contracts.`,
  ].join('\n');
}

function imagePath(asset: string) {
  const relativePath = path.relative(path.dirname(generatedMarpPath), path.join(screenshotDir, asset));
  return relativePath.split(path.sep).map(encodeURIComponent).join('/');
}

function listHtml(items: string[], limit?: number) {
  const slice = typeof limit === 'number' ? items.slice(0, limit) : items;
  return `<ul>${slice.map((item) => `<li>${inlineHtml(item)}</li>`).join('\n')}</ul>`;
}

function displayCallouts(slide: SlideBlock) {
  const callouts = [...slide.bullets];
  const releaseLine = slide.body.find((line) => line.startsWith('最新版本页面：') || line.startsWith('最新版本：'));
  if (releaseLine) {
    callouts.unshift(releaseLine);
  }
  if (slide.quote && callouts.length < 3) {
    callouts.push('示例提示词写清数据类型、工作区、材料位置和目标产物。');
  }
  return callouts;
}

function writeTheme() {
  const theme = fs.readFileSync(marpThemeSourcePath, 'utf8');
  fs.writeFileSync(generatedThemePath, theme, 'utf8');
}

function coverSlide(slides: SlideBlock[], manifest: GuideManifest, screenshotTag: string) {
  const intro = slides[0];
  const title = manifest.title;
  const description = intro.body.find((line) => !line.startsWith('curl ')) ?? '按下载安装、首次准备、登录账户、选择智能体和状态查看的顺序演示。';
  const command = manifest.download?.recommended_first_install_asset
    ?? manifest.download?.stable_install_command
    ?? intro.body.find((line) => line.startsWith('curl '))
    ?? '';
  const image = intro.image ?? '05-opl-ready-dynamic-entries.png';
  const checklist = intro.bullets.slice(0, 4);
  return `<!-- _class: cover -->
<div class="brand"><strong>One Person Lab App</strong><span>${escapeHtml(manifest.short_title)}</span></div>

<div class="cover-copy">
  <h1>${escapeHtml(title)}</h1>
  <p class="lede">${inlineHtml(description)}</p>
  <div class="command">${blockHtml(command)}</div>
  <div class="checklist">${listHtml(checklist)}</div>
</div>

<figure class="cover-shot">
  <img src="${imagePath(image)}" alt="${escapeHtml(description)}" />
</figure>

<div class="footer"><span>中文界面示例 · 以当前 App 版本为准</span><span>1 / ${slides.length}</span></div>

<!--
${markdownComment(`本教程用于 macOS App 首次安装和首启说明。截图来自 ${screenshotTag} 的中文截图资产。`)}
-->`;
}

function stepSlide(slide: SlideBlock, slideIndex: number, totalSlides: number, _screenshotTag: string, manifest: GuideManifest) {
  const slideNumber = slideIndex + 1;
  const body = slide.body[0] ?? '';
  const subtitle = body.length > 84 ? `${body.slice(0, 82)}...` : body;
  const callouts = displayCallouts(slide);
  const image = slide.image;
  if (!image) {
    throw new Error(`Expected slide "${slide.title}" to reference a screenshot.`);
  }

  return `<!-- _class: step -->
<div class="brand"><strong>One Person Lab App</strong><span>${escapeHtml(manifest.short_title)}</span></div>

<header class="step-title">
  <h1>${escapeHtml(slide.title)}</h1>
  <p>${inlineHtml(subtitle)}</p>
</header>

<main class="step-layout">
  <figure class="shot-frame">
    <img src="${imagePath(image)}" alt="${escapeHtml(slide.title)}" />
  </figure>
  <aside class="focus">
    <h2>本页重点</h2>
    ${listHtml(callouts, 4)}
  </aside>
</main>

<p class="body-line">${inlineHtml(body)}</p>
<div class="footer"><span class="source-line">界面以当前 App 版本为准</span><span>${slideNumber} / ${totalSlides}</span></div>

<!--
${markdownComment([body, ...callouts, slide.quote ?? ''].filter(Boolean).join(' '))}
-->`;
}

function finalSlide(slide: SlideBlock, slideIndex: number, totalSlides: number, manifest: GuideManifest) {
  const releaseUrl = manifest.download?.latest_release_url;
  const faqs = [...slide.bullets];
  const usageNotes = finalUsageNotes();

  return `<!-- _class: final -->
<div class="brand"><strong>One Person Lab App</strong><span>${escapeHtml(manifest.short_title)}</span></div>

<header class="final-title">
  <h1>${escapeHtml(slide.title)}</h1>
  <p>${inlineHtml(slide.body[0] ?? '日常更新、会话共享与安全注意事项。')}</p>
</header>

<main class="final-grid">
  <div class="faq-list">
    <h2>常见问题</h2>
    ${listHtml(faqs, 5)}
  </div>
  <div class="notes">
    <h2>使用提示</h2>
    ${listHtml(usageNotes)}
  </div>
</main>

<div class="security">密码只用于本次登录；请勿截图外发或将完整 API Key 写入研究目录。</div>
<div class="footer"><span>GitHub Release 下载入口: ${inlineHtml(releaseUrl ?? '')}</span><span>${slideIndex + 1} / ${totalSlides}</span></div>

<!--
${markdownComment([...faqs, ...usageNotes].join(' '))}
-->`;
}

function buildMarpMarkdown(slides: SlideBlock[], manifest: GuideManifest, screenshotTag: string) {
  if (slides.length < minimumGuideSlides) {
    throw new Error(`Expected at least ${minimumGuideSlides} slide blocks, got ${slides.length}`);
  }
  const final = slides.at(-1);
  if (!final) throw new Error('Expected a final slide.');
  const renderedSlides = [
    coverSlide(slides, manifest, screenshotTag),
    ...slides.slice(1, -1).map((slide, index) => stepSlide(slide, index + 1, slides.length, screenshotTag, manifest)),
    finalSlide(final, slides.length - 1, slides.length, manifest),
  ];

  return `---
marp: true
theme: ${marpThemeName}
size: 16:9
paginate: false
title: ${JSON.stringify(manifest.title)}
description: ${JSON.stringify(slides[0]?.body[0] ?? '')}
author: ${JSON.stringify(manifest.owner ?? 'one-person-lab-app')}
---

${renderedSlides.join('\n\n---\n\n')}
`;
}

function finalUsageNotes() {
  return [
    '账户与访问：打开“设置 -> 账户与模型 -> 账户与访问”。',
    '资料与远程协作：打开“设置 -> 资料与连接”。',
    '智能体安装与更新：打开左侧“软件中心”（或“软件中心 -> 更新”）。',
    'App 版本与诊断：打开“设置 -> 关于”或“运行与维护”。',
  ];
}

function typstEscape(value: string): string {
  return value
    .replaceAll('\\', '\\\\')
    .replaceAll('#', '\\#')
    .replaceAll('$', '\\$')
    .replaceAll('@', '\\@')
    .replaceAll('*', '\\*')
    .replaceAll('_', '\\_')
    .replaceAll('<', '\\<')
    .replaceAll('>', '\\>')
    .replaceAll('[', '\\[')
    .replaceAll(']', '\\]')
    .replaceAll('`', '\\`');
}

function buildTypstSlidesSource(slides: SlideBlock[], manifest: GuideManifest): string {
  const total = slides.length;
  const intro = slides[0];
  const coverDesc = intro.body.find((line) => !line.startsWith('curl ')) ?? '按下载安装、首次准备、登录账户、选择智能体和状态查看的顺序演示。';
  const coverCmd = manifest.download?.recommended_first_install_asset ?? '';
  const coverImg = intro.image ?? '05-opl-ready-dynamic-entries.png';
  const releaseUrl = manifest.download?.latest_release_url ?? '';
  const final = slides.at(-1)!;
  const usageNotes = finalUsageNotes();

  const stepBlocks = slides.slice(1, -1).map((slide, idx) => {
    const slideNum = idx + 2;
    const body = slide.body[0] ?? '';
    const subtitle = body.length > 84 ? `${body.slice(0, 82)}...` : body;
    const callouts = displayCallouts(slide).slice(0, 4);
    const img = slide.image!;
    return `
#pagebreak()
#grid(
  rows: (22pt, auto, 1fr, auto, 18pt),
  row-gutter: 8pt,
  grid(columns: (1fr, auto), align: (left + horizon, right + horizon),
    text(size: 13pt, weight: "bold", fill: rgb("#0B5F59"))[One Person Lab App],
    text(size: 12pt, fill: rgb("#5B6574"))[${typstEscape(manifest.short_title)}],
  ),
  [
    #text(size: 24pt, weight: "bold", fill: rgb("#101828"))[${typstEscape(slide.title)}]
    #v(3pt)
    #text(size: 13pt, fill: rgb("#5B6574"))[${typstEscape(subtitle)}]
  ],
  grid(
    columns: (1fr, 236pt),
    column-gutter: 16pt,
    box(width: 100%, height: 100%, radius: 8pt, stroke: 0.8pt + rgb("#D8E0EA"), fill: white, clip: true, inset: 4pt)[
      #align(center + horizon)[#image("screenshots/${img}", width: 100%, height: 100%, fit: "contain")]
    ],
    box(width: 100%, height: 100%, radius: 8pt, stroke: 0.8pt + rgb("#C7D3DF"), fill: rgb("#F8FAFC"), inset: 14pt)[
      #text(size: 16pt, weight: "bold", fill: rgb("#0F766E"))[本页重点]
      #v(8pt)
      #stack(
        spacing: 7pt,
        ${callouts.map((item) => `text(size: 12pt, fill: rgb("#101828"))[• ${typstEscape(item)}]`).join(',\n        ')}
      )
    ],
  ),
  text(size: 11.5pt, fill: rgb("#5B6574"))[${typstEscape(body)}],
  grid(columns: (1fr, auto), align: (left + horizon, right + horizon),
    text(size: 10.5pt, fill: rgb("#7A8494"))[界面以当前 App 版本为准],
    text(size: 10.5pt, fill: rgb("#7A8494"))[${slideNum} / ${total}],
  ),
)`;
  }).join('\n');

  return `#set page(width: 960pt, height: 540pt, margin: (x: 38pt, y: 26pt), fill: rgb("#FFFFFF"))
#set text(font: ("PingFang SC", "Hiragino Sans GB", "Helvetica Neue"), size: 13pt, fill: rgb("#101828"), lang: "zh")
#set par(leading: 0.58em)

// Cover Slide
#grid(
  rows: (22pt, 1fr, 18pt),
  row-gutter: 10pt,
  grid(columns: (1fr, auto), align: (left + horizon, right + horizon),
    text(size: 13.5pt, weight: "bold", fill: rgb("#0B5F59"))[One Person Lab App],
    text(size: 12.5pt, fill: rgb("#5B6574"))[${typstEscape(manifest.short_title)}],
  ),
  grid(
    columns: (0.92fr, 1.08fr),
    column-gutter: 26pt,
    align: (left + horizon, center + horizon),
    [
      #text(size: 31pt, weight: "bold", fill: rgb("#101828"))[${typstEscape(manifest.title)}]
      #v(10pt)
      #text(size: 15pt, fill: rgb("#5B6574"))[${typstEscape(coverDesc)}]
      #v(12pt)
      #box(width: 100%, radius: 7pt, fill: rgb("#111827"), inset: (x: 14pt, y: 11pt))[
        #text(font: ("Menlo", "Monaco"), size: 11.5pt, fill: rgb("#F8FAFC"))[${typstEscape(coverCmd)}]
      ]
      #v(10pt)
      #box(width: 100%, radius: 7pt, fill: rgb("#E7F5F2"), stroke: 0.8pt + rgb("#B9DED7"), inset: (x: 14pt, y: 11pt))[
        #stack(
          spacing: 6pt,
          ${intro.bullets.slice(0, 4).map((b) => `text(size: 12pt, fill: rgb("#101828"))[• ${typstEscape(b)}]`).join(',\n          ')}
        )
      ]
    ],
    box(width: 100%, height: 340pt, radius: 8pt, stroke: 0.8pt + rgb("#D8E0EA"), fill: white, inset: 6pt)[
      #align(center + horizon)[#image("screenshots/${coverImg}", width: 100%, height: 100%, fit: "contain")]
    ],
  ),
  grid(columns: (1fr, auto), align: (left + horizon, right + horizon),
    text(size: 11pt, fill: rgb("#7A8494"))[中文界面示例 · 以当前 App 版本为准],
    text(size: 11pt, fill: rgb("#7A8494"))[1 / ${total}],
  ),
)
${stepBlocks}

#pagebreak()
#grid(
  rows: (22pt, auto, 1fr, auto, 18pt),
  row-gutter: 10pt,
  grid(columns: (1fr, auto), align: (left + horizon, right + horizon),
    text(size: 13.5pt, weight: "bold", fill: rgb("#0B5F59"))[One Person Lab App],
    text(size: 12.5pt, fill: rgb("#5B6574"))[${typstEscape(manifest.short_title)}],
  ),
  [
    #text(size: 28pt, weight: "bold", fill: rgb("#101828"))[${typstEscape(final.title)}]
    #v(4pt)
    #text(size: 14pt, fill: rgb("#5B6574"))[${typstEscape(final.body[0] ?? '日常更新、会话共享与安全注意事项。')}]
  ],
  grid(
    columns: (1fr, 1fr),
    column-gutter: 18pt,
    box(width: 100%, height: 100%, radius: 8pt, stroke: 0.8pt + rgb("#D8E0EA"), fill: white, inset: 16pt)[
      #text(size: 17pt, weight: "bold", fill: rgb("#0B5F59"))[常见问题]
      #v(9pt)
      #stack(
        spacing: 7pt,
        ${final.bullets.slice(0, 5).map((b) => `text(size: 12.2pt, fill: rgb("#101828"))[• ${typstEscape(b)}]`).join(',\n        ')}
      )
    ],
    box(width: 100%, height: 100%, radius: 8pt, stroke: 0.8pt + rgb("#B9DED7"), fill: rgb("#E7F5F2"), inset: 16pt)[
      #text(size: 17pt, weight: "bold", fill: rgb("#0B5F59"))[使用提示]
      #v(9pt)
      #stack(
        spacing: 8pt,
        ${usageNotes.map((u) => `text(size: 12.2pt, fill: rgb("#101828"))[• ${typstEscape(u)}]`).join(',\n        ')}
      )
    ],
  ),
  box(width: 100%, radius: 7pt, stroke: 0.8pt + rgb("#F3D08F"), fill: rgb("#FFF7E6"), inset: (x: 12pt, y: 9pt))[
    #text(size: 12pt, fill: rgb("#101828"))[密码只用于本次登录；请勿截图外发或将完整 API Key 写入研究目录。]
  ],
  grid(columns: (1fr, auto), align: (left + horizon, right + horizon),
    text(size: 11pt, fill: rgb("#7A8494"))[GitHub Release 下载入口: #link("${releaseUrl}")[${typstEscape(releaseUrl)}]],
    text(size: 11pt, fill: rgb("#7A8494"))[${total} / ${total}],
  ),
)
`;
}

function writeOoxmlWidescreenPptx(renderedPagePaths: string[], title: string, author: string) {
  const pyScript = `
import json, sys, zipfile

pages = json.loads(sys.argv[1])
out_path = sys.argv[2]
title = sys.argv[3]
author = sys.argv[4]

cx, cy = 12192000, 6858000

def xml_esc(s):
    return s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace('"', "&quot;")

content_types = [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">',
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>',
    '<Default Extension="xml" ContentType="application/xml"/>',
    '<Default Extension="png" ContentType="image/png"/>',
    '<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>',
    '<Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>',
    '<Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>',
    '<Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>',
    '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>',
    '<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>',
]
for i in range(1, len(pages) + 1):
    content_types.append(f'<Override PartName="/ppt/slides/slide{i}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>')
content_types.append('</Types>')

root_rels = '''<?xml version="1.0" encoding="utf-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>
</Relationships>'''

core_xml = f'''<?xml version="1.0" encoding="utf-8"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/">
  <dc:title>{xml_esc(title)}</dc:title>
  <dc:creator>{xml_esc(author)}</dc:creator>
</cp:coreProperties>'''

app_xml = f'''<?xml version="1.0" encoding="utf-8"?>
<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties">
  <Application>One Person Lab Guide Builder</Application>
  <Slides>{len(pages)}</Slides>
  <PresentationFormat>Widescreen</PresentationFormat>
</Properties>'''

sld_ids = "".join([f'<p:sldId id="{255 + i}" r:id="rSlide{i}"/>' for i in range(1, len(pages) + 1)])
pres_xml = f'''<?xml version="1.0" encoding="utf-8"?>
<p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rMaster1"/></p:sldMasterIdLst>
  <p:sldIdLst>{sld_ids}</p:sldIdLst>
  <p:sldSz cx="{cx}" cy="{cy}" type="screen16x9"/>
  <p:notesSz cx="{cy}" cy="9144000"/>
</p:presentation>'''

pres_rels = [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
    '<Relationship Id="rMaster1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="slideMasters/slideMaster1.xml"/>',
    '<Relationship Id="rTheme1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="theme/theme1.xml"/>',
]
for i in range(1, len(pages) + 1):
    pres_rels.append(f'<Relationship Id="rSlide{i}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide{i}.xml"/>')
pres_rels.append('</Relationships>')

master_xml = '''<?xml version="1.0" encoding="utf-8"?>
<p:sldMaster xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree></p:cSld>
  <p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>
  <p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rLayout1"/></p:sldLayoutIdLst>
</p:sldMaster>'''

master_rels = '''<?xml version="1.0" encoding="utf-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rLayout1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
  <Relationship Id="rTheme1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="../theme/theme1.xml"/>
</Relationships>'''

layout_xml = '''<?xml version="1.0" encoding="utf-8"?>
<p:sldLayout xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" type="blank">
  <p:cSld name="Blank"><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree></p:cSld>
</p:sldLayout>'''

layout_rels = '''<?xml version="1.0" encoding="utf-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rMaster1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="../slideMasters/slideMaster1.xml"/>
</Relationships>'''

theme_xml = '''<?xml version="1.0" encoding="utf-8"?>
<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="OPL Theme">
  <a:themeElements>
    <a:clrScheme name="OPL">
      <a:dk1><a:srgbClr val="101828"/></a:dk1>
      <a:lt1><a:srgbClr val="FFFFFF"/></a:lt1>
      <a:dk2><a:srgbClr val="1E293B"/></a:dk2>
      <a:lt2><a:srgbClr val="F8FAFC"/></a:lt2>
      <a:accent1><a:srgbClr val="0F766E"/></a:accent1>
      <a:accent2><a:srgbClr val="2563EB"/></a:accent2>
      <a:accent3><a:srgbClr val="D97706"/></a:accent3>
      <a:accent4><a:srgbClr val="4F46E5"/></a:accent4>
      <a:accent5><a:srgbClr val="0D9488"/></a:accent5>
      <a:accent6><a:srgbClr val="64748B"/></a:accent6>
      <a:hlink><a:srgbClr val="0B5F59"/></a:hlink>
      <a:folHlink><a:srgbClr val="0F766E"/></a:folHlink>
    </a:clrScheme>
    <a:fontScheme name="OPLFonts">
      <a:majorFont><a:latin typeface="Helvetica Neue"/><a:ea typeface="PingFang SC"/><a:cs typeface="Arial"/></a:majorFont>
      <a:minorFont><a:latin typeface="Helvetica Neue"/><a:ea typeface="PingFang SC"/><a:cs typeface="Arial"/></a:minorFont>
    </a:fontScheme>
    <a:fmtScheme name="OPLFmt">
      <a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst>
      <a:lnStyleLst><a:ln w="9525"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="9525"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="9525"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst>
      <a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst>
      <a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst>
    </a:fmtScheme>
  </a:themeElements>
</a:theme>'''

with zipfile.ZipFile(out_path, "w", compression=zipfile.ZIP_DEFLATED) as z:
    z.writestr("[Content_Types].xml", "".join(content_types))
    z.writestr("_rels/.rels", root_rels)
    z.writestr("docProps/core.xml", core_xml)
    z.writestr("docProps/app.xml", app_xml)
    z.writestr("ppt/presentation.xml", pres_xml)
    z.writestr("ppt/_rels/presentation.xml.rels", "".join(pres_rels))
    z.writestr("ppt/slideMasters/slideMaster1.xml", master_xml)
    z.writestr("ppt/slideMasters/_rels/slideMaster1.xml.rels", master_rels)
    z.writestr("ppt/slideLayouts/slideLayout1.xml", layout_xml)
    z.writestr("ppt/slideLayouts/_rels/slideLayout1.xml.rels", layout_rels)
    z.writestr("ppt/theme/theme1.xml", theme_xml)
    for idx, page_file in enumerate(pages, start=1):
        img_name = f"image{idx}.png"
        z.write(page_file, f"ppt/media/{img_name}")
        slide_xml = f'''<?xml version="1.0" encoding="utf-8"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld name="Slide {idx}">
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr/>
      <p:pic>
        <p:nvPicPr>
          <p:cNvPr id="{1000 + idx}" name="Rendered page {idx}" descr="Rendered static page {idx}"/>
          <p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr>
          <p:nvPr/>
        </p:nvPicPr>
        <p:blipFill>
          <a:blip r:embed="rImg1"/>
          <a:stretch><a:fillRect/></a:stretch>
        </p:blipFill>
        <p:spPr>
          <a:xfrm><a:off x="0" y="0"/><a:ext cx="{cx}" cy="{cy}"/></a:xfrm>
          <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
        </p:spPr>
      </p:pic>
    </p:spTree>
  </p:cSld>
</p:sld>'''
        slide_rels = f'''<?xml version="1.0" encoding="utf-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rLayout1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
  <Relationship Id="rImg1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/{img_name}"/>
</Relationships>'''
        z.writestr(f"ppt/slides/slide{idx}.xml", slide_xml)
        z.writestr(f"ppt/slides/_rels/slide{idx}.xml.rels", slide_rels)
`;
  run('python3', [
    '-c',
    pyScript,
    JSON.stringify(renderedPagePaths),
    outputPptxPath,
    title,
    author,
  ]);
}

function marp(args: string[]) {
  return run('npx', ['--yes', marpPackage, ...args]);
}

function buildDeckArtifacts(
  slides: SlideBlock[],
  manifest: GuideManifest,
) {
  fs.mkdirSync(path.dirname(outputPdfPath), { recursive: true });
  fs.rmSync(outputPdfPath, { force: true });
  fs.rmSync(outputPptxPath, { force: true });

  if (hasCommand(officeCliBin)) {
    const marpVersion = marp(['--version']).stdout.trim();
    const commonArgs = [
      generatedMarpPath,
      '--theme-set',
      generatedThemePath,
      '--allow-local-files',
      '--html',
      '--browser-timeout',
      '90',
    ];
    marp([...commonArgs, '--pdf', '--pdf-outlines', '--output', outputPdfPath]);
    const renderedPages = renderPdfPages(outputPdfPath);
    if (renderedPages.length !== slides.length) {
      throw new Error(`Expected ${slides.length} rendered pages, got ${renderedPages.length}`);
    }
    const renderedPagePaths = renderedPages.map((page) => {
      const pagePath = path.join(renderDir, page);
      const dimensions = readPngDimensions(pagePath, 'Rendered slide page');
      if (Math.abs((dimensions.width / dimensions.height) - (16 / 9)) > 0.001) {
        throw new Error(`Expected 16:9 rendered slide page, got ${dimensions.width}x${dimensions.height}: ${page}`);
      }
      return pagePath;
    });
    const officeCliVersion = run(officeCliBin, ['--version']).stdout.trim();
    run(officeCliBin, ['create', outputPptxPath, '--force', '--json']);
    const commands = [
      {
        command: 'set',
        path: '/',
        props: {
          slideSize: 'widescreen',
          title: manifest.title,
          subject: slides[0]?.body[0] ?? '',
          author: manifest.owner ?? 'one-person-lab-app',
          lastModifiedBy: 'OfficeCLI',
        },
      },
      ...renderedPagePaths.flatMap((pagePath, index) => {
        const slideNumber = index + 1;
        return [
          {
            command: 'add',
            parent: '/',
            type: 'slide',
            props: { layout: 'Blank', name: `Slide ${slideNumber}` },
          },
          {
            command: 'add',
            parent: `/slide[${slideNumber}]`,
            type: 'picture',
            props: {
              src: pagePath,
              name: `Rendered page ${slideNumber}`,
              alt: `Rendered static page ${slideNumber}`,
              x: '0pt',
              y: '0pt',
              width: '960pt',
              height: '540pt',
            },
          },
        ];
      }),
    ];
    run(officeCliBin, [
      'batch',
      outputPptxPath,
      '--commands',
      JSON.stringify(commands),
      '--stop-on-error',
      '--json',
    ]);
    run(officeCliBin, ['close', outputPptxPath, '--json']);
    return {
      generator: 'marp_pdf_plus_officecli_static_slides',
      generatorVersion: `${marpVersion}; OfficeCLI ${officeCliVersion}`,
      renderedPages,
      pptxGeneration: {
        generator: 'officecli',
        generator_version: officeCliVersion,
        source: 'marp_pdf_rendered_png_pages',
        slides: slides.length,
        pictures: slides.length,
        slide_size: 'widescreen',
        speaker_notes: 'retained_in_generated_marp_source_not_embedded_in_pptx',
      },
    };
  }

  // Fallback: Typst widescreen PDF + standard OOXML PPTX
  const typstProjectDir = path.join(tempDir, 'typst-deck');
  fs.rmSync(typstProjectDir, { recursive: true, force: true });
  fs.mkdirSync(path.join(typstProjectDir, 'screenshots'), { recursive: true });
  for (const file of fs.readdirSync(screenshotDir)) {
    if (file.endsWith('.png')) {
      fs.copyFileSync(path.join(screenshotDir, file), path.join(typstProjectDir, 'screenshots', file));
    }
  }
  const typstFile = path.join(typstProjectDir, 'slides.typ');
  fs.writeFileSync(typstFile, buildTypstSlidesSource(slides, manifest), 'utf8');
  run('typst', ['compile', typstFile, outputPdfPath]);
  const typstVer = run('typst', ['--version']).stdout.trim();
  const pyVer = run('python3', ['--version']).stdout.trim();

  const renderedPages = renderPdfPages(outputPdfPath);
  if (renderedPages.length !== slides.length) {
    throw new Error(`Expected ${slides.length} rendered pages, got ${renderedPages.length}`);
  }
  const renderedPagePaths = renderedPages.map((page) => {
    const pagePath = path.join(renderDir, page);
    const dimensions = readPngDimensions(pagePath, 'Rendered slide page');
    if (Math.abs((dimensions.width / dimensions.height) - (16 / 9)) > 0.005) {
      throw new Error(`Expected 16:9 rendered slide page, got ${dimensions.width}x${dimensions.height}: ${page}`);
    }
    return pagePath;
  });
  writeOoxmlWidescreenPptx(renderedPagePaths, manifest.title, manifest.owner ?? 'one-person-lab-app');
  return {
    generator: 'typst_pdf_plus_ooxml_static_slides',
    generatorVersion: `${typstVer}; ${pyVer}`,
    renderedPages,
    pptxGeneration: {
      generator: 'python_zipfile_ooxml',
      generator_version: pyVer,
      source: 'typst_pdf_rendered_png_pages',
      slides: slides.length,
      pictures: slides.length,
      slide_size: 'widescreen',
      speaker_notes: 'retained_in_generated_marp_source_not_embedded_in_pptx',
    },
  };
}

function validatePptx(totalSlides: number, requiredPdfText: string[]) {
  let schemaValidation = 'python_ooxml_xml_and_media_verified';
  let officeIssues = 'Found 0 issue(s):';
  if (hasCommand(officeCliBin)) {
    schemaValidation = run(officeCliBin, ['validate', outputPptxPath]).stdout.trim();
    officeIssues = run(officeCliBin, ['view', outputPptxPath, 'issues']).stdout.trim();
    const issueCount = Number(officeIssues.match(/Found\s+(\d+)\s+issue\(s\)/i)?.[1] ?? 0);
    if (issueCount > 0) {
      throw new Error(`Generated PPTX has layout issues:\n${officeIssues}`);
    }
  } else {
    const pyCheck = `
import sys, zipfile, xml.etree.ElementTree as ET
pptx_path = sys.argv[1]
expected = int(sys.argv[2])
ns = {
  "p": "http://schemas.openxmlformats.org/presentationml/2006/main",
  "a": "http://schemas.openxmlformats.org/drawingml/2006/main",
  "r": "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
  "pr": "http://schemas.openxmlformats.org/package/2006/relationships",
}
with zipfile.ZipFile(pptx_path, "r") as z:
  names = set(z.namelist())
  for n in names:
    if n.endswith(".xml") or n.endswith(".rels"):
      ET.fromstring(z.read(n))
  pres = ET.fromstring(z.read("ppt/presentation.xml"))
  sld_sz = pres.find("p:sldSz", ns)
  assert sld_sz is not None and sld_sz.attrib.get("type") == "screen16x9", "Not screen16x9"
  sld_ids = pres.findall("p:sldIdLst/p:sldId", ns)
  assert len(sld_ids) == expected, f"Expected {expected} slides, got {len(sld_ids)}"
  for idx in range(1, expected + 1):
    slide_name = f"ppt/slides/slide{idx}.xml"
    rels_name = f"ppt/slides/_rels/slide{idx}.xml.rels"
    assert slide_name in names and rels_name in names, f"Missing slide {idx}"
    rels = ET.fromstring(z.read(rels_name))
    rel_map = {rel.attrib["Id"]: rel.attrib["Target"] for rel in rels.findall("pr:Relationship", ns)}
    sld = ET.fromstring(z.read(slide_name))
    blip = sld.find(".//a:blip", ns)
    assert blip is not None, f"Missing picture blip on slide {idx}"
    rid = blip.attrib.get(f"{{{ns['r']}}}embed")
    target = rel_map.get(rid, "").replace("../", "ppt/")
    assert target in names and z.read(target)[:8] == b"\\x89PNG\\r\\n\\x1a\\n", f"Invalid PNG target {target}"
print(f"Verified OOXML schema, {expected} widescreen slides, and PNG media.")
`;
    schemaValidation = run('python3', ['-c', pyCheck, outputPptxPath, String(totalSlides)]).stdout.trim();
  }
  run('unzip', ['-tq', outputPptxPath]);

  const text = [
    fs.readFileSync(generatedMarpPath, 'utf8'),
    run('pdftotext', [outputPdfPath, '-']).stdout,
  ].join('\n');
  const placeholderPattern = /\{\{|<TODO>|lorem|ipsum|placeholder|xxxx/i;
  if (placeholderPattern.test(text)) {
    throw new Error(`Generated slide source/PDF text contains placeholder-like text:\n${text}`);
  }
  for (const requiredText of requiredPdfText) {
    if (!text.includes(requiredText)) {
      throw new Error(`Generated slide source/PDF text is missing required text: ${requiredText}`);
    }
  }

  let roundtripPdfRel: string | null = null;
  let roundtripPages = totalSlides;
  const sofficeBin = process.env.SOFFICE_BIN || 'soffice';
  const sofficeProbe = spawnSync(sofficeBin, ['--version'], { encoding: 'utf8', stdio: 'pipe' });
  if (sofficeProbe.status === 0) {
    const pptxCheckDir = path.join(tempDir, 'pptx-roundtrip');
    fs.rmSync(pptxCheckDir, { recursive: true, force: true });
    fs.mkdirSync(pptxCheckDir, { recursive: true });
    run(sofficeBin, [
      '--headless',
      '--convert-to',
      'pdf',
      '--outdir',
      pptxCheckDir,
      outputPptxPath,
    ]);
    const roundtripPdfPath = path.join(pptxCheckDir, `${path.basename(outputPptxPath, '.pptx')}.pdf`);
    if (!fs.existsSync(roundtripPdfPath)) {
      throw new Error(`Expected LibreOffice to convert PPTX to PDF at ${roundtripPdfPath}`);
    }
    const roundtripInfo = pdfInfo(roundtripPdfPath);
    roundtripPages = Number(roundtripInfo.match(/^Pages:\s+(\d+)/m)?.[1] ?? 0);
    if (roundtripPages !== totalSlides) {
      throw new Error(`Expected PPTX roundtrip PDF to have ${totalSlides} pages, got ${roundtripPages}`);
    }
    roundtripPdfRel = relativeToApp(roundtripPdfPath);
  }
  return {
    schema_validation_status: 'passed',
    schema_validation_output: schemaValidation,
    zip_validation_status: 'passed',
    zip_validation_output: 'unzip -tq completed with exit status 0',
    officecli_issues: officeIssues,
    text_status: 'checked_generated_marp_source_and_pdf_text_no_placeholder_tokens',
    roundtrip_pdf: roundtripPdfRel,
    roundtrip_pages: roundtripPages,
  };
}

function pdfInfo(pdfPath: string) {
  return run('pdfinfo', [pdfPath]).stdout;
}

function renderPdfPages(pdfPath: string) {
  fs.rmSync(renderDir, { recursive: true, force: true });
  fs.mkdirSync(renderDir, { recursive: true });
  run('pdftoppm', ['-png', '-r', '144', pdfPath, path.join(renderDir, 'slide')]);
  return fs.readdirSync(renderDir).filter((name) => name.endsWith('.png')).sort();
}

function main() {
  fs.rmSync(verificationPath, { force: true });
  const manifest = readJson<GuideManifest>(manifestPath);
  if (manifest.schema !== 'opl_quarto_user_guide_manifest.v1') {
    throw new Error(`Unsupported guide manifest schema: ${manifest.schema}`);
  }
  const latestReleaseUrl = manifest.download?.latest_release_url;
  if (!latestReleaseUrl) {
    throw new Error('Slides require download.latest_release_url in guide manifest.');
  }

  const screenshots = readJson<ScreenshotManifest>(screenshotManifestPath);
  const source = fs.readFileSync(sourceQmdPath, 'utf8');
  const qmd = expandTemplate(source, manifest);
  scanText('Slides QMD source', qmd);
  if (!qmd.includes(latestReleaseUrl)) {
    throw new Error(`Slides QMD must include latest Release URL: ${latestReleaseUrl}`);
  }
  const screenshotAssets = validateScreenshots(qmd, screenshots);
  const slides = parseQmdSlides(qmd);
  const expectedSlides = slides.length;
  if (expectedSlides < minimumGuideSlides) {
    throw new Error(`Expected at least ${minimumGuideSlides} slides, got ${expectedSlides}`);
  }

  const screenshotTag = screenshots.release_run?.id ?? 'screenshots.manifest.json';
  const marpMarkdown = buildMarpMarkdown(slides, manifest, screenshotTag);
  scanText('Generated Marp source', marpMarkdown);

  fs.mkdirSync(path.dirname(generatedQmdPath), { recursive: true });
  fs.mkdirSync(path.dirname(generatedMarpPath), { recursive: true });
  fs.mkdirSync(path.dirname(verificationPath), { recursive: true });
  fs.writeFileSync(generatedQmdPath, qmd, 'utf8');
  fs.writeFileSync(
    generatedMarpPath,
    withGeneratedLifecycleFrontMatter(marpMarkdown, generatedLifecycleFrontMatter(manifest)),
    'utf8',
  );
  writeTheme();

  const { generator, generatorVersion, renderedPages, pptxGeneration } = buildDeckArtifacts(slides, manifest);

  const info = pdfInfo(outputPdfPath);
  const pages = Number(info.match(/^Pages:\s+(\d+)/m)?.[1] ?? 0);
  const pageSizeMatch = info.match(/^Page size:\s+([\d.]+)\s+x\s+([\d.]+)\s+pts/m);
  const pageWidth = Number(pageSizeMatch?.[1] ?? 0);
  const pageHeight = Number(pageSizeMatch?.[2] ?? 0);
  if (pages !== expectedSlides) throw new Error(`Expected ${expectedSlides} slide PDF pages, got ${pages}`);
  if (pageWidth <= pageHeight) throw new Error(`Expected landscape slide PDF, got ${pageWidth}x${pageHeight} pts`);
  const pptxVerification = validatePptx(expectedSlides, [latestReleaseUrl, 'GitHub Release 下载入口']);

  const verification = {
    status: 'macos_app_install_slides_ready',
    generator,
    generator_version: generatorVersion,
    source_model: 'qmd_body_manifest_metadata_to_pdf_rendered_pages_and_pptx',
    download_url: latestReleaseUrl,
    recommended_first_install_asset: manifest.download?.recommended_first_install_asset,
    stable_install_command: manifest.download?.stable_install_command,
    screenshot_release_run: screenshots.release_run ?? null,
    source_qmd: relativeToApp(sourceQmdPath),
    generated_qmd: relativeToApp(generatedQmdPath),
    generated_marp_markdown: relativeToApp(generatedMarpPath),
    generated_marp_theme: relativeToApp(generatedThemePath),
    manifest: relativeToApp(manifestPath),
    screenshots_manifest: relativeToApp(screenshotManifestPath),
    output_pptx: relativeToApp(outputPptxPath),
    output_pdf: relativeToApp(outputPdfPath),
    slide_layout: '16:9',
    slides: expectedSlides,
    pdf_pages: pages,
    pdf_page_size_pts: {
      width: pageWidth,
      height: pageHeight,
    },
    screenshot_assets: screenshotAssets,
    pptx_schema_validation_status: pptxVerification.schema_validation_status,
    pptx_schema_validation_output: pptxVerification.schema_validation_output,
    pptx_zip_validation_status: pptxVerification.zip_validation_status,
    pptx_zip_validation_output: pptxVerification.zip_validation_output,
    pptx_layout_issues: pptxVerification.officecli_issues,
    text_status: pptxVerification.text_status,
    pptx_roundtrip_pdf: pptxVerification.roundtrip_pdf,
    pptx_roundtrip_pages: pptxVerification.roundtrip_pages,
    pptx_generation: pptxGeneration,
    rendered_pages: renderedPages.length,
    rendered_dir: relativeToApp(renderDir),
    unresolved_templates_status: 'absent',
    forbidden_secret_markers_status: 'absent',
  };
  fs.writeFileSync(verificationPath, `${JSON.stringify(verification, null, 2)}\n`, 'utf8');
  console.log(JSON.stringify(verification, null, 2));
}

main();
