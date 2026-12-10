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
  owner: string;
  purpose: string;
  state: string;
  machine_boundary: string;
  audience: string;
  intro: string;
  source_qmd: string;
  output: {
    public_dir: string;
    html: string;
    pdf: string;
    generated_markdown: string;
    verification: string;
  };
  book?: {
    chapters?: string[];
  };
  publishing?: {
    template?: string;
    preferred_pdf_engine?: string;
    pdf_engine?: string;
    pdf_engine_reason?: string;
  };
  download?: Record<string, string>;
  screenshots_manifest?: string;
  assets?: Array<{
    file: string;
    role: string;
    description: string;
    width?: number;
    height?: number;
    sha256?: string;
  }>;
};

type ScreenshotManifest = {
  schema: string;
  guide_id: string;
  status: string;
  source_summary?: unknown;
  release_run?: unknown;
  screenshots: Array<{
    file: string;
    role: string;
    title?: string;
    description: string;
    source_kind?: string;
    source?: string;
    locale?: string;
    browser_size?: string;
    width?: number;
    height?: number;
    sha256?: string;
    expected_ui_text?: string[];
    note?: string;
  }>;
};

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const {
  run,
  relativeToApp,
  readJson,
  hashFile,
  readPngDimensions,
  expandTemplate: expandGuideTemplate,
  scanText: scanGeneratedText,
  withGeneratedLifecycleFrontMatter,
} = createGuideScriptHelpers(appRoot);
const guideId = process.argv[2];
const manifestFileName = process.argv[3] ?? `${guideId}.guide.json`;

if (!guideId) {
  throw new Error('Usage: node --experimental-strip-types scripts/build-quarto-guide.ts <guide-id>');
}

const guideDir = path.join(appRoot, 'docs', 'delivery', 'user-guides', guideId);
const manifestPath = path.join(guideDir, 'source', manifestFileName);
const tempDir = path.join(appRoot, 'tmp', 'quarto-guides', guideId);
const projectDir = path.join(tempDir, 'project');
const outputDir = path.join(projectDir, '_book');
const publishingRoot = path.join(appRoot, 'docs', 'publishing');
const templatesRoot = path.join(publishingRoot, 'templates');

function hasCommand(cmd: string): boolean {
  const res = spawnSync('which', [cmd], { encoding: 'utf8', stdio: 'pipe' });
  return res.status === 0 && Boolean(res.stdout.trim());
}

function generatedLifecycleFrontMatter(manifest: GuideManifest) {
  return [
    `# Owner: \`${manifest.owner}\``,
    `# Purpose: \`generated_${manifest.id}_guide_markdown\``,
    '# State: `generated_payload`',
    `# Machine boundary: Generated Markdown snapshot. Human-readable source is \`${manifest.source_qmd}\`; machine truth remains in \`${relativeToApp(manifestPath)}\`, publishing templates, guide generator scripts, verification JSON, release evidence, screenshots manifest, and App contracts.`,
  ].join('\n');
}

function loadManifest() {
  const manifest = readJson<GuideManifest>(manifestPath);
  if (manifest.schema !== 'opl_quarto_user_guide_manifest.v1') {
    throw new Error(`Unsupported Quarto guide manifest schema for ${guideId}: ${manifest.schema}`);
  }
  if (!manifest.title || !manifest.source_qmd || !manifest.output?.pdf || !manifest.output?.html) {
    throw new Error(`Quarto guide manifest is incomplete: ${relativeToApp(manifestPath)}`);
  }
  if (!manifest.screenshots_manifest && !Array.isArray(manifest.assets)) {
    throw new Error(`Quarto guide manifest must list screenshots_manifest or assets: ${relativeToApp(manifestPath)}`);
  }
  return manifest;
}

function screenshotManifestPath(manifest: GuideManifest) {
  const relativePath = manifest.screenshots_manifest;
  if (!relativePath) return null;
  if (path.isAbsolute(relativePath) || relativePath.includes('..')) {
    throw new Error(`screenshots_manifest must be relative to guide dir: ${relativePath}`);
  }
  return resolveSourcePath(relativePath);
}

function resolveSourcePath(relativePath: string) {
  if (path.isAbsolute(relativePath) || relativePath.includes('..')) {
    throw new Error(`Guide source path must be relative and stay inside the app repo: ${relativePath}`);
  }
  const appRootPath = path.join(appRoot, relativePath);
  if (fs.existsSync(appRootPath)) {
    return appRootPath;
  }
  return path.join(guideDir, relativePath);
}

function screenshotAssetsDir(manifest: GuideManifest) {
  const manifestFile = screenshotManifestPath(manifest);
  if (manifestFile) {
    const canonicalScreenshotsDir = path.join(path.dirname(manifestFile), 'screenshots');
    if (fs.existsSync(canonicalScreenshotsDir)) {
      return canonicalScreenshotsDir;
    }
  }
  return path.join(guideDir, 'assets');
}

function loadScreenshotManifest(manifest: GuideManifest): ScreenshotManifest {
  const filePath = screenshotManifestPath(manifest);
  if (!filePath) {
    return {
      schema: 'opl_guide_screenshots_manifest.v1',
      guide_id: manifest.id,
      status: 'legacy_inline_assets',
      screenshots: manifest.assets ?? [],
    };
  }
  const screenshots = readJson<ScreenshotManifest>(filePath);
  if (screenshots.schema !== 'opl_guide_screenshots_manifest.v1') {
    throw new Error(`Unsupported screenshot manifest schema for ${guideId}: ${screenshots.schema}`);
  }
  if (screenshots.guide_id !== manifest.id) {
    throw new Error(`Screenshot manifest guide_id ${screenshots.guide_id} does not match ${manifest.id}`);
  }
  if (!Array.isArray(screenshots.screenshots) || screenshots.screenshots.length === 0) {
    throw new Error(`Screenshot manifest must list screenshots: ${relativeToApp(filePath)}`);
  }
  for (const screenshot of screenshots.screenshots) {
    if (screenshot.locale !== 'zh-CN') {
      throw new Error(`Guide screenshot ${screenshot.file} must declare locale zh-CN`);
    }
    if (!Array.isArray(screenshot.expected_ui_text) || screenshot.expected_ui_text.length === 0) {
      throw new Error(`Guide screenshot ${screenshot.file} must declare expected_ui_text`);
    }
  }
  return screenshots;
}

function sourceQmdPath(manifest: GuideManifest) {
  if (path.isAbsolute(manifest.source_qmd) || manifest.source_qmd.includes('..')) {
    throw new Error(`source_qmd must be relative to guide dir: ${manifest.source_qmd}`);
  }
  return resolveSourcePath(manifest.source_qmd);
}

function sourceQmdPaths(manifest: GuideManifest) {
  const chapters = manifest.book?.chapters?.length ? manifest.book.chapters : [manifest.source_qmd];
  return chapters.map((chapter, index) => {
    if (path.isAbsolute(chapter) || chapter.includes('..')) {
      throw new Error(`Book chapter must be relative to guide dir: ${chapter}`);
    }
    return {
      source: chapter,
      absolute: resolveSourcePath(chapter),
      projectName: index === 0 ? 'index.qmd' : path.basename(chapter),
    };
  });
}

function outputPath(relativePath: string) {
  if (path.isAbsolute(relativePath) || relativePath.includes('..')) {
    throw new Error(`Output path must be relative to app root: ${relativePath}`);
  }
  return path.join(appRoot, relativePath);
}

function expandTemplate(text: string, manifest: GuideManifest) {
  return expandGuideTemplate(text, {
    title: manifest.title,
    short_title: manifest.short_title,
    audience: manifest.audience,
    intro: manifest.intro,
  }, manifest.download);
}

function scanText(label: string, text: string) {
  scanGeneratedText(label, text);
}

function htmlVisibleText(html: string) {
  return html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function referencedAssets(qmd: string) {
  const refs = new Set<string>();
  for (const match of qmd.matchAll(/!\[[^\]]*]\((?:assets|screenshots)\/([^)]+)\)/g)) {
    refs.add(decodeURIComponent(match[1]));
  }
  return refs;
}

function validateAssets(manifest: GuideManifest, qmd: string) {
  const screenshotManifest = loadScreenshotManifest(manifest);
  const sourceAssetsDir = screenshotAssetsDir(manifest);
  const screenshots = screenshotManifest.screenshots;
  const refs = referencedAssets(qmd);
  const declaredNames = new Set(screenshots.map((asset) => asset.file));
  for (const ref of refs) {
    if (!declaredNames.has(ref)) {
      throw new Error(`QMD references undeclared guide asset: ${ref}`);
    }
  }

  return screenshots.map((asset) => {
    if (asset.file.includes('/') || asset.file.includes('\\')) {
      throw new Error(`Guide asset must be a plain filename: ${asset.file}`);
    }
    const filePath = path.join(sourceAssetsDir, asset.file);
    if (!fs.existsSync(filePath)) {
      throw new Error(`Guide asset does not exist: ${relativeToApp(filePath)}`);
    }
    const dimensions = readPngDimensions(filePath, 'Guide asset');
    const sha256 = hashFile(filePath);
    if (asset.width && dimensions.width !== asset.width) {
      throw new Error(`Expected ${asset.file} width ${asset.width}, got ${dimensions.width}`);
    }
    if (asset.height && dimensions.height !== asset.height) {
      throw new Error(`Expected ${asset.file} height ${asset.height}, got ${dimensions.height}`);
    }
    if (asset.sha256 && sha256 !== asset.sha256) {
      throw new Error(`Expected ${asset.file} sha256 ${asset.sha256}, got ${sha256}`);
    }
    return {
      role: asset.role,
      description: asset.description,
      file: relativeToApp(filePath),
      public_file: `screenshots/${asset.file}`,
      width: dimensions.width,
      height: dimensions.height,
      sha256,
      referenced: refs.has(asset.file),
      source_kind: asset.source_kind,
      source: asset.source,
      locale: asset.locale,
      browser_size: asset.browser_size,
      expected_ui_text: asset.expected_ui_text ?? [],
      note: asset.note,
    };
  });
}

function copyDir(src: string, dst: string) {
  fs.rmSync(dst, { recursive: true, force: true });
  fs.mkdirSync(dst, { recursive: true });
  if (!fs.existsSync(src)) return;
  fs.cpSync(src, dst, {
    recursive: true,
    dereference: true,
    force: true,
    errorOnExist: false,
  });
}

function trimLineEndings(text: string) {
  return text
    .split('\n')
    .map((line) => line.trimEnd())
    .join('\n');
}

function rewriteGeneratedMarkdownAssets(
  manifest: GuideManifest,
  qmd: string,
  generatedMarkdownPath: string,
) {
  const sourceAssetsDir = screenshotAssetsDir(manifest);
  const markdownDir = path.dirname(generatedMarkdownPath);
  return qmd.replace(
    /!\[([^\]]*)\]\((?:assets|screenshots)\/([^)]+)\)/g,
    (_match, alt: string, asset: string) => {
      const relativePath = path.relative(markdownDir, path.join(sourceAssetsDir, asset));
      const encodedPath = relativePath.split(path.sep).map(encodeURIComponent).join('/');
      return `![${alt}](${encodedPath})`;
    },
  );
}

type PublishingTemplate = {
  id: string;
  path: string;
  htmlTheme: string;
  cssFile: string;
  headerFile: string;
};

function loadPublishingTemplate(manifest: GuideManifest): PublishingTemplate {
  const templateId = manifest.publishing?.template ?? 'opl-guide';
  if (templateId.includes('/') || templateId.includes('\\') || templateId.includes('..')) {
    throw new Error(`Invalid publishing template id: ${templateId}`);
  }
  const templatePath = path.join(templatesRoot, templateId);
  const configPath = path.join(templatePath, 'template.json');
  if (!fs.existsSync(configPath)) {
    throw new Error(`Publishing template does not exist: ${relativeToApp(configPath)}`);
  }
  const config = readJson<{ id: string; html_theme: string; css_file: string; latex_header: string }>(configPath);
  if (config.id !== templateId) {
    throw new Error(`Publishing template id mismatch in ${relativeToApp(configPath)}`);
  }
  return {
    id: templateId,
    path: templatePath,
    htmlTheme: config.html_theme,
    cssFile: config.css_file,
    headerFile: config.latex_header,
  };
}

function copyPublishingTemplateAssets(template: PublishingTemplate) {
  fs.copyFileSync(path.join(template.path, template.cssFile), path.join(projectDir, 'styles.scss'));
  fs.copyFileSync(path.join(template.path, template.headerFile), path.join(projectDir, 'header.tex'));
}

function activePdfEngine(manifest: GuideManifest) {
  return manifest.publishing?.pdf_engine ?? 'xelatex';
}

function preferredPdfEngine(manifest: GuideManifest) {
  return manifest.publishing?.preferred_pdf_engine ?? activePdfEngine(manifest);
}

function quartoYaml(manifest: GuideManifest, template: PublishingTemplate) {
  const font = process.env.OPL_APP_GUIDE_PDF_FONT || 'Noto Sans CJK SC';
  return `project:
  type: book
  output-dir: _book

book:
  title: "${manifest.title}"
  chapters:
${sourceQmdPaths(manifest).map((chapter) => `    - ${chapter.projectName}`).join('\n')}

lang: zh-CN
toc: true
number-sections: false

format:
  html:
    theme: ${template.htmlTheme}
    css: styles.scss
    embed-resources: true
    title-block-banner: true
  pdf:
    documentclass: scrreprt
    classoption:
      - a4paper
      - 11pt
    pdf-engine: ${activePdfEngine(manifest)}
    mainfont: "${font}"
    CJKmainfont: "${font}"
    fontsize: 11pt
    linestretch: 1.14
    geometry:
      - top=18mm
      - bottom=18mm
      - left=19mm
      - right=19mm
    colorlinks: true
    include-in-header: header.tex
    fig-pos: H
    fig-cap-location: bottom
`;
}

function writeProject(manifest: GuideManifest) {
  const screenshotManifest = loadScreenshotManifest(manifest);
  const sourceAssetsDir = screenshotAssetsDir(manifest);
  fs.rmSync(projectDir, { recursive: true, force: true });
  fs.mkdirSync(path.join(projectDir, 'screenshots'), { recursive: true });
  for (const asset of screenshotManifest.screenshots) {
    fs.copyFileSync(path.join(sourceAssetsDir, asset.file), path.join(projectDir, 'screenshots', asset.file));
  }
  for (const chapter of sourceQmdPaths(manifest)) {
    const raw = fs.readFileSync(chapter.absolute, 'utf8');
    const expanded = expandTemplate(raw, manifest);
    scanText(`QMD source ${chapter.source}`, expanded);
    fs.writeFileSync(path.join(projectDir, chapter.projectName), expanded, 'utf8');
  }
  const template = loadPublishingTemplate(manifest);
  fs.writeFileSync(path.join(projectDir, '_quarto.yml'), quartoYaml(manifest, template), 'utf8');
  copyPublishingTemplateAssets(template);
}

function normalizeQuartoForPandoc(qmd: string, mode: 'html' | 'pdf'): string {
  let out = qmd;
  // Strip raw {=latex} blocks
  out = out.replace(/```\{=latex\}[\s\S]*?```/g, '');
  if (mode === 'html') {
    // Unwrap raw {=html} blocks so Pandoc emits the HTML directly
    out = out.replace(/```\{=html\}\s*([\s\S]*?)```/g, '\n$1\n');
  } else {
    // Strip HTML-only button blocks in PDF
    out = out.replace(/```\{=html\}[\s\S]*?```/g, '');
  }
  // Convert Quarto ::: {.callout-kind title="..."} ... ::: into blockquotes
  out = out.replace(
    /^:::\s*\{\.callout-([a-z]+)(?:\s+title="([^"]*)")?[^\n]*\}\s*\n([\s\S]*?)^:::\s*$/gm,
    (_m, kind: string, title: string | undefined, inner: string) => {
      const heading = title || (kind === 'warning' ? '注意' : kind === 'important' ? '重要提示' : '提示');
      const bodyLines = inner.trim().split('\n').map((line) => (line.trim() ? `> ${line}` : '>'));
      return `> **${heading}**\n>\n${bodyLines.join('\n')}\n`;
    },
  );
  // Simplify Quarto image attributes {width=96% fig-align="center"} -> {width=96%}
  out = out.replace(/\{width=([0-9]+%)\s+fig-align="[^"]*"\}/g, '{width=$1}');
  return out;
}

const pandocGuideCss = `
:root {
  --opl-primary: #0f766e;
  --opl-primary-dark: #0b5f59;
  --opl-ink: #101828;
  --opl-sub: #475467;
  --opl-line: #d8e0ea;
  --opl-bg-soft: #f8fafc;
}
* { box-sizing: border-box; }
body {
  margin: 0;
  padding: 0;
  color: var(--opl-ink);
  background: #ffffff;
  font-family: Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
  font-size: 1.04rem;
  line-height: 1.74;
}
header#title-block-header {
  background: linear-gradient(125deg, #0f2942 0%, #0f766e 100%);
  color: #ffffff;
  padding: 2.4rem 1.5rem 2rem;
  margin-bottom: 2rem;
}
header#title-block-header h1.title,
header#title-block-header p.subtitle {
  max-width: 920px;
  margin-left: auto;
  margin-right: auto;
}
header#title-block-header h1.title {
  margin-top: 0;
  margin-bottom: 0.45rem;
  font-size: 2rem;
  line-height: 1.25;
}
header#title-block-header p.subtitle {
  margin-top: 0;
  margin-bottom: 0;
  color: rgba(255, 255, 255, 0.88);
  font-size: 1.1rem;
}
nav#TOC {
  max-width: 920px;
  margin: 0 auto 2rem;
  padding: 1rem 1.35rem;
  background: var(--opl-bg-soft);
  border: 1px solid var(--opl-line);
  border-radius: 10px;
}
nav#TOC::before {
  content: "本页目录";
  display: block;
  font-weight: 700;
  color: var(--opl-primary-dark);
  margin-bottom: 0.45rem;
  font-size: 0.95rem;
}
nav#TOC ul {
  margin: 0;
  padding-left: 1.25rem;
}
nav#TOC li {
  margin: 0.22rem 0;
}
body > p, body > h2, body > h3, body > ul, body > ol, body > blockquote, body > pre, body > div.sourceCode, body > table, body > figure {
  max-width: 920px;
  margin-left: auto;
  margin-right: auto;
  padding-left: 1.25rem;
  padding-right: 1.25rem;
}
h2 {
  margin-top: 2.3rem;
  padding-bottom: 0.4rem;
  border-bottom: 1px solid var(--opl-line);
  color: #0f2942;
  font-size: 1.45rem;
}
h3 {
  margin-top: 1.6rem;
  color: var(--opl-ink);
  font-size: 1.18rem;
}
a {
  color: var(--opl-primary-dark);
  overflow-wrap: anywhere;
  word-break: break-word;
}
.btn {
  display: inline-block;
  padding: 0.5rem 1rem;
  border-radius: 7px;
  font-weight: 600;
  font-size: 0.94rem;
  text-decoration: none;
  margin-right: 0.5rem;
  margin-bottom: 0.4rem;
}
.btn-primary {
  background: var(--opl-primary);
  color: #ffffff !important;
  border: 1px solid var(--opl-primary);
}
.btn-outline-secondary {
  background: #ffffff;
  color: var(--opl-primary-dark) !important;
  border: 1px solid var(--opl-line);
}
figure {
  margin: 1.5rem auto 1.75rem;
  padding: 16px;
  border: 1px solid #e1e7ef;
  border-radius: 10px;
  background: #f5f7fa;
  text-align: center;
}
img {
  max-width: 100%;
  height: auto;
  border: 1px solid var(--opl-line);
  border-radius: 6px;
  box-shadow: 0 8px 24px rgba(16, 24, 40, 0.08);
}
figcaption {
  margin-top: 10px;
  color: #596579;
  font-size: 0.92rem;
}
blockquote {
  margin-top: 1.1rem;
  margin-bottom: 1.1rem;
  padding: 0.9rem 1.15rem;
  border-left: 4px solid var(--opl-primary);
  background: #eef8f6;
  border-radius: 0 8px 8px 0;
  color: #263247;
}
blockquote p { margin: 0.35rem 0; }
pre, div.sourceCode {
  background: #0f172a;
  color: #f8fafc;
  border-radius: 8px;
  padding: 0.85rem 1.1rem;
  overflow-x: auto;
}
pre code, div.sourceCode code {
  background: transparent;
  color: inherit;
  padding: 0;
  font-size: 0.9rem;
  overflow-wrap: normal;
  word-break: normal;
}
code {
  background: #f1f5f9;
  padding: 0.15rem 0.38rem;
  border-radius: 4px;
  font-size: 0.9em;
  font-family: Menlo, Monaco, Consolas, monospace;
}
table {
  width: calc(100% - 2.5rem);
  max-width: 880px;
  border-collapse: collapse;
  margin-top: 1rem;
  margin-bottom: 1.4rem;
  font-size: 0.95rem;
}
th, td {
  border: 1px solid var(--opl-line);
  padding: 0.6rem 0.8rem;
  text-align: left;
  vertical-align: top;
}
th {
  background: var(--opl-bg-soft);
  font-weight: 600;
}
.opl-hero-cards {
  max-width: 920px;
  margin: 1.25rem auto 1.6rem;
  padding: 0 1.25rem;
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 14px;
}
.opl-hero-card {
  padding: 15px 17px;
  border-radius: 12px;
  border: 1px solid #cde2df;
  background: linear-gradient(180deg, #ffffff 0%, #f3faf8 100%);
  box-shadow: 0 6px 18px rgba(15, 118, 110, 0.06);
}
.opl-hero-card strong {
  display: block;
  color: var(--opl-primary-dark);
  font-size: 1rem;
  margin-bottom: 5px;
}
.opl-hero-card span {
  display: block;
  color: #334155;
  font-size: 0.92rem;
  line-height: 1.55;
}
.opl-action-bar {
  max-width: 920px;
  margin: 1rem auto 1.5rem;
  padding: 0 1.25rem;
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
}
@media (max-width: 720px) {
  .opl-hero-cards { grid-template-columns: 1fr; }
}
`;

function renderPandocTypst(manifest: GuideManifest) {
  fs.rmSync(outputDir, { recursive: true, force: true });
  fs.mkdirSync(outputDir, { recursive: true });
  const combinedQmd = sourceQmdPaths(manifest)
    .map((chapter) => expandTemplate(fs.readFileSync(chapter.absolute, 'utf8'), manifest))
    .join('\n\n');

  const htmlMdPath = path.join(projectDir, 'guide-html.md');
  const pdfMdPath = path.join(projectDir, 'guide-pdf.md');
  const cssPath = path.join(projectDir, 'opl-guide-pandoc.css');
  fs.writeFileSync(htmlMdPath, normalizeQuartoForPandoc(combinedQmd, 'html'), 'utf8');
  fs.writeFileSync(pdfMdPath, normalizeQuartoForPandoc(combinedQmd, 'pdf'), 'utf8');
  fs.writeFileSync(cssPath, pandocGuideCss, 'utf8');

  run('pandoc', [
    'guide-html.md',
    '--from=markdown+raw_html+pipe_tables+backtick_code_blocks+fenced_code_attributes+link_attributes',
    '--to=html5',
    '--standalone',
    '--embed-resources',
    '--toc',
    '--toc-depth=2',
    '--css=opl-guide-pandoc.css',
    '--metadata', 'lang=zh-CN',
    '-o', path.join(outputDir, 'index.html'),
  ], { cwd: projectDir });

  const pdfFont = process.env.OPL_APP_GUIDE_PDF_FONT || 'PingFang SC';
  const typstHeaderPath = path.join(projectDir, 'opl-guide-typst.typ');
  fs.writeFileSync(
    typstHeaderPath,
    [
      '#set par(justify: false, leading: 0.72em)',
      '#set table(align: left + top, inset: (x: 7pt, y: 6pt), stroke: (x: none, y: 0.5pt + rgb("#D8E0EA")))',
      '#show table.cell: set align(left + top)',
      '#show table.cell.where(y: 0): set text(weight: "bold", fill: rgb("#0F2942"))',
      '',
    ].join('\n'),
    'utf8',
  );
  run('pandoc', [
    'guide-pdf.md',
    '--from=markdown+pipe_tables+backtick_code_blocks+fenced_code_attributes+link_attributes',
    '--pdf-engine=typst',
    '--include-in-header=opl-guide-typst.typ',
    '--toc',
    '--toc-depth=2',
    '-V', `mainfont=${pdfFont}`,
    '-V', 'codefont=Menlo',
    '-V', 'papersize=a4',
    '-V', 'lang=zh',
    '-o', path.join(outputDir, `${manifest.id}.pdf`),
  ], { cwd: projectDir });

  const pandocVer = run('pandoc', ['--version']).stdout.split('\n')[0]?.trim() ?? 'pandoc';
  const typstVer = run('typst', ['--version']).stdout.split('\n')[0]?.trim() ?? 'typst';
  return {
    generator: 'pandoc_typst_qmd_to_html_pdf',
    version: `${pandocVer}; ${typstVer}`,
    engine: 'typst',
  };
}

function renderGuideBook(manifest: GuideManifest) {
  const configuredEngine = activePdfEngine(manifest);
  if (hasCommand('quarto') && hasCommand(configuredEngine)) {
    fs.rmSync(outputDir, { recursive: true, force: true });
    run('quarto', ['render'], { cwd: projectDir });
    const quartoVersion = run('quarto', ['--version']).stdout.trim();
    return {
      generator: 'quarto_book_qmd_to_html_pdf',
      version: quartoVersion,
      engine: configuredEngine,
    };
  }
  if (hasCommand('pandoc') && hasCommand('typst')) {
    return renderPandocTypst(manifest);
  }
  throw new Error(`Neither (quarto + ${configuredEngine}) nor (pandoc + typst) is available on PATH.`);
}

function renderPdfPages(pdfPath: string) {
  const renderDir = path.join(tempDir, 'rendered');
  fs.rmSync(renderDir, { recursive: true, force: true });
  fs.mkdirSync(renderDir, { recursive: true });
  run('pdftoppm', ['-png', '-r', '120', pdfPath, path.join(renderDir, 'page')]);
  const pages = fs.readdirSync(renderDir).filter((name) => name.endsWith('.png')).sort();
  return { renderDir, pages };
}

function pdfInfo(pdfPath: string) {
  return run('pdfinfo', [pdfPath]).stdout;
}

function pdfText(pdfPath: string) {
  return run('pdftotext', [pdfPath, '-']).stdout;
}

function main() {
  const manifest = loadManifest();
  const qmd = sourceQmdPaths(manifest)
    .map((chapter) => expandTemplate(fs.readFileSync(chapter.absolute, 'utf8'), manifest))
    .join('\n\n');
  scanText('QMD source', qmd);
  const assetVerification = validateAssets(manifest, qmd);
  writeProject(manifest);
  const rendererInfo = renderGuideBook(manifest);

  const publicDir = outputPath(manifest.output.public_dir);
  const htmlOutputPath = outputPath(manifest.output.html);
  const pdfOutputPath = outputPath(manifest.output.pdf);
  const generatedMarkdownPath = outputPath(manifest.output.generated_markdown);
  const verificationPath = outputPath(manifest.output.verification);
  fs.mkdirSync(publicDir, { recursive: true });
  fs.mkdirSync(path.dirname(generatedMarkdownPath), { recursive: true });
  fs.mkdirSync(path.dirname(verificationPath), { recursive: true });
  const htmlFileName = path.basename(htmlOutputPath);
  if (htmlFileName === 'index.html') {
    throw new Error(`Published guide HTML must use the guide-aligned filename, not index.html: ${relativeToApp(htmlOutputPath)}`);
  }
  copyDir(path.join(projectDir, 'screenshots'), path.join(publicDir, 'screenshots'));
  const renderedPdf = fs.readdirSync(outputDir).find((name) => name.endsWith('.pdf'));
  if (!renderedPdf) {
    throw new Error(`Guide renderer did not produce a PDF in ${relativeToApp(outputDir)}`);
  }
  fs.writeFileSync(
    htmlOutputPath,
    trimLineEndings(fs.readFileSync(path.join(outputDir, 'index.html'), 'utf8').replaceAll('index.html', htmlFileName)),
    'utf8',
  );
  fs.copyFileSync(path.join(outputDir, renderedPdf), pdfOutputPath);
  const generatedMarkdown = rewriteGeneratedMarkdownAssets(manifest, qmd, generatedMarkdownPath);
  fs.writeFileSync(
    generatedMarkdownPath,
    withGeneratedLifecycleFrontMatter(generatedMarkdown, generatedLifecycleFrontMatter(manifest)),
    'utf8',
  );

  const html = fs.readFileSync(htmlOutputPath, 'utf8');
  const pdfDownloadHref = manifest.download?.pdf_href;
  if (pdfDownloadHref && !html.includes(`href="${pdfDownloadHref}"`)) {
    throw new Error(`Generated HTML is missing PDF download link: ${pdfDownloadHref}`);
  }
  scanText('HTML visible text', htmlVisibleText(html));
  const text = pdfText(pdfOutputPath);
  scanText('PDF text', text);
  const info = pdfInfo(pdfOutputPath);
  const pages = Number(info.match(/^Pages:\s+(\d+)/m)?.[1] ?? 0);
  const pageSizeMatch = info.match(/^Page size:\s+([\d.]+)\s+x\s+([\d.]+)\s+pts/m);
  const pageWidth = Number(pageSizeMatch?.[1] ?? 0);
  const pageHeight = Number(pageSizeMatch?.[2] ?? 0);
  if (pages < 1) throw new Error('Generated PDF has no pages');
  if (pageHeight <= pageWidth) throw new Error(`Expected portrait PDF, got ${pageWidth}x${pageHeight} pts`);
  const rendered = renderPdfPages(pdfOutputPath);

  const verification = {
    status: 'quarto_guide_ready',
    generator: rendererInfo.generator,
    quarto_version: rendererInfo.version,
    source_qmd: relativeToApp(sourceQmdPath(manifest)),
    manifest: relativeToApp(manifestPath),
    screenshots_manifest: screenshotManifestPath(manifest) ? relativeToApp(screenshotManifestPath(manifest)!) : null,
    generated_markdown: relativeToApp(generatedMarkdownPath),
    output_html: relativeToApp(htmlOutputPath),
    output_pdf: relativeToApp(pdfOutputPath),
    quarto_project_dir: relativeToApp(projectDir),
    publishing_template: manifest.publishing?.template ?? 'opl-guide',
    preferred_pdf_engine: preferredPdfEngine(manifest),
    pdf_engine: rendererInfo.engine,
    pdf_engine_reason: manifest.publishing?.pdf_engine_reason ?? null,
    pdf_layout: 'quarto_portrait_ebook',
    pdf_pages: pages,
    pdf_page_size_pts: {
      width: pageWidth,
      height: pageHeight,
    },
    rendered_pages: rendered.pages.length,
    rendered_dir: relativeToApp(rendered.renderDir),
    html_bytes: html.length,
    ...(pdfDownloadHref ? {
      html_pdf_download: {
        href: pdfDownloadHref,
        status: 'present',
      },
    } : {}),
    screenshot_assets: assetVerification,
    unresolved_templates_status: 'absent',
    secret_scan_status: 'passed',
  };
  fs.writeFileSync(verificationPath, `${JSON.stringify(verification, null, 2)}\n`, 'utf8');
  console.log(JSON.stringify(verification, null, 2));
}

main();
