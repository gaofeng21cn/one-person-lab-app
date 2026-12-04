import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { parse as parseYaml } from 'yaml';

import {
  bindWindowsFrameworkManifest,
  isMainModule,
} from '../../scripts/bind-windows-framework-manifest.ts';
import { resolveReleasePlatformMatrix } from '../../scripts/resolve-release-platform-matrix.ts';
import { appRoot } from './app-release-boundary-cases/helpers.ts';

const frameworkSha = 'e'.repeat(40);

test('Windows x64 Stable workflow builds NSIS installer and validates updater metadata', () => {
  const stablePath = path.join(appRoot, '.github/workflows/release-stable.yml');
  const stable = parseYaml(fs.readFileSync(stablePath, 'utf8')) as any;
  const winJob = stable.jobs['build-windows'];

  assert.ok(winJob);
  const buildStep = winJob.steps.find((step: any) => step.name === 'Build Windows NSIS installer and updater metadata');
  const validateStep = winJob.steps.find((step: any) => step.name === 'Validate Windows updater assets');
  assert.ok(buildStep && validateStep);
  assert.match(String(buildStep.run), /scripts\/desktop\/build-release\.mjs --platform win32 --arch x64/);
  assert.match(String(validateStep.run), /scripts\/validate-windows-updater-assets\.ts/);
  assert.deepEqual(
    resolveReleasePlatformMatrix({ policy: 'manual_all', platform: 'windows-x64' }).include,
    [{
      platform: 'windows-x64',
      os: 'windows-latest',
      command: 'node scripts/desktop/build-release.mjs --platform win32 --arch x64',
      'artifact-name': 'windows-build-x64',
      arch: 'x64',
    }],
  );
});

test('Windows package Framework binder writes the exact immutable ref and URLs', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-windows-framework-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const manifestPath = path.join(root, 'product.json');
  fs.writeFileSync(
    manifestPath,
    JSON.stringify({
      logical_distribution: 'OPL-Linux',
      framework_ref: 'f'.repeat(40),
    }),
  );

  const bound = bindWindowsFrameworkManifest(manifestPath, frameworkSha);
  assert.equal(bound.framework_ref, frameworkSha);
  assert.equal(
    bound.framework_install_script_url,
    `https://raw.githubusercontent.com/gaofeng21cn/one-person-lab/${frameworkSha}/install.sh`,
  );
  assert.equal(
    bound.framework_source_archive_url,
    `https://github.com/gaofeng21cn/one-person-lab/archive/${frameworkSha}.tar.gz`,
  );
  assert.deepEqual(JSON.parse(fs.readFileSync(manifestPath, 'utf8')), bound);
  assert.throws(() => bindWindowsFrameworkManifest(manifestPath, 'main'), /exact 40-character Git SHA/);
});

test('Windows package Framework binder recognizes a Windows file URL entrypoint', () => {
  const entry = new URL(
    'file:///D:/a/one-person-lab-app/one-person-lab-app/scripts/bind-windows-framework-manifest.ts',
  );
  assert.equal(isMainModule(entry.href, entry), true);
  assert.equal(
    isMainModule('file:///D:/a/one-person-lab-app/one-person-lab-app/scripts/another-script.ts', entry),
    false,
  );
});

test('standalone Windows RC publication is retired without fabricating runtime acceptance', () => {
  const release = JSON.parse(
    fs.readFileSync(path.join(appRoot, 'contracts/app-release-channel.json'), 'utf8'),
  );
  const history = release.distribution_semantics.publication_history.windows_x64_rc_preview;

  assert.equal(
    release.distribution_semantics.implementation_state.windows_x64_rc_preview,
    'retired_no_public_release_or_tag_stable_same_tag_successor',
  );
  assert.equal(release.distribution_semantics.approved_targets.windows_x64_rc_preview, undefined);
  assert.equal(history.state, 'retired');
  assert.equal(history.new_publication_workflow_present, false);
  assert.equal(history.runtime_acceptance_inference_allowed, false);
  assert.equal(release.release_platform_matrix.policies.windows_preview, undefined);
  assert.equal(
    release.release_platform_matrix.capabilities['windows-x64'].publication_status,
    'same_app_release',
  );
  assert.equal(
    release.release_platform_matrix.capabilities['windows-arm64'].publication_status,
    'development_validation_only',
  );

  for (const relativePath of [
    'scripts/download-windows-preview.ps1',
    'scripts/render-windows-preview-downloader.ts',
    'scripts/write-windows-rc-build-cohort.ts',
  ]) {
    assert.equal(fs.existsSync(path.join(appRoot, relativePath)), false, relativePath);
  }
});

test('Windows install guide resolves assets from Latest without copying version-bound release data', () => {
  const manifest = JSON.parse(
    fs.readFileSync(
      path.join(
        appRoot,
        'docs/delivery/user-guides/windows-app-install/source/windows-app-install.quarto.json',
      ),
      'utf8',
    ),
  );
  const guide = fs.readFileSync(
    path.join(appRoot, 'docs/guides/windows-app-install/guide.qmd'),
    'utf8',
  );

  assert.equal(manifest.state, 'active_latest_release_entry');
  assert.equal(
    manifest.download.release_url,
    'https://github.com/gaofeng21cn/one-person-lab-app/releases/latest',
  );
  assert.equal(
    manifest.download.platform_manifest_url,
    'https://github.com/gaofeng21cn/one-person-lab-app/releases/latest/download/opl-desktop-platforms-manifest.json',
  );
  assert.equal(manifest.download.installer_pattern, 'One-Person-Lab-*-win-x64.exe');
  assert.equal(manifest.download.release_tag, undefined);
  assert.equal(manifest.download.installer_url, undefined);
  assert.equal(manifest.download.installer_sha256, undefined);
  assert.match(guide, /\{\{download\.release_url\}\}/);
  assert.match(guide, /\$latest = "https:\/\/github\.com\/\$repo\/releases\/latest"/);
  assert.match(guide, /\$latest\/download\/opl-desktop-platforms-manifest\.json/);
  assert.match(guide, /\$latest\/download\/opl-windows-updater-assets\.json/);
  assert.match(guide, /Get-FileHash/);
  assert.doesNotMatch(JSON.stringify(manifest), /\bv\d+\.\d+\.\d+(?:[-.][0-9A-Za-z.-]+)?\b/);
  assert.doesNotMatch(JSON.stringify(manifest), /\/releases\/(?:tag|download)\/v/);
  assert.doesNotMatch(guide, /\{\{download\.(?:release_tag|installer_url|installer_sha256)\}\}/);
  assert.doesNotMatch(guide, /download-windows-preview\.ps1|SHA256SUMS\.txt/);
});

test('ordinary Desktop install docs use Latest URLs instead of fixed release versions', () => {
  const userInstallSources = [
    'README.md',
    'README.zh-CN.md',
    'docs/delivery/install/README.md',
    'docs/delivery/install/README.zh-CN.md',
    'docs/guides/macos-app-install/guide.qmd',
    'docs/guides/macos-app-install/slides.qmd',
    'docs/guides/windows-app-install/guide.qmd',
    'docs/delivery/user-guides/windows-app-install/source/windows-app-install.quarto.json',
  ];

  for (const relativePath of userInstallSources) {
    const source = fs.readFileSync(path.join(appRoot, relativePath), 'utf8');
    assert.doesNotMatch(
      source,
      /one-person-lab-app\/releases\/download\//,
      `${relativePath} must route ordinary downloads through releases/latest`,
    );
  }
});
