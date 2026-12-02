import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import YAML from 'yaml';
import { runWebuiCarrierCli } from '../../scripts/release-webui-carrier.ts';
import { validateWebuiDeploymentContract } from '../../scripts/validate-active-shell/runtime-bridge-validator/identity-authority.ts';

const appRoot = process.cwd();
const cliPath = path.join(appRoot, 'scripts', 'release-webui-carrier.ts');
const runtimeValidatorPath = path.join(appRoot, 'scripts', 'validate-webui-runtime-image.ts');
const schemaPath = path.join(appRoot, 'contracts', 'app-webui-release-carrier.schema.json');
const workflowPath = path.join(appRoot, '.github', 'workflows', '_release-webui-carrier.yml');
const developmentWorkflowPath = path.join(appRoot, '.github', 'workflows', 'release-webui-development.yml');
const appSha = 'a'.repeat(40);
const shellSha = 'b'.repeat(40);
const frameworkSha = 'c'.repeat(40);
const bundleDigest = `sha256:${'1'.repeat(64)}`;
const cohortRef = `sha256:${'2'.repeat(64)}`;
const imageDigest = `sha256:${'f'.repeat(64)}`;
const childDigests = {
  amd64: `sha256:${'d'.repeat(64)}`,
  arm64: `sha256:${'e'.repeat(64)}`,
} as const;
type Architecture = keyof typeof childDigests;

function digest(character: string): string {
  return `sha256:${character.repeat(64)}`;
}

function sha256(bytes: Buffer | string): string {
  return `sha256:${crypto.createHash('sha256').update(bytes).digest('hex')}`;
}

function extractHeredoc(source: string, marker: string): string {
  const startToken = `<<'${marker}'\n`;
  const start = source.indexOf(startToken);
  assert.notEqual(start, -1, `missing ${marker} heredoc`);
  const bodyStart = start + startToken.length;
  const end = source.indexOf(`\n${marker}`, bodyStart);
  assert.notEqual(end, -1, `unterminated ${marker} heredoc`);
  return source.slice(bodyStart, end);
}

function draftBuildInput(architecture: Architecture = 'amd64') {
  const baseDigest = digest(architecture === 'amd64' ? '7' : '8');
  const refs: Record<string, string> = {
    app_source: appSha,
    shell_webui_source: shellSha,
    dockerfile: 'shells/studio/Dockerfile',
    framework_seed: frameworkSha,
    codex_cli: '@openai/codex@1.2.3',
    base_image: `docker.io/library/node@${baseDigest}`,
    qualification_harness: 'scripts/validate-webui-runtime-image.ts',
  };
  return {
    schema: 'opl_app_webui_build_input.v1',
    release: {
      version: '26.7.23',
      bundle_digest: bundleDigest,
      cohort_ref: cohortRef,
    },
    source_cutoff: {
      observed_at: '2026-07-23T01:02:03Z',
      policy: 'single_read_at_freeze_admission',
      post_freeze_remote_refresh_allowed: false,
      later_authority_advancement_invalidates_bundle: false,
    },
    cohort: {
      app_sha: appSha,
      shell_sha: shellSha,
      framework_sha: frameworkSha,
    },
    platform: { os: 'linux', architecture },
    inputs: Object.entries(refs).map(([id, ref], index) => ({
      id,
      ref,
      digest: id === 'base_image' ? baseDigest : digest('3456789ab'[index]),
      size_bytes: index + 1,
    })),
  };
}

function writeJson(root: string, name: string, value: unknown): string {
  const filePath = path.join(root, name);
  fs.writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`);
  return filePath;
}

function runCli(args: string[]) {
  return runWebuiCarrierCli(args);
}

test('publisher revision entrypoint selects password auth before the original entrypoint and OCI CMD', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-cloud-entrypoint-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const bridge = JSON.parse(fs.readFileSync('contracts/app-runtime-bridge.json', 'utf8'));
  validateWebuiDeploymentContract(bridge);
  const template = bridge.webui_deployment.cloud.application_revision_template;
  const originalEntrypoint = path.join(root, 'entrypoint');
  fs.writeFileSync(originalEntrypoint, '#!/bin/sh\nexec "$@"\n', { mode: 0o755 });
  const imageCmd = [process.execPath, '-e',
    'console.log(JSON.stringify({env:Object.fromEntries(Object.entries(process.env).filter(([key])=>key.startsWith("OPL_WEBUI_"))),args:process.argv.slice(1)}))',
    'preserved-image-cmd'];
  const entrypoint = [...template.entrypoint.slice(0, -1), originalEntrypoint];
  const launched = spawnSync(entrypoint[0], [...entrypoint.slice(1), ...imageCmd], {
    cwd: root, env: { PATH: '/usr/bin:/bin' }, encoding: 'utf8',
  });
  assert.equal(launched.status, 0, launched.stderr);
  const result = JSON.parse(launched.stdout);
  assert.deepEqual(result.args, ['preserved-image-cmd']);
  assert.equal(result.env.OPL_WEBUI_DEPLOYMENT_MODE, 'cloud');
  assert.equal(result.env.OPL_WEBUI_AUTH_MODE, 'password');
  const password = template.credentials.find((credential: any) => credential.kind === 'workspace_admin_password');
  const session = template.credentials.find((credential: any) => credential.kind === 'workspace_session_secret');
  assert.equal(password.name, 'admin-password');
  assert.equal(session.name, 'session-secret');
  assert.equal(result.env.OPL_WEBUI_USERNAME, password.username);
  assert.equal(result.env.OPL_WEBUI_PASSWORD_FILE, password.target);
  assert.equal(result.env.OPL_WEBUI_SESSION_SECRET_FILE, session.target);
  assert.equal(result.env.OPL_WEBUI_PASSWORD, undefined);
  assert.equal(result.env.OPL_WEBUI_SESSION_SECRET, undefined);
  assert.deepEqual(bridge.webui_deployment.local_docker_default,
    { deployment_mode: 'local', auth_mode: 'none', discover_mode_from_secret_mounts: false });
});

test('publisher recipe rejects weakened auth, inline secrets and mismatched credential declarations', () => {
  for (const mutate of [
    (bridge: any) => { delete bridge.webui_deployment; },
    (bridge: any) => { bridge.webui_deployment.local_docker_default.auth_mode = 'password'; },
    (bridge: any) => { bridge.webui_deployment.cloud.application_revision_template.entrypoint[2] = 'OPL_WEBUI_AUTH_MODE=none'; },
    (bridge: any) => { bridge.webui_deployment.cloud.application_revision_template.entrypoint.splice(5, 1); },
    (bridge: any) => { bridge.webui_deployment.cloud.application_revision_template.entrypoint.splice(2, 0, 'OPL_WEBUI_PASSWORD=must-not-enter-recipe'); },
    (bridge: any) => { bridge.webui_deployment.cloud.application_revision_template.credentials[0].target = '/different'; },
    (bridge: any) => { bridge.webui_deployment.cloud.application_revision_template.credentials[0].username = 'different'; },
    (bridge: any) => { bridge.webui_deployment.cloud.application_revision_template.credentials[0].name = 'other-password'; },
    (bridge: any) => { bridge.webui_deployment.cloud.application_revision_template.credentials[1].name = 'other-session'; },
    (bridge: any) => { bridge.webui_deployment.cloud.image_command_policy = 'replace_OCI_CMD'; },
  ]) {
    const bridge = JSON.parse(fs.readFileSync('contracts/app-runtime-bridge.json', 'utf8'));
    mutate(bridge);
    assert.throws(() => validateWebuiDeploymentContract(bridge), /WebUI/);
  }
});

test('native publisher qualification uses declared entrypoint, exact OCI CMD and mounted files without Docker auth env', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-cloud-caller-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const workflow = YAML.parse(fs.readFileSync(workflowPath, 'utf8'));
  const steps = workflow.jobs['build-and-qualify'].steps;
  const stepIndex = steps.findIndex((step: { name?: string }) =>
    step.name === 'Qualify publisher cloud entrypoint with mounted secrets only');
  assert.ok(stepIndex > steps.findIndex((step: { id?: string }) => step.id === 'build'));
  assert.ok(stepIndex < steps.findIndex((step: { id?: string }) => step.id === 'identity'));
  const step = steps[stepIndex];
  const artifacts = path.join(root, 'webui-carrier');
  fs.mkdirSync(artifacts);
  const frozen = path.join(root, 'frozen-app-source/contracts');
  fs.mkdirSync(frozen, { recursive: true });
  fs.copyFileSync('contracts/app-runtime-bridge.json', path.join(frozen, 'app-runtime-bridge.json'));
  fs.symlinkSync(path.join(appRoot, 'scripts'), path.join(root, 'scripts'), 'dir');
  fs.writeFileSync(path.join(artifacts, 'local-image-ref.txt'), 'opl-webui-qualified:fixture\n');
  const bin = path.join(root, 'bin');
  fs.mkdirSync(bin);
  const imageCmd = ['node', 'scripts/headless/run.mjs'];
  fs.writeFileSync(path.join(bin, 'docker'),
    `#!/usr/bin/env node\nimport fs from 'node:fs';\nconst args=process.argv.slice(2);fs.appendFileSync(${JSON.stringify(path.join(root, 'docker.jsonl'))},JSON.stringify(args)+'\\n');if(args[0]==='image')console.log(${JSON.stringify(JSON.stringify([{Config:{Cmd:imageCmd}}]))});if(args[0]==='inspect'&&args[1]!=='--format')console.log('172.18.0.2');\n`,
    { mode: 0o755 });
  fs.writeFileSync(path.join(root, 'package.json'), '{"type":"module"}');
  const executed = spawnSync(process.execPath, ['--input-type=module', '-e', extractHeredoc(step.run, 'NODE')], {
    cwd: root, encoding: 'utf8', env: { PATH: `${bin}:${path.dirname(process.execPath)}`, GITHUB_RUN_ID: '1', GITHUB_RUN_ATTEMPT: '1' },
  });
  assert.equal(executed.status, 0, executed.stderr);
  const template = JSON.parse(fs.readFileSync(path.join(artifacts, 'cloud-application-revision-template.json'), 'utf8'));
  const calls: string[][] = fs.readFileSync(path.join(root, 'docker.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  const run = calls.find(args => args[0] === 'run');
  assert.ok(run);
  assert.equal(run.includes('--env'), false);
  assert.equal(run.includes('-e'), false);
  assert.equal(run[run.indexOf('--entrypoint') + 1], '/usr/bin/env');
  assert.deepEqual(run.slice(run.indexOf('opl-webui-qualified:fixture') + 1), [...template.entrypoint.slice(1), ...imageCmd]);
  const containerProbe = calls.find(args => args[0] === 'exec');
  assert.ok(containerProbe);
  assert.ok(containerProbe[containerProbe.indexOf('-e') + 1].includes("http://172.18.0.2:3000"));
  for (const target of ['/run/secrets/opl_webui_password', '/run/secrets/webui_session_secret']) {
    assert.ok(run.some(arg => arg.endsWith(`dst=${target},readonly`)));
  }
});

function sealBuildInput(root: string, draft = draftBuildInput()): string {
  const draftPath = writeJson(root, 'draft.json', draft);
  const outputPath = path.join(root, 'build-input.json');
  const result = runCli(['seal-build-input', '--input', draftPath, '--output', outputPath]);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const summary = JSON.parse(result.stdout);
  assert.equal(summary.status, 'passed');
  assert.equal(summary.manifest_digest, sha256(fs.readFileSync(outputPath)));
  return outputPath;
}

function writeCodexTarball(root: string, identity: { name?: string; version?: string; os?: string[]; cpu?: string[] } = {}, artifactName = 'codex-cli.tgz'): string {
  const sourceRoot = path.join(root, 'codex-package-source');
  const packageRoot = path.join(sourceRoot, 'package');
  fs.mkdirSync(packageRoot, { recursive: true });
  fs.writeFileSync(
    path.join(packageRoot, 'package.json'),
    `${JSON.stringify({
      name: '@openai/codex',
      version: '1.2.3',
      ...identity,
    })}\n`,
  );
  const artifactDirectory = path.join(root, 'frozen-codex');
  fs.mkdirSync(artifactDirectory, { recursive: true });
  const artifactPath = path.join(artifactDirectory, artifactName);
  const packed = spawnSync('tar', ['-czf', artifactPath, '-C', sourceRoot, 'package'], { encoding: 'utf8' });
  assert.equal(packed.status, 0, packed.stderr || packed.stdout);
  return artifactPath;
}

function codexBuildInput(root: string, artifactPath: string, ref = '@openai/codex@1.2.3'): string {
  const draft = draftBuildInput();
  const input = draft.inputs.find((candidate) => candidate.id === 'codex_cli');
  assert.ok(input);
  input.ref = ref;
  input.digest = sha256(fs.readFileSync(artifactPath));
  input.size_bytes = fs.statSync(artifactPath).size;
  return sealBuildInput(root, draft);
}

function verifyCodexArtifact(buildInputPath: string, artifactDirectory: string) {
  return runCli([
    'verify-codex-artifact',
    '--build-input',
    buildInputPath,
    '--artifact-dir',
    artifactDirectory,
  ]);
}

function verifyDockerContextPolicy(root: string, rules: readonly string[]) {
  const dockerIgnorePath = path.join(root, '.dockerignore');
  fs.writeFileSync(dockerIgnorePath, `${rules.join('\n')}\n`);
  return runCli(['verify-docker-context-policy', '--dockerignore', dockerIgnorePath]);
}

function expectedIdentityArgs(architecture?: Architecture) {
  return [
    '--expected-version',
    '26.7.23',
    '--expected-bundle-digest',
    bundleDigest,
    '--expected-cohort-ref',
    cohortRef,
    '--expected-app-sha',
    appSha,
    '--expected-shell-sha',
    shellSha,
    '--expected-framework-sha',
    frameworkSha,
    ...(architecture ? ['--expected-architecture', architecture] : []),
  ];
}

function platformFixture(root: string, architecture: Architecture, overrides: {
  imageArchitecture?: string;
  labels?: Record<string, string>;
  runtime?: Record<string, unknown>;
  nativeCodex?: boolean;
} = {}) {
  const platformRoot = path.join(root, architecture);
  fs.mkdirSync(platformRoot, { recursive: true });
  const buildInputDraft = draftBuildInput(architecture);
  if (overrides.nativeCodex) {
    buildInputDraft.inputs.push({
      id: 'codex_platform',
      ref: `@openai/codex@1.2.3-linux-${architecture === 'amd64' ? 'x64' : 'arm64'}`,
      digest: digest(architecture === 'amd64' ? 'd' : 'e'),
      size_bytes: architecture === 'amd64' ? 100 : 101,
    });
  }
  const buildInputPath = sealBuildInput(platformRoot, buildInputDraft);
  const buildInput = JSON.parse(fs.readFileSync(buildInputPath, 'utf8'));
  const manifestDigest = sha256(fs.readFileSync(buildInputPath));
  const imageId = digest(architecture === 'amd64' ? 'a' : 'b');
  const labels = {
    'org.opencontainers.image.source': 'https://github.com/gaofeng21cn/one-person-lab-app',
    'org.opencontainers.image.revision': appSha,
    'org.opencontainers.image.version': '26.7.23',
    'dev.onepersonlab.release.bundle-digest': bundleDigest,
    'dev.onepersonlab.release.cohort-ref': cohortRef,
    'dev.onepersonlab.release.build-input-digest': manifestDigest,
    'dev.onepersonlab.release.content-fingerprint': buildInput.content_fingerprint,
    'dev.onepersonlab.release.shell-revision': shellSha,
    'dev.onepersonlab.release.framework-revision': frameworkSha,
    ...overrides.labels,
  };
  const imageInspectPath = writeJson(platformRoot, 'image-inspect.json', [
    {
      Id: imageId,
      Os: 'linux',
      Architecture: overrides.imageArchitecture ?? architecture,
      Size: 123456,
      Config: { Labels: labels },
    },
  ]);
  const runtimeSummaryPath = writeJson(platformRoot, 'runtime-summary.json', {
    status: 'passed',
    expected_profile: 'webui-full',
    image_id: imageId,
    oci_revision: appSha,
    http_health: { status: 'passed' },
    runtime_cli_shims: { opl: 'passed', codex: 'passed' },
    persistence_restart: {
      status: 'passed',
      surfaces: ['/data', '/projects', '/data/opl/state/install-manifest.json'],
    },
    ...overrides.runtime,
  });
  fs.writeFileSync(path.join(platformRoot, 'image-size.txt'), '123456\n');
  const registryReadbackPath = writeJson(platformRoot, 'registry-readback.json', {
    schema: 'opl_app_webui_platform_registry_readback.v1',
    status: 'passed',
    platform: { os: 'linux', architecture },
    ref: `ghcr.io/gaofeng21cn/one-person-lab-webui@${childDigests[architecture]}`,
    digest: childDigests[architecture],
  });
  return { buildInputPath, imageInspectPath, runtimeSummaryPath, registryReadbackPath };
}

function carrierFixture(root: string, overrides: {
  architecture?: Architecture;
  imageArchitecture?: string;
  labels?: Record<string, string>;
  runtime?: Record<string, unknown>;
  nativeCodex?: boolean;
} = {}) {
  const platformEvidenceRoot = path.join(root, 'platform-evidence');
  for (const architecture of ['amd64', 'arm64'] as const) {
    platformFixture(
      platformEvidenceRoot,
      architecture,
      architecture === overrides.architecture ? overrides : { nativeCodex: overrides.nativeCodex },
    );
  }
  const registryReadbackPath = writeJson(root, 'registry-readback.json', {
    schema: 'opl_app_webui_registry_readback.v3',
    status: 'passed',
    ref: `ghcr.io/gaofeng21cn/one-person-lab-webui@${imageDigest}`,
    digest: imageDigest,
    candidate_ref: 'ghcr.io/gaofeng21cn/one-person-lab-webui:candidate-26.7.23-123-1',
    candidate_digest: imageDigest,
    size_bytes: 246912,
    platforms: (['amd64', 'arm64'] as const).map((architecture) => ({
      os: 'linux',
      architecture,
      ref: `ghcr.io/gaofeng21cn/one-person-lab-webui@${childDigests[architecture]}`,
      digest: childDigests[architecture],
    })),
  });
  return { platformEvidenceRoot, registryReadbackPath };
}

test('WebUI build input sealing is canonical, repeatable, and identity-bound', () => {
  const firstRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-webui-input-first-'));
  const secondRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-webui-input-second-'));
  const first = draftBuildInput();
  const second = {
    inputs: [...first.inputs].reverse().map((input) => ({
      size_bytes: input.size_bytes,
      digest: input.digest,
      ref: input.ref,
      id: input.id,
    })),
    platform: { architecture: 'amd64', os: 'linux' },
    cohort: { framework_sha: frameworkSha, shell_sha: shellSha, app_sha: appSha },
    source_cutoff: first.source_cutoff,
    release: first.release,
    schema: first.schema,
  };
  const firstPath = sealBuildInput(firstRoot, first);
  const secondPath = sealBuildInput(secondRoot, second);
  assert.deepEqual(fs.readFileSync(firstPath), fs.readFileSync(secondPath));

  const verify = runCli(['verify-build-input', '--input', firstPath, ...expectedIdentityArgs()]);
  assert.equal(verify.status, 0, verify.stderr || verify.stdout);
  const summary = JSON.parse(verify.stdout);
  assert.equal(summary.status, 'passed');
  assert.equal(summary.architecture, 'amd64');
  assert.match(summary.content_fingerprint, /^sha256:[0-9a-f]{64}$/);
  const sealed = JSON.parse(fs.readFileSync(firstPath, 'utf8'));
  assert.equal(Object.hasOwn(sealed.source_cutoff, 'frozen_base_release_set'), false);
  assert.deepEqual(sealed.inputs.map((input: { id: string }) => input.id), [
    'app_source',
    'base_image',
    'codex_cli',
    'dockerfile',
    'framework_seed',
    'qualification_harness',
    'shell_webui_source',
  ]);
  assert.equal(sealed.inputs.some((input: { id: string }) => input.id === 'first_party_packages'), false);
  assert.equal(sealed.inputs.some((input: { id: string }) => input.id === 'opl_flow'), false);
});

test('WebUI runtime validation binds each native image to its Studio runtime', () => {
  for (const [architecture, runtimeKey] of [
    ['amd64', 'linux-x64'],
    ['arm64', 'linux-arm64'],
  ] as const) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), `opl-webui-runtime-${architecture}-`));
    const imageInspectPath = writeJson(root, 'image-inspect.json', [{
      Id: digest(architecture === 'amd64' ? 'a' : 'b'),
      Os: 'linux',
      Architecture: architecture,
      Config: {
        User: 'node', Entrypoint: ['/usr/local/bin/opl-webui-entrypoint'], Cmd: ['node', 'scripts/headless/run.mjs'],
        Labels: {
          'org.opencontainers.image.source': 'https://github.com/gaofeng21cn/one-person-lab-app',
          'org.opencontainers.image.revision': appSha,
        },
        Env: [
          'HOME=/data',
          'CODEX_HOME=/data/codex',
          'OPL_DATA_DIR=/data',
          'OPL_PROJECTS_DIR=/projects',
          'OPL_WORKSPACE_ROOT=/projects',
          'OPL_IMAGE_MANIFEST_PATH=/opt/opl/image-manifest.json',
          'OPL_IMAGE_SEED_DIR=/opt/opl/seed',
        ],
        Volumes: { '/data': {}, '/projects': {} },
      },
    }]);
    const imageManifestPath = writeJson(root, 'image-manifest.json', {
      schema: 'dev.onepersonlab.opl-webui-image-manifest.v2',
      image_role: 'opl_webui_runtime_image',
      image_profile: 'webui-slim',
      base_image_family: 'node:22-bookworm-slim',
      webui_package: { name: 'opl-studio', source_commit: shellSha },
      application_host: 'opl-studio',
      data_dir: '/data',
      projects_dir: '/projects',
      seed_strategy: 'metadata_only',
      seed_dir: '/opt/opl/seed',
      seed_metadata: '/opt/opl/seed/metadata.json',
    });
    const seedMetadataPath = writeJson(root, 'seed-metadata.json', {
      schema: 'dev.onepersonlab.opl-webui-image-seed.v2',
      strategy: 'metadata_only',
      data_dir: '/data',
      projects_dir: '/projects',
    });
    const summaryPath = path.join(root, 'summary.json');
    const validatorArgs = [
      '--experimental-strip-types',
      runtimeValidatorPath,
      '--image-inspect', imageInspectPath,
      '--image-manifest', imageManifestPath,
      '--seed-metadata', seedMetadataPath,
      '--expected-profile', 'webui-slim',
      '--summary-path', summaryPath,
    ];
    const result = spawnSync(process.execPath, validatorArgs, { cwd: appRoot, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const summary = JSON.parse(fs.readFileSync(summaryPath, 'utf8'));
    assert.deepEqual(summary.platform, { os: 'linux', architecture });
    assert.equal(summary.application_host, 'opl-studio');
    const rootImage = JSON.parse(fs.readFileSync(imageInspectPath, 'utf8'));
    rootImage[0].Config.User = 'root';
    fs.writeFileSync(imageInspectPath, JSON.stringify(rootImage));
    const rootResult = spawnSync(process.execPath, validatorArgs, { cwd: appRoot, encoding: 'utf8' });
    assert.notEqual(rootResult.status, 0);
    assert.match(rootResult.stderr, /Studio WebUI must run the non-root Node headless host/);
  }
});

test('WebUI carrier receipt binds one dual-platform OCI index and both native qualifications', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-webui-carrier-'));
  const { platformEvidenceRoot, registryReadbackPath } = carrierFixture(root, { nativeCodex: true });
  const receiptPath = path.join(root, 'carrier-receipt.json');
  const write = runCli([
    'write-carrier-receipt',
    '--platform-evidence-root',
    platformEvidenceRoot,
    '--registry-readback',
    registryReadbackPath,
    '--image-ref',
    `ghcr.io/gaofeng21cn/one-person-lab-webui@${imageDigest}`,
    '--output',
    receiptPath,
  ]);
  assert.equal(write.status, 0, write.stderr || write.stdout);

  const verify = runCli([
    'verify-carrier-receipt',
    '--platform-evidence-root',
    platformEvidenceRoot,
    '--receipt',
    receiptPath,
    '--registry-readback',
    registryReadbackPath,
    '--image-ref',
    `ghcr.io/gaofeng21cn/one-person-lab-webui@${imageDigest}`,
    ...expectedIdentityArgs(),
  ]);
  assert.equal(verify.status, 0, verify.stderr || verify.stdout);
  const receipt = JSON.parse(fs.readFileSync(receiptPath, 'utf8'));
  assert.equal(receipt.carrier.carrier_id, 'docker_webui');
  assert.equal(receipt.carrier.carrier_kind, 'oci_image');
  assert.equal(receipt.carrier.package_profile, 'webui-full');
  assert.equal(receipt.carrier.digest, imageDigest);
  assert.equal(receipt.carrier.architecture, 'multiarch');
  assert.deepEqual(
    receipt.carrier.platforms.map((platform: { architecture: string }) => platform.architecture),
    ['amd64', 'arm64'],
  );
  assert.equal(receipt.carrier.content_fingerprint, receipt.qualification.content_fingerprint);
  assert.equal(receipt.qualification.build_stage, 'webui_built');
  assert.equal(receipt.qualification.qualification_stage, 'webui_qualified');
  assert.deepEqual(
    receipt.qualification.platform_qualifications.map((platform: { architecture: string }) => platform.architecture),
    ['amd64', 'arm64'],
  );
});

test('WebUI carrier rejects a platform without persisted restart evidence', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-webui-persistence-'));
  const { platformEvidenceRoot, registryReadbackPath } = carrierFixture(root);
  const runtimeSummaryPath = path.join(platformEvidenceRoot, 'arm64', 'runtime-summary.json');
  const runtimeSummary = JSON.parse(fs.readFileSync(runtimeSummaryPath, 'utf8'));
  delete runtimeSummary.persistence_restart;
  fs.writeFileSync(runtimeSummaryPath, `${JSON.stringify(runtimeSummary)}\n`);

  const result = runCli([
    'write-carrier-receipt',
    '--platform-evidence-root', platformEvidenceRoot,
    '--registry-readback', registryReadbackPath,
    '--image-ref', `ghcr.io/gaofeng21cn/one-person-lab-webui@${imageDigest}`,
    '--output', path.join(root, 'must-not-exist.json'),
  ]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /runtime summary\.persistence_restart must be an object/);
});

test('the release workflow installs the verified Codex archive in its builder stage', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-webui-frozen-dockerfile-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const workflow = YAML.parse(fs.readFileSync(workflowPath, 'utf8'));
  const render = workflow.jobs['build-and-qualify'].steps.find((step: any) => step.id === 'build-inputs');
  const online = 'npm install --global --prefix /opt/codex "${OPL_CODEX_NPM_SPEC}"';
  const baseRef = `node@sha256:${'b'.repeat(64)}`;
  const harness = Buffer.from('fixture');
  const dockerfile = [
    'ARG NODE_IMAGE=source', 'FROM ${NODE_IMAGE} AS codex-builder', 'ARG OPL_CODEX_NPM_SPEC',
    'RUN test -n "${OPL_CODEX_NPM_SPEC}" \\', `  && ${online} \\`, '  && npm cache clean --force',
    'FROM ${NODE_IMAGE} AS final', 'ARG OPL_CODEX_NPM_SPEC',
  ].join('\n');
  for (const dir of ['webui-carrier', 'scripts', 'shells/studio']) fs.mkdirSync(path.join(root, dir), { recursive: true });
  fs.writeFileSync(path.join(root, 'scripts/validate-webui-runtime-image.ts'), harness);
  const dockerfilePath = path.join(root, 'shells/studio/Dockerfile');
  const run = (source: string) => {
    fs.writeFileSync(dockerfilePath, source);
    fs.writeFileSync(path.join(root, 'webui-carrier/build-input.json'), JSON.stringify({ inputs: [
      { id: 'base_image', ref: baseRef }, { id: 'codex_cli', ref: '@openai/codex@1.2.3' },
      { id: 'dockerfile', digest: sha256(source), size_bytes: Buffer.byteLength(source) },
      { id: 'qualification_harness', digest: sha256(harness), size_bytes: harness.byteLength },
    ] }));
    return spawnSync(process.execPath, ['--input-type=module', '-e', extractHeredoc(render.run, 'NODE')], {
      cwd: root, env: { ...process.env, GITHUB_OUTPUT: path.join(root, 'outputs') }, encoding: 'utf8',
    });
  };
  const result = run(dockerfile);
  assert.equal(result.status, 0, result.stderr);
  const frozen = fs.readFileSync(path.join(root, 'webui-carrier/Dockerfile.frozen'), 'utf8');
  const expected = [
    `ARG NODE_IMAGE=${baseRef}`,
    'FROM ${NODE_IMAGE} AS codex-builder',
    'ARG OPL_CODEX_NPM_SPEC',
    'COPY .opl-frozen-inputs/codex-cli.tgz /tmp/codex-cli.tgz',
    'COPY --from=codex-platform /codex-platform.tgz /tmp/codex-platform.tgz',
    'ARG OPL_CODEX_PACKAGE_VERSION',
    'RUN --network=none test -n "${OPL_CODEX_NPM_SPEC}" && test -n "${OPL_CODEX_PACKAGE_VERSION}" \\',
    '  && npm install --offline --omit=optional --ignore-scripts --global --prefix /opt/codex /tmp/codex-cli.tgz "@openai/codex-linux-$(node -p process.arch)@file:/tmp/codex-platform.tgz" \\',
    '  && /opt/codex/bin/codex --version \\',
    '  && npm cache clean --force',
    'FROM ${NODE_IMAGE} AS final',
    'ARG OPL_CODEX_NPM_SPEC',
  ].join('\n');
  assert.equal(frozen, expected);
  assert.notEqual(run(dockerfile.replace('AS codex-builder', 'AS different-builder')).status, 0);

  const modernDockerfile = [
    'ARG NODE_IMAGE=source',
    'FROM ${NODE_IMAGE} AS codex-builder',
    'ARG OPL_CODEX_NPM_SPEC',
    'ARG OPL_CODEX_PACKAGE_VERSION',
    'ARG OPL_CODEX_PLATFORM_VERSION',
    'ARG OPL_CODEX_PLATFORM_SHA256',
    'ARG OPL_CODEX_PLATFORM_INTEGRITY',
    'RUN node -e "check" "${OPL_CODEX_NPM_SPEC}" "${OPL_CODEX_PACKAGE_VERSION}"',
    'RUN --mount=type=bind,target=/mnt/build-context \\',
    '  if [ -s /mnt/build-context/.opl-frozen-inputs/codex-cli.tgz ]; then \\',
    '    tar -xzf /mnt/build-context/.opl-frozen-inputs/codex-cli.tgz; \\',
    '  else \\',
    `    ${online} "@openai/codex-linux-arm64@npm:@openai/codex@\${OPL_CODEX_PACKAGE_VERSION}-linux-arm64"; \\`,
    '  fi \\',
    '  && /opt/codex/bin/codex --version',
    'RUN npm cache clean --force',
    '',
    'FROM ${NODE_IMAGE} AS final',
  ].join('\n');
  fs.writeFileSync(path.join(root, 'outputs'), '');
  const modernResult = run(modernDockerfile);
  assert.equal(modernResult.status, 0, modernResult.stderr);
  const modernFrozen = fs.readFileSync(path.join(root, 'webui-carrier/Dockerfile.frozen'), 'utf8');
  assert.match(modernFrozen, new RegExp(`^ARG NODE_IMAGE=${baseRef}$`, 'm'));
  assert.match(modernFrozen, /^COPY \.opl-frozen-inputs\/codex-cli\.tgz \/tmp\/codex-cli\.tgz$/m);
  assert.match(modernFrozen, /^COPY --from=codex-platform \/codex-platform\.tgz \/tmp\/codex-platform\.tgz$/m);
  assert.match(modernFrozen, /^RUN --network=none test -n "\$\{OPL_CODEX_NPM_SPEC\}"/m);
  assert.match(modernFrozen, /\/tmp\/codex-cli\.tgz "@openai\/codex-linux-\$\(node -p process\.arch\)@file:\/tmp\/codex-platform\.tgz"/);
  assert.doesNotMatch(modernFrozen, /--mount=type=bind/);
  assert.doesNotMatch(modernFrozen, /npm install --global/);
  const outputs = fs.readFileSync(path.join(root, 'outputs'), 'utf8');
  assert.match(outputs, /^codex_package_version=1\.2\.3$/m);
});

test('frozen Codex artifact verification binds exact tgz bytes and package identity', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-webui-codex-artifact-'));
  const artifactPath = writeCodexTarball(root);
  const buildInputPath = codexBuildInput(root, artifactPath);
  const result = verifyCodexArtifact(buildInputPath, path.dirname(artifactPath));
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const summary = JSON.parse(result.stdout);
  assert.deepEqual(summary, {
    schema: 'opl_app_webui_codex_artifact_verification.v1',
    status: 'passed',
    artifact_name: 'codex-cli.tgz',
    ref: '@openai/codex@1.2.3',
    digest: sha256(fs.readFileSync(artifactPath)),
    size_bytes: fs.statSync(artifactPath).size,
    package_name: '@openai/codex',
    package_version: '1.2.3',
  });
});

test('frozen platform archive must match the sealed Linux binary for the image architecture', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-webui-platform-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const cliPath = writeCodexTarball(root);
  for (const architecture of ['amd64', 'arm64'] as const) {
    const cpu = architecture === 'amd64' ? 'x64' : 'arm64';
    const lane = path.join(root, architecture);
    const version = `1.2.3-linux-${cpu}`;
    const identity = { version, os: ['linux'], cpu: [cpu] };
    const platformPath = writeCodexTarball(lane, identity, 'codex-platform.tgz');
    const platformDescriptor = {
      id: 'codex_platform', ref: `@openai/codex@${version}`,
      digest: sha256(fs.readFileSync(platformPath)), size_bytes: fs.statSync(platformPath).size,
    };
    const draft = draftBuildInput(architecture);
    const cli = draft.inputs.find((input) => input.id === 'codex_cli')!;
    cli.digest = sha256(fs.readFileSync(cliPath));
    cli.size_bytes = fs.statSync(cliPath).size;
    draft.inputs.push(platformDescriptor);
    const sealed = sealBuildInput(lane, draft);
    const args = ['verify-codex-artifact', '--build-input', sealed, '--artifact-dir', path.dirname(cliPath)];
    assert.match(runCli(args).stderr, /requires --platform-artifact-dir/);
    args.push('--platform-artifact-dir', path.dirname(platformPath));
    const passed = runCli(args);
    assert.equal(passed.status, 0, passed.stderr);
    assert.equal(JSON.parse(passed.stdout).platform.digest, platformDescriptor.digest);

    writeCodexTarball(lane, { ...identity, cpu: ['s390x'] }, 'codex-platform.tgz');
    assert.match(runCli(args).stderr, /artifact digest expected/);
    platformDescriptor.digest = sha256(fs.readFileSync(platformPath));
    platformDescriptor.size_bytes = fs.statSync(platformPath).size;
    sealBuildInput(lane, draft);
    assert.match(runCli(args).stderr, /platform package metadata must target/);
    draft.platform.architecture = architecture === 'amd64' ? 'arm64' : 'amd64';
    const invalidDraft = writeJson(lane, 'wrong-architecture.json', draft);
    assert.match(runCli(['seal-build-input', '--input', invalidDraft, '--output', sealed]).stderr, /inputs.codex_platform.ref expected/);
  }
});

test('Docker context policy requires recursive tgz exclusion and admits only audited frozen input archives', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-webui-docker-context-'));
  const recursiveRule = '**/*.tgz';
  const frozenException = '!.opl-frozen-inputs/codex-cli.tgz';
  const passed = verifyDockerContextPolicy(root, ['node_modules', recursiveRule, frozenException, 'dist']);
  assert.equal(passed.status, 0, passed.stderr || passed.stdout);
  assert.deepEqual(JSON.parse(passed.stdout), {
    schema: 'opl_app_webui_docker_context_policy_verification.v1',
    status: 'passed',
    recursive_tgz_rule: recursiveRule,
    frozen_codex_exception: frozenException,
  });

  for (const [subDir, rules] of [
    ['non-adjacent', ['node_modules', recursiveRule, 'dist', frozenException]],
    [
      'audited-bun-and-extra-frozen-archive',
      [
        'node_modules',
        recursiveRule,
        frozenException,
        '!.opl-frozen-inputs/npm-lock-cache.tar.gz',
        '!.opl-frozen-inputs/bun-linux-aarch64.tgz',
        '!.opl-frozen-inputs/extra-tool.tgz',
        'dist',
      ],
    ],
  ] as const) {
    const subRoot = path.join(root, subDir);
    fs.mkdirSync(subRoot);
    const ok = verifyDockerContextPolicy(subRoot, rules);
    assert.equal(ok.status, 0, ok.stderr || ok.stdout);
    assert.deepEqual(JSON.parse(ok.stdout), {
      schema: 'opl_app_webui_docker_context_policy_verification.v1',
      status: 'passed',
      recursive_tgz_rule: recursiveRule,
      frozen_codex_exception: frozenException,
    });
  }

  for (const [label, rules] of [
    ['root-only', ['*.tgz', frozenException]],
    ['before-recursive', [frozenException, recursiveRule]],
    ['duplicate-exception', [recursiveRule, frozenException, frozenException]],
    [
      'duplicate-optional-exception',
      [recursiveRule, frozenException, '!.opl-frozen-inputs/bun-linux-aarch64.tgz', '!.opl-frozen-inputs/bun-linux-aarch64.tgz'],
    ],
    ['missing-codex-exception', [recursiveRule, '!.opl-frozen-inputs/extra-tool.tgz']],
    ['path-traversal', [recursiveRule, frozenException, '!.opl-frozen-inputs/../other.tgz']],
    ['additional-tgz-rule', [recursiveRule, frozenException, '!nested/other.tgz']],
  ] as const) {
    const caseRoot = path.join(root, label);
    fs.mkdirSync(caseRoot);
    const rejected = verifyDockerContextPolicy(caseRoot, rules);
    assert.notEqual(rejected.status, 0, label);
    assert.match(
      rejected.stderr,
      /recursively exclude tgz files and admit only audited frozen input archives/,
      label,
    );
  }
});

test('frozen Codex artifact verification rejects missing, duplicate, symlink, and non-file inputs', () => {
  const sourceRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-webui-codex-source-'));
  const sourceArtifact = writeCodexTarball(sourceRoot);
  const buildInputPath = codexBuildInput(sourceRoot, sourceArtifact);

  const missingRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-webui-codex-missing-'));
  const missing = verifyCodexArtifact(buildInputPath, missingRoot);
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /exactly one entry named codex-cli\.tgz/);

  const duplicateRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-webui-codex-duplicate-'));
  fs.copyFileSync(sourceArtifact, path.join(duplicateRoot, 'codex-cli.tgz'));
  fs.writeFileSync(path.join(duplicateRoot, 'unexpected.txt'), 'unexpected\n');
  const duplicate = verifyCodexArtifact(buildInputPath, duplicateRoot);
  assert.notEqual(duplicate.status, 0);
  assert.match(duplicate.stderr, /exactly one entry named codex-cli\.tgz/);

  const symlinkRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-webui-codex-symlink-'));
  fs.symlinkSync(sourceArtifact, path.join(symlinkRoot, 'codex-cli.tgz'));
  const symlink = verifyCodexArtifact(buildInputPath, symlinkRoot);
  assert.notEqual(symlink.status, 0);
  assert.match(symlink.stderr, /regular file, never a symlink/);

  const nonFileRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-webui-codex-non-file-'));
  fs.mkdirSync(path.join(nonFileRoot, 'codex-cli.tgz'));
  const nonFile = verifyCodexArtifact(buildInputPath, nonFileRoot);
  assert.notEqual(nonFile.status, 0);
  assert.match(nonFile.stderr, /regular file, never a symlink/);
});

test('frozen Codex artifact verification rejects digest, size, name, version, and ref drift', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-webui-codex-drift-'));
  const artifactPath = writeCodexTarball(root);
  const cleanDraft = draftBuildInput();
  const cleanInput = cleanDraft.inputs.find((candidate) => candidate.id === 'codex_cli');
  assert.ok(cleanInput);
  cleanInput.digest = sha256(fs.readFileSync(artifactPath));
  cleanInput.size_bytes = fs.statSync(artifactPath).size;

  for (const [label, mutate, pattern] of [
    ['digest', (input: typeof cleanInput) => { input.digest = digest('0'); }, /artifact digest expected/],
    ['size', (input: typeof cleanInput) => { input.size_bytes += 1; }, /artifact size expected/],
  ] as const) {
    const caseRoot = path.join(root, label);
    fs.mkdirSync(caseRoot);
    const draft = structuredClone(cleanDraft);
    const input = draft.inputs.find((candidate) => candidate.id === 'codex_cli');
    assert.ok(input);
    mutate(input);
    const buildInputPath = sealBuildInput(caseRoot, draft);
    const result = verifyCodexArtifact(buildInputPath, path.dirname(artifactPath));
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, pattern);
  }

  for (const [label, identity, pattern] of [
    ['name', { name: '@openai/not-codex' }, /package name expected @openai\/codex/],
    ['version', { version: '1.2.4' }, /package version expected 1\.2\.3/],
  ] as const) {
    const caseRoot = path.join(root, label);
    fs.mkdirSync(caseRoot);
    const mismatchedArtifact = writeCodexTarball(caseRoot, identity);
    const buildInputPath = codexBuildInput(caseRoot, mismatchedArtifact);
    const result = verifyCodexArtifact(buildInputPath, path.dirname(mismatchedArtifact));
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, pattern);
  }

  const invalidRefRoot = path.join(root, 'ref');
  fs.mkdirSync(invalidRefRoot);
  const invalidRefDraft = structuredClone(cleanDraft);
  const invalidRefInput = invalidRefDraft.inputs.find((candidate) => candidate.id === 'codex_cli');
  assert.ok(invalidRefInput);
  invalidRefInput.ref = '@openai/codex@latest';
  const invalidRefPath = writeJson(invalidRefRoot, 'draft.json', invalidRefDraft);
  const invalidRef = runCli([
    'seal-build-input',
    '--input',
    invalidRefPath,
    '--output',
    path.join(invalidRefRoot, 'build-input.json'),
  ]);
  assert.notEqual(invalidRef.status, 0);
  assert.match(invalidRef.stderr, /must be an exact @openai\/codex version/);
});

test('WebUI carrier fails closed for stale digest and OCI label drift', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-webui-stale-'));
  const buildInputPath = sealBuildInput(root);
  const buildInput = JSON.parse(fs.readFileSync(buildInputPath, 'utf8'));
  buildInput.inputs[0].digest = digest('9');
  fs.writeFileSync(buildInputPath, `${JSON.stringify(buildInput)}\n`);
  const stale = runCli(['verify-build-input', '--input', buildInputPath]);
  assert.notEqual(stale.status, 0);
  assert.match(stale.stderr, /content_fingerprint expected/);

  const fixture = carrierFixture(root, {
    architecture: 'amd64',
    labels: { 'dev.onepersonlab.release.bundle-digest': digest('6') },
  });
  const mismatchedLabel = runCli([
    'write-carrier-receipt',
    '--platform-evidence-root',
    fixture.platformEvidenceRoot,
    '--registry-readback',
    fixture.registryReadbackPath,
    '--image-ref',
    `ghcr.io/gaofeng21cn/one-person-lab-webui@${imageDigest}`,
    '--output',
    path.join(root, 'must-not-exist.json'),
  ]);
  assert.notEqual(mismatchedLabel.status, 0);
  assert.match(mismatchedLabel.stderr, /image label dev\.onepersonlab\.release\.bundle-digest expected/);
});

test('WebUI carrier accepts both required architectures and fails closed for unsupported architecture or incomplete identity', () => {
  const cohortRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-webui-cohort-'));
  const cohortPath = sealBuildInput(cohortRoot);
  const wrongCohort = runCli([
    'verify-build-input',
    '--input',
    cohortPath,
    '--expected-cohort-ref',
    digest('0'),
  ]);
  assert.notEqual(wrongCohort.status, 0);
  assert.match(wrongCohort.stderr, /release\.cohort_ref expected/);

  const archRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-webui-arch-'));
  const arm64Path = sealBuildInput(archRoot, draftBuildInput('arm64'));
  const acceptedArm64 = runCli([
    'verify-build-input',
    '--input',
    arm64Path,
    ...expectedIdentityArgs('arm64'),
  ]);
  assert.equal(acceptedArm64.status, 0, acceptedArm64.stderr || acceptedArm64.stdout);

  const wrongArchDraft = draftBuildInput() as ReturnType<typeof draftBuildInput> & {
    platform: { os: string; architecture: string };
  };
  wrongArchDraft.platform.architecture = 's390x';
  const archDraftPath = writeJson(archRoot, 'draft.json', wrongArchDraft);
  const wrongArch = runCli([
    'seal-build-input',
    '--input',
    archDraftPath,
    '--output',
    path.join(archRoot, 'output.json'),
  ]);
  assert.notEqual(wrongArch.status, 0);
  assert.match(wrongArch.stderr, /platform\.architecture must be amd64 or arm64/);

  const incompleteRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-webui-incomplete-'));
  const incomplete = draftBuildInput();
  delete (incomplete.release as { bundle_digest?: string }).bundle_digest;
  const incompletePath = writeJson(incompleteRoot, 'draft.json', incomplete);
  const incompleteBundle = runCli([
    'seal-build-input',
    '--input',
    incompletePath,
    '--output',
    path.join(incompleteRoot, 'output.json'),
  ]);
  assert.notEqual(incompleteBundle.status, 0);
  assert.match(incompleteBundle.stderr, /release must contain exactly/);

  const releaseSetRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-webui-release-set-'));
  const releaseSetBound = draftBuildInput();
  releaseSetBound.source_cutoff.frozen_base_release_set = { generation: '26.7.20', digest: digest('8') };
  const releaseSetPath = writeJson(releaseSetRoot, 'draft.json', releaseSetBound);
  const rejectedReleaseSet = runCli([
    'seal-build-input',
    '--input',
    releaseSetPath,
    '--output',
    path.join(releaseSetRoot, 'output.json'),
  ]);
  assert.notEqual(rejectedReleaseSet.status, 0);
  assert.match(rejectedReleaseSet.stderr, /source_cutoff must contain exactly/);
});

test('WebUI carrier rejects one platform image whose architecture does not match its evidence lane', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-webui-image-arch-'));
  const fixture = carrierFixture(root, { architecture: 'amd64', imageArchitecture: 'arm64' });
  const result = runCli([
    'write-carrier-receipt',
    '--platform-evidence-root',
    fixture.platformEvidenceRoot,
    '--registry-readback',
    fixture.registryReadbackPath,
    '--image-ref',
    `ghcr.io/gaofeng21cn/one-person-lab-webui@${imageDigest}`,
    '--output',
    path.join(root, 'receipt.json'),
  ]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /image inspect Architecture expected amd64/);
});

test('WebUI carrier schema closes both sealed artifacts', () => {
  const schema = JSON.parse(fs.readFileSync(schemaPath, 'utf8'));
  assert.equal(schema.$schema, 'https://json-schema.org/draft/2020-12/schema');
  assert.equal(schema.oneOf.length, 2);
  assert.equal(schema.$defs.build_input.additionalProperties, false);
  assert.equal(schema.$defs.build_input.properties.inputs.minItems, 7);
  assert.equal(schema.$defs.build_input.properties.inputs.maxItems, 8);
  assert.equal(schema.$defs.carrier_receipt.additionalProperties, false);
  assert.equal(schema.$defs.carrier.properties.carrier_id.const, 'docker_webui');
  assert.equal(schema.$defs.carrier.properties.carrier_kind.const, 'oci_image');
  assert.equal(schema.$defs.carrier.properties.package_profile.const, 'webui-full');
  assert.deepEqual(schema.$defs.platform.properties.architecture.enum, ['amd64', 'arm64']);
  assert.equal(schema.$defs.carrier.properties.architecture.const, 'multiarch');
  assert.equal(schema.$defs.carrier.properties.platforms.minItems, 2);
  assert.equal(Object.hasOwn(schema.$defs.source_cutoff.properties, 'frozen_base_release_set'), false);
  assert.match(
    schema.$defs.release_version.pattern,
    /preview\\\.r\[1-9\]\[0-9\]\*/,
  );
});

test('WebUI carrier accepts one immutable independent Preview version', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-webui-preview-'));
  const draft = draftBuildInput();
  draft.release.version = '26.7.28-preview.r1';
  const buildInputPath = sealBuildInput(root, draft);
  const result = runCli([
    'verify-build-input',
    '--input',
    buildInputPath,
    '--expected-version',
    '26.7.28-preview.r1',
    '--expected-bundle-digest',
    bundleDigest,
    '--expected-cohort-ref',
    cohortRef,
    '--expected-app-sha',
    appSha,
    '--expected-shell-sha',
    shellSha,
    '--expected-framework-sha',
    frameworkSha,
    '--expected-architecture',
    'amd64',
  ]);
  assert.equal(result.status, 0, result.stderr || result.stdout);
});

test('reusable WebUI workflow qualifies both architectures before the public version write', () => {
  const source = fs.readFileSync(workflowPath, 'utf8');
  const workflow = YAML.parse(source);
  const inputs = workflow.on.workflow_call.inputs;
  const build = workflow.jobs['build-and-qualify'];
  const publish = workflow.jobs['publish-carrier'];
  assert.equal(workflow.concurrency, undefined);
  assert.equal(build.concurrency, undefined);
  assert.deepEqual(publish.concurrency, {
    group: 'opl-webui-independent-publication-global',
    'cancel-in-progress': false,
  });
  assert.equal(inputs.authority_mode.type, 'string');
  assert.equal(inputs.authority_mode.default, 'independent_stable');
  assert.equal(inputs.production_recovery, undefined);
  assert.equal(inputs.source_artifact_run_id.type, 'string');
  assert.equal(inputs.source_artifact_run_id.required, false);
  assert.equal(inputs.standard_checkpoint_artifact_name, undefined);
  assert.equal(inputs.standard_identity_sha256, undefined);
  assert.equal(inputs.source_authority_artifact_name.type, 'string');
  assert.equal(inputs.source_authority_artifact_name.required, false);
  assert.equal(inputs.source_cutoff_observed_at.type, 'string');
  assert.equal(inputs.source_cutoff_observed_at.required, true);
  assert.equal(inputs.failed_recovery_v8_run_id, undefined);
  assert.equal(inputs.qualified_artifact_run_id.required, false);
  assert.equal(inputs.qualified_run_attempt.default, '1');
  assert.equal(inputs.qualified_artifact_name, undefined);
  assert.equal(inputs.frozen_codex_artifact_name, undefined);
  assert.equal(inputs.frozen_build_input_json, undefined);
  assert.equal(build.needs, undefined, 'WebUI build must not depend on Desktop');
  assert.equal(build.if, "${{ inputs.mode == 'execute' || inputs.mode == 'qualify' || inputs.mode == 'qualify-only' }}");
  assert.equal(build['continue-on-error'], "${{ inputs.mode == 'qualify-only' }}");
  const qualifyReceipt = workflow.jobs['qualify-receipt'];
  assert.equal(qualifyReceipt.if, "${{ always() && inputs.mode == 'qualify-only' }}");
  assert.deepEqual(qualifyReceipt.needs, ['build-and-qualify']);
  assert.equal(workflow.on.workflow_call.outputs.qualification_status.value, '${{ jobs.qualify-receipt.outputs.status }}');
  assert.deepEqual(publish.needs, ['build-and-qualify']);
  assert.equal(
    publish.if,
    "${{ always() && ((inputs.mode == 'execute' && needs.build-and-qualify.result == 'success') || (inputs.mode == 'publish-prequalified' && inputs.qualified_artifact_run_id != '')) }}",
  );
  assert.equal(
    publish.environment,
    "${{ inputs.authority_mode == 'independent_preview' && 'release-preview-publication' || 'release-stable' }}",
  );
  assert.equal(publish.permissions, undefined);
  assert.equal(build.permissions.actions, 'read');
  assert.equal(build.permissions.packages, 'read');
  assert.match(build['runs-on'], /toJSON[(]matrix[.]runner[)]/);
  assert.equal(build.strategy['fail-fast'], false);
  assert.deepEqual(build.strategy.matrix.include, [
    { architecture: 'amd64', native_machine: 'x86_64', runner: 'ubuntu-24.04' },
    { architecture: 'arm64', native_machine: 'aarch64', runner: 'ubuntu-24.04-arm' },
  ]);
  const previewPublishCheckout = publish.steps.find(
    (step: { name?: string }) => step.name === 'Checkout canonical publication executor',
  );
  assert.equal(publish.steps.some((step: { name?: string }) => step.name === 'Checkout exact production App source'), false);
  assert.equal(previewPublishCheckout.if, undefined);
  assert.equal(previewPublishCheckout.with.ref, '${{ github.sha }}');
  assert.equal(
    publish.steps.some((step: { name?: string }) => step.name === 'Validate exact qualified artifact recovery authority'),
    false,
  );
  for (const architecture of ['amd64', 'arm64']) {
    const qualifiedDownload = publish.steps.find(
      (step: { name?: string }) => step.name === `Download exact qualified ${architecture} image evidence`,
    );
    assert.equal(
      qualifiedDownload.with.name,
      `webui-qualified-\${{ inputs.opl_version }}-\${{ inputs.mode == 'publish-prequalified' && inputs.qualified_artifact_run_id || github.run_id }}-\${{ inputs.mode == 'publish-prequalified' && inputs.qualified_run_attempt || github.run_attempt }}-${architecture}`,
    );
    assert.equal(
      qualifiedDownload.with['run-id'],
      "${{ inputs.mode == 'publish-prequalified' && inputs.qualified_artifact_run_id || github.run_id }}",
    );
    assert.equal(qualifiedDownload.with['github-token'], '${{ github.token }}');
    assert.equal(qualifiedDownload.with.path, `webui-platforms/${architecture}`);
  }
  assert.doesNotMatch(source, /one-person-lab-webui:stable/);
  assert.doesNotMatch(source, /latest-stable|homebrew|releases\/latest/i);

  const buildRun = build.steps.map((step: { run?: string }) => step.run ?? '').join('\n');
  assert.match(buildRun, /source_cutoff_observed_at='\$\{\{ inputs\.source_cutoff_observed_at \}\}'/);
  assert.doesNotMatch(buildRun, /new Date\(\)\.toISOString\(\)/);
  assert.match(buildRun, /test "\$\(uname -m\)" = '\$\{\{ matrix\.native_machine \}\}'/);
  assert.match(buildRun, /--architecture '\$\{\{ matrix\.architecture \}\}'/);
  assert.match(buildRun, /--platform 'linux\/\$\{\{ matrix\.architecture \}\}'/);
  assert.match(buildRun, /seal-build-input/);
  assert.match(buildRun, /verify-codex-artifact/);
  assert.match(buildRun, /codex-artifact-verification\.json/);
  assert.match(buildRun, /verify-docker-context-policy/);
  assert.match(buildRun, /docker-context-policy-verification\.json/);
  assert.match(buildRun, /\.opl-frozen-inputs\/codex-cli\.tgz/);
  assert.match(buildRun, /COPY \.opl-frozen-inputs\/codex-cli\.tgz \/tmp\/codex-cli\.tgz/);
  assert.match(buildRun, /npm install --offline --omit=optional --ignore-scripts --global --prefix \/opt\/codex \/tmp\/codex-cli\.tgz/);
  assert.match(buildRun, /framework-release-adapter\.ts webui-build-input/);
  assert.match(buildRun, /oras manifest fetch/);
  assert.match(buildRun, /--build-context codex-platform=webui-carrier\/frozen-codex-platform/);
  assert.match(buildRun, /--frozen-codex-platform-tarball/);
  assert.doesNotMatch(buildRun, /npm view/);
  assert.doesNotMatch(buildRun, /npm pack/);
  assert.match(buildRun, /Dockerfile\.frozen/);
  assert.match(buildRun, /--build-arg 'OPL_FRAMEWORK_REF=/);
  assert.doesNotMatch(buildRun, /OPL_FLOW_REF|inputs\.get\('opl_flow'\)/);
  assert.match(buildRun, /--build-arg 'OPL_CODEX_NPM_SPEC=/);
  assert.match(buildRun, /--build-arg 'OPL_CODEX_PACKAGE_VERSION=\$\{\{ steps\.build-inputs\.outputs\.codex_package_version \}\}'/);
  assert.match(buildRun, /validate-webui-runtime-image\.ts/);
  assert.match(buildRun, /curl --fail/);
  assert.equal(
    build.steps.some((step: { name?: string }) => step.name === 'Download exact portable Standard checkpoint'),
    false,
  );
  const downloadSourceAuthority = build.steps.find(
    (step: { name?: string }) => step.name === 'Download exact independent WebUI source authority',
  );
  assert.equal(downloadSourceAuthority.if, undefined);
  assert.equal(downloadSourceAuthority.uses, 'actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333');
  assert.equal(downloadSourceAuthority.with.name, '${{ inputs.source_authority_artifact_name }}');
  assert.equal(downloadSourceAuthority.with['run-id'], '${{ inputs.source_artifact_run_id }}');
  assert.equal(downloadSourceAuthority.with.path, 'webui-carrier/source-authority');
  assert.match(buildRun, /webui-source-authority\.ts[\s\\]+validate/);
  assert.match(buildRun, /source_authority_digest/);
  assert.match(buildRun, /--source-authority "webui-carrier\/source-authority\.json"/);
  const imageBuildIndex = build.steps.findIndex((step: { name?: string }) => step.name === 'Build WebUI image once from frozen inputs');
  const executorCheckout = build.steps.find(
    (step: { name?: string }) => step.name === 'Checkout exact WebUI build executor',
  );
  assert.equal(executorCheckout.with.ref, '${{ github.sha }}');
  assert.equal(executorCheckout.with.path, 'webui-executor-source');
  const qualificationIndex = build.steps.findIndex(
    (step: { name?: string }) => step.name === 'Qualify exact local runtime before any registry tag is written',
  );
  const qualification = build.steps[qualificationIndex];
  const failureEvidenceIndex = build.steps.findIndex(
    (step: { name?: string }) => step.name === 'Upload WebUI runtime qualification failure evidence',
  );
  const failureEvidence = build.steps[failureEvidenceIndex];
  const packageIndex = build.steps.findIndex(
    (step: { name?: string }) => step.name === 'Package qualified image and evidence for protected immutable publication',
  );
  assert.ok(
    imageBuildIndex >= 0
      && imageBuildIndex < qualificationIndex
      && qualificationIndex < failureEvidenceIndex
      && failureEvidenceIndex < packageIndex,
    'runtime qualification and packaging must follow the one image build in order',
  );
  assert.equal(qualification.id, 'qualify');
  assert.match(qualification.run, /docker run --rm --user 0:0[\s\S]*"\$local_image" true/);
  assert.match(qualification.run, /test "\$\(stat -c %u "\$projects_dir\/legacy-owner\.txt"\)" = 0/);
  assert.match(qualification.run, /capture_runtime_diagnostics/);
  assert.match(qualification.run, /docker inspect "\$container_name" > webui-carrier\/container-inspect\.json/);
  assert.match(qualification.run, /docker logs "\$container_name" > webui-carrier\/container\.log/);
  assert.match(qualification.run, /docker inspect --format '\{\{\.State\.Running\}\}'/);
  assert.match(qualification.run, /qualification-persistence-marker/);
  assert.match(qualification.run, /persisted_restart/);
  assert.match(qualification.run, /new OpldClient\(\{ autoStart: false \}\)/);
  assert.match(qualification.run, /client\.call\('app\.state\.get', \{ profile: 'fast' \}\)/);
  assert.match(qualification.run, /\nqualify_runtime_state\n[\s\S]+persisted_restart[\s\S]+\nqualify_runtime_state\n/);
  assert.match(qualification.run, /persistence_restart/);
  assert.equal(failureEvidence.if, "${{ failure() && steps.qualify.outcome == 'failure' }}");
  assert.equal(failureEvidence.uses, 'actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9');
  assert.equal(
    failureEvidence.with.name,
    'webui-runtime-failure-${{ inputs.opl_version }}-${{ github.run_id }}-${{ github.run_attempt }}-${{ matrix.architecture }}',
  );
  for (const path of [
    'webui-carrier/container-inspect.json',
    'webui-carrier/container.log',
    'webui-carrier/container-status.txt',
    'webui-carrier/runtime-summary.json',
  ]) {
    assert.match(failureEvidence.with.path, new RegExp(path.replaceAll('.', '\\.')));
  }
  assert.equal(failureEvidence.with['if-no-files-found'], 'error');
  assert.equal(failureEvidence.with['retention-days'], 7);
  const packageRun = build.steps[packageIndex].run;
  assert.ok(
    packageRun.indexOf('docker builder prune --all --force') < packageRun.indexOf('docker save "$local_image"'),
    'reclaimable multi-stage build cache must be removed before exporting the qualified image',
  );
  assert.match(packageRun, /docker image inspect "\$local_image" >\/dev\/null/);

  const publishRun = publish.steps.map((step: { run?: string }) => step.run ?? '').join('\n');
  assert.match(publishRun, /candidate-/);
  assert.match(publishRun, /candidate-tag-readback\.txt/);
  assert.match(publishRun, /imagetools inspect --raw/);
  assert.match(publishRun, /version-tag-authority\.json/);
  assert.match(publishRun, /top_level/);
  assert.match(publishRun, /child/);
  assert.match(publishRun, /preexisting_idempotent/);
  assert.match(publishRun, /reconciled_after_unknown_write/);
  assert.match(publishRun, /exact native linux\/amd64 and linux\/arm64 children/);
  assert.match(publishRun, /imagetools create --tag "\$candidate_index_tag" "\$\{image_refs\[@\]\}"/);
  assert.match(publishRun, /imagetools create --tag "\$version_tag" "\$target_ref"/);
  assert.match(publishRun, /Could not safely distinguish an absent candidate from a registry read failure/);
  assert.match(publishRun, /Public version-tag result is unknown and read-only reconcile did not prove a readable target/);
  assert.equal(publishRun.match(/imagetools create --tag/g)?.length, 2);
  assert.doesNotMatch(publishRun, /test "\$readback_digest" = "\$digest"/);
  assert.match(publishRun, /write-carrier-receipt/);
  assert.match(publishRun, /verify-carrier-receipt/);
  assert.match(publishRun, /source-authority-final-verification\.json/);
  assert.match(publishRun, /carrier-artifact/);
  assert.match(publishRun, /source-authority\.json/);
});

test('manual WebUI entry separates qualification, publication, and promotion', () => {
  const workflow = YAML.parse(fs.readFileSync(developmentWorkflowPath, 'utf8'));
  const operation = workflow.on.workflow_dispatch.inputs.operation;
  const qualification = workflow.jobs['webui-carrier-qualification'];
  const publication = workflow.jobs['webui-carrier'];
  const promotion = workflow.jobs['promote-webui-latest'];

  assert.deepEqual(operation.options, ['qualify', 'publish', 'promote']);
  assert.equal(operation.default, 'qualify');
  assert.equal(qualification.if, "${{ inputs.operation == 'qualify' }}");
  assert.equal(qualification.with.mode, 'qualify');
  assert.equal(
    qualification.with.source_cutoff_observed_at,
    '${{ needs.source-authority.outputs.source_cutoff_observed_at }}',
  );
  assert.equal(qualification.permissions.packages, 'write');
  assert.equal(publication.if, "${{ inputs.operation == 'publish' }}");
  assert.equal(publication.with.mode, "${{ inputs.qualified_artifact_run_id != '' && 'publish-prequalified' || 'execute' }}");
  assert.equal(publication.with.qualified_artifact_run_id, '${{ inputs.qualified_artifact_run_id }}');
  assert.equal(
    publication.with.source_cutoff_observed_at,
    '${{ needs.source-authority.outputs.source_cutoff_observed_at }}',
  );
  assert.equal(publication.permissions.packages, 'write');
  assert.match(promotion.if, /inputs\.operation == 'publish'/);
  assert.match(promotion.if, /needs\.webui-carrier\.result == 'success'/);
  assert.deepEqual(promotion.needs, ['source-authority', 'webui-carrier']);
  assert.match(promotion.with.authority_mode, /independent_stable/);
  assert.equal(promotion.permissions.packages, 'write');
});

test('independent Preview publish does not admit automatic global pointer promotion', () => {
  const workflow = YAML.parse(fs.readFileSync(developmentWorkflowPath, 'utf8'));
  const condition = workflow.jobs['promote-webui-latest'].if;
  const admitted = new Function('inputs', 'needs', 'always',
    `return (${condition.slice(3, -2).trim().replaceAll("needs.webui-carrier", 'needs["webui-carrier"]')});`);
  const needs = { 'webui-carrier': { result: 'success' } };
  assert.equal(admitted({ operation: 'publish', channel: 'preview' }, needs, () => true), false);
  assert.equal(admitted({ operation: 'qualify', channel: 'preview' }, needs, () => true), false);
  assert.equal(admitted({ operation: 'publish', channel: 'stable' }, needs, () => true), true);
  assert.equal(admitted({ operation: 'promote', channel: 'preview' }, needs, () => true), true);
  assert.equal(workflow.on.workflow_dispatch.inputs.channel.options.includes('preview'), true);
  const carrier = YAML.parse(fs.readFileSync(workflowPath, 'utf8'));
  assert.equal(carrier.on.workflow_call.inputs.image_repository.default, '');
  assert.equal(carrier.jobs['publish-carrier'].env.IMAGE_REPOSITORY,
    "${{ inputs.image_repository || format('ghcr.io/{0}/one-person-lab-webui', vars.OPL_FAMILY_OWNER || github.repository_owner) }}");
});

test('WebUI carrier writes the public version only after the receipt and then seals a run-scoped record', () => {
  const workflow = YAML.parse(fs.readFileSync(workflowPath, 'utf8'));
  const build = workflow.jobs['build-and-qualify'];
  const publish = workflow.jobs['publish-carrier'];
  const publishRun = publish.steps.map((step: { run?: string }) => step.run ?? '').join('\n');
  const sidecarIndex = publish.steps.findIndex(
    (step: { name?: string }) => step.name === 'Publish run-scoped durable carrier receipt sidecar',
  );
  const receiptIndex = publish.steps.findIndex(
    (step: { name?: string }) => step.name === 'Write and verify exact carrier receipt',
  );
  const versionIndex = publish.steps.findIndex(
    (step: { name?: string }) => step.name === 'Publish or replace the public version tag after qualification and receipt',
  );
  const sidecar = publish.steps[sidecarIndex];
  const stage = publish.steps.find(
    (step: { name?: string }) => step.name === 'Stage exact carrier receipt evidence',
  );
  const setupOras = publish.steps.find(
    (step: { name?: string }) => step.name === 'Setup ORAS for durable carrier receipt sidecar',
  );
  const downloadSourceAuthority = build.steps.find(
    (step: { name?: string }) => step.name === 'Download exact independent WebUI source authority',
  );

  assert.equal(publish.permissions, undefined);
  assert.equal(build.permissions.actions, 'read');
  assert.ok(receiptIndex >= 0 && receiptIndex < versionIndex && versionIndex < sidecarIndex);
  assert.match(setupOras.uses, /^oras-project\/setup-oras@[0-9a-f]{40}$/);
  assert.equal(downloadSourceAuthority.if, undefined);
  assert.equal(downloadSourceAuthority.uses, 'actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333');
  assert.equal(downloadSourceAuthority.with.name, '${{ inputs.source_authority_artifact_name }}');
  assert.equal(downloadSourceAuthority.with['run-id'], '${{ inputs.source_artifact_run_id }}');
  assert.equal(downloadSourceAuthority.with['github-token'], '${{ github.token }}');
  assert.equal(downloadSourceAuthority.with.path, 'webui-carrier/source-authority');

  const versionDescriptorIndex = sidecar.run.indexOf('version-descriptor-readback.json');
  assert.ok(versionDescriptorIndex >= 0);
  assert.ok(versionDescriptorIndex < sidecar.run.indexOf('webui-publication-record.ts'));
  assert.match(publishRun, /opl_app_webui_descriptor_readback\.v1/);
  assert.match(publishRun, /Public version tag does not resolve to the qualified candidate digest/);

  assert.match(sidecar.run, /application\/vnd\.onepersonlab\.webui\.publication-record\.v1\+json/);
  assert.match(sidecar.run, /receipt-\$OPL_VERSION-\$GITHUB_RUN_ID-\$GITHUB_RUN_ATTEMPT/);
  assert.match(sidecar.run, /webui-publication-record\.ts \\\n\s+create/);
  assert.match(sidecar.run, /--carrier-receipt webui-carrier\/carrier-receipt\.json/);
  assert.match(sidecar.run, /--version-readback webui-carrier\/version-descriptor-readback\.json/);
  assert.match(sidecar.run, /--image-repository "\$IMAGE_REPOSITORY"/);
  assert.match(sidecar.run, /--publication-run-id "\$GITHUB_RUN_ID"/);
  assert.match(sidecar.run, /--publication-run-attempt "\$GITHUB_RUN_ATTEMPT"/);
  assert.match(sidecar.run, /--publication-executor-sha "\$GITHUB_SHA"/);
  assert.doesNotMatch(sidecar.run, /github\.event\.workflow_run\.id/);
  assert.match(sidecar.run, /--source-authority "\$source_authority_path"/);
  assert.match(sidecar.run, /source_authority_path='webui-carrier\/source-authority\.json'/);
  assert.match(sidecar.run, /test -f "\$source_authority_path" && test ! -L "\$source_authority_path"/);
  assert.equal(publish.permissions, undefined);
  const repositoryValidationIndex = publish.steps.findIndex(
    (step: { name?: string }) => step.name === 'Validate exact GHCR repository before registry mutation',
  );
  const registryPublishIndex = publish.steps.findIndex(
    (step: { name?: string }) => step.name === 'Publish and read back the qualified run-scoped candidate',
  );
  assert.ok(repositoryValidationIndex >= 0 && repositoryValidationIndex < registryPublishIndex);
  assert.match(publish.steps[repositoryValidationIndex].run, /validate-repository/);
  const rejectRebuild = publish.steps.find(
    (step: { name?: string }) => step.name === 'Reject rebuild during prequalified publication',
  );
  assert.equal(rejectRebuild.if, "${{ inputs.mode == 'publish-prequalified' }}");
  assert.match(rejectRebuild.run, /needs\.build-and-qualify\.result.*skipped/);
  const downloadAmd64 = publish.steps.find(
    (step: { name?: string }) => step.name === 'Download exact qualified amd64 image evidence',
  );
  assert.match(
    downloadAmd64.with.name,
    /qualified_artifact_run_id/,
  );
  assert.match(downloadAmd64.with['run-id'], /qualified_artifact_run_id/);

  assert.match(sidecar.run, /oras manifest fetch --descriptor "\$receipt_ref"/);
  assert.match(sidecar.run, /publication_outcome=preexisting_idempotent/);
  assert.match(sidecar.run, /publication_outcome=created/);
  assert.match(sidecar.run, /publication_outcome=reconciled_after_unknown_write/);
  assert.match(sidecar.run, /write_reconcile_evidence pending "\$publication_outcome"/);
  assert.match(sidecar.run, /opl_app_webui_receipt_sidecar_reconcile\.v1/);
  assert.match(sidecar.run, /receipt-sidecar-reconcile\.json/);
  assert.match(sidecar.run, /Could not safely distinguish an absent receipt sidecar from a registry read failure/);
  assert.equal(sidecar.run.match(/\boras push\b/g)?.length, 1);
  assert.match(sidecar.run, /--artifact-type "\$artifact_media_type"/);
  assert.match(sidecar.run, /cd "\$sidecar_root"\s+oras push/);
  assert.match(sidecar.run, /"webui-publication-record\.json:\$artifact_media_type"/);
  assert.doesNotMatch(sidecar.run, /"\$record_path:\$artifact_media_type"/);
  assert.doesNotMatch(sidecar.run, /--disable-path-validation/);
  assert.match(sidecar.run, /oras manifest fetch "\$receipt_ref" > "\$sidecar_root\/receipt-sidecar-manifest\.json"/);
  assert.match(sidecar.run, /oras pull --output "\$pull_root" "\$receipt_ref"/);
  assert.match(sidecar.run, /cmp -s "\$record_path" "\$pulled_record"/);
  assert.match(sidecar.run, /receipt sidecar descriptor or manifest is not the exact expected OCI artifact/);
  assert.match(sidecar.run, /receipt sidecar manifest does not bind the exact canonical publication record/);
  assert.doesNotMatch(sidecar.run, /\boras tag\b/);

  assert.match(stage.run, /version-descriptor-readback\.json/);
  for (const file of [
    'webui-publication-record.json',
    'webui-publication-record-create.json',
    'webui-publication-record-verification.json',
    'receipt-sidecar-descriptor.json',
    'receipt-sidecar-manifest.json',
    'receipt-sidecar-reconcile.json',
    'receipt-sidecar-pulled-record.json',
    'receipt-sidecar-pull-verification.json',
  ]) {
    assert.match(stage.run, new RegExp(file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  }
});

test('WebUI version tag authority accepts only exact linux/amd64 and linux/arm64 children', () => {
  const workflow = YAML.parse(fs.readFileSync(workflowPath, 'utf8'));
  const publish = workflow.jobs['publish-carrier'];
  const publishRun = publish.steps.map((step: { run?: string }) => step.run ?? '').join('\n');
  const validator = extractHeredoc(publishRun, 'VERSION_TAG_AUTHORITY_NODE');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-webui-version-tag-authority-'));
  const validatorPath = path.join(root, 'verify-version-tag-authority.mjs');
  fs.writeFileSync(validatorPath, validator);

  const amd64Descriptor = {
    mediaType: 'application/vnd.oci.image.manifest.v1+json',
    digest: childDigests.amd64,
    size: 123456,
    platform: { os: 'linux', architecture: 'amd64' },
  };
  const arm64Descriptor = {
    mediaType: 'application/vnd.oci.image.manifest.v1+json',
    digest: childDigests.arm64,
    size: 123457,
    platform: { os: 'linux', architecture: 'arm64' },
  };
  const valid = {
    schemaVersion: 2,
    mediaType: 'application/vnd.oci.image.index.v1+json',
    manifests: [arm64Descriptor, amd64Descriptor],
  };
  const validRaw = Buffer.from(JSON.stringify(valid));
  const validPath = path.join(root, 'valid.json');
  const expectedPlatformsPath = path.join(root, 'expected-platforms.json');
  const receiptPath = path.join(root, 'receipt.json');
  fs.writeFileSync(validPath, validRaw);
  writeJson(root, 'expected-platforms.json', [
    {
      os: 'linux',
      architecture: 'amd64',
      ref: `ghcr.io/gaofeng21cn/one-person-lab-webui@${childDigests.amd64}`,
      digest: childDigests.amd64,
    },
    {
      os: 'linux',
      architecture: 'arm64',
      ref: `ghcr.io/gaofeng21cn/one-person-lab-webui@${childDigests.arm64}`,
      digest: childDigests.arm64,
    },
  ]);
  const accepted = spawnSync(process.execPath, [
    validatorPath,
    validPath,
    expectedPlatformsPath,
    'ghcr.io/gaofeng21cn/one-person-lab-webui:26.7.23',
    'preexisting_idempotent',
    receiptPath,
  ], { encoding: 'utf8' });
  assert.equal(accepted.status, 0, accepted.stderr || accepted.stdout);
  const receipt = JSON.parse(fs.readFileSync(receiptPath, 'utf8'));
  assert.equal(receipt.schema, 'opl_app_webui_version_tag_authority.v1');
  assert.equal(receipt.outcome, 'preexisting_idempotent');
  assert.equal(receipt.top_level.digest, sha256(validRaw));
  assert.equal(receipt.top_level.manifest_count, 2);
  assert.deepEqual(
    receipt.children.map((child: { platform: { architecture: string } }) => child.platform.architecture),
    ['amd64', 'arm64'],
  );

  const invalidManifests = [
    { ...valid, manifests: [] },
    { ...valid, manifests: [amd64Descriptor] },
    { ...valid, manifests: [amd64Descriptor, { ...amd64Descriptor }] },
    { ...valid, manifests: [{ ...amd64Descriptor, digest: digest('0') }, arm64Descriptor] },
    { ...valid, manifests: [amd64Descriptor, { ...arm64Descriptor, platform: { os: 'linux', architecture: 's390x' } }] },
    { ...valid, mediaType: 'application/vnd.oci.image.manifest.v1+json' },
  ];
  for (const [index, manifest] of invalidManifests.entries()) {
    const rawPath = path.join(root, `invalid-${index}.json`);
    const outputPath = path.join(root, `invalid-${index}-receipt.json`);
    fs.writeFileSync(rawPath, JSON.stringify(manifest));
    const rejected = spawnSync(process.execPath, [
      validatorPath,
      rawPath,
      expectedPlatformsPath,
      'ghcr.io/gaofeng21cn/one-person-lab-webui:26.7.23',
      'created',
      outputPath,
    ], { encoding: 'utf8' });
    assert.notEqual(rejected.status, 0, `accepted invalid manifest ${index}`);
    assert.equal(fs.existsSync(outputPath), false);
  }

  const unknownPath = path.join(root, 'unknown.json');
  const unknownReceiptPath = path.join(root, 'unknown-receipt.json');
  fs.writeFileSync(unknownPath, '{');
  const unknown = spawnSync(process.execPath, [
    validatorPath,
    unknownPath,
    expectedPlatformsPath,
    'ghcr.io/gaofeng21cn/one-person-lab-webui:26.7.23',
    'reconciled_after_unknown_write',
    unknownReceiptPath,
  ], { encoding: 'utf8' });
  assert.notEqual(unknown.status, 0);
  assert.equal(fs.existsSync(unknownReceiptPath), false);
});


test('dependency consumers use frozen runtime inputs after installing the resolver closure', () => {
  const read = (name: string) => YAML.parse(fs.readFileSync(path.join(appRoot, '.github/workflows', name), 'utf8'));
  const carrier = read('_release-webui-carrier.yml').jobs['build-and-qualify'];
  const install = carrier.steps.findIndex((step: any) => step.name === 'Install frozen Framework resolver dependencies');
  const resolve = carrier.steps.findIndex((step: any) => step.name === 'Resolve immutable dependency release inputs once');
  assert.ok(install >= 0 && install < resolve);
  assert.match(carrier.steps[install].run, /npm --prefix framework-source ci --ignore-scripts/);
  assert.match(carrier.steps[resolve].run, /--dependency codex-cli/);
  assert.match(carrier.steps[resolve].run, /matrix.architecture == 'amd64' && 'x64'/);
  const standard = read('_release-bundle.yml').jobs;
  const upload = standard.freeze.steps.find((step: any) => step.name === 'Upload frozen Standard qualification dependencies');
  assert.ok(upload);
  const uploadRetry = standard.freeze.steps.find((step: any) => step.name === 'Retry frozen Standard qualification dependency upload');
  assert.ok(uploadRetry);
  assert.equal(upload.id, 'upload-standard-dependency-resolution');
  assert.equal(upload['continue-on-error'], true);
  assert.equal(uploadRetry.if, "${{ steps.upload-standard-dependency-resolution.outcome == 'failure' }}");
  assert.equal(uploadRetry.with.name, upload.with.name);
  assert.equal(uploadRetry.with.overwrite, true);
  assert.equal(standard['standard-build'].with.dependency_manifest_artifact, upload.with.name);
  assert.equal(standard['prepare-standard-vm-inputs'].with.dependency_manifest_artifact, upload.with.name);
  const build = read('_build-reusable.yml').jobs.build.steps;
  const cohort = build.find((step: any) => step.name === 'Write build artifact cohort manifest');
  assert.match(cohort.run, /--qualification-input-manifest "\$OPL_RELEASE_DEPENDENCY_MANIFEST"/);
  assert.doesNotMatch(cohort.run, /--qualification-input-manifest .*contracts\//);
  const prepare = read('_prepare-clean-vm-inputs.yml').jobs.prepare.steps;
  const prefetch = prepare.find((step: any) => step.id === 'prefetch');
  assert.equal(prefetch.env.OPL_CODEX_PREWARM_MANIFEST, "${{ inputs.dependency_manifest_artifact != '' && 'frozen-dependency-resolution/qualification-input-manifest.json' || '' }}");
  assert.equal(prefetch.env.OPL_CODEX_BUILD_COHORT_MANIFEST, 'frozen-build-cohort/opl-build-cohort.json');
  const full = read('full-first-install-release.yml').jobs;
  const fullSteps: any[] = Object.values<any>(full).find((job: any) => job.steps?.some((step: any) => step.name === 'Resolve default Full build inputs')).steps;
  assert.ok(fullSteps.findIndex((step: any) => step.name === 'Install frozen Framework resolver dependencies') < fullSteps.findIndex((step: any) => step.name === 'Resolve default Full build inputs'));
});


test('WebUI prequalified recovery preserves the original build bundle and cohort identity', () => {
  const workflow = YAML.parse(fs.readFileSync(developmentWorkflowPath, 'utf8'));
  const steps = workflow.jobs['source-authority'].steps;
  const source = steps.find((step: any) => step.id === 'authority');
  const lines = String(source.run).split('\n').filter(line => /echo "build_(bundle_digest|cohort_ref)=/.test(line));
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-webui-recovery-bindings-'));
  try {
    for (const release of [{ version: '26.10.9', bundle_digest: bundleDigest, cohort_ref: cohortRef }, { version: '26.10.9' }]) {
      const output = path.join(temp, 'outputs');
      fs.writeFileSync(path.join(temp, 'source-authority.json'), JSON.stringify({ release, source_authority_digest: digest('9') }));
      fs.writeFileSync(output, '');
      const result = spawnSync('bash', ['-c', 'set -euo pipefail\n{\n' + lines.join('\n') + '\n} >> "$GITHUB_OUTPUT"'], { cwd: temp, env: { ...process.env, GITHUB_OUTPUT: output }, encoding: 'utf8' });
      assert.equal(result.status, 0, result.stderr);
      assert.equal(fs.readFileSync(output, 'utf8'), `build_bundle_digest=${release.bundle_digest ?? digest('9')}\nbuild_cohort_ref=${release.cohort_ref ?? digest('9')}\n`);
    }
    for (const id of ['webui-carrier', 'webui-carrier-qualification']) {
      assert.equal(workflow.jobs[id].with.release_bundle_digest, '${{ needs.source-authority.outputs.build_bundle_digest }}');
      assert.equal(workflow.jobs[id].with.release_cohort_ref, '${{ needs.source-authority.outputs.build_cohort_ref }}');
    }
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
});

test('WebUI carrier CLI entrypoint validates subcommand arguments directly', () => {
  const result = spawnSync(process.execPath, ['--experimental-strip-types', cliPath], {
    cwd: appRoot,
    encoding: 'utf8',
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Usage: release-webui-carrier\.ts/);
});
