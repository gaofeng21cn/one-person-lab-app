import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isFullFrameworkIdentity, type FullFrameworkIdentity } from './full-framework-daemon-proof.ts';

export type BuildArtifactCohortV2 = {
  schema: 'opl_app_build_artifact_cohort.v2';
  release: {
    stable_session_id: string | null;
    release_cohort_ref: string | null;
  };
  cohort: {
    app_sha: string;
    shell_sha: string;
    framework_sha: string | null;
  };
  build: {
    version: string;
    kind: 'standard' | 'full';
  };
  artifact: {
    name: string;
    sha256: string;
    size_bytes: number;
  };
  actions: {
    run_id: string;
    run_attempt: string;
    artifact_name: string;
  };
  digests: {
    packaged_tree_sha256: string;
    app_product_profile_sha256: string;
    gui_product_contract_sha256?: string;
    smoke_harness_sha256: string;
    compiled_expectation_semantic_sha256?: string;
    compiled_expectation_probe_sha256?: string;
    qualification_input_manifest_sha256: string;
    full_input_manifest_sha256?: string;
    full_package_manifest_sha256?: string;
    full_toolchain_observation_receipt_sha256?: string;
  };
  qualification_runtime: {
    codex_cli: FrozenCodexCliIdentityV1;
    framework?: FullFrameworkIdentity;
  };
};

export type FrozenCodexCliIdentityV1 = {
  package: '@openai/codex';
  version: string;
  npm_integrity: string;
  tarball_url: string;
  tarball_sha256: string;
  platform: {
    package: '@openai/codex';
    version: string;
    npm_integrity: string;
    tarball_url: string;
    tarball_sha256: string;
  };
};

const shaPattern = /^[0-9a-f]{40}$/i;
const digestPattern = /^[0-9a-f]{64}$/i;
const npmIntegrityPattern = /^sha512-[A-Za-z0-9+/]+={0,2}$/;

export function validateFrozenCodexCliIdentity(value: unknown): string[] {
  const errors: string[] = [];
  const identity = value as Partial<FrozenCodexCliIdentityV1> | null;
  if (!identity || typeof identity !== 'object') return ['frozen Codex CLI identity is missing'];
  if (identity.package !== '@openai/codex') errors.push('frozen Codex CLI package is invalid');
  if (!/^\d+\.\d+\.\d+$/.test(String(identity.version))) errors.push('frozen Codex CLI version is invalid');
  if (!npmIntegrityPattern.test(String(identity.npm_integrity))) errors.push('frozen Codex CLI npm integrity is invalid');
  if (!digestPattern.test(String(identity.tarball_sha256))) errors.push('frozen Codex CLI tarball SHA-256 is invalid');
  if (identity.tarball_url !== `https://registry.npmjs.org/@openai/codex/-/codex-${identity.version}.tgz`) {
    errors.push('frozen Codex CLI tarball URL is not exact-version registry authority');
  }
  const platform = identity.platform;
  if (!platform || typeof platform !== 'object') return [...errors, 'frozen Codex CLI platform identity is missing'];
  if (platform.package !== '@openai/codex') errors.push('frozen Codex CLI platform package is invalid');
  if (platform.version !== `${identity.version}-darwin-arm64`) errors.push('frozen Codex CLI platform version is not bound to the base version');
  if (!npmIntegrityPattern.test(String(platform.npm_integrity))) errors.push('frozen Codex CLI platform npm integrity is invalid');
  if (!digestPattern.test(String(platform.tarball_sha256))) errors.push('frozen Codex CLI platform tarball SHA-256 is invalid');
  if (platform.tarball_url !== `https://registry.npmjs.org/@openai/codex/-/codex-${platform.version}.tgz`) {
    errors.push('frozen Codex CLI platform tarball URL is not exact-version registry authority');
  }
  return errors;
}

export function sha256File(filePath: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

export async function sha256FileAsync(filePath: string): Promise<string> {
  return await new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

function collectTreeEntries(root: string, relative = ''): string[] {
  const directory = path.join(root, relative);
  return fs.readdirSync(directory, { withFileTypes: true }).sort((left, right) => left.name.localeCompare(right.name))
    .flatMap((entry) => {
      const childRelative = path.posix.join(relative.split(path.sep).join('/'), entry.name);
      const childPath = path.join(root, childRelative);
      const stat = fs.lstatSync(childPath);
      const mode = (stat.mode & 0o777).toString(8);
      if (entry.isDirectory()) return [`D\t${childRelative}\t${mode}`, ...collectTreeEntries(root, childRelative)];
      if (entry.isSymbolicLink()) return [`L\t${childRelative}\t${mode}\t${fs.readlinkSync(childPath)}`];
      return [`F\t${childRelative}\t${mode}\t${stat.size}\t${sha256File(childPath)}`];
    });
}

export function sha256Tree(root: string): string {
  if (!fs.statSync(root).isDirectory()) throw new Error(`Packaged tree is not a directory: ${root}`);
  return crypto.createHash('sha256').update(`${collectTreeEntries(root).join('\n')}\n`).digest('hex');
}

type TreePlanEntry =
  | { kind: 'line'; line: string }
  | { kind: 'file'; childRelative: string; mode: string; size: number; childPath: string };

async function collectTreePlanAsync(root: string, relative = ''): Promise<TreePlanEntry[]> {
  const directory = path.join(root, relative);
  const dirents = (await fs.promises.readdir(directory, { withFileTypes: true }))
    .sort((left, right) => left.name.localeCompare(right.name));
  const out: TreePlanEntry[] = [];
  for (const entry of dirents) {
    const childRelative = path.posix.join(relative.split(path.sep).join('/'), entry.name);
    const childPath = path.join(root, childRelative);
    const stat = await fs.promises.lstat(childPath);
    const mode = (stat.mode & 0o777).toString(8);
    if (entry.isDirectory()) {
      out.push({ kind: 'line', line: `D\t${childRelative}\t${mode}` });
      out.push(...(await collectTreePlanAsync(root, childRelative)));
    } else if (entry.isSymbolicLink()) {
      const target = await fs.promises.readlink(childPath);
      out.push({ kind: 'line', line: `L\t${childRelative}\t${mode}\t${target}` });
    } else {
      out.push({ kind: 'file', childRelative, mode, size: stat.size, childPath });
    }
  }
  return out;
}

/**
 * Concurrently hashes regular files inside a packaged directory tree while preserving the exact
 * sorted line format and SHA-256 digest produced by synchronous `sha256Tree`.
 */
export async function sha256TreeAsync(
  root: string,
  concurrency = Math.max(8, Math.min(32, os.availableParallelism() * 2)),
): Promise<string> {
  if (!(await fs.promises.stat(root)).isDirectory()) {
    throw new Error(`Packaged tree is not a directory: ${root}`);
  }
  const plan = await collectTreePlanAsync(root);
  const lines = new Array<string>(plan.length);
  const fileIndices: number[] = [];
  for (let i = 0; i < plan.length; i += 1) {
    const item = plan[i];
    if (item.kind === 'line') lines[i] = item.line;
    else fileIndices.push(i);
  }
  let cursor = 0;
  const workerCount = Math.min(Math.max(1, concurrency), fileIndices.length || 1);
  await Promise.all(Array.from({ length: workerCount }, async () => {
    while (cursor < fileIndices.length) {
      const planIdx = fileIndices[cursor];
      cursor += 1;
      const item = plan[planIdx];
      if (item.kind !== 'file') continue;
      const fileDigest = item.size <= 1_048_576
        ? crypto.createHash('sha256').update(await fs.promises.readFile(item.childPath)).digest('hex')
        : await sha256FileAsync(item.childPath);
      lines[planIdx] = `F\t${item.childRelative}\t${item.mode}\t${item.size}\t${fileDigest}`;
    }
  }));
  return crypto.createHash('sha256').update(`${lines.join('\n')}\n`).digest('hex');
}

export type BuildArtifactCohortV2Input = {
  appSha: string;
  shellSha: string;
  frameworkSha?: string;
  version: string;
  kind: 'standard' | 'full';
  artifactPath: string;
  artifactName: string;
  packagedTreePath: string;
  appProductProfilePath: string;
  guiProductContractPath?: string;
  smokeHarnessPath: string;
  compiledExpectationsPath?: string;
  qualificationInputManifestPath: string;
  fullInputManifestPath?: string;
  fullPackageManifestPath?: string;
  fullToolchainObservationReceiptPath?: string;
  actionsRunId: string;
  actionsRunAttempt: string;
  actionsArtifactName: string;
  stableSessionId?: string;
  releaseCohortRef?: string;
};

function assembleArtifactCohortV2(
  input: BuildArtifactCohortV2Input,
  digests: {
    artifactSha256: string;
    artifactSizeBytes: number;
    packagedTreeSha256: string;
  },
): BuildArtifactCohortV2 {
  let profile: { semantic_digest?: string; probe_digest?: string } | undefined;
  if (input.compiledExpectationsPath && fs.existsSync(input.compiledExpectationsPath)) {
    const compiled = JSON.parse(fs.readFileSync(input.compiledExpectationsPath, 'utf8'));
    profile = compiled?.profiles?.[input.kind];
    if (
      typeof profile?.semantic_digest !== 'string' || !digestPattern.test(profile.semantic_digest) ||
      typeof profile?.probe_digest !== 'string' || !digestPattern.test(profile.probe_digest)
    ) {
      throw new Error(`Compiled ${input.kind} first-run expectations are missing valid semantic/probe digests.`);
    }
  }
  if (input.kind === 'full' && (!input.fullInputManifestPath || !input.fullPackageManifestPath)) {
    throw new Error('Full artifact cohort requires its input selection and actual package manifest paths.');
  }
  if (input.kind === 'full' && !input.fullToolchainObservationReceiptPath) {
    throw new Error('Full artifact cohort requires a toolchain observation receipt.');
  }
  const qualificationInput = JSON.parse(fs.readFileSync(input.qualificationInputManifestPath, 'utf8'));
  if (qualificationInput?.schema !== 'opl_app_release_qualification_input_manifest.v1') {
    throw new Error('Release qualification input manifest schema is invalid.');
  }
  const codexCli = qualificationInput?.runtime_payloads?.codex_cli as FrozenCodexCliIdentityV1;
  const codexErrors = validateFrozenCodexCliIdentity(codexCli);
  if (codexErrors.length > 0) throw new Error(`Release qualification inputs are invalid: ${codexErrors.join('; ')}`);
  let framework: FullFrameworkIdentity | undefined;
  if (input.kind === 'full') {
    const component = JSON.parse(fs.readFileSync(input.fullPackageManifestPath!, 'utf8')).components?.opl;
    if (component?.framework_api_version === '2.0') {
      const appProfile = JSON.parse(fs.readFileSync(input.appProductProfilePath, 'utf8'));
      framework = {
        api_version: '2.0',
        version: component.framework_daemon_version,
        official_root_package_ids: appProfile.official_profile?.desired_root_package_ids,
      };
      if (!isFullFrameworkIdentity(framework) || !input.frameworkSha || component.git_commit !== input.frameworkSha) {
        throw new Error('Full Framework identity must bind the selected commit, daemon version and Official Profile.');
      }
    } else if (component?.framework_api_version != null && component.framework_api_version !== '1.0') {
      throw new Error(`Unsupported Full Framework API version: ${component.framework_api_version}`);
    }
  }
  return {
    schema: 'opl_app_build_artifact_cohort.v2',
    release: {
      stable_session_id: input.stableSessionId || null,
      release_cohort_ref: input.releaseCohortRef || null,
    },
    cohort: {
      app_sha: input.appSha,
      shell_sha: input.shellSha,
      framework_sha: input.frameworkSha || null,
    },
    build: { version: input.version, kind: input.kind },
    artifact: {
      name: input.artifactName,
      sha256: digests.artifactSha256,
      size_bytes: digests.artifactSizeBytes,
    },
    actions: {
      run_id: input.actionsRunId,
      run_attempt: input.actionsRunAttempt,
      artifact_name: input.actionsArtifactName,
    },
    digests: {
      packaged_tree_sha256: digests.packagedTreeSha256,
      app_product_profile_sha256: sha256File(input.appProductProfilePath),
      ...(input.guiProductContractPath && fs.existsSync(input.guiProductContractPath)
        ? { gui_product_contract_sha256: sha256File(input.guiProductContractPath) }
        : {}),
      smoke_harness_sha256: sha256File(input.smokeHarnessPath),
      ...(profile ? {
        compiled_expectation_semantic_sha256: profile.semantic_digest,
        compiled_expectation_probe_sha256: profile.probe_digest,
      } : {}),
      qualification_input_manifest_sha256: sha256File(input.qualificationInputManifestPath),
      ...(input.kind === 'full' ? {
        full_input_manifest_sha256: sha256File(input.fullInputManifestPath!),
        full_package_manifest_sha256: sha256File(input.fullPackageManifestPath!),
        full_toolchain_observation_receipt_sha256: sha256File(input.fullToolchainObservationReceiptPath!),
      } : {}),
    },
    qualification_runtime: { codex_cli: codexCli, ...(framework ? { framework } : {}) },
  };
}

export function buildArtifactCohortV2(input: BuildArtifactCohortV2Input): BuildArtifactCohortV2 {
  return assembleArtifactCohortV2(input, {
    artifactSha256: sha256File(input.artifactPath),
    artifactSizeBytes: fs.statSync(input.artifactPath).size,
    packagedTreeSha256: sha256Tree(input.packagedTreePath),
  });
}

export async function buildArtifactCohortV2Async(input: BuildArtifactCohortV2Input): Promise<BuildArtifactCohortV2> {
  const [artifactStat, artifactSha256, packagedTreeSha256] = await Promise.all([
    fs.promises.stat(input.artifactPath),
    sha256FileAsync(input.artifactPath),
    sha256TreeAsync(input.packagedTreePath),
  ]);
  return assembleArtifactCohortV2(input, {
    artifactSha256,
    artifactSizeBytes: artifactStat.size,
    packagedTreeSha256,
  });
}

export function validateArtifactCohortV2(
  manifest: BuildArtifactCohortV2,
  expected: {
    appSha: string;
    shellSha: string;
    frameworkSha?: string;
    version?: string;
    artifactPath?: string;
    actionsRunId?: string;
    stableSessionId?: string;
    releaseCohortRef?: string;
  },
): string[] {
  const errors: string[] = [];
  if (manifest.schema !== 'opl_app_build_artifact_cohort.v2') return [`unsupported schema ${String(manifest.schema)}`];
  if (!manifest.release || !manifest.cohort || !manifest.build || !manifest.artifact || !manifest.actions || !manifest.digests || !manifest.qualification_runtime) {
    return ['manifest is missing required v2 identity sections'];
  }
  if (manifest.release.stable_session_id !== null && !/^sha256:[0-9a-f]{64}$/.test(manifest.release.stable_session_id)) {
    errors.push('stable_session_id must be a lowercase sha256 ref');
  }
  if (manifest.release.release_cohort_ref !== null && !/^sha256:[0-9a-f]{64}$/.test(manifest.release.release_cohort_ref)) {
    errors.push('release_cohort_ref must be a lowercase sha256 ref');
  }
  if (expected.stableSessionId && manifest.release.stable_session_id !== expected.stableSessionId) {
    errors.push(`stable_session_id expected ${expected.stableSessionId} but artifact contains ${String(manifest.release.stable_session_id)}`);
  }
  if (expected.releaseCohortRef && manifest.release.release_cohort_ref !== expected.releaseCohortRef) {
    errors.push(`release_cohort_ref expected ${expected.releaseCohortRef} but artifact contains ${String(manifest.release.release_cohort_ref)}`);
  }
  for (const [label, value] of [
    ['manifest app_sha', manifest.cohort?.app_sha],
    ['manifest shell_sha', manifest.cohort?.shell_sha],
    ['expected app_sha', expected.appSha],
    ['expected shell_sha', expected.shellSha],
  ] as const) {
    if (!shaPattern.test(value || '')) errors.push(`${label} must be a 40-character Git SHA`);
  }
  if (manifest.cohort?.app_sha !== expected.appSha) errors.push(`app_sha expected ${expected.appSha} but artifact contains ${manifest.cohort?.app_sha}`);
  if (manifest.cohort?.shell_sha !== expected.shellSha) errors.push(`shell_sha expected ${expected.shellSha} but artifact contains ${manifest.cohort?.shell_sha}`);
  if (expected.frameworkSha && manifest.cohort?.framework_sha !== expected.frameworkSha) errors.push(`framework_sha expected ${expected.frameworkSha} but artifact contains ${String(manifest.cohort?.framework_sha)}`);
  if (expected.version && manifest.build?.version !== expected.version) errors.push(`version expected ${expected.version} but artifact contains ${manifest.build?.version}`);
  if (expected.actionsRunId && manifest.actions?.run_id !== expected.actionsRunId) errors.push(`actions run expected ${expected.actionsRunId} but artifact contains ${manifest.actions?.run_id}`);
  if (!manifest.artifact?.name || !digestPattern.test(manifest.artifact?.sha256 || '') || !Number.isSafeInteger(manifest.artifact?.size_bytes) || manifest.artifact.size_bytes <= 0) errors.push('artifact identity must include name, SHA-256, and positive size');
  for (const [label, value] of Object.entries(manifest.digests || {})) {
    if (!digestPattern.test(value)) errors.push(`${label} must be a SHA-256 digest`);
  }
  const requiredDigestNames = [
    'packaged_tree_sha256',
    'app_product_profile_sha256',
    'smoke_harness_sha256',
    'qualification_input_manifest_sha256',
  ];
  for (const name of requiredDigestNames) {
    if (!digestPattern.test(String((manifest.digests as Record<string, unknown>)?.[name] ?? ''))) {
      errors.push(`manifest digest ${name} is missing`);
    }
  }
  for (const optionalName of [
    'gui_product_contract_sha256',
    'compiled_expectation_semantic_sha256',
    'compiled_expectation_probe_sha256',
  ]) {
    const value = (manifest.digests as Record<string, unknown>)?.[optionalName];
    if (value !== undefined && !digestPattern.test(String(value))) {
      errors.push(`${optionalName} must be a SHA-256 digest when present`);
    }
  }
  const allowedDigestNames = new Set([
    ...requiredDigestNames,
    'gui_product_contract_sha256',
    'compiled_expectation_semantic_sha256',
    'compiled_expectation_probe_sha256',
    'full_input_manifest_sha256',
    'full_package_manifest_sha256',
    'full_toolchain_observation_receipt_sha256',
  ]);
  for (const name of Object.keys(manifest.digests ?? {})) {
    if (!allowedDigestNames.has(name)) errors.push(`manifest digest ${name} is unsupported`);
  }
  if (manifest.build.kind === 'full') {
    if (!digestPattern.test(manifest.digests.full_input_manifest_sha256 || '')) errors.push('Full input manifest digest is missing');
    if (!digestPattern.test(manifest.digests.full_package_manifest_sha256 || '')) errors.push('Full package manifest digest is missing');
    if (!digestPattern.test(manifest.digests.full_toolchain_observation_receipt_sha256 || '')) errors.push('Full toolchain observation receipt digest is missing');
  }
  if (!digestPattern.test(manifest.digests.qualification_input_manifest_sha256 || '')) errors.push('Qualification input manifest digest is missing');
  errors.push(...validateFrozenCodexCliIdentity(manifest.qualification_runtime.codex_cli));
  if (manifest.qualification_runtime.framework !== undefined
    && (manifest.build.kind !== 'full' || !isFullFrameworkIdentity(manifest.qualification_runtime.framework))) {
    errors.push('Invalid Full Framework qualification identity');
  }
  if (expected.artifactPath) {
    const actualSize = fs.statSync(expected.artifactPath).size;
    const actualSha = sha256File(expected.artifactPath);
    if (manifest.artifact.size_bytes !== actualSize) errors.push(`artifact size expected ${manifest.artifact.size_bytes} but downloaded ${actualSize}`);
    if (manifest.artifact.sha256 !== actualSha) errors.push(`artifact SHA-256 expected ${manifest.artifact.sha256} but downloaded ${actualSha}`);
  }
  return errors;
}
