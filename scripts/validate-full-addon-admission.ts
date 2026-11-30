#!/usr/bin/env node

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { OFFICIAL_SOFTWARE_CATALOG, catalogSourceCommit, officialSoftwareCatalogIndexUrl, readOfficialSoftwareCatalog, requireCatalogSourceSeed } from './official-software-catalog.mjs';
import { oplFamilyOwner } from './opl-family-owner.ts';

import {
  inspectQualificationHarnessScope,
  type QualificationHarnessScopeCommandRunner,
  type QualificationHarnessScopeProof,
} from './qualification-harness-scope.ts';

const shaPattern = /^[0-9a-f]{40}$/;

export type FullAddonAdmissionPreflight = {
  schema: 'opl_full_addon_admission_preflight.v1';
  status: 'passed';
  package_profile: 'full';
  checks: {
    mas_scholar_skills_ref: 'reachable_exact_commit';
    reusable_harness_scope: 'exact_cohort' | 'verified_reusable_scope' | 'not_requested';
    full_seed_contract?: 'dynamic_local_component_seed_bridge';
  };
  mas_scholar_skills_ref: string;
  harness_scope?: QualificationHarnessScopeProof;
};

export type FullAddonAdmissionPreflightInput = {
  masScholarSkillsRef: string;
  artifactAppSha: string;
  verificationAppSha: string;
  artifactShellSha: string;
  verificationShellSha: string;
  profile?: 'full';
  freshBuild?: boolean;
};

function exactSha(value: string, label: string): string {
  const normalized = value.trim().toLowerCase();
  if (!shaPattern.test(normalized)) throw new Error(`${label} must be an exact lowercase 40-character SHA.`);
  return normalized;
}

function defaultRunner(command: string, args: string[], options: { cwd?: string } = {}) {
  const result = spawnSync(command, args, {
    cwd: options.cwd,
    encoding: 'utf8',
    env: process.env,
    maxBuffer: 16 * 1024 * 1024,
  });
  return { status: result.status, stdout: result.stdout || '', stderr: result.stderr || '' };
}

function commitReachable(
  runner: QualificationHarnessScopeCommandRunner,
  repo: string,
  commit: string,
): void {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-full-admission-ref-'));
  try {
    const run = (command: string, args: string[], label: string) => {
      const result = runner(command, args, { cwd: root });
      if (result.status !== 0) {
        const detail = result.stderr.trim() || result.stdout.trim() || `${command} exited ${String(result.status)}`;
        throw new Error(`${label}: ${detail}`);
      }
      return result.stdout;
    };
    run('git', ['init', '-q'], `initialize ${repo} ref check`);
    run('git', ['remote', 'add', 'origin', `https://github.com/${repo}.git`], `configure ${repo} ref check`);
    run('git', ['fetch', '--no-tags', '--depth=1', 'origin', commit], `fetch ${repo}@${commit}`);
    const resolved = run('git', ['rev-parse', 'FETCH_HEAD'], `resolve ${repo}@${commit}`).trim().toLowerCase();
    if (resolved !== commit) throw new Error(`${repo}@${commit} resolved to ${resolved}.`);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function readExactAppSource(
  runner: QualificationHarnessScopeCommandRunner,
  appSha: string,
  filePath: string,
): string {
  const result = runner('gh', [
    'api',
    `repos/${process.env.GITHUB_REPOSITORY || 'gaofeng21cn/one-person-lab-app'}/contents/${filePath}?ref=${appSha}`,
    '-H',
    'Accept: application/vnd.github.raw+json',
  ]);
  if (result.status !== 0) {
    throw new Error(`Read frozen App Full seed contract ${filePath}: ${result.stderr.trim()}`);
  }
  return result.stdout;
}

function validateFreshFullSeedContract(
  runner: QualificationHarnessScopeCommandRunner,
  appSha: string,
): void {
  const localSeeds = readExactAppSource(
    runner,
    appSha,
    'scripts/build-full-first-install-package/local-component-seeds.ts',
  );
  const runtimeCache = readExactAppSource(
    runner,
    appSha,
    'scripts/build-full-first-install-package/runtime-cache.ts',
  );
  const localSeedRequirements = [
    'selectedLocalComponentSeedInputs',
    "owner.management_scope !== 'local_component'",
    'carrier_source_commit',
    'payload.source_commit !== surface.carrier_source_commit',
  ];
  const runtimeRequirements = [
    'local_component_seeds',
    'selectedLocalComponentSeedInputs(',
    'packageProfile.package_ids',
  ];
  const missingLocalSeedRequirements = localSeedRequirements.filter((needle) => !localSeeds.includes(needle));
  const missingRuntimeRequirements = runtimeRequirements.filter((needle) => !runtimeCache.includes(needle));
  if (missingLocalSeedRequirements.length > 0 || missingRuntimeRequirements.length > 0) {
    const missing = [
      ...missingLocalSeedRequirements.map((needle) => `local-component-seeds.ts:${needle}`),
      ...missingRuntimeRequirements.map((needle) => `runtime-cache.ts:${needle}`),
    ];
    throw new Error(
      `Frozen App Full build does not expose the dynamic local-component seed bridge: ${missing.join(', ')}. `
      + 'Start a new App cohort before spending time on Full packaging.',
    );
  }
}

export function resolveFullScholarSkillsRef(
  input: { requestedRef?: string; fullManifest?: unknown; freshBuild?: boolean; appRef?: string; frameworkRef?: string },
  runner: QualificationHarnessScopeCommandRunner = defaultRunner,
): string {
  const requested = input.requestedRef?.trim()
    ? exactSha(input.requestedRef, 'mas_scholar_skills_ref') : '';
  if (input.fullManifest !== undefined) {
    const document = input.fullManifest as Record<string, any>;
    const manifest = document?.schema === 'opl_public_release_manifest.v1' ? document.manifest : document;
    const ref = exactSha(String(manifest?.resolved_refs?.mas_scholar_skills?.resolved_commit ?? ''), 'Full manifest Scholar Skills ref');
    const componentRef = manifest?.components?.mas_scholar_skills?.git_commit;
    if (componentRef !== ref) throw new Error('Full manifest Scholar Skills component and resolved ref differ.');
    if (requested && requested !== ref) throw new Error('Requested Scholar Skills ref differs from the existing Full artifact.');
    return ref;
  }
  if (!input.freshBuild) throw new Error('Existing Full artifacts require their exact manifest; no current-main fallback is allowed.');
  let source = OFFICIAL_SOFTWARE_CATALOG;
  if (input.appRef) {
    const appRef = exactSha(input.appRef, 'fresh Full App ref');
    const pin = runner('gh', ['api',
      `repos/${process.env.GITHUB_REPOSITORY || 'gaofeng21cn/one-person-lab-app'}/contents/contracts/app-software-catalog-source.json?ref=${appRef}`,
      '-H', 'Accept: application/vnd.github.raw+json']);
    if (pin.status === 0) source = JSON.parse(pin.stdout);
    else if (/HTTP 404\b/.test(pin.stderr)) source = null;
    else throw new Error(`Read frozen App Full software catalog pin: ${pin.stderr.trim()}`);
  }
  if (source) {
    const result = runner('curl', ['--fail', '--silent', '--show-error', '--max-time', '30', officialSoftwareCatalogIndexUrl(source)]);
    if (result.status !== 0) throw new Error(`Read frozen software catalog: ${result.stderr.trim()}`);
    const catalog = readOfficialSoftwareCatalog(Buffer.from(result.stdout, 'utf8'), source);
    const owner = requireCatalogSourceSeed(catalog, 'mas-scholar-skills');
    const ref = exactSha(catalogSourceCommit(owner), 'frozen software catalog Scholar Skills ref');
    if (requested && requested !== ref) throw new Error('Requested Scholar Skills ref differs from the frozen software catalog source pin.');
    return ref;
  }
  // Only an older immutable App cohort without the catalog contract uses its original source authority.
  const frameworkRef = exactSha(input.frameworkRef ?? '', 'fresh Full Framework ref');
  const result = runner('gh', ['api',
    `repos/${oplFamilyOwner()}/one-person-lab/contents/contracts/opl-framework/packages/mas-scholar-skills.json?ref=${frameworkRef}`,
    '-H', 'Accept: application/vnd.github.raw+json']);
  if (result.status !== 0) throw new Error(`Read frozen Framework Scholar Skills source: ${result.stderr.trim()}`);
  const owner = JSON.parse(result.stdout);
  if (owner.package_id !== 'mas-scholar-skills') throw new Error('Frozen Framework Scholar Skills owner identity is invalid.');
  const ref = exactSha(String(owner.codex_surface?.carrier_source_commit ?? ''), 'frozen Framework Scholar Skills ref');
  if (requested && requested !== ref) throw new Error('Requested Scholar Skills ref differs from the frozen Framework source pin.');
  return ref;
}

export function runFullAddonAdmissionPreflight(
  input: FullAddonAdmissionPreflightInput,
  runner: QualificationHarnessScopeCommandRunner = defaultRunner,
): FullAddonAdmissionPreflight {
  const masScholarSkillsRef = exactSha(input.masScholarSkillsRef, 'mas_scholar_skills_ref');
  const artifactAppSha = exactSha(input.artifactAppSha, 'artifact App SHA');
  const verificationAppSha = exactSha(input.verificationAppSha, 'verification App SHA');
  const artifactShellSha = exactSha(input.artifactShellSha, 'artifact Shell SHA');
  const verificationShellSha = exactSha(input.verificationShellSha, 'verification Shell SHA');

  commitReachable(runner, `${oplFamilyOwner()}/mas-scholar-skills`, masScholarSkillsRef);

  if (input.freshBuild) {
    validateFreshFullSeedContract(runner, artifactAppSha);
  }

  const harnessChanged = artifactAppSha !== verificationAppSha || artifactShellSha !== verificationShellSha;
  if (!harnessChanged) {
    return {
      schema: 'opl_full_addon_admission_preflight.v1',
      status: 'passed',
      package_profile: 'full',
      checks: {
        mas_scholar_skills_ref: 'reachable_exact_commit',
        reusable_harness_scope: 'exact_cohort',
        ...(input.freshBuild ? { full_seed_contract: 'dynamic_local_component_seed_bridge' as const } : {}),
      },
      mas_scholar_skills_ref: masScholarSkillsRef,
    };
  }

  const harnessScope = inspectQualificationHarnessScope(runner, {
    artifactAppSha,
    verificationAppSha,
    artifactShellSha,
    verificationShellSha,
    profile: input.profile ?? 'full',
  });
  if (!harnessScope.reuse_authorization.allowed) {
    throw new Error(
      `Reusable Full qualification harness is not authorized: ${harnessScope.reuse_authorization.reason}; `
      + `App paths=${harnessScope.reuse_authorization.forbidden_paths.app.join(',') || '<none>'}; `
      + `Shell paths=${harnessScope.reuse_authorization.forbidden_paths.shell.join(',') || '<none>'}.`,
    );
  }
  return {
    schema: 'opl_full_addon_admission_preflight.v1',
    status: 'passed',
    package_profile: 'full',
    checks: {
      mas_scholar_skills_ref: 'reachable_exact_commit',
      reusable_harness_scope: 'verified_reusable_scope',
      ...(input.freshBuild ? { full_seed_contract: 'dynamic_local_component_seed_bridge' as const } : {}),
    },
    mas_scholar_skills_ref: masScholarSkillsRef,
    harness_scope: harnessScope,
  };
}

function main(): void {
  const { values } = parseArgs({
    options: {
      'mas-scholar-skills-ref': { type: 'string' },
      'full-manifest': { type: 'string' },
      'fresh-build': { type: 'boolean', default: false },
      'framework-ref': { type: 'string' },
      'artifact-app-sha': { type: 'string' },
      'verification-app-sha': { type: 'string' },
      'artifact-shell-sha': { type: 'string' },
      'verification-shell-sha': { type: 'string' },
      profile: { type: 'string', default: 'full' },
    },
    strict: true,
  });
  const required = [
    ['artifact-app-sha', values['artifact-app-sha']],
    ['verification-app-sha', values['verification-app-sha']],
    ['artifact-shell-sha', values['artifact-shell-sha']],
    ['verification-shell-sha', values['verification-shell-sha']],
  ] as const;
  for (const [name, value] of required) if (!value) throw new Error(`Missing --${name}`);
  if (values.profile !== 'full') throw new Error('Full add-on admission preflight only supports --profile full.');
  const masScholarSkillsRef = resolveFullScholarSkillsRef({
    requestedRef: values['mas-scholar-skills-ref'],
    fullManifest: values['full-manifest'] ? JSON.parse(fs.readFileSync(values['full-manifest'], 'utf8')) : undefined,
    freshBuild: values['fresh-build'],
    appRef: values['artifact-app-sha'],
    frameworkRef: values['framework-ref'],
  });
  const result = runFullAddonAdmissionPreflight({
    masScholarSkillsRef,
    artifactAppSha: values['artifact-app-sha']!,
    verificationAppSha: values['verification-app-sha']!,
    artifactShellSha: values['artifact-shell-sha']!,
    verificationShellSha: values['verification-shell-sha']!,
    profile: 'full',
    freshBuild: values['fresh-build'],
  });
  process.stdout.write(`${JSON.stringify(result)}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
