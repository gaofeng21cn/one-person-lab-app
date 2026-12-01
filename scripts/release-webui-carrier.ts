#!/usr/bin/env node

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

type JsonRecord = Record<string, unknown>;
type WebuiArchitecture = 'amd64' | 'arm64';

type ExpectedIdentity = {
  version?: string;
  bundleDigest?: string;
  cohortRef?: string;
  appSha?: string;
  shellSha?: string;
  frameworkSha?: string;
  architecture?: string;
};

const digestPattern = /^sha256:[0-9a-f]{64}$/;
const gitShaPattern = /^[0-9a-f]{40}$/;
const versionPattern = /^[0-9]{2}\.(?:[1-9]|1[0-2])\.(?:[1-9]|[12][0-9]|3[01])(?:-r[1-9][0-9]*|-preview\.r[1-9][0-9]*|-nightly(?:\.r[1-9][0-9]*)?)?$/;
const immutableImagePattern = /^[a-z0-9.-]+(?::[0-9]+)?\/[a-z0-9._/-]+@(sha256:[0-9a-f]{64})$/;
const requiredArchitectures = ['amd64', 'arm64'] as const;
const requiredInputIds = [
  'app_source',
  'base_image',
  'codex_cli',
  'dockerfile',
  'framework_seed',
  'qualification_harness',
  'shell_webui_source',
] as const;

function fail(message: string): never {
  throw new Error(message);
}

function record(value: unknown, label: string): JsonRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return fail(`${label} must be an object`);
  }
  return value as JsonRecord;
}

function exactKeys(value: JsonRecord, keys: readonly string[], label: string): void {
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  if (actual.length !== expected.length || actual.some((key, index) => key !== expected[index])) {
    fail(`${label} must contain exactly [${expected.join(', ')}], got [${actual.join(', ')}]`);
  }
}

function stringValue(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim()) return fail(`${label} must be a non-empty string`);
  return value;
}

function exactString(value: unknown, expected: string, label: string): string {
  const actual = stringValue(value, label);
  if (actual !== expected) fail(`${label} expected ${expected}, got ${actual}`);
  return actual;
}

function architectureValue(value: unknown, label: string): WebuiArchitecture {
  const architecture = stringValue(value, label);
  if (!requiredArchitectures.includes(architecture as WebuiArchitecture)) {
    fail(`${label} must be amd64 or arm64`);
  }
  return architecture as WebuiArchitecture;
}

function digestValue(value: unknown, label: string): string {
  const actual = stringValue(value, label);
  if (!digestPattern.test(actual)) fail(`${label} must be a sha256 digest reference`);
  return actual;
}

function gitShaValue(value: unknown, label: string): string {
  const actual = stringValue(value, label);
  if (!gitShaPattern.test(actual)) fail(`${label} must be a 40-character lowercase Git SHA`);
  return actual;
}

function positiveInteger(value: unknown, label: string): number {
  if (!Number.isSafeInteger(value) || Number(value) <= 0) return fail(`${label} must be a positive integer`);
  return Number(value);
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const object = value as JsonRecord;
  return `{${Object.keys(object)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(object[key])}`)
    .join(',')}}`;
}

function sha256(bytes: string | Buffer): string {
  return `sha256:${crypto.createHash('sha256').update(bytes).digest('hex')}`;
}

function readJson(filePath: string, label: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8')) as unknown;
  } catch (error) {
    fail(`${label} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function fileDigest(filePath: string): string {
  return sha256(fs.readFileSync(filePath));
}

export function verifyDockerContextPolicy(dockerIgnorePath: string): JsonRecord {
  let rules: string[];
  try {
    rules = fs
      .readFileSync(dockerIgnorePath, 'utf8')
      .split(/\r?\n/)
      .map((rule) => rule.trim())
      .filter((rule) => rule && !rule.startsWith('#'));
  } catch (error) {
    fail(`Shell .dockerignore is unreadable: ${error instanceof Error ? error.message : String(error)}`);
  }
  const recursiveTgzRule = '**/*.tgz';
  const frozenCodexException = '!.opl-frozen-inputs/codex-cli.tgz';
  const optionalAuditedFrozenTgzExceptions = new Set([
    '!.opl-frozen-inputs/bun-linux-aarch64.tgz',
  ]);
  const recursiveIndex = rules.indexOf(recursiveTgzRule);
  const tgzRules = rules.filter((rule) => rule.endsWith('.tgz'));
  if (
    recursiveIndex < 0 ||
    rules[recursiveIndex + 1] !== frozenCodexException ||
    tgzRules.length < 2 ||
    tgzRules[0] !== recursiveTgzRule ||
    tgzRules[1] !== frozenCodexException ||
    new Set(tgzRules).size !== tgzRules.length ||
    !tgzRules.slice(2).every((rule) => optionalAuditedFrozenTgzExceptions.has(rule))
  ) {
    fail('Shell Docker context must recursively exclude tgz files and admit only audited frozen input archives');
  }
  return {
    schema: 'opl_app_webui_docker_context_policy_verification.v1',
    status: 'passed',
    recursive_tgz_rule: recursiveTgzRule,
    frozen_codex_exception: frozenCodexException,
  };
}

function verifyCodexArchive(
  codexInput: JsonRecord,
  artifactDirectory: string,
  artifactName: string,
  platformCpu?: string,
): JsonRecord {
  const codexRef = stringValue(codexInput.ref, 'Codex artifact ref');
  const codexVersion = codexRef.slice('@openai/codex@'.length);
  const directoryPath = path.resolve(artifactDirectory);
  let directoryStat: fs.Stats;
  try {
    directoryStat = fs.lstatSync(directoryPath);
  } catch (error) {
    fail(`frozen Codex artifact directory is missing: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!directoryStat.isDirectory() || directoryStat.isSymbolicLink()) {
    fail('frozen Codex artifact path must be a real directory');
  }
  const entries = fs.readdirSync(directoryPath, { withFileTypes: true });
  if (entries.length !== 1 || entries[0].name !== artifactName) {
    fail(`frozen Codex artifact must contain exactly one entry named ${artifactName}`);
  }
  const artifactPath = path.join(directoryPath, entries[0].name);
  const artifactStat = fs.lstatSync(artifactPath);
  if (!entries[0].isFile() || entries[0].isSymbolicLink() || !artifactStat.isFile() || artifactStat.isSymbolicLink()) {
    fail(`frozen Codex artifact ${artifactName} must be a regular file, never a symlink`);
  }
  const artifactDigest = fileDigest(artifactPath);
  exactString(artifactDigest, String(codexInput.digest), 'frozen Codex artifact digest');
  const artifactSize = positiveInteger(artifactStat.size, 'frozen Codex artifact size');
  if (artifactSize !== codexInput.size_bytes) {
    fail(`frozen Codex artifact size expected ${String(codexInput.size_bytes)}, got ${artifactSize}`);
  }

  const listing = spawnSync('tar', ['-tzf', artifactPath], {
    encoding: 'utf8',
    maxBuffer: 8 * 1024 * 1024,
  });
  if (listing.status !== 0) {
    fail(`frozen Codex artifact is not a readable tgz: ${listing.stderr.trim()}`);
  }
  const packageJsonEntries = listing.stdout
    .split(/\r?\n/)
    .map((entry) => entry.replace(/^\.\//, ''))
    .filter((entry) => entry === 'package/package.json');
  if (packageJsonEntries.length !== 1) {
    fail('frozen Codex artifact must contain exactly one package/package.json');
  }
  const packageJsonRead = spawnSync('tar', ['-xOzf', artifactPath, 'package/package.json'], {
    encoding: 'utf8',
    maxBuffer: 8 * 1024 * 1024,
  });
  if (packageJsonRead.status !== 0) {
    fail(`cannot read frozen Codex package identity: ${packageJsonRead.stderr.trim()}`);
  }
  let packageJson: JsonRecord;
  try {
    packageJson = record(JSON.parse(packageJsonRead.stdout) as unknown, 'frozen Codex package.json');
  } catch (error) {
    fail(`frozen Codex package.json is invalid: ${error instanceof Error ? error.message : String(error)}`);
  }
  exactString(packageJson.name, '@openai/codex', 'frozen Codex package name');
  exactString(packageJson.version, codexVersion, 'frozen Codex package version');
  if (platformCpu && (
    !Array.isArray(packageJson.os) || packageJson.os.length !== 1 || packageJson.os[0] !== 'linux' ||
    !Array.isArray(packageJson.cpu) || packageJson.cpu.length !== 1 || packageJson.cpu[0] !== platformCpu
  )) {
    fail(`frozen Codex platform package metadata must target linux/${platformCpu}`);
  }
  return {
    artifact_name: artifactName,
    ref: codexRef,
    digest: artifactDigest,
    size_bytes: artifactSize,
    package_name: packageJson.name,
    package_version: packageJson.version,
  };
}

function verifyCodexArtifact(buildInputPath: string, artifactDirectory: string, platformDirectory: string): JsonRecord {
  const input = validateBuildInput(readJson(buildInputPath, 'build input'));
  const inputs = input.inputs as JsonRecord[];
  const cli = inputs.find((candidate) => candidate.id === 'codex_cli');
  if (!cli) fail('build input has no codex_cli input');
  const platform = inputs.find((candidate) => candidate.id === 'codex_platform');
  if (platform && !platformDirectory) fail('frozen Codex platform artifact requires --platform-artifact-dir');
  if (!platform && platformDirectory) fail('build input has no sealed codex_platform artifact');

  const summary = {
    schema: 'opl_app_webui_codex_artifact_verification.v1',
    status: 'passed',
    ...verifyCodexArchive(cli, artifactDirectory, 'codex-cli.tgz'),
  };
  if (!platform) return summary;
  const lane = record(input.platform, 'build input platform');
  const cpu = lane.architecture === 'amd64' ? 'x64' : 'arm64';
  return { ...summary, platform: verifyCodexArchive(platform, platformDirectory, 'codex-platform.tgz', cpu) };
}

function validateRelease(value: unknown): JsonRecord {
  const release = record(value, 'release');
  exactKeys(release, ['version', 'bundle_digest', 'cohort_ref'], 'release');
  const version = stringValue(release.version, 'release.version');
  if (!versionPattern.test(version)) fail('release.version must use YY.M.D or YY.M.D-rN');
  return {
    version,
    bundle_digest: digestValue(release.bundle_digest, 'release.bundle_digest'),
    cohort_ref: digestValue(release.cohort_ref, 'release.cohort_ref'),
  };
}

function validateCohort(value: unknown): JsonRecord {
  const cohort = record(value, 'cohort');
  exactKeys(cohort, ['app_sha', 'shell_sha', 'framework_sha'], 'cohort');
  return {
    app_sha: gitShaValue(cohort.app_sha, 'cohort.app_sha'),
    shell_sha: gitShaValue(cohort.shell_sha, 'cohort.shell_sha'),
    framework_sha: gitShaValue(cohort.framework_sha, 'cohort.framework_sha'),
  };
}

function validateSourceCutoff(value: unknown): JsonRecord {
  const cutoff = record(value, 'source_cutoff');
  exactKeys(
    cutoff,
    [
      'observed_at',
      'policy',
      'post_freeze_remote_refresh_allowed',
      'later_authority_advancement_invalidates_bundle',
    ],
    'source_cutoff',
  );
  const observedAt = stringValue(cutoff.observed_at, 'source_cutoff.observed_at');
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(observedAt) || Number.isNaN(Date.parse(observedAt))) {
    fail('source_cutoff.observed_at must be a canonical UTC timestamp');
  }
  exactString(cutoff.policy, 'single_read_at_freeze_admission', 'source_cutoff.policy');
  if (cutoff.post_freeze_remote_refresh_allowed !== false) {
    fail('source_cutoff.post_freeze_remote_refresh_allowed must be false');
  }
  if (cutoff.later_authority_advancement_invalidates_bundle !== false) {
    fail('source_cutoff.later_authority_advancement_invalidates_bundle must be false');
  }
  return {
    observed_at: observedAt,
    policy: 'single_read_at_freeze_admission',
    post_freeze_remote_refresh_allowed: false,
    later_authority_advancement_invalidates_bundle: false,
  };
}

function validatePlatform(value: unknown): { os: 'linux'; architecture: WebuiArchitecture } {
  const platform = record(value, 'platform');
  exactKeys(platform, ['os', 'architecture'], 'platform');
  exactString(platform.os, 'linux', 'platform.os');
  return { os: 'linux', architecture: architectureValue(platform.architecture, 'platform.architecture') };
}

function validateInputs(value: unknown, cohort: JsonRecord, architecture: WebuiArchitecture): JsonRecord[] {
  if (!Array.isArray(value)) fail('inputs must be an array');
  const inputs = value.map((candidate, index) => {
    const input = record(candidate, `inputs[${index}]`);
    exactKeys(input, ['id', 'ref', 'digest', 'size_bytes'], `inputs[${index}]`);
    const id = stringValue(input.id, `inputs[${index}].id`);
    if (id !== 'codex_platform' && !requiredInputIds.includes(id as (typeof requiredInputIds)[number])) {
      fail(`inputs[${index}].id is not an allowed frozen WebUI input: ${id}`);
    }
    return {
      id,
      ref: stringValue(input.ref, `inputs[${index}].ref`),
      digest: digestValue(input.digest, `inputs[${index}].digest`),
      size_bytes: positiveInteger(input.size_bytes, `inputs[${index}].size_bytes`),
    };
  });
  inputs.sort((left, right) => String(left.id).localeCompare(String(right.id)));
  const ids = inputs.map((input) => String(input.id));
  if (new Set(ids).size !== ids.length || requiredInputIds.some((id) => !ids.includes(id))) {
    fail(`inputs must contain each required id exactly once: ${requiredInputIds.join(', ')}`);
  }
  const byId = new Map(inputs.map((input) => [String(input.id), input]));
  exactString(byId.get('app_source')?.ref, String(cohort.app_sha), 'inputs.app_source.ref');
  exactString(byId.get('shell_webui_source')?.ref, String(cohort.shell_sha), 'inputs.shell_webui_source.ref');
  exactString(byId.get('framework_seed')?.ref, String(cohort.framework_sha), 'inputs.framework_seed.ref');
  exactString(byId.get('dockerfile')?.ref, 'shells/studio/Dockerfile', 'inputs.dockerfile.ref');
  exactString(
    byId.get('qualification_harness')?.ref,
    'scripts/validate-webui-runtime-image.ts',
    'inputs.qualification_harness.ref',
  );
  const baseImage = byId.get('base_image');
  const baseRefMatch = String(baseImage?.ref).match(/@(sha256:[0-9a-f]{64})$/);
  if (!baseRefMatch) fail('inputs.base_image.ref must be an immutable OCI digest reference');
  exactString(baseRefMatch[1], String(baseImage?.digest), 'inputs.base_image ref digest');
  const codexRef = String(byId.get('codex_cli')?.ref);
  if (!/^@openai\/codex@[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?$/.test(codexRef)) {
    fail('inputs.codex_cli.ref must be an exact @openai/codex version, never latest or a range');
  }
  const platformPackage = byId.get('codex_platform');
  if (platformPackage) {
    const cpu = architecture === 'amd64' ? 'x64' : 'arm64';
    exactString(platformPackage.ref, `${codexRef}-linux-${cpu}`, 'inputs.codex_platform.ref');
  }
  return inputs;
}

function buildInputCore(raw: unknown): JsonRecord {
  const input = record(raw, 'build input');
  const allowedKeys = ['schema', 'release', 'source_cutoff', 'cohort', 'platform', 'inputs'];
  if ('content_fingerprint' in input) allowedKeys.push('content_fingerprint');
  exactKeys(input, allowedKeys, 'build input');
  exactString(input.schema, 'opl_app_webui_build_input.v1', 'build input.schema');
  const cohort = validateCohort(input.cohort);
  const platform = validatePlatform(input.platform);
  return {
    schema: 'opl_app_webui_build_input.v1',
    release: validateRelease(input.release),
    source_cutoff: validateSourceCutoff(input.source_cutoff),
    cohort,
    platform,
    inputs: validateInputs(input.inputs, cohort, platform.architecture),
  };
}

function validateBuildInput(raw: unknown): JsonRecord {
  const input = record(raw, 'build input');
  const core = buildInputCore(input);
  const expectedFingerprint = sha256(canonicalJson(core));
  const actualFingerprint = digestValue(input.content_fingerprint, 'build input.content_fingerprint');
  if (actualFingerprint !== expectedFingerprint) {
    fail(`build input content_fingerprint expected ${expectedFingerprint}, got ${actualFingerprint}`);
  }
  return { ...core, content_fingerprint: expectedFingerprint };
}

function validateExpectedIdentity(buildInput: JsonRecord, expected: ExpectedIdentity): void {
  const release = record(buildInput.release, 'release');
  const cohort = record(buildInput.cohort, 'cohort');
  const platform = record(buildInput.platform, 'platform');
  const comparisons = [
    ['release.version', expected.version, release.version],
    ['release.bundle_digest', expected.bundleDigest, release.bundle_digest],
    ['release.cohort_ref', expected.cohortRef, release.cohort_ref],
    ['cohort.app_sha', expected.appSha, cohort.app_sha],
    ['cohort.shell_sha', expected.shellSha, cohort.shell_sha],
    ['cohort.framework_sha', expected.frameworkSha, cohort.framework_sha],
    ['platform.architecture', expected.architecture, platform.architecture],
  ] as const;
  for (const [label, wanted, actual] of comparisons) {
    if (wanted !== undefined && wanted !== actual) fail(`${label} expected ${wanted}, got ${String(actual)}`);
  }
}

function imageInspectRecord(raw: unknown): JsonRecord {
  if (Array.isArray(raw)) {
    if (raw.length !== 1) fail('image inspect must contain exactly one image');
    return record(raw[0], 'image inspect[0]');
  }
  return record(raw, 'image inspect');
}

function labelMap(image: JsonRecord): JsonRecord {
  return record(record(image.Config, 'image inspect Config').Labels, 'image inspect Config.Labels');
}

function immutableImageDigest(imageRef: string): string {
  const match = imageRef.match(immutableImagePattern);
  if (!match) fail('image ref must be an exact immutable OCI ref ending in @sha256:<64 hex>');
  return match[1];
}

function assertBuildLabels(image: JsonRecord, input: JsonRecord, manifestDigest: string): void {
  const labels = labelMap(image);
  const release = record(input.release, 'release');
  const cohort = record(input.cohort, 'cohort');
  const expected = new Map<string, string>([
    ['org.opencontainers.image.source', `https://github.com/${process.env.GITHUB_REPOSITORY || 'gaofeng21cn/one-person-lab-app'}`],
    ['org.opencontainers.image.revision', String(cohort.app_sha)],
    ['org.opencontainers.image.version', String(release.version)],
    ['dev.onepersonlab.release.bundle-digest', String(release.bundle_digest)],
    ['dev.onepersonlab.release.cohort-ref', String(release.cohort_ref)],
    ['dev.onepersonlab.release.build-input-digest', manifestDigest],
    ['dev.onepersonlab.release.content-fingerprint', String(input.content_fingerprint)],
    ['dev.onepersonlab.release.shell-revision', String(cohort.shell_sha)],
    ['dev.onepersonlab.release.framework-revision', String(cohort.framework_sha)],
  ]);
  for (const [key, wanted] of expected) {
    exactString(labels[key], wanted, `image label ${key}`);
  }
  exactString(image.Os, 'linux', 'image inspect Os');
  const platform = record(input.platform, 'build input platform');
  exactString(image.Architecture, String(platform.architecture), 'image inspect Architecture');
}

function validateRuntimeSummary(raw: unknown, image: JsonRecord, appSha: string): JsonRecord {
  const summary = record(raw, 'runtime summary');
  exactString(summary.status, 'passed', 'runtime summary.status');
  exactString(summary.expected_profile, 'webui-full', 'runtime summary.expected_profile');
  exactString(summary.image_id, stringValue(image.Id, 'image inspect Id'), 'runtime summary.image_id');
  exactString(summary.oci_revision, appSha, 'runtime summary.oci_revision');
  const httpHealth = record(summary.http_health, 'runtime summary.http_health');
  exactString(httpHealth.status, 'passed', 'runtime summary.http_health.status');
  const runtimeCliShims = record(summary.runtime_cli_shims, 'runtime summary.runtime_cli_shims');
  exactString(runtimeCliShims.opl, 'passed', 'runtime summary.runtime_cli_shims.opl');
  exactString(runtimeCliShims.codex, 'passed', 'runtime summary.runtime_cli_shims.codex');
  const persistenceRestart = record(summary.persistence_restart, 'runtime summary.persistence_restart');
  exactString(persistenceRestart.status, 'passed', 'runtime summary.persistence_restart.status');
  const expectedPersistenceSurfaces = summary.application_host === 'opl-studio'
    ? ['/data', '/projects', 'Framework app state']
    : ['/data', '/projects', '/data/opl/state/install-manifest.json'];
  if (canonicalJson(persistenceRestart.surfaces) !== canonicalJson(expectedPersistenceSurfaces)) {
    fail('runtime summary.persistence_restart.surfaces must bind /data, /projects, and the install manifest');
  }
  return summary;
}

type PlatformEvidence = {
  architecture: WebuiArchitecture;
  input: JsonRecord;
  inputDigest: string;
  imageSize: number;
  runtimeSummary: JsonRecord;
  childRef: string;
  childDigest: string;
  runtimeSummaryDigest: string;
};

function validatePlatformRegistryReadback(raw: unknown, architecture: WebuiArchitecture): JsonRecord {
  const readback = record(raw, `${architecture} registry readback`);
  exactKeys(readback, ['schema', 'status', 'platform', 'ref', 'digest'], `${architecture} registry readback`);
  exactString(readback.schema, 'opl_app_webui_platform_registry_readback.v1', 'platform registry readback.schema');
  exactString(readback.status, 'passed', 'platform registry readback.status');
  const platform = record(readback.platform, 'platform registry readback.platform');
  exactKeys(platform, ['os', 'architecture'], 'platform registry readback.platform');
  exactString(platform.os, 'linux', 'platform registry readback.platform.os');
  exactString(platform.architecture, architecture, 'platform registry readback.platform.architecture');
  const ref = stringValue(readback.ref, 'platform registry readback.ref');
  exactString(readback.digest, immutableImageDigest(ref), 'platform registry readback.digest');
  return readback;
}

function platformEvidence(root: string): PlatformEvidence[] {
  const resolvedRoot = path.resolve(root);
  const directories = fs.readdirSync(resolvedRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  if (canonicalJson(directories) !== canonicalJson(requiredArchitectures)) {
    fail(`platform evidence root must contain exactly ${requiredArchitectures.join(', ')}`);
  }
  const evidence = requiredArchitectures.map((architecture) => {
    const platformRoot = path.join(resolvedRoot, architecture);
    const inputPath = path.join(platformRoot, 'build-input.json');
    const imageInspectPath = path.join(platformRoot, 'image-inspect.json');
    const runtimeSummaryPath = path.join(platformRoot, 'runtime-summary.json');
    const registryReadbackPath = path.join(platformRoot, 'registry-readback.json');
    const imageSizePath = path.join(platformRoot, 'image-size.txt');
    const input = validateBuildInput(readJson(inputPath, `${architecture} build input`));
    const platform = record(input.platform, `${architecture} build input platform`);
    exactString(platform.architecture, architecture, `${architecture} build input platform.architecture`);
    const inputDigest = fileDigest(inputPath);
    const image = imageInspectRecord(readJson(imageInspectPath, `${architecture} image inspect`));
    assertBuildLabels(image, input, inputDigest);
    const cohort = record(input.cohort, `${architecture} cohort`);
    const runtimeSummary = validateRuntimeSummary(
      readJson(runtimeSummaryPath, `${architecture} runtime summary`),
      image,
      String(cohort.app_sha),
    );
    const registry = validatePlatformRegistryReadback(
      readJson(registryReadbackPath, `${architecture} registry readback`),
      architecture,
    );
    const imageSize = Number(fs.readFileSync(imageSizePath, 'utf8').trim());
    positiveInteger(imageSize, `${architecture} image size`);
    return {
      architecture,
      input,
      inputDigest,
      imageSize,
      runtimeSummary,
      childRef: String(registry.ref),
      childDigest: String(registry.digest),
      runtimeSummaryDigest: fileDigest(runtimeSummaryPath),
    };
  });
  const [first, ...rest] = evidence;
  for (const item of rest) {
    for (const field of ['release', 'source_cutoff', 'cohort'] as const) {
      if (canonicalJson(item.input[field]) !== canonicalJson(first.input[field])) {
        fail(`platform build inputs must share the same ${field}`);
      }
    }
    const sharedInputs = (input: JsonRecord) => (input.inputs as JsonRecord[])
      .filter((entry) => entry.id !== 'base_image' && entry.id !== 'codex_platform');
    if (canonicalJson(sharedInputs(item.input)) !== canonicalJson(sharedInputs(first.input))) {
      fail('platform build inputs must share the same architecture-independent inputs');
    }
    const hasNativeCodex = (input: JsonRecord) => (input.inputs as JsonRecord[])
      .some((entry) => entry.id === 'codex_platform');
    if (hasNativeCodex(item.input) !== hasNativeCodex(first.input)) {
      fail('platform build inputs must agree on whether they seal a native Codex archive');
    }
  }
  return evidence;
}

function validateRegistryReadback(
  raw: unknown,
  imageRef: string,
  version: string,
  platforms: PlatformEvidence[],
): JsonRecord {
  const readback = record(raw, 'registry readback');
  exactKeys(
    readback,
    ['schema', 'status', 'ref', 'digest', 'candidate_ref', 'candidate_digest', 'size_bytes', 'platforms'],
    'registry readback',
  );
  exactString(readback.schema, 'opl_app_webui_registry_readback.v3', 'registry readback.schema');
  exactString(readback.status, 'passed', 'registry readback.status');
  exactString(readback.ref, imageRef, 'registry readback.ref');
  const imageDigest = immutableImageDigest(imageRef);
  exactString(readback.digest, imageDigest, 'registry readback.digest');
  const repository = imageRef.slice(0, imageRef.lastIndexOf('@'));
  const candidateRef = stringValue(readback.candidate_ref, 'registry readback.candidate_ref');
  if (!candidateRef.startsWith(`${repository}:candidate-${version}-`)) {
    fail('registry readback.candidate_ref must be the run-scoped candidate for the release version');
  }
  exactString(readback.candidate_digest, imageDigest, 'registry readback.candidate_digest');
  positiveInteger(readback.size_bytes, 'registry readback.size_bytes');
  if (!Array.isArray(readback.platforms) || readback.platforms.length !== requiredArchitectures.length) {
    fail('registry readback.platforms must contain exactly amd64 and arm64');
  }
  for (const [index, expected] of platforms.entries()) {
    const platform = record(readback.platforms[index], `registry readback.platforms[${index}]`);
    exactKeys(platform, ['os', 'architecture', 'ref', 'digest'], `registry readback.platforms[${index}]`);
    exactString(platform.os, 'linux', `registry readback.platforms[${index}].os`);
    exactString(platform.architecture, expected.architecture, `registry readback.platforms[${index}].architecture`);
    exactString(platform.ref, expected.childRef, `registry readback.platforms[${index}].ref`);
    exactString(platform.digest, expected.childDigest, `registry readback.platforms[${index}].digest`);
  }
  return readback;
}

function buildCarrierReceipt(options: {
  platformEvidenceRoot: string;
  registryReadbackPath: string;
  imageRef: string;
  expected?: ExpectedIdentity;
}): JsonRecord {
  const platforms = platformEvidence(options.platformEvidenceRoot);
  for (const platform of platforms) validateExpectedIdentity(platform.input, options.expected ?? {});
  const first = platforms[0];
  const release = record(first.input.release, 'release');
  const registryReadback = validateRegistryReadback(
    readJson(options.registryReadbackPath, 'registry readback'),
    options.imageRef,
    String(release.version),
    platforms,
  );
  const buildInputs = platforms.map((platform) => ({
    os: 'linux',
    architecture: platform.architecture,
    manifest_digest: platform.inputDigest,
    content_fingerprint: platform.input.content_fingerprint,
  }));
  const buildInputDigest = sha256(canonicalJson(buildInputs));
  const carrierPlatforms = platforms.map((platform) => ({
    os: 'linux',
    architecture: platform.architecture,
    ref: platform.childRef,
    digest: platform.childDigest,
    size_bytes: platform.imageSize,
    content_fingerprint: platform.input.content_fingerprint,
  }));
  const contentFingerprint = sha256(canonicalJson(carrierPlatforms));
  const platformQualifications = platforms.map((platform) => ({
    os: 'linux',
    architecture: platform.architecture,
    image_digest: platform.childDigest,
    build_input_digest: platform.inputDigest,
    content_fingerprint: platform.input.content_fingerprint,
    runtime_summary_sha256: platform.runtimeSummaryDigest,
    runtime_image_id: platform.runtimeSummary.image_id,
  }));
  const imageDigest = immutableImageDigest(options.imageRef);
  return {
    schema: 'opl_app_webui_release_carrier.v1',
    release: first.input.release,
    source_cutoff: first.input.source_cutoff,
    cohort: first.input.cohort,
    build_input: {
      schema: 'opl_app_webui_multiarch_build_input.v1',
      manifest_digest: buildInputDigest,
      platforms: buildInputs,
    },
    carrier: {
      carrier_id: 'docker_webui',
      carrier_kind: 'oci_image',
      package_profile: 'webui-full',
      ref: options.imageRef,
      digest: imageDigest,
      size_bytes: positiveInteger(registryReadback.size_bytes, 'registry readback.size_bytes'),
      content_fingerprint: contentFingerprint,
      os: 'linux',
      architecture: 'multiarch',
      platforms: carrierPlatforms,
    },
    qualification: {
      schema: 'opl_app_webui_runtime_qualification.v1',
      status: 'passed',
      build_stage: 'webui_built',
      qualification_stage: 'webui_qualified',
      image_digest: imageDigest,
      build_input_digest: buildInputDigest,
      content_fingerprint: contentFingerprint,
      runtime_summary_sha256: sha256(canonicalJson(platformQualifications)),
      registry_readback_sha256: fileDigest(options.registryReadbackPath),
      runtime_image_id: `oci-index:${imageDigest}`,
      platform_qualifications: platformQualifications,
    },
  };
}

function validateCarrierReceipt(raw: unknown, options: {
  platformEvidenceRoot: string;
  registryReadbackPath: string;
  imageRef: string;
  expected?: ExpectedIdentity;
}): JsonRecord {
  const receipt = record(raw, 'carrier receipt');
  const expected = buildCarrierReceipt(options);
  if (canonicalJson(receipt) !== canonicalJson(expected)) {
    fail('carrier receipt does not match the exact dual-platform evidence and OCI index readback');
  }
  return receipt;
}

function option(values: Record<string, unknown>, key: string): string {
  return typeof values[key] === 'string' ? String(values[key]) : '';
}

function requiredOption(values: Record<string, unknown>, key: string): string {
  const value = option(values, key);
  if (!value) fail(`Missing required --${key}`);
  return value;
}

function expectedIdentity(values: Record<string, unknown>): ExpectedIdentity {
  return {
    version: option(values, 'expected-version') || undefined,
    bundleDigest: option(values, 'expected-bundle-digest') || undefined,
    cohortRef: option(values, 'expected-cohort-ref') || undefined,
    appSha: option(values, 'expected-app-sha') || undefined,
    shellSha: option(values, 'expected-shell-sha') || undefined,
    frameworkSha: option(values, 'expected-framework-sha') || undefined,
    architecture: option(values, 'expected-architecture') || undefined,
  };
}

function writeCanonical(filePath: string, value: JsonRecord): void {
  fs.writeFileSync(filePath, `${canonicalJson(value)}\n`, 'utf8');
}

function main(
  argv: string[] = process.argv.slice(2),
  io: { stdout: (chunk: string) => void } = { stdout: (chunk) => process.stdout.write(chunk) },
): void {
  const printSummary = (value: JsonRecord): void => {
    io.stdout(`${JSON.stringify(value)}\n`);
  };
  const parsed = parseArgs({
    args: argv,
    options: {
      input: { type: 'string' },
      output: { type: 'string' },
      'build-input': { type: 'string' },
      'platform-evidence-root': { type: 'string' },
      'artifact-dir': { type: 'string' },
      'platform-artifact-dir': { type: 'string' },
      dockerignore: { type: 'string' },
      'image-inspect': { type: 'string' },
      'runtime-summary': { type: 'string' },
      'registry-readback': { type: 'string' },
      'image-ref': { type: 'string' },
      receipt: { type: 'string' },
      'expected-version': { type: 'string' },
      'expected-bundle-digest': { type: 'string' },
      'expected-cohort-ref': { type: 'string' },
      'expected-app-sha': { type: 'string' },
      'expected-shell-sha': { type: 'string' },
      'expected-framework-sha': { type: 'string' },
      'expected-architecture': { type: 'string' },
    },
    allowPositionals: true,
    strict: true,
  });
  const command = parsed.positionals[0];
  const values = parsed.values as Record<string, unknown>;

  if (command === 'seal-build-input') {
    const inputPath = requiredOption(values, 'input');
    const outputPath = requiredOption(values, 'output');
    const draft = record(readJson(inputPath, 'build input draft'), 'build input draft');
    const core = buildInputCore(draft);
    const fingerprint = sha256(canonicalJson(core));
    if (draft.content_fingerprint !== undefined) {
      exactString(draft.content_fingerprint, fingerprint, 'build input draft.content_fingerprint');
    }
    const sealed = { ...core, content_fingerprint: fingerprint };
    writeCanonical(outputPath, sealed);
    printSummary({
      schema: 'opl_app_webui_build_input_seal.v1',
      status: 'passed',
      manifest_digest: fileDigest(outputPath),
      content_fingerprint: fingerprint,
      output: outputPath,
    });
    return;
  }

  if (command === 'verify-build-input') {
    const inputPath = requiredOption(values, 'input');
    const input = validateBuildInput(readJson(inputPath, 'build input'));
    validateExpectedIdentity(input, expectedIdentity(values));
    printSummary({
      schema: 'opl_app_webui_build_input_verification.v1',
      status: 'passed',
      manifest_digest: fileDigest(inputPath),
      content_fingerprint: input.content_fingerprint,
      architecture: record(input.platform, 'platform').architecture,
    });
    return;
  }

  if (command === 'verify-codex-artifact') {
    const summary = verifyCodexArtifact(
      requiredOption(values, 'build-input'),
      requiredOption(values, 'artifact-dir'),
      option(values, 'platform-artifact-dir'),
    );
    printSummary(summary);
    return;
  }

  if (command === 'verify-docker-context-policy') {
    printSummary(verifyDockerContextPolicy(requiredOption(values, 'dockerignore')));
    return;
  }

  if (command === 'write-carrier-receipt') {
    const outputPath = requiredOption(values, 'output');
    const receipt = buildCarrierReceipt({
      platformEvidenceRoot: requiredOption(values, 'platform-evidence-root'),
      registryReadbackPath: requiredOption(values, 'registry-readback'),
      imageRef: requiredOption(values, 'image-ref'),
    });
    writeCanonical(outputPath, receipt);
    printSummary({
      schema: 'opl_app_webui_release_carrier_write.v1',
      status: 'passed',
      receipt_digest: fileDigest(outputPath),
      image_ref: record(receipt.carrier, 'carrier').ref,
      output: outputPath,
    });
    return;
  }

  if (command === 'verify-carrier-receipt') {
    const receiptPath = requiredOption(values, 'receipt');
    const receipt = validateCarrierReceipt(readJson(receiptPath, 'carrier receipt'), {
      platformEvidenceRoot: requiredOption(values, 'platform-evidence-root'),
      registryReadbackPath: requiredOption(values, 'registry-readback'),
      imageRef: requiredOption(values, 'image-ref'),
      expected: expectedIdentity(values),
    });
    printSummary({
      schema: 'opl_app_webui_release_carrier_verification.v1',
      status: 'passed',
      receipt_digest: fileDigest(receiptPath),
      image_ref: record(receipt.carrier, 'carrier').ref,
      release: receipt.release,
    });
    return;
  }

  fail('Usage: release-webui-carrier.ts <seal-build-input|verify-build-input|verify-codex-artifact|verify-docker-context-policy|write-carrier-receipt|verify-carrier-receipt> [options]');
}

export function runWebuiCarrierCli(argv: string[]): { status: number; stdout: string; stderr: string } {
  let stdout = '';
  try {
    main(argv, { stdout: (chunk) => { stdout += chunk; } });
    return { status: 0, stdout, stderr: '' };
  } catch (error) {
    return {
      status: 1,
      stdout,
      stderr: `${error instanceof Error ? error.message : String(error)}\n`,
    };
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
