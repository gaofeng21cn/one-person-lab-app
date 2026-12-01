import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { runFrameworkReleaseCliConsumerGate } from '../../scripts/validate-framework-release-cli-consumer.ts';
import { runShellProductProfileConsumerGate } from '../../scripts/validate-shell-product-profile-consumer.ts';
import {
  buildReleaseSourceGateReport,
  createGithubOwnerReleaseNamespaceEvidence,
  parseReleaseSourceGateArgs,
  prepareReleaseSourceShell,
  validateGithubOwnerReleaseNamespaceEvidence,
  writeReleaseSourceGateReport,
  type CommandRunner,
  type ReleaseSourceGateOptions,
} from '../../scripts/validate-release-source-gate.ts';

const repoRoot = '/tmp/opl-app';
const shellRoot = path.join(repoRoot, 'shells', 'opl-studio');
const frameworkRoot = '/tmp/one-person-lab';
const repoLocalFrameworkRoot = path.join(repoRoot, 'one-person-lab');
const appHead = '0123456789abcdef0123456789abcdef01234567';
const shellHead = 'abcdef0123456789abcdef0123456789abcdef01';
const frameworkHead = '789abcdef0123456789abcdef0123456789abcde';
const preservedDraftId = 362629121;
const preservedDraftTag = 'v26.7.31';
const preservedDraftTarget = '3032898363e843cd6773c82e2e77b4f41b00afd2';
const managedUpdateProviders = {
  opl_base: 'runtime_substrate',
  opl_app: 'installation_carrier',
  opl_packages: 'capability_packages',
};

function readSourceJson(candidatePath: string, shellName = 'opl-studio'): any {
  if (candidatePath.endsWith('app-shell-adapter.json')) return { active_shell: 'opl-studio', shell_root: 'shells/opl-studio', shell_source: { owner_repo: 'gaofeng21cn/opl-studio', checkout_path: 'shells/opl-studio' }, shell_contract: { paths: { electron_builder_config: 'desktop/electron-builder.yml', packaged_runtime_root: 'resources/opl-studio-full-runtime', desktop_release_carrier_manifest: 'contracts/desktop-release-carrier.stable.json' } } };
  if (candidatePath.endsWith('desktop-release-carrier.stable.json')) return { node_host_runtime: 'desktop/node-host-runtime.mjs' };
  if (candidatePath.endsWith('package.json')) return { name: shellName };
  if (candidatePath.endsWith('app-release-channel.json')) {
    return {
      managed_update_plane: {
        software_lifecycle: {
          public_component_keys: Object.keys(managedUpdateProviders),
          objects: Object.fromEntries(Object.entries(managedUpdateProviders).map(([id, provider_id]) => [id, { provider_id }])),
        },
      },
    };
  }
  if (candidatePath.endsWith('managed-update-kernel-contract.json')) {
    return {
      providers: Object.entries(managedUpdateProviders).map(([lifecycle_owner, provider_id]) => ({
        lifecycle_owner,
        provider_id,
      })),
    };
  }
  throw new Error(`unexpected JSON path: ${candidatePath}`);
}

function options(overrides: Partial<ReleaseSourceGateOptions> = {}): ReleaseSourceGateOptions {
  return {
    version: '26.6.30',
    operationFingerprint: null,
    expectedAppHead: appHead,
    shellRef: 'main',
    frameworkRef: 'main',
    requireShellFormat: true,
    runShellTests: true,
    repoRoot,
    shellRoot,
    frameworkRoot,
    output: '',
    json: true,
    ...overrides,
  };
}

test('release source gate accepts explicit isolated source checkout roots', () => {
  const parsed = parseReleaseSourceGateArgs([
    '--version',
    '26.6.30',
    '--app-ref',
    appHead,
    '--shell-root',
    '/private/tmp/release-shell',
    '--framework-root',
    '/private/tmp/release-framework',
  ]);

  assert.equal(parsed.shellRoot, '/private/tmp/release-shell');
  assert.equal(parsed.frameworkRoot, '/private/tmp/release-framework');
});

test('Shell product-profile consumer uses the frozen Studio validator while preserving local edits', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-shell-consumer-command-'));
  const shellRoot = path.join(root, 'shell');
  const markerPath = path.join(root, 'studio-validator-invocation.txt');
  const fakeBin = path.join(root, 'fake-bin');
  const previousPath = process.env.PATH;
  fs.mkdirSync(path.join(shellRoot, 'node_modules'), { recursive: true });
  fs.mkdirSync(path.join(shellRoot, 'scripts'), { recursive: true });
  fs.mkdirSync(fakeBin, { recursive: true });
  fs.writeFileSync(path.join(shellRoot, '.gitignore'), 'node_modules/\n', 'utf8');
  fs.writeFileSync(path.join(shellRoot, 'package.json'), '{"name":"opl-studio"}\n', 'utf8');
  fs.writeFileSync(
    path.join(shellRoot, 'scripts', 'validate-opl-studio-candidate.mjs'),
    `import fs from 'node:fs';\nfs.writeFileSync(${JSON.stringify(markerPath)}, process.cwd() + '\\n');\n`,
    'utf8',
  );
  fs.writeFileSync(path.join(fakeBin, 'bunx'), '#!/bin/sh\nexit 97\n', { encoding: 'utf8', mode: 0o755 });

  const git = (...args: string[]): string => {
    const result = spawnSync('git', args, { cwd: shellRoot, encoding: 'utf8' });
    assert.equal(result.status, 0, [result.stderr, result.stdout].filter(Boolean).join('\n'));
    return result.stdout.trim();
  };

  try {
    git('init', '-q');
    git('config', 'user.name', 'OPL Release Test');
    git('config', 'user.email', 'release-test@example.invalid');
    git('add', '.gitignore', 'package.json', 'scripts/validate-opl-studio-candidate.mjs');
    git('commit', '-qm', 'fixture');
    const expectedShellSha = git('rev-parse', 'HEAD');
    const localValidator = 'throw new Error("uncommitted validator must not execute");\n';
    fs.writeFileSync(path.join(shellRoot, 'scripts', 'validate-opl-studio-candidate.mjs'), localValidator);
    fs.writeFileSync(path.join(shellRoot, 'local-notes.txt'), 'unrelated local work\n');
    const sourceStatus = git('status', '--porcelain', '--untracked-files=normal');
    process.env.PATH = `${fakeBin}:${previousPath ?? ''}`;

    const report = runShellProductProfileConsumerGate({
      shellRoot,
      expectedShellSha,
      shellId: 'opl-studio',
    });

    assert.equal(report.status, 'passed');
    assert.match(fs.readFileSync(markerPath, 'utf8'), /opl-shell-profile-consumer-/);
    assert.equal(git('status', '--porcelain', '--untracked-files=normal'), sourceStatus);
    assert.equal(fs.readFileSync(path.join(shellRoot, 'scripts', 'validate-opl-studio-candidate.mjs'), 'utf8'), localValidator);
    assert.equal(fs.readFileSync(path.join(shellRoot, 'local-notes.txt'), 'utf8'), 'unrelated local work\n');
  } finally {
    process.env.PATH = previousPath;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Shell product-profile consumer enforces Docker context policy on committed .dockerignore', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-shell-consumer-dockerignore-'));
  const shellRoot = path.join(root, 'shell');
  fs.mkdirSync(path.join(shellRoot, 'node_modules'), { recursive: true });
  fs.mkdirSync(path.join(shellRoot, 'scripts'), { recursive: true });
  fs.writeFileSync(path.join(shellRoot, '.gitignore'), 'node_modules/\n', 'utf8');
  fs.writeFileSync(path.join(shellRoot, 'package.json'), '{"name":"opl-studio"}\n', 'utf8');
  fs.writeFileSync(path.join(shellRoot, 'scripts', 'validate-opl-studio-candidate.mjs'), 'process.exit(0);\n', 'utf8');

  const git = (...args: string[]): string => {
    const result = spawnSync('git', args, { cwd: shellRoot, encoding: 'utf8' });
    assert.equal(result.status, 0, [result.stderr, result.stdout].filter(Boolean).join('\n'));
    return result.stdout.trim();
  };

  try {
    git('init', '-q');
    git('config', 'user.name', 'OPL Release Test');
    git('config', 'user.email', 'release-test@example.invalid');
    fs.writeFileSync(path.join(shellRoot, '.dockerignore'), '**/*.tgz\n!.opl-frozen-inputs/codex-cli.tgz\n', 'utf8');
    git('add', '.gitignore', '.dockerignore', 'package.json', 'scripts/validate-opl-studio-candidate.mjs');
    git('commit', '-qm', 'compliant dockerignore');
    const compliantSha = git('rev-parse', 'HEAD');
    assert.equal(runShellProductProfileConsumerGate({ shellRoot, expectedShellSha: compliantSha, shellId: 'opl-studio' }).status, 'passed');

    fs.writeFileSync(path.join(shellRoot, '.dockerignore'), '**/*.tgz\n', 'utf8');
    git('add', '.dockerignore');
    git('commit', '-qm', 'drifted dockerignore');
    const driftedSha = git('rev-parse', 'HEAD');
    assert.throws(
      () => runShellProductProfileConsumerGate({ shellRoot, expectedShellSha: driftedSha, shellId: 'opl-studio' }),
      /Shell Docker context must recursively exclude tgz files/,
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Framework release CLI consumer validates the exact archive while preserving local edits', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-framework-release-cli-command-'));
  const frameworkRoot = path.join(root, 'framework');
  fs.mkdirSync(path.join(frameworkRoot, 'bin'), { recursive: true });
  fs.mkdirSync(path.join(frameworkRoot, 'scripts'), { recursive: true });
  fs.writeFileSync(
    path.join(frameworkRoot, '.gitignore'),
    'node_modules/\nprepare-ran\n',
  );
  fs.writeFileSync(path.join(frameworkRoot, 'package.json'), `${JSON.stringify({
    name: 'framework-release-cli-fixture',
    version: '1.0.0',
    scripts: {
      prepare: 'node scripts/prepare.mjs',
    },
  }, null, 2)}\n`);
  fs.writeFileSync(path.join(frameworkRoot, 'package-lock.json'), `${JSON.stringify({
    name: 'framework-release-cli-fixture',
    version: '1.0.0',
    lockfileVersion: 3,
    requires: true,
    packages: {
      '': {
        name: 'framework-release-cli-fixture',
        version: '1.0.0',
      },
    },
  }, null, 2)}\n`);
  fs.writeFileSync(path.join(frameworkRoot, 'scripts', 'prepare.mjs'), "import fs from 'node:fs'; fs.writeFileSync('prepare-ran', 'unexpected\\n');\n");
  fs.writeFileSync(
    path.join(frameworkRoot, 'bin', 'opl'),
    '#!/bin/sh\nset -eu\ntest ! -e prepare-ran\ntest ! -e src/entrypoints/cli/command-surface-manifest.ts\ntest "$1" = "--version"\nprintf "2.0.0\\n"\n',
    { mode: 0o755 },
  );

  const git = (...args: string[]): string => {
    const result = spawnSync('git', args, { cwd: frameworkRoot, encoding: 'utf8' });
    assert.equal(result.status, 0, [result.stderr, result.stdout].filter(Boolean).join('\n'));
    return result.stdout.trim();
  };

  try {
    git('init', '-q');
    git('config', 'user.name', 'OPL Release Test');
    git('config', 'user.email', 'release-test@example.invalid');
    const packSrc = path.join(frameworkRoot, 'packages/pack/src');
    fs.mkdirSync(path.join(packSrc, 'distribution'), { recursive: true });
    fs.mkdirSync(path.join(packSrc, 'manifest'), { recursive: true });
    fs.mkdirSync(path.join(frameworkRoot, 'contracts'), { recursive: true });
    const schemaPath = path.join(frameworkRoot, 'contracts/opl-package.v2.schema.json');
    fs.writeFileSync(schemaPath, '{"title":"fixture schema"}');
    fs.writeFileSync(path.join(packSrc, 'manifest/generate-schema.ts'),
      `export const renderPackageManifestV2JsonSchemaText = () => '{"title":"fixture schema"}';`);
    fs.writeFileSync(path.join(packSrc, 'distribution/official-package-catalog.ts'), `
      if (!process.cwd().includes('opl-framework-release-cli-consumer-')) throw new Error('must use exact archive');
      export async function readOfficialPackageCatalog({ runtimeRoot, db }) {
        if (runtimeRoot !== null || db) throw new Error('must not use runtime seed or daemon cache');
        return new Map([['fixture-root', { manifest: { version: '1.0.0' } }]]);
      }
      export function officialPackageInstallSource() { return { kind: 'oci', version: '2.0.0' }; }
      export async function readOfficialV2Source() { return { version: '2.0.0', commit: 'cccccccccccccccccccccccccccccccccccccccc' }; }
    `);
    git('add', '.gitignore', 'package.json', 'package-lock.json', 'bin/opl', 'scripts/prepare.mjs', 'contracts', 'packages');
    git('commit', '-qm', 'fixture');
    const expectedFrameworkSha = git('rev-parse', 'HEAD');
    const localCli = '#!/bin/sh\nexit 99\n';
    fs.writeFileSync(path.join(frameworkRoot, 'bin', 'opl'), localCli);
    fs.writeFileSync(path.join(frameworkRoot, 'local-notes.txt'), 'unrelated local work\n');
    const sourceStatus = git('status', '--porcelain', '--untracked-files=normal');

    const report = runFrameworkReleaseCliConsumerGate({
      frameworkRoot,
      packageIds: ['fixture-root'],
      expectedFrameworkSha,
    });

    assert.equal(report.status, 'passed');
    assert.equal(git('status', '--porcelain', '--untracked-files=normal'), sourceStatus);
    assert.equal(fs.readFileSync(path.join(frameworkRoot, 'bin', 'opl'), 'utf8'), localCli);
    assert.equal(fs.readFileSync(path.join(frameworkRoot, 'local-notes.txt'), 'utf8'), 'unrelated local work\n');
    assert.equal(report.dependency_install, 'npm ci --ignore-scripts');
    assert.equal(report.command_surface_source, 'executable_command_specs');
    assert.equal(report.surface_generation, 'not_invoked');
    assert.equal(report.release_cli_command, 'node --experimental-strip-types scripts/release-bundle-cli.ts checkpoint import --help');
    assert.equal(report.release_status_canary, 'node --experimental-strip-types scripts/release-bundle-cli.ts status --bundle <zero-digest> --store <temporary-store> --json');
    assert.equal(report.framework_cli_command, 'bin/opl --version');
    assert.equal(report.framework_version, '2.0.0');
    assert.equal(report.release_status_exit_code, 3);
    assert.equal(report.release_status_surface, 'typed_contract_file_missing');
    assert.deepEqual(report.package_source_preflight?.root_package_ids, ['fixture-root']);
    assert.equal(fs.existsSync(path.join(frameworkRoot, 'prepare-ran')), false);
    assert.equal(report.package_source_preflight?.schema, 'opl_package_catalog_preflight.v1');
    assert.deepEqual(report.package_source_preflight?.items, [{
      package_id: 'fixture-root', status: 'passed', package_format: 'v2', version: '2.0.0', source_commit: 'c'.repeat(40),
    }]);
    assert.throws(() => runFrameworkReleaseCliConsumerGate({
      frameworkRoot, expectedFrameworkSha, packageIds: ['fixture-root', 'missing-root'],
    }), /Official Catalog has no selected Package missing-root/);
    fs.writeFileSync(schemaPath, '{}');
    git('add', 'contracts/opl-package.v2.schema.json');
    git('commit', '-qm', 'incomplete package schema fixture');
    assert.throws(() => runFrameworkReleaseCliConsumerGate({
      frameworkRoot, expectedFrameworkSha: git('rev-parse', 'HEAD'), packageIds: ['fixture-root'],
    }), /Framework v2 Package manifest schema differs/);
    // Standard ships a host, so unavailable optional packages cannot block its
    // CLI consumer. An explicit package selection above still fails closed.
    const hostOnly = runFrameworkReleaseCliConsumerGate({
      frameworkRoot, expectedFrameworkSha: git('rev-parse', 'HEAD'),
    });
    assert.equal(hostOnly.status, 'passed');
    assert.equal(hostOnly.package_source_preflight, null);
    assert.equal(git('status', '--porcelain', '--untracked-files=normal'), sourceStatus);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

function runner(overrides: Record<string, { status: number; stdout?: string; stderr?: string }> = {}): CommandRunner {
  return (command, args, commandOptions) => {
    const key = `${commandOptions.cwd} $ ${command} ${args.join(' ')}`;
    const result = overrides[key];
    if (result) {
      return {
        status: result.status,
        stdout: result.stdout ?? '',
        stderr: result.stderr ?? '',
      };
    }
    if (command === 'git' && args.join(' ') === 'rev-parse HEAD' && commandOptions.cwd === repoRoot) {
      return { status: 0, stdout: `${appHead}\n`, stderr: '' };
    }
    if (command === 'git' && args.join(' ') === 'rev-parse --show-toplevel' && commandOptions.cwd === repoRoot) {
      return { status: 0, stdout: `${repoRoot}\n`, stderr: '' };
    }
    if (command === 'git' && args.join(' ') === 'rev-parse --show-toplevel' && commandOptions.cwd === shellRoot) {
      return { status: 0, stdout: `${shellRoot}\n`, stderr: '' };
    }
    if (command === 'git' && args.join(' ') === 'remote get-url origin' && commandOptions.cwd === repoRoot) {
      return { status: 0, stdout: 'https://github.com/gaofeng21cn/one-person-lab-app.git\n', stderr: '' };
    }
    if (command === 'gh' && args.join(' ') === 'api user' && commandOptions.cwd === repoRoot) {
      return {
        status: 0,
        stdout: '{"login":"gaofeng21cn"}\n',
        stderr: '',
      };
    }
    if (
      command === 'gh'
      && args.join(' ') === 'api repos/gaofeng21cn/one-person-lab-app'
      && commandOptions.cwd === repoRoot
    ) {
      return {
        status: 0,
        stdout: '{"full_name":"gaofeng21cn/one-person-lab-app","owner":{"login":"gaofeng21cn"},"permissions":{"push":true}}\n',
        stderr: '',
      };
    }
    if (
      command === 'gh'
      && args.join(' ') === 'api -X GET repos/gaofeng21cn/one-person-lab-app/releases -f per_page=100 -f page=1'
      && commandOptions.cwd === repoRoot
    ) {
      return {
        status: 0,
        stdout: `${JSON.stringify([
          {
            id: preservedDraftId,
            tag_name: preservedDraftTag,
            target_commitish: preservedDraftTarget,
            draft: true,
            prerelease: false,
            assets: [],
          },
          {
            id: 360830749,
            tag_name: 'v26.7.28-r3',
            target_commitish: 'd105adc1b5b01a387d7ea0c69bcfb3590a525364',
            draft: false,
            prerelease: false,
            assets: [{
              id: 1,
              name: 'One-Person-Lab.dmg',
              size: 1024,
              digest: `sha256:${'a'.repeat(64)}`,
              browser_download_url: 'https://github.com/gaofeng21cn/one-person-lab-app/releases/download/v26.7.28-r3/One-Person-Lab.dmg',
            }],
          },
        ])}\n`,
        stderr: '',
      };
    }
    if (
      command === 'git'
      && args.join(' ') === 'ls-remote --heads origin refs/heads/main'
      && commandOptions.cwd === repoRoot
    ) {
      return { status: 0, stdout: `${appHead}\trefs/heads/main\n`, stderr: '' };
    }
    if (
      command === 'git'
      && args[0] === 'merge-base'
      && args[1] === '--is-ancestor'
      && args[2] === appHead
      && commandOptions.cwd === repoRoot
    ) {
      return { status: 0, stdout: '', stderr: '' };
    }
    if (command === 'git' && args.join(' ') === 'status --porcelain --untracked-files=normal' && commandOptions.cwd === repoRoot) {
      return { status: 0, stdout: '', stderr: '' };
    }
    if (command === 'npm' && args.join(' ') === 'run validate:release-boundary' && commandOptions.cwd === repoRoot) {
      return { status: 0, stdout: 'release boundary ok\n', stderr: '' };
    }
    if (
      command === process.execPath
      && args.join(' ') === `--experimental-strip-types scripts/validate-framework-release-cli-consumer.ts --framework-root ${frameworkRoot} --expected-framework-sha ${frameworkHead}`
      && commandOptions.cwd === repoRoot
    ) {
      return { status: 0, stdout: 'framework release CLI consumer ok\n', stderr: '' };
    }
    if (
      command === process.execPath
      && args.join(' ') === `--experimental-strip-types scripts/validate-framework-release-cli-consumer.ts --framework-root ${repoLocalFrameworkRoot} --expected-framework-sha ${frameworkHead}`
      && commandOptions.cwd === repoRoot
    ) {
      return { status: 0, stdout: 'framework release CLI consumer ok\n', stderr: '' };
    }
    if (
      command === process.execPath
      && args.join(' ') === `--experimental-strip-types scripts/validate-shell-product-profile-consumer.ts --shell-root ${shellRoot} --expected-shell-sha ${shellHead}`
      && commandOptions.cwd === repoRoot
    ) {
      return { status: 0, stdout: 'profile consumer ok\n', stderr: '' };
    }
    if (
      command === 'git'
      && args[0] === 'rev-parse'
      && args[1] === '--verify'
      && args[2] === '--quiet'
      && commandOptions.cwd === shellRoot
    ) {
      return { status: 0, stdout: `${shellHead}\n`, stderr: '' };
    }
    if (command === 'git' && args.join(' ') === 'rev-parse HEAD' && commandOptions.cwd === shellRoot) {
      return { status: 0, stdout: `${shellHead}\n`, stderr: '' };
    }
    if (
      command === 'git'
      && args[0] === 'rev-parse'
      && args[1] === '--verify'
      && args[2] === '--quiet'
      && commandOptions.cwd === frameworkRoot
    ) {
      return { status: 0, stdout: `${frameworkHead}\n`, stderr: '' };
    }
    if (command === 'git' && args.join(' ') === 'rev-parse HEAD' && commandOptions.cwd === frameworkRoot) {
      return { status: 0, stdout: `${frameworkHead}\n`, stderr: '' };
    }
    if (command === 'git' && args.join(' ') === 'rev-parse HEAD' && commandOptions.cwd === repoLocalFrameworkRoot) {
      return { status: 0, stdout: `${frameworkHead}\n`, stderr: '' };
    }
    if (command === 'npm' && args.join(' ') === 'run typecheck' && commandOptions.cwd === shellRoot) {
      return { status: 0, stdout: 'format ok\n', stderr: '' };
    }
    if (command === 'node' && args[0] === '--input-type=module' && commandOptions.cwd === shellRoot) {
      return { status: 0, stdout: '24.22.1\n', stderr: '' };
    }
    if (command === 'npm' && args.join(' ') === '--offline ls --depth=0 --include=dev --json' && commandOptions.cwd === shellRoot) {
      return { status: 0, stdout: '{"dependencies":{}}\n', stderr: '' };
    }
    if (
      command === process.execPath
      && args.join(' ') === '--experimental-strip-types scripts/run-active-shell-tests.ts --project all --max-workers 1'
      && commandOptions.cwd === repoRoot
    ) {
      return { status: 0, stdout: 'active shell tests ok\n', stderr: '' };
    }
    return { status: 1, stdout: '', stderr: `unexpected command: ${key}` };
  };
}

function checkStatus(report: ReturnType<typeof buildReleaseSourceGateReport>, id: string) {
  const check = report.checks.find((candidate) => candidate.id === id);
  assert.ok(check, `missing check ${id}`);
  return check.status;
}

function reportFor(overrides: Partial<ReleaseSourceGateOptions> = {}) {
  return buildReleaseSourceGateReport(
    options(overrides),
    runner(),
    '2026-06-30T00:00:00.000Z',
    {
      variables: {},
      pathExists: (candidatePath) => candidatePath === shellRoot || candidatePath === frameworkRoot,
      readJson: (candidatePath) => readSourceJson(candidatePath),
    },
  );
}

test('release source gate fails stale expected App HEAD before expensive release work', () => {
  const calls: string[] = [];
  const baseRunner = runner();
  const report = buildReleaseSourceGateReport(
    options({ expectedAppHead: 'fedcba9876543210fedcba9876543210fedcba98' }),
    (command, args, commandOptions) => {
      calls.push(`${command} ${args.join(' ')}`);
      return baseRunner(command, args, commandOptions);
    },
    '2026-06-30T00:00:00.000Z',
    {
      variables: {},
      pathExists: (candidatePath) => candidatePath === shellRoot || candidatePath === frameworkRoot,
      readJson: (candidatePath) => readSourceJson(candidatePath),
    },
  );

  assert.equal(report.status, 'failed');
  assert.equal(report.admission.status, 'blocked');
  assert.equal(report.typed_blocker?.next_action, 'repair_pre_admission');
  assert.equal(checkStatus(report, 'expected_app_head'), 'failed');
  assert.equal(checkStatus(report, 'app_worktree_clean'), 'passed');
  assert.equal(checkStatus(report, 'active_shell_ref_resolved'), 'passed');
  assert.equal(checkStatus(report, 'framework_ref_resolved'), 'passed');
  assert.equal(calls.some((call) => call === 'npm run validate:release-boundary'), false);
  assert.equal(calls.some((call) => call === 'npm run typecheck'), false);
  assert.equal(calls.some((call) => call.includes('run-active-shell-tests.ts')), false);
});

test('release source gate does not depend on the repository immutable Releases setting', () => {
  const calls: string[] = [];
  const baseRunner = runner();
  const report = buildReleaseSourceGateReport(
    options(),
    (command, args, commandOptions) => {
      calls.push(`${command} ${args.join(' ')}`);
      return baseRunner(command, args, commandOptions);
    },
    '2026-06-30T00:00:00.000Z',
    {
      variables: {},
      pathExists: (candidatePath) => candidatePath === shellRoot || candidatePath === frameworkRoot,
      readJson: (candidatePath) => readSourceJson(candidatePath),
    },
  );

  assert.equal(report.status, 'passed');
  assert.equal(report.admission.status, 'passed');
  assert.equal('immutable_release_capability' in report, false);
  assert.equal(report.checks.some((check) => check.id === 'github_immutable_release_capability'), false);
  assert.equal(calls.some((call) => call.includes('/immutable-releases')), false);
});

test('release source gate binds complete owner-visible draft reservations before required gates', () => {
  const report = reportFor();

  assert.equal(checkStatus(report, 'github_owner_release_namespace'), 'passed');
  assert.equal(report.owner_release_namespace?.owner.authenticated_login, 'gaofeng21cn');
  assert.equal(report.owner_release_namespace?.pagination.complete, true);
  assert.equal(report.owner_release_namespace?.pagination.release_count, 2);
  assert.deepEqual(report.owner_release_namespace?.draft_reservations, [{
    id: preservedDraftId,
    tag: preservedDraftTag,
    target: preservedDraftTarget,
    draft: true,
    prerelease: false,
    assets: [],
  }]);
  assert.equal(
    validateGithubOwnerReleaseNamespaceEvidence(report.owner_release_namespace).evidence_digest,
    report.owner_release_namespace?.evidence_digest,
  );
});

test('release source gate fails closed when the controller identity is not the repository owner', () => {
  const ownerIdentityKey = `${repoRoot} $ gh api user`;
  const calls: string[] = [];
  const baseRunner = runner({
    [ownerIdentityKey]: {
      status: 0,
      stdout: '{"login":"github-actions[bot]"}\n',
    },
  });
  const report = buildReleaseSourceGateReport(
    options(),
    (command, args, commandOptions) => {
      calls.push(`${command} ${args.join(' ')}`);
      return baseRunner(command, args, commandOptions);
    },
    '2026-06-30T00:00:00.000Z',
    {
      variables: {},
      pathExists: (candidatePath) => candidatePath === shellRoot || candidatePath === frameworkRoot,
      readJson: (candidatePath) => readSourceJson(candidatePath),
    },
  );

  assert.equal(report.status, 'failed');
  assert.equal(report.admission.status, 'blocked');
  assert.equal(report.owner_release_namespace, null);
  assert.equal(checkStatus(report, 'github_owner_release_namespace'), 'failed');
  assert.equal(calls.some((call) => call === 'npm run validate:release-boundary'), false);
});

test('owner release namespace evidence rejects incomplete pagination and digest tampering', () => {
  const release = {
    id: preservedDraftId,
    tag_name: preservedDraftTag,
    target_commitish: preservedDraftTarget,
    draft: true,
    prerelease: false,
    assets: [],
  };
  const identity = { login: 'gaofeng21cn' };
  const repository = {
    full_name: 'gaofeng21cn/one-person-lab-app',
    owner: { login: 'gaofeng21cn' },
    permissions: { push: true },
  };
  assert.throws(
    () => createGithubOwnerReleaseNamespaceEvidence({
      repository: 'gaofeng21cn/one-person-lab-app',
      checkedAt: '2026-07-31T00:00:00.000Z',
      authenticatedUser: identity,
      repositoryObservation: repository,
      releasePages: [[release], []],
    }),
    /pages are incomplete/,
  );

  const evidence = createGithubOwnerReleaseNamespaceEvidence({
    repository: 'gaofeng21cn/one-person-lab-app',
    checkedAt: '2026-07-31T00:00:00.000Z',
    authenticatedUser: identity,
    repositoryObservation: repository,
    releasePages: [[release]],
  });
  const tampered = structuredClone(evidence);
  tampered.draft_reservations[0]!.target = 'f'.repeat(40);
  assert.throws(
    () => validateGithubOwnerReleaseNamespaceEvidence(tampered),
    /exact digest-bound proof/,
  );
});

test('release source gate rejects an abbreviated expected App SHA', () => {
  const report = reportFor({ expectedAppHead: appHead.slice(0, 12) });

  assert.equal(report.status, 'failed');
  assert.equal(report.admission.status, 'blocked');
  assert.equal(checkStatus(report, 'expected_app_head'), 'failed');
  assert.equal(checkStatus(report, 'immutable_cohort_identity'), 'failed');
  assert.equal(report.admission.immutable_cohort, null);
});

test('release source gate keeps a frozen cohort valid when live origin/main advances but retains it', () => {
  const remoteMain = 'f'.repeat(40);
  const calls: string[] = [];
  const baseRunner = runner({
    [`${repoRoot} $ git ls-remote --heads origin refs/heads/main`]: {
      status: 0,
      stdout: `${remoteMain}\trefs/heads/main\n`,
    },
    [`${repoRoot} $ git merge-base --is-ancestor ${appHead} ${remoteMain}`]: {
      status: 0,
    },
  });
  const report = buildReleaseSourceGateReport(
    options(),
    (command, args, commandOptions) => {
      calls.push(`${command} ${args.join(' ')}`);
      return baseRunner(command, args, commandOptions);
    },
    '2026-06-30T00:00:00.000Z',
    {
      variables: {},
      pathExists: (candidatePath) => candidatePath === shellRoot || candidatePath === frameworkRoot,
      readJson: (candidatePath) => readSourceJson(candidatePath),
    },
  );

  assert.equal(report.status, 'passed');
  assert.equal(report.admission.status, 'passed');
  assert.equal(checkStatus(report, 'app_remote_main_resolved'), 'passed');
  assert.equal(checkStatus(report, 'app_frozen_commit_reachable'), 'passed');
  assert.equal(report.typed_blocker, null);
});

test('release source gate rejects a shell checkout that differs from its resolved cohort ref', () => {
  const report = buildReleaseSourceGateReport(
    options(),
    runner({
      [`${shellRoot} $ git rev-parse HEAD`]: {
        status: 0,
        stdout: `${'e'.repeat(40)}\n`,
      },
    }),
    '2026-06-30T00:00:00.000Z',
    {
      variables: {},
      pathExists: (candidatePath) => candidatePath === shellRoot || candidatePath === frameworkRoot,
      readJson: (candidatePath) => readSourceJson(candidatePath),
    },
  );

  assert.equal(report.status, 'failed');
  assert.equal(report.admission.status, 'blocked');
  assert.equal(checkStatus(report, 'active_shell_ref_resolved'), 'passed');
  assert.equal(checkStatus(report, 'active_shell_checkout_identity'), 'failed');
  assert.equal(report.admission.immutable_cohort, null);
});

test('release source gate rejects an archive directory as the active shell checkout', () => {
  const report = buildReleaseSourceGateReport(
    options(),
    runner({
      [`${shellRoot} $ git rev-parse --show-toplevel`]: {
        status: 128,
        stderr: 'fatal: not a git repository (or any of the parent directories): .git\n',
      },
    }),
    '2026-06-30T00:00:00.000Z',
    {
      variables: {},
      pathExists: (candidatePath) => candidatePath === shellRoot || candidatePath === frameworkRoot,
      readJson: (candidatePath) => readSourceJson(candidatePath),
    },
  );

  assert.equal(report.status, 'failed');
  assert.equal(report.admission.status, 'blocked');
  assert.equal(checkStatus(report, 'active_shell_checkout'), 'failed');
  assert.match(
    report.checks.find((check) => check.id === 'active_shell_checkout')?.message ?? '',
    /archive snapshots are valid only for isolated consumer projections/,
  );
  assert.equal(checkStatus(report, 'active_shell_ref_resolved'), 'failed');
  assert.equal(report.admission.immutable_cohort, null);
});

test('release source gate preserves an archive root for typed rejection', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-source-gate-archive-'));
  try {
    const archiveRoot = path.join(root, 'aionui');
    const marker = path.join(archiveRoot, 'archive-marker.txt');
    fs.mkdirSync(archiveRoot, { recursive: true });
    fs.writeFileSync(marker, 'preserve-me\n');

    prepareReleaseSourceShell(options({ shellRoot: archiveRoot }));

    assert.equal(fs.readFileSync(marker, 'utf8'), 'preserve-me\n');
    assert.equal(fs.existsSync(path.join(archiveRoot, '.git')), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('release source gate preserves transport and scopes GitHub authentication to owner reads', () => {
  const variables = {
    GH_TOKEN: 'owner-token-fixture',
    GITHUB_TOKEN: 'fallback-token-fixture',
    GH_CONFIG_DIR: '/tmp/owner-gh-config',
    HTTPS_PROXY: 'http://proxy.example.invalid:8080',
    NODE_EXTRA_CA_CERTS: '/tmp/proxy-ca.pem',
    UNRELATED_SECRET: 'must-not-propagate',
  };
  const baseRunner = runner();
  const calls: string[] = [];
  const report = buildReleaseSourceGateReport(options(), (command, args, commandOptions) => {
    const env = commandOptions.env ?? {};
    calls.push(command);
    assert.equal(env.HTTPS_PROXY, variables.HTTPS_PROXY);
    assert.equal(env.NODE_EXTRA_CA_CERTS, variables.NODE_EXTRA_CA_CERTS);
    assert.equal(env.UNRELATED_SECRET, undefined);
    for (const name of ['GH_TOKEN', 'GITHUB_TOKEN', 'GH_CONFIG_DIR'] as const) {
      assert.equal(env[name], command === 'gh' ? variables[name] : undefined);
    }
    return baseRunner(command, args, commandOptions);
  }, '2026-10-02T00:00:00.000Z', {
    variables,
    pathExists: (candidatePath) => candidatePath === shellRoot || candidatePath === frameworkRoot,
    readJson: (candidatePath) => readSourceJson(candidatePath),
  });
  assert.equal(report.status, 'passed');
  assert.equal(calls.filter((command) => command === 'gh').length, 3);
  assert.equal(calls.includes('npm'), true);
  assert.equal(JSON.stringify(report).includes(variables.GH_TOKEN), false);
  assert.equal(JSON.stringify(report).includes(variables.GITHUB_TOKEN), false);
});

test('release source gate rejects environment injection before boundary execution', () => {
  const calls: string[] = [];
  const baseRunner = runner();
  const report = buildReleaseSourceGateReport(
    options(),
    (command, args, commandOptions) => {
      calls.push(`${command} ${args.join(' ')}`);
      return baseRunner(command, args, commandOptions);
    },
    '2026-06-30T00:00:00.000Z',
    {
      variables: { NODE_OPTIONS: '--require /tmp/injected.js' },
      pathExists: (candidatePath) => candidatePath === shellRoot || candidatePath === frameworkRoot,
      readJson: (candidatePath) => readSourceJson(candidatePath),
    },
  );

  assert.equal(report.status, 'failed');
  assert.equal(checkStatus(report, 'release_environment_whitelist'), 'failed');
  assert.match(report.checks.find((check) => check.id === 'release_environment_whitelist')?.message ?? '', /NODE_OPTIONS/);
  assert.equal(report.typed_blocker?.next_action, 'repair_pre_admission');
  assert.equal(calls.some((call) => call.startsWith('npm ') || call.startsWith('bun ')), false);
  assert.equal(calls.some((call) => call.includes('run-active-shell-tests.ts')), false);
});

test('release source preparation refuses Git environment injection before checkout mutation', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-source-gate-env-'));
  try {
    const shellPath = path.join(root, 'shells', 'aionui');
    const injectedGitDir = path.join(root, 'injected-git');

    prepareReleaseSourceShell(
      options({ shellRoot: shellPath }),
      {
        GIT_DIR: injectedGitDir,
        PATH: process.env.PATH,
      },
    );

    assert.equal(fs.existsSync(shellPath), false);
    assert.equal(fs.existsSync(injectedGitDir), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('release source CLI path still writes a typed JSON failure after preparation is skipped', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-source-gate-json-'));
  try {
    const shellPath = path.join(root, 'shells', 'aionui');
    const output = path.join(root, 'source-gate.json');
    const injectedGitDir = path.join(root, 'injected-git');
    const gateOptions = options({ shellRoot: shellPath, output });
    const injectedEnvironment = { GIT_DIR: injectedGitDir, PATH: process.env.PATH };

    prepareReleaseSourceShell(gateOptions, injectedEnvironment);
    const report = buildReleaseSourceGateReport(
      gateOptions,
      (command, args, commandOptions) => runner()(
        command,
        args,
        commandOptions,
      ),
      '2026-06-30T00:00:00.000Z',
      {
        variables: injectedEnvironment,
        pathExists: (candidatePath) => candidatePath === shellPath || candidatePath === frameworkRoot,
        readJson: (candidatePath) => readSourceJson(candidatePath),
      },
    );
    writeReleaseSourceGateReport(gateOptions, report);

    const written = JSON.parse(fs.readFileSync(output, 'utf8'));
    assert.equal(written.status, 'failed');
    assert.equal(written.typed_blocker.schema, 'opl_app_release_source_gate_blocker.v1');
    assert.equal(written.typed_blocker.failed_check_ids.includes('release_environment_whitelist'), true);
    assert.equal(fs.existsSync(shellPath), false);
    assert.equal(fs.existsSync(injectedGitDir), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('release source gate writes a typed JSON blocker when shell materialization fails', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-source-gate-preparation-failure-'));
  try {
    const output = path.join(root, 'source-gate.json');
    const preparationFailure = 'Command failed: git clone --no-tags git@github.com:example.invalid/shell.git /tmp/shell\nnetwork unavailable';
    const gateOptions = options({ output });
    const report = buildReleaseSourceGateReport(
      gateOptions,
      runner(),
      '2026-06-30T00:00:00.000Z',
      {
        variables: {},
        preparationFailure,
        pathExists: (candidatePath) => candidatePath === shellRoot || candidatePath === frameworkRoot,
        readJson: (candidatePath) => readSourceJson(candidatePath),
      },
    );
    writeReleaseSourceGateReport(gateOptions, report);

    const written = JSON.parse(fs.readFileSync(output, 'utf8'));
    assert.equal(written.schema, 'opl_app_release_source_gate.v1');
    assert.equal(written.status, 'failed');
    assert.equal(written.admission.status, 'blocked');
    assert.equal(written.typed_blocker?.schema, 'opl_app_release_source_gate_blocker.v1');
    assert.equal(written.typed_blocker?.phase, 'pre_admission');
    assert.equal(written.typed_blocker?.next_action, 'repair_pre_admission');
    assert.equal(written.typed_blocker?.failed_check_ids.includes('active_shell_checkout_preparation'), true);
    assert.match(
      written.checks.find((check: { id: string }) => check.id === 'active_shell_checkout_preparation')?.message ?? '',
      /network unavailable/,
    );
    assert.equal(written.required_gates.every((gate: { executed: boolean }) => gate.executed === false), true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('release source gate strips ambient controller SHA from required gate commands', () => {
  let requiredGateEnvironment: NodeJS.ProcessEnv | undefined;
  const baseRunner = runner();
  const report = buildReleaseSourceGateReport(
    options(),
    (command, args, commandOptions) => {
      if (command === 'npm' && args.join(' ') === 'run validate:release-boundary') {
        requiredGateEnvironment = commandOptions.env;
      }
      return baseRunner(command, args, commandOptions);
    },
    '2026-06-30T00:00:00.000Z',
    {
      variables: {
        GITHUB_REPOSITORY: 'gaofeng21cn/one-person-lab-app',
        GITHUB_SHA: 'c'.repeat(40),
        PATH: '/usr/bin:/bin',
      },
      pathExists: (candidatePath) => candidatePath === shellRoot || candidatePath === frameworkRoot,
      readJson: (candidatePath) => readSourceJson(candidatePath),
    },
  );

  assert.equal(report.status, 'passed');
  assert.equal(checkStatus(report, 'release_environment_whitelist'), 'passed');
  assert.equal(requiredGateEnvironment?.GITHUB_SHA, undefined);
  assert.equal(requiredGateEnvironment?.OPL_EXPECTED_APP_HEAD, appHead);
  assert.equal(requiredGateEnvironment?.OPL_SHELL_REF, shellHead);
  assert.equal(requiredGateEnvironment?.OPL_FRAMEWORK_REF, frameworkHead);
  assert.equal(requiredGateEnvironment?.OPL_RELEASE_VALIDATION_PROFILE, 'stable');
  assert.equal(
    report.required_gates.find((gate) => gate.id === 'app_release_boundary_contract')?.command,
    'OPL_RELEASE_VALIDATION_PROFILE=stable npm run validate:release-boundary',
  );
});

test('release source gate passes for clean canonical main and an immutable source cohort', () => {
  const report = reportFor({ expectedAppHead: appHead, shellRef: 'main' });

  assert.equal(report.status, 'passed');
  assert.equal(report.version, '26.6.30');
  assert.equal(report.app_head, appHead);
  assert.equal(report.shell_sha, shellHead);
  assert.equal(report.framework_sha, frameworkHead);
  assert.equal(checkStatus(report, 'expected_app_head'), 'passed');
  assert.equal(checkStatus(report, 'app_worktree_clean'), 'passed');
  assert.equal(checkStatus(report, 'app_frozen_commit_reachable'), 'passed');
  assert.equal(checkStatus(report, 'immutable_cohort_identity'), 'passed');
  assert.equal(checkStatus(report, 'github_owner_release_namespace'), 'passed');
  assert.equal(report.owner_release_namespace?.draft_reservations[0]?.id, preservedDraftId);
  assert.equal(checkStatus(report, 'app_release_boundary_contract'), 'passed');
  assert.equal(checkStatus(report, 'framework_release_cli_consumer'), 'passed');
  assert.equal(checkStatus(report, 'shell_product_profile_consumer'), 'passed');
  assert.equal(report.required_gates.find((gate) => gate.id === 'framework_release_cli_consumer')?.executed, true);
  assert.equal(report.required_gates.find((gate) => gate.id === 'shell_product_profile_consumer')?.executed, true);
  assert.equal(checkStatus(report, 'active_shell_ref_resolved'), 'passed');
  assert.equal(checkStatus(report, 'active_shell_type'), 'passed');
  assert.equal(checkStatus(report, 'active_shell_host_node_pre_admission'), 'passed');
  assert.equal(checkStatus(report, 'active_shell_direct_dependencies_pre_admission'), 'passed');
  assert.equal(checkStatus(report, 'framework_ref_resolved'), 'passed');
  assert.equal(checkStatus(report, 'managed_update_provider_contract_aligned'), 'passed');
  assert.equal(report.admission.status, 'passed');
  assert.deepEqual(report.admission.immutable_cohort, {
    version: '26.6.30',
    operation_fingerprint: null,
    app_sha: appHead,
    shell_sha: shellHead,
    framework_sha: frameworkHead,
  });
  assert.equal(report.typed_blocker, null);
});

for (const failure of ['host_node', 'direct_dependencies'] as const) {
  test(`release source gate rejects stale ${failure} before expensive consumers`, () => {
    const calls: string[] = [];
    const baseRunner = runner();
    const report = buildReleaseSourceGateReport(options(), (command, args, commandOptions) => {
      calls.push(`${command} ${args.join(' ')}`);
      if (failure === 'host_node' && command === 'node' && args[0] === '--input-type=module') {
        assert.match(args[2]!, /import \{ assertPatchedHostNode \} from "file:\/\/\/tmp\/opl-app\/shells\/opl-studio\/desktop\/node-host-runtime.mjs"/);
        return { status: 1, stdout: '', stderr: 'node_host_security_update_required: received 26.10.0' };
      }
      if (failure === 'direct_dependencies' && command === 'npm' && args[0] === '--offline') {
        return { status: 1, stdout: '', stderr: 'ELSPROBLEMS: invalid @deepseek-ai/dsh-core@0.2.0-rc.2' };
      }
      return baseRunner(command, args, commandOptions);
    }, '2026-10-26T00:00:00.000Z', {
      variables: {},
      pathExists: (candidatePath) => candidatePath === shellRoot || candidatePath === frameworkRoot,
      readJson: readSourceJson,
    });

    const failedId = failure === 'host_node' ? 'active_shell_host_node_pre_admission' : 'active_shell_direct_dependencies_pre_admission';
    assert.equal(report.admission.status, 'blocked');
    assert.equal(checkStatus(report, failedId), 'failed');
    assert.deepEqual(report.typed_blocker?.failed_check_ids, [failedId]);
    assert.equal(report.typed_blocker?.phase, 'pre_admission');
    assert.ok(report.required_gates.every((gate) => !gate.executed));
    assert.equal(calls.some((call) => call.includes('validate-framework-release-cli-consumer.ts')), false);
    assert.equal(calls.some((call) => call.includes('validate-shell-product-profile-consumer.ts')), false);
    assert.equal(calls.some((call) => call.includes('npm run typecheck')), false);
  });
}

test('release source gate rejects managed update provider contract drift before packaging', () => {
  const report = buildReleaseSourceGateReport(
    options(),
    runner(),
    '2026-06-30T00:00:00.000Z',
    {
      variables: {},
      pathExists: (candidatePath) => candidatePath === shellRoot || candidatePath === frameworkRoot,
      readJson: (candidatePath) => {
        const value = readSourceJson(candidatePath);
        if (candidatePath.endsWith('managed-update-kernel-contract.json')) {
          value.providers[0].provider_id = 'drifted-provider';
        }
        return value;
      },
    },
  );

  assert.equal(report.status, 'failed');
  assert.equal(checkStatus(report, 'managed_update_provider_contract_aligned'), 'failed');
});

test('release source gate admits Framework v2 cohorts without managed-update-kernel-contract.json', () => {
  const report = buildReleaseSourceGateReport(
    options(),
    runner(),
    '2026-06-30T00:00:00.000Z',
    {
      variables: {},
      pathExists: (candidatePath) => candidatePath === shellRoot || candidatePath === frameworkRoot,
      readJson: (candidatePath) => {
        if (candidatePath === path.join(frameworkRoot, 'package.json')) {
          return { name: 'opl-framework', bin: { opl: './bin/opl', opld: './packages/daemon/bin/opld' } };
        }
        if (candidatePath.endsWith('dependency-release-sources.json')) {
          return { schema_version: 'opl.dependency-release-sources.v1', sources: {} };
        }
        if (candidatePath.endsWith('opl-package.v2.schema.json')) {
          return { $schema: 'https://json-schema.org/draft/2020-12/schema' };
        }
        if (candidatePath.endsWith('managed-update-kernel-contract.json')) {
          throw new Error('ENOENT: managed-update-kernel-contract.json retired in Framework v2');
        }
        return readSourceJson(candidatePath);
      },
    },
  );

  assert.equal(report.status, 'passed');
  assert.equal(checkStatus(report, 'managed_update_provider_contract_aligned'), 'passed');
});

test('release source gate rejects Framework v2 cohorts with invalid dependency-release-sources contract', () => {
  const report = buildReleaseSourceGateReport(
    options(),
    runner(),
    '2026-06-30T00:00:00.000Z',
    {
      variables: {},
      pathExists: (candidatePath) => candidatePath === shellRoot || candidatePath === frameworkRoot,
      readJson: (candidatePath) => {
        if (candidatePath === path.join(frameworkRoot, 'package.json')) {
          return { name: 'opl-framework', bin: { opl: './bin/opl', opld: './packages/daemon/bin/opld' } };
        }
        if (candidatePath.endsWith('dependency-release-sources.json')) {
          return { schema_version: 'unexpected', sources: {} };
        }
        if (candidatePath.endsWith('opl-package.v2.schema.json')) {
          return { $schema: 'https://json-schema.org/draft/2020-12/schema' };
        }
        return readSourceJson(candidatePath);
      },
    },
  );

  assert.equal(report.status, 'failed');
  assert.equal(checkStatus(report, 'managed_update_provider_contract_aligned'), 'failed');
});

test('release source gate blocks pre-admission when required shell format is not enabled', () => {
  const policyOnly = reportFor({ requireShellFormat: false });
  const requiredGate = policyOnly.required_gates.find((gate) => gate.id === 'active_shell_format_check');
  assert.equal(policyOnly.status, 'failed');
  assert.equal(policyOnly.admission.status, 'blocked');
  assert.equal(policyOnly.admission.next_action, 'repair_pre_admission');
  assert.equal(policyOnly.typed_blocker?.phase, 'pre_admission');
  assert.equal(policyOnly.typed_blocker?.next_action, 'repair_pre_admission');
  assert.equal(requiredGate?.required, true);
  assert.equal(requiredGate?.command, 'npm run typecheck');
  assert.equal(requiredGate?.cwd, shellRoot);
  assert.equal(requiredGate?.executed, false);
  assert.equal(checkStatus(policyOnly, 'active_shell_format_pre_admission'), 'blocked');
  assert.equal(checkStatus(policyOnly, 'active_shell_format_check'), 'blocked');

  const executed = reportFor({ requireShellFormat: true });
  assert.equal(executed.status, 'passed');
  assert.equal(executed.required_gates.find((gate) => gate.id === 'active_shell_format_check')?.executed, true);
  assert.equal(checkStatus(executed, 'active_shell_format_check'), 'passed');
});

test('release source gate blocks pre-admission when required shell node/dom tests are not enabled', () => {
  const policyOnly = reportFor({ runShellTests: false });
  const requiredGate = policyOnly.required_gates.find((gate) => gate.id === 'active_shell_node_dom_tests');
  assert.equal(policyOnly.status, 'failed');
  assert.equal(policyOnly.admission.status, 'blocked');
  assert.equal(policyOnly.typed_blocker?.next_action, 'repair_pre_admission');
  assert.equal(requiredGate?.required, true);
  assert.equal(
    requiredGate?.command,
    'node --experimental-strip-types scripts/run-active-shell-tests.ts --project all --max-workers 1',
  );
  assert.equal(requiredGate?.cwd, repoRoot);
  assert.equal(requiredGate?.executed, false);
  assert.equal(checkStatus(policyOnly, 'active_shell_node_dom_pre_admission'), 'blocked');
  assert.equal(checkStatus(policyOnly, 'active_shell_node_dom_tests'), 'blocked');

  const executed = reportFor({ runShellTests: true });
  assert.equal(executed.status, 'passed');
  assert.equal(executed.required_gates.find((gate) => gate.id === 'active_shell_node_dom_tests')?.executed, true);
  assert.equal(checkStatus(executed, 'active_shell_node_dom_tests'), 'passed');
});

test('release source gate stops at the first required gate failure', () => {
  const calls: string[] = [];
  const baseRunner = runner({
    [`${repoRoot} $ npm run validate:release-boundary`]: {
      status: 1,
      stderr: 'release contract drift\n',
    },
  });
  const report = buildReleaseSourceGateReport(
    options(),
    (command, args, commandOptions) => {
      calls.push(`${command} ${args.join(' ')}`);
      return baseRunner(command, args, commandOptions);
    },
    '2026-06-30T00:00:00.000Z',
    {
      variables: {},
      pathExists: (candidatePath) => candidatePath === shellRoot || candidatePath === frameworkRoot,
      readJson: (candidatePath) => readSourceJson(candidatePath),
    },
  );

  assert.equal(report.status, 'failed');
  assert.equal(report.admission.status, 'passed');
  assert.equal(checkStatus(report, 'app_release_boundary_contract'), 'failed');
  assert.equal(checkStatus(report, 'active_shell_format_check'), 'blocked');
  assert.equal(checkStatus(report, 'active_shell_node_dom_tests'), 'blocked');
  assert.equal(checkStatus(report, 'shell_product_profile_consumer'), 'blocked');
  assert.equal(checkStatus(report, 'framework_release_cli_consumer'), 'blocked');
  assert.equal(report.typed_blocker?.phase, 'required_gate_execution');
  assert.equal(report.typed_blocker?.next_action, 'repair_source_gate');
  assert.equal(calls.some((call) => call === 'npm run typecheck'), false);
  assert.equal(calls.some((call) => call.includes('run-active-shell-tests.ts')), false);
});

test('release source gate stops before Shell gates when the exact Framework release CLI consumer fails', () => {
  const calls: string[] = [];
  const consumerCommand = `${repoRoot} $ ${process.execPath} --experimental-strip-types scripts/validate-framework-release-cli-consumer.ts --framework-root ${frameworkRoot} --expected-framework-sha ${frameworkHead}`;
  const baseRunner = runner({
    [consumerCommand]: {
      status: 1,
      stderr: "ERR_MODULE_NOT_FOUND: src/entrypoints/cli/command-surface-manifest.ts\n",
    },
  });
  const report = buildReleaseSourceGateReport(
    options(),
    (command, args, commandOptions) => {
      calls.push(`${command} ${args.join(' ')}`);
      return baseRunner(command, args, commandOptions);
    },
    '2026-06-30T00:00:00.000Z',
    {
      variables: {},
      pathExists: (candidatePath) => candidatePath === shellRoot || candidatePath === frameworkRoot,
      readJson: (candidatePath) => readSourceJson(candidatePath),
    },
  );

  assert.equal(report.status, 'failed');
  assert.equal(checkStatus(report, 'framework_release_cli_consumer'), 'failed');
  assert.match(
    report.checks.find((check) => check.id === 'framework_release_cli_consumer')?.message ?? '',
    /command-surface-manifest/,
  );
  assert.equal(checkStatus(report, 'shell_product_profile_consumer'), 'blocked');
  assert.equal(checkStatus(report, 'active_shell_format_check'), 'blocked');
  assert.equal(checkStatus(report, 'active_shell_node_dom_tests'), 'blocked');
  assert.equal(calls.some((call) => call.includes('validate-shell-product-profile-consumer.ts')), false);
  assert.equal(calls.some((call) => call === 'npm run typecheck'), false);
  assert.equal(report.typed_blocker?.failed_check_ids[0], 'framework_release_cli_consumer');
});

test('release source gate stops before Shell-wide gates when current App profile fails the exact consumer', () => {
  const calls: string[] = [];
  const consumerCommand = `${repoRoot} $ ${process.execPath} --experimental-strip-types scripts/validate-shell-product-profile-consumer.ts --shell-root ${shellRoot} --expected-shell-sha ${shellHead}`;
  const baseRunner = runner({
    [consumerCommand]: {
      status: 1,
      stderr: 'gui.home.home_agent_shortcuts must be a non-empty array\n',
    },
  });
  const report = buildReleaseSourceGateReport(
    options(),
    (command, args, commandOptions) => {
      calls.push(`${command} ${args.join(' ')}`);
      return baseRunner(command, args, commandOptions);
    },
    '2026-06-30T00:00:00.000Z',
    {
      variables: {},
      pathExists: (candidatePath) => candidatePath === shellRoot || candidatePath === frameworkRoot,
      readJson: (candidatePath) => readSourceJson(candidatePath),
    },
  );

  assert.equal(report.status, 'failed');
  assert.equal(checkStatus(report, 'shell_product_profile_consumer'), 'failed');
  assert.match(
    report.checks.find((check) => check.id === 'shell_product_profile_consumer')?.message ?? '',
    /home_agent_shortcuts/,
  );
  assert.equal(checkStatus(report, 'active_shell_format_check'), 'blocked');
  assert.equal(checkStatus(report, 'active_shell_node_dom_tests'), 'blocked');
  assert.equal(calls.some((call) => call === 'npm run typecheck'), false);
  assert.equal(calls.some((call) => call.includes('run-active-shell-tests.ts')), false);
  assert.equal(report.typed_blocker?.next_action, 'repair_source_gate');
});

test('release source gate fails active shell node/dom regressions before expensive release work', () => {
  const report = buildReleaseSourceGateReport(
    options({ runShellTests: true }),
    runner({
      [`${repoRoot} $ ${process.execPath} --experimental-strip-types scripts/run-active-shell-tests.ts --project all --max-workers 1`]: {
        status: 1,
        stdout: 'dom chunk 10/12 failed\n',
        stderr: "TypeError: Cannot read properties of undefined (reading 'configureCodexInvoke')\n",
      },
    }),
    '2026-06-30T00:00:00.000Z',
    {
      variables: {},
      pathExists: (candidatePath) => candidatePath === shellRoot || candidatePath === frameworkRoot,
      readJson: (candidatePath) => readSourceJson(candidatePath),
    },
  );

  assert.equal(report.status, 'failed');
  assert.equal(checkStatus(report, 'active_shell_node_dom_tests'), 'failed');
  assert.match(
    report.checks.find((check) => check.id === 'active_shell_node_dom_tests')?.message ?? '',
    /configureCodexInvoke/,
  );
});

test('release source gate fails dirty App worktree before expensive release work', () => {
  const report = buildReleaseSourceGateReport(
    options(),
    runner({
      [`${repoRoot} $ git status --porcelain --untracked-files=normal`]: {
        status: 0,
        stdout: ' M .github/workflows/desktop-release.yml\n?? tmp.txt\n',
      },
    }),
    '2026-06-30T00:00:00.000Z',
    {
      variables: {},
      pathExists: (candidatePath) => candidatePath === shellRoot || candidatePath === frameworkRoot,
      readJson: (candidatePath) => readSourceJson(candidatePath),
    },
  );

  assert.equal(report.status, 'failed');
  assert.equal(checkStatus(report, 'app_worktree_clean'), 'failed');
});

test('release source gate ignores declared framework checkout inside App workspace only', () => {
  const report = buildReleaseSourceGateReport(
    options({ frameworkRoot: repoLocalFrameworkRoot }),
    runner({
      [`${repoRoot} $ git status --porcelain --untracked-files=normal`]: {
        status: 0,
        stdout: '?? one-person-lab/\n',
      },
      [`${repoLocalFrameworkRoot} $ git rev-parse --verify --quiet main^{commit}`]: {
        status: 0,
        stdout: `${frameworkHead}\n`,
      },
    }),
    '2026-06-30T00:00:00.000Z',
    {
      variables: {},
      pathExists: (candidatePath) => candidatePath === shellRoot || candidatePath === repoLocalFrameworkRoot,
      readJson: (candidatePath) => readSourceJson(candidatePath),
    },
  );

  assert.equal(report.status, 'passed');
  assert.equal(checkStatus(report, 'app_worktree_clean'), 'passed');

  const stillDirty = buildReleaseSourceGateReport(
    options({ frameworkRoot: repoLocalFrameworkRoot }),
    runner({
      [`${repoRoot} $ git status --porcelain --untracked-files=normal`]: {
        status: 0,
        stdout: '?? one-person-lab/\n M .github/workflows/desktop-release.yml\n',
      },
      [`${repoLocalFrameworkRoot} $ git rev-parse --verify --quiet main^{commit}`]: {
        status: 0,
        stdout: `${frameworkHead}\n`,
      },
    }),
    '2026-06-30T00:00:00.000Z',
    {
      variables: {},
      pathExists: (candidatePath) => candidatePath === shellRoot || candidatePath === repoLocalFrameworkRoot,
      readJson: (candidatePath) => readSourceJson(candidatePath),
    },
  );

  assert.equal(stillDirty.status, 'failed');
  assert.equal(checkStatus(stillDirty, 'app_worktree_clean'), 'failed');
  assert.match(stillDirty.checks.find((check) => check.id === 'app_worktree_clean')?.actual ?? '', /desktop-release/);

  const similarlyNamedUntracked = buildReleaseSourceGateReport(
    options({ frameworkRoot: repoLocalFrameworkRoot }),
    runner({
      [`${repoRoot} $ git status --porcelain --untracked-files=normal`]: {
        status: 0,
        stdout: '?? one-person-lab/\n?? one-person-lab-extra/\n',
      },
      [`${repoLocalFrameworkRoot} $ git rev-parse --verify --quiet main^{commit}`]: {
        status: 0,
        stdout: `${frameworkHead}\n`,
      },
    }),
    '2026-06-30T00:00:00.000Z',
    {
      variables: {},
      pathExists: (candidatePath) => candidatePath === shellRoot || candidatePath === repoLocalFrameworkRoot,
      readJson: (candidatePath) => readSourceJson(candidatePath),
    },
  );

  assert.equal(similarlyNamedUntracked.status, 'failed');
  assert.equal(checkStatus(similarlyNamedUntracked, 'app_worktree_clean'), 'failed');
  assert.match(
    similarlyNamedUntracked.checks.find((check) => check.id === 'app_worktree_clean')?.actual ?? '',
    /one-person-lab-extra/,
  );
});

test('release source gate fails unresolved framework ref and wrong shell type', () => {
  const report = buildReleaseSourceGateReport(
    options({ frameworkRef: 'missing-framework-ref' }),
    runner({
      [`${frameworkRoot} $ git rev-parse --verify --quiet missing-framework-ref^{commit}`]: { status: 1 },
      [`${frameworkRoot} $ git rev-parse --verify --quiet refs/heads/missing-framework-ref^{commit}`]: { status: 1 },
      [`${frameworkRoot} $ git rev-parse --verify --quiet refs/remotes/origin/missing-framework-ref^{commit}`]: { status: 1 },
      [`${frameworkRoot} $ git rev-parse --verify --quiet refs/tags/missing-framework-ref^{commit}`]: { status: 1 },
    }),
    '2026-06-30T00:00:00.000Z',
    {
      variables: {},
      pathExists: (candidatePath) => candidatePath === shellRoot || candidatePath === frameworkRoot,
      readJson: (candidatePath) => readSourceJson(candidatePath, 'unexpected-shell'),
    },
  );

  assert.equal(report.status, 'failed');
  assert.equal(checkStatus(report, 'active_shell_type'), 'failed');
  assert.equal(checkStatus(report, 'framework_ref_resolved'), 'failed');
});
