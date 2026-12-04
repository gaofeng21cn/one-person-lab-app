import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { parse as parseYaml } from 'yaml';

const appRoot = path.resolve(import.meta.dirname, '../..');

function asset(name: string, digit: string) {
  return {
    name,
    url: `https://github.com/gaofeng21cn/one-person-lab-app/releases/download/v26.7.13/${name}`,
    digest: `sha256:${digit.repeat(64)}`,
    size: 100,
    contentType: 'application/octet-stream',
  };
}

test('App owner manifest records only the frozen Standard public asset set', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-app-component-'));
  const releaseJson = path.join(root, 'release.json');
  const output = path.join(root, 'opl-app-component-manifest.json');
  const standardAssets = [
    asset('latest-mac.yml', '0'),
    asset('latest-arm64-mac.yml', '1'),
    asset('One-Person-Lab-26.7.13-mac-arm64.dmg', '2'),
    asset('One-Person-Lab-26.7.13-mac-arm64.zip', '3'),
    asset('One-Person-Lab-26.7.13-mac-arm64.zip.blockmap', '4'),
    asset('One-Person-Lab-26.7.13-linux-x64.deb', '9'),
    asset('opl-install.sh', '8'),
    asset('opl-app-installer.sh', '5'),
    asset('standard-gatekeeper-launch-policy.json', '6'),
    asset('standard-apple-notarization-receipt.json', '7'),
  ];
  fs.writeFileSync(releaseJson, `${JSON.stringify({
    tagName: 'v26.7.13',
    isDraft: true,
    isPrerelease: false,
    url: 'https://github.com/gaofeng21cn/one-person-lab-app/releases/tag/untagged-test',
    assets: [...standardAssets, asset('One-Person-Lab-Full-26.7.13-mac-arm64.dmg', '6')],
  })}\n`);
  execFileSync(process.execPath, [
    '--experimental-strip-types',
    'scripts/write-opl-app-component-manifest.ts',
    '--version', '26.7.13',
    '--updater-version', '26.7.13',
    '--source-commit', 'a'.repeat(40),
    '--shell-commit', 'b'.repeat(40),
    '--framework-commit', 'c'.repeat(40),
    '--release-json', releaseJson,
    '--output', output,
  ], { cwd: appRoot, encoding: 'utf8' });
  const component = JSON.parse(fs.readFileSync(output, 'utf8'));
  assert.equal(component.surface_kind, 'opl_app_component_manifest.v1');
  assert.equal(component.component_id, 'opl-app');
  assert.equal(component.version, '26.7.13');
  assert.equal(component.release_version, '26.7.13');
  assert.equal(component.updater_version, '26.7.13');
  assert.equal(component.quality_status, 'stable');
  assert.equal(component.build_trigger, 'manual');
  assert.equal(component.preview_kind, null);
  assert.deepEqual(component.source_cohort, {
    app_sha: 'a'.repeat(40),
    shell_sha: 'b'.repeat(40),
    framework_sha: 'c'.repeat(40),
  });
  assert.deepEqual(component.distribution_pointer_policy, {
    pointer: 'latest',
    automatic_writer: 'qualified_stable_default',
    explicit_override: 'protected_single_use_exact_version',
    quality_unchanged: true,
    stable_reclaim: 'next_qualified_stable',
  });
  assert.deepEqual(component.qualification_disclosure, {
    stable_qualified: true,
    passed_gates: ['standard_vm'],
    skipped_gates: [],
    failed_gates: [],
    non_stable_notice: false,
  });
  assert.equal(component.primary_artifact.name, 'One-Person-Lab-26.7.13-mac-arm64.dmg');
  assert.equal(component.artifacts.length, 6);
  assert.equal(component.artifacts.some((entry: { name: string }) => entry.name.endsWith('.deb')), false);
  assert.equal(component.artifacts.some((entry: { name: string }) => entry.name.includes('Full')), false);
  assert.deepEqual(
    component.artifacts.find((entry: { name: string }) => entry.name === 'opl-install.sh'),
    {
      name: 'opl-install.sh',
      ref: 'https://github.com/gaofeng21cn/one-person-lab-app/releases/download/v26.7.13/opl-install.sh',
      digest: `sha256:${'8'.repeat(64)}`,
      size: 100,
      content_type: 'application/octet-stream',
    },
  );
  for (const retired of [
    'opl-app-installer.sh',
    'standard-gatekeeper-launch-policy.json',
    'standard-apple-notarization-receipt.json',
  ]) {
    assert.equal(component.artifacts.some((entry: { name: string }) => entry.name === retired), false);
  }
  assert.match(component.component_manifest_digest, /^sha256:[0-9a-f]{64}$/);
  const { component_manifest_digest: _digest, ...core } = component;
  assert.equal(
    component.component_manifest_digest,
    `sha256:${crypto.createHash('sha256').update(JSON.stringify(core)).digest('hex')}`,
  );
});

test('App owner manifest keeps quality, build trigger, and Latest pointer policy orthogonal', () => {
  for (const fixture of [
    {
      version: '26.7.24-nightly',
      updaterVersion: '26.7.2490-nightly.0',
      isPrerelease: true,
      qualityStatus: 'preview',
      buildTrigger: 'automated',
    },
    {
      version: '26.7.24-preview.r1',
      updaterVersion: '26.7.2401',
      isPrerelease: false,
      qualityStatus: 'preview',
      buildTrigger: 'manual',
    },
  ] as const) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-app-component-quality-'));
    try {
      const releaseJson = path.join(root, 'release.json');
      const output = path.join(root, 'manifest.json');
      fs.writeFileSync(releaseJson, `${JSON.stringify({
        tagName: `v${fixture.version}`,
        isDraft: false,
        isPrerelease: fixture.isPrerelease,
        url: `https://github.com/gaofeng21cn/one-person-lab-app/releases/tag/v${fixture.version}`,
        assets: [
          asset('latest-mac.yml', '0'),
          asset('latest-arm64-mac.yml', '1'),
          asset(`One-Person-Lab-${fixture.version}-mac-arm64.dmg`, '2'),
          asset(`One-Person-Lab-${fixture.version}-mac-arm64.zip`, '3'),
          asset(`One-Person-Lab-${fixture.version}-mac-arm64.zip.blockmap`, '4'),
          asset(`One-Person-Lab-${fixture.version}-linux-x64.deb`, '9'),
          asset('opl-install.sh', '8'),
          asset('opl-app-installer.sh', '5'),
          asset('standard-gatekeeper-launch-policy.json', '6'),
          asset('standard-apple-notarization-receipt.json', '7'),
        ],
      })}\n`);
      execFileSync(process.execPath, [
        '--experimental-strip-types',
        'scripts/write-opl-app-component-manifest.ts',
        '--version', fixture.version,
        '--updater-version', fixture.updaterVersion,
        '--source-commit', 'b'.repeat(40),
        '--shell-commit', 'c'.repeat(40),
        '--framework-commit', 'd'.repeat(40),
        '--release-json', releaseJson,
        '--output', output,
      ], { cwd: appRoot, encoding: 'utf8' });
      const component = JSON.parse(fs.readFileSync(output, 'utf8'));
      assert.deepEqual(
        [component.quality_status, component.build_trigger, component.preview_kind],
        [fixture.qualityStatus, fixture.buildTrigger, fixture.version.includes('-nightly') ? 'nightly' : 'dev'],
      );
      assert.deepEqual(component.distribution_pointer_policy, {
        pointer: 'latest',
        automatic_writer: 'never',
        explicit_override: 'protected_single_use_exact_version',
        quality_unchanged: true,
        stable_reclaim: 'next_qualified_stable',
      });
      assert.deepEqual(
        component.qualification_disclosure,
        fixture.buildTrigger === 'automated'
          ? {
              stable_qualified: false,
              passed_gates: [],
              skipped_gates: [
                'stable_heavy_vm',
                'homebrew_clean_install',
                'container_webui',
                'full',
              ],
              failed_gates: [],
              non_stable_notice: true,
            }
          : {
              stable_qualified: false,
              passed_gates: ['standard_vm'],
              skipped_gates: ['homebrew_clean_install', 'container_webui', 'full'],
              failed_gates: [],
              non_stable_notice: true,
            },
      );
      assert.equal(component.artifacts.length, fixture.version.includes('-nightly') ? 6 : 7);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
});

test('App owner manifest fails closed when a standard asset is missing', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-app-component-'));
  const releaseJson = path.join(root, 'release.json');
  fs.writeFileSync(releaseJson, `${JSON.stringify({
    tagName: 'v26.7.13',
    isDraft: true,
    isPrerelease: false,
    assets: [asset('One-Person-Lab-26.7.13-mac-arm64.dmg', '2')],
  })}\n`);
  assert.throws(() => execFileSync(process.execPath, [
    '--experimental-strip-types',
    'scripts/write-opl-app-component-manifest.ts',
    '--version', '26.7.13',
    '--updater-version', '26.7.13',
    '--source-commit', 'a'.repeat(40),
    '--shell-commit', 'b'.repeat(40),
    '--framework-commit', 'c'.repeat(40),
    '--release-json', releaseJson,
    '--output', path.join(root, 'manifest.json'),
  ], { cwd: appRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }));
});

test('Stable publish generates frozen installer, component manifest, and release attestation', () => {
  const workflowText = fs.readFileSync(
    path.join(appRoot, '.github/workflows/release-stable.yml'),
    'utf8',
  );
  const workflow = parseYaml(workflowText) as any;
  const steps = workflow.jobs['publish-standard'].steps as Array<Record<string, any>>;
  const prepIdx = steps.findIndex((step) => step.name === 'Prepare normalized release assets, installer, and notes');
  const pubIdx = steps.findIndex((step) => step.name === 'Create or update GitHub Release and upload Standard manifests');

  assert.ok(prepIdx >= 0 && pubIdx > prepIdx);
  assert.match(String(steps[prepIdx].run), /scripts\/generate-frozen-universal-installer\.ts/);
  assert.match(String(steps[prepIdx].run), /release-upload\/opl-install\.sh/);
  assert.match(String(steps[pubIdx].run), /scripts\/write-opl-app-component-manifest\.ts/);
  assert.match(String(steps[pubIdx].run), /opl-release-attestation\.json/);
  assert.match(String(steps[pubIdx].run), /gh release upload/);
});
