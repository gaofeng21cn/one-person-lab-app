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
  selectAppUpdaterCandidate,
} from '../../scripts/release-version.ts';
import {
  assertPromotionTargetIsNewerThanPublishedStable,
  compareStableReleaseVersions,
  highestPublishedStableRelease,
} from '../../scripts/stable-release-version-order.ts';
import { resolveOplBuildVersions } from '../../scripts/run-active-shell-command.ts';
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
