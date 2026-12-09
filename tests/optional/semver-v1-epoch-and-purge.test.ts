import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  assertReleaseVersionNotFuture,
  assertUpdaterVersionMatchesDisplay,
  compareUpdaterMachineVersions,
  encodeStableMachineVersion,
  resolveNightlyReleaseVersion,
  resolvePreviewReleaseVersion,
  resolveReleaseVersionIdentity,
  resolveStableReleaseVersion,
  resolveWebuiFallbackVersion,
  selectAppUpdaterCandidate,
} from '../../scripts/release-version.ts';
import {
  assertPromotionTargetIsNewerThanPublishedStable,
  compareStableReleaseVersions,
  highestPublishedStableRelease,
} from '../../scripts/stable-release-version-order.ts';
import { resolveOplBuildVersions } from '../../scripts/run-active-shell-command.ts';
import { createAppComponentManifest } from '../../scripts/write-opl-app-component-manifest.ts';
import {
  REQUIRED_CONFIRM_TOKEN,
  assertAllowedPurgeRepository,
  buildPreV1PurgePlan,
  executePreV1Purge,
} from '../../scripts/purge-pre-v1-releases.mjs';

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

test('v1.0.0 Standard GA SemVer binds four-in-one display, updater, bundle, and tag identities', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(appRoot, 'package.json'), 'utf8')) as { version: string };
  assert.equal(pkg.version, '1.0.0');

  assert.deepEqual(resolveReleaseVersionIdentity('stable', '1.0.0'), {
    channel: 'stable',
    displayVersion: '1.0.0',
    updaterVersion: '1.0.0',
    tag: 'v1.0.0',
    revision: 0,
    legacyMachineVersion: false,
  });
  assert.equal(encodeStableMachineVersion('1.0.0'), '1.0.0');
  assert.doesNotThrow(() => assertReleaseVersionNotFuture('stable', '1.0.0', '2026-12-05'));
  assert.doesNotThrow(() => assertUpdaterVersionMatchesDisplay('stable', '1.0.0', '1.0.0'));
  assert.deepEqual(resolveOplBuildVersions({}), {
    displayVersion: '1.0.0',
    updaterVersion: '1.0.0',
  });
});

test('v1.0.0+ Standard SemVer supersedes v26.* calendar epoch while blocking downgrades', () => {
  assert.ok(compareUpdaterMachineVersions('1.0.0', '26.12.591') > 0);
  assert.ok(compareUpdaterMachineVersions('26.12.591', '1.0.0') < 0);
  assert.ok(compareUpdaterMachineVersions('1.0.0-nightly.1', '1.0.0') < 0);
  assert.ok(compareUpdaterMachineVersions('1.0.0', '1.0.1') < 0);

  assert.ok(compareStableReleaseVersions('v26.12.5', 'v1.0.0') < 0);
  assert.ok(compareStableReleaseVersions('v1.0.0', 'v1.0.1') < 0);
  assert.ok(compareStableReleaseVersions('v1.0.1', 'v1.1.0') < 0);

  const releases = [
    { tag_name: 'v26.12.4', draft: false, prerelease: false },
    { tag_name: 'v26.12.5', draft: false, prerelease: false },
  ];
  assert.equal(
    assertPromotionTargetIsNewerThanPublishedStable('1.0.0', releases).tagName,
    'v26.12.5',
  );
  const postV1Releases = [
    ...releases,
    { tag_name: 'v1.0.0', draft: false, prerelease: false },
  ];
  assert.equal(highestPublishedStableRelease(postV1Releases).tagName, 'v1.0.0');
  assert.throws(
    () => assertPromotionTargetIsNewerThanPublishedStable('26.12.5-r1', postV1Releases),
    /older than highest published Stable v1\.0\.0/,
  );

  const candidates = [
    {
      releaseTag: 'v26.12.5',
      updaterVersion: '26.12.591',
      qualityStatus: 'stable' as const,
      previewKind: null,
    },
    {
      releaseTag: 'v1.0.0',
      updaterVersion: '1.0.0',
      qualityStatus: 'stable' as const,
      previewKind: null,
    },
  ];
  assert.deepEqual(
    selectAppUpdaterCandidate('stable', '26.12.591', candidates),
    { status: 'update', candidate: candidates[1] },
  );
  assert.equal(
    selectAppUpdaterCandidate('stable', '1.0.1', [candidates[1]!]).status,
    'rejected_downgrade',
  );
});

test('Standard SemVer allocator increments patch when base tag already exists and supports preview/nightly lanes', () => {
  assert.deepEqual(resolveStableReleaseVersion('1.0.0', []), {
    baseVersion: '1.0.0',
    version: '1.0.0',
    revision: 0,
    updaterVersion: '1.0.0',
    observedSameDayVersions: [],
  });
  assert.deepEqual(resolveStableReleaseVersion('1.0.0', ['v26.12.5', 'v1.0.0']), {
    baseVersion: '1.0.0',
    version: '1.0.1',
    revision: 1,
    updaterVersion: '1.0.1',
    observedSameDayVersions: ['1.0.0'],
  });
  assert.equal(
    resolvePreviewReleaseVersion('1.0.0', ['v1.0.0']).updaterVersion,
    '1.0.0-preview.1',
  );
  assert.equal(
    resolveNightlyReleaseVersion('1.0.0-nightly', ['v1.0.0-nightly']).updaterVersion ??
      resolveReleaseVersionIdentity('nightly', '1.0.0-nightly.r1').updaterVersion,
    '1.0.0-nightly.2',
  );
  assert.equal(
    resolveWebuiFallbackVersion({
      channel: 'stable',
      packageVersion: '1.0.0',
      existingRefs: ['v26.12.5', 'v1.0.0', 'v1.0.1'],
      appRef: '6c611eea71234567890abcdef1234567890abcde',
    }),
    '1.0.2',
  );
  assert.equal(
    resolveWebuiFallbackVersion({
      channel: 'development',
      packageVersion: '1.0.0',
      existingRefs: ['v1.0.0', 'v1.0.1'],
      appRef: '6C611EEA71234567890ABCDEF1234567890ABCDE',
    }),
    '1.0.2-dev.6c611ee',
  );
  assert.equal(
    resolveWebuiFallbackVersion({
      channel: 'development',
      packageVersion: '1.0.0',
      existingRefs: [],
      appRef: 'abcdef0123456789',
    }),
    '1.0.0-dev.abcdef0',
  );

  const webuiWf = fs.readFileSync(path.join(appRoot, '.github', 'workflows', 'release-webui.yml'), 'utf8');
  assert.match(webuiWf, /resolveWebuiFallbackVersion/);
  assert.doesNotMatch(webuiWf, /date '\+%y/);

  const gradleBody = fs.readFileSync(path.join(appRoot, 'android', 'app', 'build.gradle.kts'), 'utf8');
  assert.match(gradleBody, /\.\.\/package\.json/);
  assert.doesNotMatch(gradleBody, /1\.0\.1-beta/);
});

test('pre-v1 purge tool enforces repo guard, Latest anchor guard, dry-run default, and v1 preservation', () => {
  assert.throws(() => assertAllowedPurgeRepository('gaofeng21cn/opl-studio'), /strictly protected/);
  assert.throws(() => assertAllowedPurgeRepository('gaofeng21cn/one-person-lab'), /strictly protected/);

  const sampleReleases = [
    { tagName: 'v1.0.0', isDraft: false, isPrerelease: false, isLatest: true },
    { tagName: 'v1.0.1-preview.r1', isDraft: false, isPrerelease: true, isLatest: false },
    { tagName: 'v26.12.5', isDraft: false, isPrerelease: false, isLatest: false },
    { tagName: 'v26.12.4-nightly', isDraft: false, isPrerelease: true, isLatest: false },
    { tagName: 'windows-rc-0.1.0-rc.1', isDraft: false, isPrerelease: true, isLatest: false },
    { tagName: 'dsh-plugins-latest', isDraft: false, isPrerelease: false, isLatest: false },
  ];

  const dryRun = executePreV1Purge({
    repo: 'gaofeng21cn/one-person-lab-app',
    releases: sampleReleases,
  });
  assert.equal(dryRun.mode, 'dry_run');
  assert.equal(dryRun.ga_v1_stable_anchor_ready, true);
  assert.deepEqual(
    dryRun.purge_candidates.map((item: { tagName: string }) => item.tagName),
    ['v26.12.5', 'v26.12.4-nightly', 'windows-rc-0.1.0-rc.1'],
  );
  assert.deepEqual(dryRun.deleted_tags, []);

  assert.throws(
    () => executePreV1Purge({
      repo: 'gaofeng21cn/one-person-lab-app',
      releases: [{ tagName: 'v26.12.5', isDraft: false, isPrerelease: false, isLatest: false }],
      apply: true,
      confirm: REQUIRED_CONFIRM_TOKEN,
    }),
    /publish and verify v1\.0\.0 Stable/,
  );

  const deleted: string[] = [];
  const applied = executePreV1Purge({
    repo: 'gaofeng21cn/one-person-lab-app',
    releases: sampleReleases,
    apply: true,
    confirm: REQUIRED_CONFIRM_TOKEN,
    deleteReleaseFn: (_repo: string, tag: string) => {
      deleted.push(tag);
    },
  });
  assert.equal(applied.mode, 'applied');
  assert.deepEqual(deleted, ['v26.12.5', 'v26.12.4-nightly', 'windows-rc-0.1.0-rc.1']);

  const preAnchorPlan = buildPreV1PurgePlan({
    repo: 'gaofeng21cn/one-person-lab-app',
    releases: [{ tagName: 'v26.12.5', isDraft: false, isPrerelease: false, isLatest: true }],
  });
  assert.equal(preAnchorPlan.ga_v1_stable_anchor_ready, false);
  assert.equal(preAnchorPlan.purge_candidates.length, 0);
});

test('write-opl-app-component-manifest supports v1.0.0 Standard GA SemVer assets and CLI', async () => {
  const { execFileSync } = await import('node:child_process');
  const os = await import('node:os');
  const shaA = 'a'.repeat(40);
  const shaB = 'b'.repeat(40);
  const shaC = 'c'.repeat(40);
  const digest = `sha256:${'d'.repeat(64)}`;
  const baseRef = ['ht', 'tps://release.invalid/v1.0.0'].join('');
  const assets = [
    { name: 'latest-mac.yml', url: `${baseRef}/latest-mac.yml`, digest, size: 671 },
    { name: 'latest-arm64-mac.yml', url: `${baseRef}/latest-arm64-mac.yml`, digest, size: 671 },
    { name: 'One-Person-Lab-1.0.0-mac-arm64.dmg', url: `${baseRef}/dmg`, digest, size: 317352468 },
    { name: 'One-Person-Lab-1.0.0-mac-arm64.zip', url: `${baseRef}/zip`, digest, size: 326669283 },
    { name: 'One-Person-Lab-1.0.0-mac-arm64.zip.blockmap', url: `${baseRef}/bm`, digest, size: 339728 },
    { name: 'opl-install.sh', url: `${baseRef}/install.sh`, digest, size: 70095 },
  ];
  const manifest = createAppComponentManifest({
    version: '1.0.0',
    updaterVersion: '1.0.0',
    sourceCommit: shaA,
    shellCommit: shaB,
    frameworkCommit: shaC,
    shellFingerprint: digest,
    bootstrapFingerprint: digest,
    tag: 'v1.0.0',
    releaseUrl: baseRef,
    assets,
    repo: 'gaofeng21cn/one-person-lab-app',
  });
  assert.equal(manifest.version, '1.0.0');
  assert.equal(manifest.updater_version, '1.0.0');
  assert.equal(manifest.release_tag, 'v1.0.0');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-cm-v1-'));
  const releaseJsonPath = path.join(tmpDir, 'release-view.json');
  const outPath = path.join(tmpDir, 'opl-app-component-manifest.json');
  fs.writeFileSync(
    releaseJsonPath,
    JSON.stringify({ tagName: 'v1.0.0', url: baseRef, isPrerelease: false, assets }),
    'utf8',
  );
  execFileSync(
    process.execPath,
    [
      '--experimental-strip-types',
      path.join(appRoot, 'scripts', 'write-opl-app-component-manifest.ts'),
      '--version', '1.0.0',
      '--updater-version', '1.0.0',
      '--source-commit', shaA,
      '--shell-commit', shaB,
      '--framework-commit', shaC,
      '--shell-fingerprint', digest,
      '--bootstrap-fingerprint', digest,
      '--release-json', releaseJsonPath,
      '--output', outPath,
    ],
    { stdio: 'pipe' },
  );
  const written = JSON.parse(fs.readFileSync(outPath, 'utf8')) as { version: string; updater_version: string };
  assert.equal(written.version, '1.0.0');
  assert.equal(written.updater_version, '1.0.0');
  fs.rmSync(tmpDir, { recursive: true, force: true });
});
