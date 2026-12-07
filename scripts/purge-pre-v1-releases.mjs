#!/usr/bin/env node
/**
 * Safe dry-run-first purge tool for pre-v1.0.0 calendar releases in one-person-lab-app.
 *
 * Architectural safety rails (SSOT v2.0):
 * 1. Repository scope is strictly locked to `<owner>/one-person-lab-app`.
 *    It refuses `opl-studio` (`dsh-plugins-latest`) and `one-person-lab` (`v*` and legacy `framework-v*`).
 * 2. Refuses to apply unless at least one published non-draft, non-prerelease
 *    Standard GA SemVer release (`v1.0.0` .. `v19.*`) already exists in the repository,
 *    preventing accidental Latest starvation.
 * 3. Targets ONLY pre-v1 calendar tags (`^v[2-9][0-9]\.`) plus legacy retired
 *    `windows-rc-*` tags. Standard SemVer tags (`v1.*` .. `v19.*`) are always retained.
 * 4. Defaults to dry-run (`mode: "dry_run"`); destructive execution requires BOTH
 *    `--apply` AND `--confirm purge-pre-v1-calendar-releases`.
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

export const PRE_V1_PURGE_SCHEMA = 'opl_pre_v1_release_purge_plan.v1';
export const REQUIRED_CONFIRM_TOKEN = 'purge-pre-v1-calendar-releases';
export const ALLOWED_REPO_SUFFIX = '/one-person-lab-app';

const PRE_V1_CALENDAR_TAG_PATTERN = /^v[2-9][0-9]\.\d+\.\d+(?:[-.][0-9A-Za-z.-]+)?$/;
const LEGACY_WINDOWS_RC_TAG_PATTERN = /^windows-rc-\d+\.\d+\.\d+-rc\.\d+$/;
const STANDARD_GA_STABLE_TAG_PATTERN = /^v(?:[1-9]|1[0-9])\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/;
const STANDARD_GA_ANY_TAG_PATTERN = /^v(?:[1-9]|1[0-9])\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:[-.][0-9A-Za-z.-]+)?$/;
const PROTECTED_CROSS_REPO_TAG_PATTERNS = [
  /^dsh-plugins-/,
  /^framework-v/,
];

export function assertAllowedPurgeRepository(repo) {
  const normalized = String(repo ?? '').trim();
  if (!/^[A-Za-z0-9_.-]+\/one-person-lab-app$/.test(normalized)) {
    throw new Error(
      `Refusing pre-v1 release purge on "${normalized || '<empty>'}": `
      + 'only <owner>/one-person-lab-app is eligible; opl-studio and one-person-lab hot-update anchors are strictly protected.',
    );
  }
  return normalized;
}

export function classifyReleaseForPreV1Purge(release) {
  const tagName = String(release?.tagName ?? release?.tag_name ?? '').trim();
  const isDraft = Boolean(release?.isDraft ?? release?.draft);
  const isPrerelease = Boolean(release?.isPrerelease ?? release?.prerelease);
  const isLatest = Boolean(release?.isLatest);

  if (!tagName) {
    return { tagName: '', action: 'retain', reason: 'missing_tag_name' };
  }
  if (PROTECTED_CROSS_REPO_TAG_PATTERNS.some((pattern) => pattern.test(tagName))) {
    return { tagName, action: 'retain', reason: 'protected_hot_update_anchor' };
  }
  if (STANDARD_GA_ANY_TAG_PATTERN.test(tagName)) {
    return {
      tagName,
      action: 'retain',
      reason: STANDARD_GA_STABLE_TAG_PATTERN.test(tagName) && !isDraft && !isPrerelease
        ? 'active_v1_semver_stable'
        : 'active_v1_semver_lane',
    };
  }
  if (isLatest) {
    return { tagName, action: 'retain', reason: 'currently_marked_github_latest' };
  }
  if (PRE_V1_CALENDAR_TAG_PATTERN.test(tagName) || LEGACY_WINDOWS_RC_TAG_PATTERN.test(tagName)) {
    return {
      tagName,
      action: 'purge',
      reason: LEGACY_WINDOWS_RC_TAG_PATTERN.test(tagName)
        ? 'retired_windows_rc_tag'
        : 'legacy_pre_v1_calendar_epoch',
    };
  }
  return { tagName, action: 'retain', reason: 'unmatched_tag_preserved' };
}

export function buildPreV1PurgePlan({ repo, releases }) {
  const verifiedRepo = assertAllowedPurgeRepository(repo);
  const items = Array.isArray(releases) ? releases : [];
  const publishedGaStables = items.filter((entry) => {
    const tag = String(entry?.tagName ?? entry?.tag_name ?? '').trim();
    const draft = Boolean(entry?.isDraft ?? entry?.draft);
    const prerelease = Boolean(entry?.isPrerelease ?? entry?.prerelease);
    return STANDARD_GA_STABLE_TAG_PATTERN.test(tag) && !draft && !prerelease;
  });

  const retained = [];
  const candidates = [];
  for (const entry of items) {
    const decision = classifyReleaseForPreV1Purge(entry);
    if (decision.action === 'purge') {
      candidates.push(decision);
    } else {
      retained.push(decision);
    }
  }

  return {
    schema: PRE_V1_PURGE_SCHEMA,
    repository: verifiedRepo,
    ga_v1_stable_anchor_ready: publishedGaStables.length > 0,
    published_ga_v1_stable_tags: publishedGaStables.map((entry) =>
      String(entry?.tagName ?? entry?.tag_name ?? '').trim()),
    summary: {
      total_inspected: items.length,
      purge_candidate_count: candidates.length,
      retained_count: retained.length,
    },
    purge_candidates: candidates,
    retained,
  };
}

function listGithubReleases(repo) {
  const raw = execFileSync(
    'gh',
    [
      'release',
      'list',
      '--repo',
      repo,
      '--limit',
      '500',
      '--json',
      'tagName,isDraft,isPrerelease,isLatest,publishedAt',
    ],
    { encoding: 'utf8' },
  );
  return JSON.parse(raw);
}

export function executePreV1Purge({
  repo = 'gaofeng21cn/one-person-lab-app',
  releases = null,
  apply = false,
  confirm = '',
  deleteReleaseFn = null,
} = {}) {
  const verifiedRepo = assertAllowedPurgeRepository(repo);
  const sourceReleases = releases ?? listGithubReleases(verifiedRepo);
  const plan = buildPreV1PurgePlan({ repo: verifiedRepo, releases: sourceReleases });

  if (!apply) {
    return {
      ...plan,
      mode: 'dry_run',
      deleted_tags: [],
    };
  }

  if (confirm !== REQUIRED_CONFIRM_TOKEN) {
    throw new Error(
      `Destructive pre-v1 purge requires --confirm ${REQUIRED_CONFIRM_TOKEN}.`,
    );
  }
  if (!plan.ga_v1_stable_anchor_ready) {
    throw new Error(
      `Refusing to purge pre-v1 releases in ${verifiedRepo}: publish and verify v1.0.0 Stable (Latest) first.`,
    );
  }

  const runDelete = deleteReleaseFn ?? ((targetRepo, tagName) => {
    execFileSync(
      'gh',
      ['release', 'delete', tagName, '--repo', targetRepo, '--cleanup-tag', '--yes'],
      { stdio: 'inherit' },
    );
  });

  const deletedTags = [];
  for (const item of plan.purge_candidates) {
    runDelete(verifiedRepo, item.tagName);
    deletedTags.push(item.tagName);
  }

  return {
    ...plan,
    mode: 'applied',
    deleted_tags: deletedTags,
  };
}

function main() {
  const { values } = parseArgs({
    options: {
      repo: { type: 'string', default: 'gaofeng21cn/one-person-lab-app' },
      'releases-json': { type: 'string' },
      output: { type: 'string' },
      apply: { type: 'boolean', default: false },
      confirm: { type: 'string', default: '' },
    },
    strict: true,
    allowPositionals: false,
  });

  const releases = values['releases-json']
    ? JSON.parse(fs.readFileSync(path.resolve(values['releases-json']), 'utf8'))
    : null;
  const result = executePreV1Purge({
    repo: values.repo,
    releases,
    apply: Boolean(values.apply),
    confirm: values.confirm,
  });
  const formatted = `${JSON.stringify(result, null, 2)}\n`;
  if (values.output) {
    const outPath = path.resolve(values.output);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, formatted, 'utf8');
  }
  process.stdout.write(formatted);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    main();
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  }
}
