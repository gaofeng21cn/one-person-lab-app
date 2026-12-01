import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import {
  validateShellSmokeHarness,
  activeStableRunIds,
  assertLatestStandardReleaseComplete,
  buildAppendFullPlan,
  buildPublishQualifiedStandardPlan,
  buildStandardPlan,
  appendFullOwnersFromCurrentMutation,
  completeAppendFullDispatch,
  dispatchOnce,
  downloadStableSourceEvidence,
  readFullCheckpointCohort,
  fullCheckpointMatchesRequestedCohort,
  resolveAppendFullCohort,
  commandDetail,
  reachableAppendFullRuns,
  reconcileAppendFullCheckpointCohort,
  reconcileAppendFullTarget,
  selectCheckpointArtifact,
  selectPriorFullCandidateRunId,
  selectQualifiedStandardCheckpointArtifact,
  selectReusableFullCheckpointArtifact,
  selectReusableStandardCheckpointArtifact,
  sourceGate,
  workflowDispatchArgs,
} from '../../scripts/stable-release-dispatch.ts';
import {
  decodeStableOperationAuthorityCarrier,
  stableOperationCriticalBlobs,
  stableOperationCriticalBlobPaths,
  stableOperationIdForFrozenCohort,
  validateStableOperationAuthority,
} from '../../scripts/stable-operation-control.ts';
import { verifyPreDispatchAuthorityEvidence } from '../../scripts/release-dispatch-guard.ts';

const appRoot = path.resolve(import.meta.dirname, '../..');
const appSha = '1'.repeat(40);
const shellSha = '2'.repeat(40);
const frameworkSha = '3'.repeat(40);

test('source-gate recovery binds the verified downloader to the exact owner despite inherited artifact selectors', () => {
  const original = { repository: process.env.GITHUB_REPOSITORY, run: process.env.OPL_ARTIFACT_RUN_ID, cache: process.env.OPL_ARTIFACT_CACHE };
  process.env.GITHUB_REPOSITORY = 'wrong/repository';
  process.env.OPL_ARTIFACT_RUN_ID = '999';
  process.env.OPL_ARTIFACT_CACHE = '/tmp/opl-verified-cache';
  try {
    const runtime = {
      runner(command: string, args: string[], options: { cwd: string; timeoutMs: number }) {
        assert.equal(command, process.execPath);
        assert.equal(options.cwd, appRoot);
        assert.deepEqual(args.slice(0, 3), ['--use-env-proxy', '--input-type=module', '--eval']);
        assert.match(args[3]!, /downloadArtifact/);
        assert.deepEqual(args.slice(4), ['owner/repository', '123', 'opl-stable-operation-control-123', '/tmp/opl-evidence', '/tmp/opl-verified-cache']);
        return { status: 0, stdout: '', stderr: '' };
      },
      now: () => new Date(), randomBytes: (size: number) => Buffer.alloc(size), wait: async () => {},
    };
    downloadStableSourceEvidence(runtime, 'owner/repository', '123', '/tmp/opl-evidence');
    assert.throws(() => downloadStableSourceEvidence(runtime, 'owner/repository', '../123', '/tmp/opl-evidence'), /positive GitHub run id/);
  } finally {
    for (const [key, value] of Object.entries({ GITHUB_REPOSITORY: original.repository, OPL_ARTIFACT_RUN_ID: original.run, OPL_ARTIFACT_CACHE: original.cache })) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});

test('Full recovery reads its exact cohort through the digest-verified artifact downloader', () => {
  const name = 'opl-full-first-install-dmg-26.10.2-mac-arm64-cohort';
  const cohort = { schema: 'opl_build_cohort.v1', app_sha: appSha };
  let calls = 0;
  const runtime = {
    runner(command: string, args: string[], options: { cwd: string; timeoutMs: number }) {
      calls += 1;
      assert.equal(command, process.execPath);
      assert.equal(options.cwd, appRoot);
      assert.match(args[3]!, /downloadArtifact/);
      assert.deepEqual(args.slice(4, 7), ['owner/repository', '123', name]);
      fs.writeFileSync(path.join(args[7]!, 'opl-build-cohort.json'), JSON.stringify(cohort));
      return { status: 0, stdout: '', stderr: '' };
    },
    now: () => new Date(), randomBytes: (size: number) => Buffer.alloc(size), wait: async () => {},
  };
  assert.deepEqual(readFullCheckpointCohort(runtime, 'owner/repository', '123', [{ id: 9, name, expired: false }]), cohort);
  assert.equal(calls, 1);
  assert.throws(() => readFullCheckpointCohort(runtime, 'owner/repository', '123', []), /exactly one reusable Full build cohort/);
});

test('Stable dispatch binds the existing critical control bytes without duplicating their path list', () => {
  const blobs = stableOperationCriticalBlobs(appRoot);
  assert.deepEqual(Object.keys(blobs), [...stableOperationCriticalBlobPaths]);
  for (const [relativePath, digest] of Object.entries(blobs)) {
    assert.equal(fs.statSync(path.join(appRoot, relativePath)).isFile(), true);
    assert.match(digest, /^sha256:[0-9a-f]{64}$/);
  }
});

test('Stable dispatch executes the required active Shell source gates before authority issuance', () => {
  let commandArgs: string[] = [];
  const report = { schema: 'source-gate-fixture', status: 'passed' };
  const result = sourceGate({
    runner(command, args) {
      if (command === 'git' && args.join(' ') === 'rev-parse HEAD') {
        return { status: 0, stdout: `${appSha}\n`, stderr: '' };
      }
      assert.equal(command, process.execPath);
      commandArgs = args;
      const outputIndex = args.indexOf('--output');
      assert.notEqual(outputIndex, -1);
      fs.writeFileSync(args[outputIndex + 1]!, JSON.stringify(report));
      return { status: 0, stdout: '', stderr: '' };
    },
    now: () => new Date('2026-08-27T00:00:00.000Z'),
    randomBytes: (size) => Buffer.alloc(size, 1),
    wait: async () => {},
  }, appSha, shellSha, frameworkSha, 'opl-desktop-stable-release');

  assert.deepEqual(result, report);
  assert.deepEqual(
    commandArgs.slice(commandArgs.indexOf('--require-shell-format'), commandArgs.indexOf('--output')),
    [
      '--require-shell-format', 'true',
      '--run-shell-tests', 'true',
      '--repo-root', appRoot,
      '--shell-root', path.join(appRoot, 'shells', 'opl-studio'),
      '--framework-root', path.resolve(appRoot, '..', 'one-person-lab'),
    ],
  );
});

test('Stable recovery validates frozen product source in an isolated worktree while keeping the current executor', () => {
  const commands: Array<{ command: string; args: string[] }> = [];
  const result = sourceGate({
    runner(command, args) {
      commands.push({ command, args });
      if (command === 'git' && args.join(' ') === 'rev-parse HEAD') {
        return { status: 0, stdout: `${'9'.repeat(40)}\n`, stderr: '' };
      }
      if (command === 'git') {
        if (args.slice(0, 3).join(' ') === 'worktree add --detach') {
          fs.mkdirSync(path.join(args[3]!, 'contracts'), { recursive: true });
          fs.copyFileSync(path.join(appRoot, 'contracts/app-shell-adapter.json'), path.join(args[3]!, 'contracts/app-shell-adapter.json'));
        }
        return { status: 0, stdout: '', stderr: '' };
      }
      if (command === process.execPath) {
        const sourceRoot = args[args.indexOf('--repo-root') + 1]!;
        assert.equal(sourceRoot, fs.realpathSync(sourceRoot), 'frozen CLI argv must use the real path for entry detection');
        const outputIndex = args.indexOf('--output');
        fs.writeFileSync(args[outputIndex + 1]!, JSON.stringify({ schema: 'source-gate-fixture', status: 'passed' }));
      }
      return { status: 0, stdout: '', stderr: '' };
    },
    now: () => new Date('2026-09-03T09:00:00.000Z'),
    randomBytes: (size) => Buffer.alloc(size, 1),
    wait: async () => {},
  }, appSha, shellSha, frameworkSha, 'opl-desktop-stable-release');

  assert.deepEqual(result, { schema: 'source-gate-fixture', status: 'passed' });
  const add = commands.find(({ command, args }) => command === 'git' && args.slice(0, 3).join(' ') === 'worktree add --detach');
  assert.ok(add);
  assert.equal(add.args.at(-1), appSha);
  assert.ok(commands.some(({ command, args }) => command === 'npm' && args.join(' ') === 'ci --ignore-scripts'));
  const sourceGateCommand = commands.find(({ command }) => command === process.execPath);
  assert.ok(sourceGateCommand);
  assert.notEqual(sourceGateCommand.args[sourceGateCommand.args.indexOf('--repo-root') + 1], appRoot);
  assert.ok(commands.some(({ command, args }) => command === 'git' && args.slice(0, 3).join(' ') === 'worktree remove --force'));
});

test('Standard recovery preserves the failed source tag and binds its signed artifact run', () => {
  let repeatedSourceGate = false;
  let testedWorkflow = false;
  const reusableSourceGate = {
    schema: 'opl_app_release_source_gate.v1',
    status: 'passed',
    operation_fingerprint: 'opl-desktop-stable-release',
    typed_blocker: null,
    admission: { status: 'passed', immutable_cohort: { app_sha: appSha, shell_sha: shellSha, framework_sha: frameworkSha } },
    checks: [{ id: 'app_frozen_commit_reachable', status: 'passed' }],
  };
  const runtime = {
    runner(command: string, args: string[]) {
      if (command === 'git' && args.join(' ') === 'rev-parse HEAD') {
        return { status: 0, stdout: `${appSha}\n`, stderr: '' };
      }
      if (command === process.execPath && args.includes('--test')) {
        assert.deepEqual(args, ['--experimental-strip-types', '--test', 'tests/release/release-bundle-workflow-cutover.test.ts']);
        testedWorkflow = true;
        return { status: 0, stdout: '', stderr: '' };
      }
      if (command === process.execPath) {
        repeatedSourceGate = true;
        const outputIndex = args.indexOf('--output');
        const operationFingerprint = args[args.indexOf('--operation-fingerprint') + 1];
        fs.writeFileSync(args[outputIndex + 1]!, JSON.stringify({
          schema: 'opl_app_release_source_gate.v1',
          status: 'passed',
          operation_fingerprint: operationFingerprint,
          typed_blocker: null,
          admission: {
            status: 'passed',
            immutable_cohort: {
              app_sha: appSha,
              shell_sha: shellSha,
              framework_sha: frameworkSha,
            },
          },
          checks: [{ id: 'app_frozen_commit_reachable', status: 'passed' }],
        }));
        return { status: 0, stdout: '', stderr: '' };
      }
      if (command === 'gh' && args.join(' ') === 'api user --jq .login') {
        return { status: 0, stdout: 'gaofeng21cn\n', stderr: '' };
      }
      if (command === 'gh') {
        return { status: 0, stdout: JSON.stringify([{ total_count: 0, workflow_runs: [] }]), stderr: '' };
      }
      return { status: 0, stdout: '', stderr: '' };
    },
    now: () => new Date('2026-09-03T09:00:00.000Z'),
    randomBytes: (size: number) => Buffer.alloc(size, 1),
    wait: async () => {},
  };
  const plan = buildStandardPlan({
    runtime,
    workflow: '.github/workflows/release-stable.yml',
    appSha,
    shellSha,
    frameworkSha,
    desktopAdditionalPlatforms: ['linux-x64', 'windows-x64'],
    productChangeSummary: 'Continue the same Stable release after fixture repair.',
    priorStandardArtifactRunId: '33728918457',
    smokeHarnessSha: 'e'.repeat(40),
    reusableSourceGate,
  });

  assert.equal(plan.operation, 'standard');
  assert.equal(plan.version_policy, 'preserve_source_tag');
  assert.equal(plan.workflow_inputs.prior_standard_artifact_run_id, '33728918457');
  assert.equal(plan.recovery.requested_run_id, '33728918457');
  assert.equal(plan.recovery.artifact_producer_run_id, '33728918457');
  assert.equal(testedWorkflow, true);
  assert.equal(repeatedSourceGate, true);
  assert.equal(plan.workflow_inputs.smoke_harness_ref, 'e'.repeat(40));
  assert.equal(plan.recovery.smoke_harness_ref, 'e'.repeat(40));
  assert.equal(plan.cohort?.shell_sha, shellSha);
  assert.equal(plan.authority?.operation_id, stableOperationIdForFrozenCohort({
    objectiveFingerprint: `opl-desktop-stable-release:smoke-harness:${'e'.repeat(40)}`,
    appSha,
    shellSha,
    frameworkSha,
    criticalBlobs: stableOperationCriticalBlobs(appRoot),
  }));
  assert.notEqual(plan.authority?.operation_id, stableOperationIdForFrozenCohort({
    objectiveFingerprint: 'opl-desktop-stable-release',
    appSha,
    shellSha,
    frameworkSha,
    criticalBlobs: stableOperationCriticalBlobs(appRoot),
  }));
  assert.throws(() => buildStandardPlan({
    runtime,
    workflow: '.github/workflows/release-stable.yml',
    appSha,
    shellSha,
    frameworkSha,
    desktopAdditionalPlatforms: [],
    productChangeSummary: 'New release',
    smokeHarnessSha: 'e'.repeat(40),
  }), /requires an existing signed artifact run/);
});

test('checkpoint selection prefers the deepest exact non-expired checkpoint', () => {
  assert.equal(selectCheckpointArtifact([
    { id: 1, name: 'opl-release-standard-operation-checkpoint-123', expired: false },
    { id: 2, name: 'opl-release-full-checkpoint-123', expired: false },
    { id: 3, name: 'opl-release-append-full-operation-checkpoint-v2-123', expired: false },
  ], '123'), 'opl-release-full-checkpoint-123');
  assert.equal(selectReusableFullCheckpointArtifact([
    { id: 1, name: 'opl-release-append-full-operation-checkpoint-123', expired: false },
    { id: 2, name: 'opl-release-full-checkpoint-123', expired: false },
  ], '123'), 'opl-release-full-checkpoint-123');
  assert.equal(selectReusableFullCheckpointArtifact([
    { id: 1, name: 'opl-release-append-full-operation-checkpoint-123', expired: false },
    { id: 2, name: 'opl-release-append-full-operation-checkpoint-v2-123', expired: false },
  ], '123'), 'opl-release-append-full-operation-checkpoint-v2-123');
  assert.equal(selectReusableFullCheckpointArtifact([
    { id: 1, name: 'opl-release-append-full-operation-checkpoint-123', expired: false },
  ], '123'), null);
  assert.equal(selectCheckpointArtifact([
    { id: 1, name: 'opl-release-append-full-operation-checkpoint-123', expired: false },
    { id: 2, name: 'opl-release-standard-checkpoint-123', expired: false },
  ], '123'), 'opl-release-standard-checkpoint-123');
  assert.equal(selectReusableFullCheckpointArtifact([], '123'), null);
  assert.throws(() => selectCheckpointArtifact([], '123'), /no reusable Standard or Full checkpoint/);
});

test('qualified Standard publication selects only the exact qualification checkpoint', () => {
  assert.equal(selectQualifiedStandardCheckpointArtifact([
    { id: 1, name: 'opl-release-standard-checkpoint-123', expired: false },
    { id: 2, name: 'opl-release-standard-operation-checkpoint-123', expired: false },
  ], '123'), 'opl-release-standard-checkpoint-123');
  assert.throws(
    () => selectQualifiedStandardCheckpointArtifact([], '123'),
    /exactly one qualified Standard checkpoint/,
  );
  assert.equal(selectQualifiedStandardCheckpointArtifact([
    { id: 1, name: 'opl-release-standard-operation-checkpoint-123', expired: false },
  ], '123'), 'opl-release-standard-operation-checkpoint-123');
});

test('Standard mutation recovery explicitly preserves the run-bound publication checkpoint', () => {
  const artifacts = [
    { id: 1, name: 'opl-release-standard-checkpoint-123', expired: false },
    { id: 2, name: 'opl-release-standard-published-123', expired: false },
  ];
  assert.equal(selectQualifiedStandardCheckpointArtifact(artifacts, '123', 'opl-release-standard-published-123'),
    'opl-release-standard-published-123');
  assert.throws(() => selectQualifiedStandardCheckpointArtifact(artifacts, '123', 'opl-release-standard-published-124'),
    /exact run-bound/);
  assert.throws(() => selectQualifiedStandardCheckpointArtifact([artifacts[0]!], '123', 'opl-release-standard-published-123'),
    /exactly one/);
});

test('a failed Standard checkpoint export can recover only with all original qualification evidence', () => {
  const names = ['opl-release-standard-bound-123', 'opl-release-bundle-123', 'opl-first-run-vm-standard-123',
    'opl-qualification-attempt-standard-123', 'opl-stable-operation-consumption-123'];
  const artifacts = names.map((name, index) => ({ id: index + 1, name, expired: false }));
  assert.equal(selectQualifiedStandardCheckpointArtifact(artifacts, '123'), names[0]);
  for (const name of names.slice(1)) {
    assert.throws(() => selectQualifiedStandardCheckpointArtifact(artifacts.filter(artifact => artifact.name !== name), '123'),
      /requires exactly one/);
  }
  assert.throws(() => selectQualifiedStandardCheckpointArtifact(artifacts, '124'), /exactly one qualified Standard checkpoint/);
});

test('Full checkpoint reuse requires an exact content cohort and otherwise returns to Standard', () => {
  const checkpointTarget = {
    state: 'dispatch_required' as const,
    root_source_run_id: '100',
    owner_run_id: null,
    source_run_id: '102',
    source_artifact: 'opl-release-full-checkpoint-102',
  };
  const checkpointCohort = {
    schema: 'opl_app_build_artifact_cohort.v2',
    build: { kind: 'full' },
    cohort: { app_sha: appSha, shell_sha: shellSha, framework_sha: frameworkSha },
  };
  const rootArtifacts = [
    { id: 1, name: 'opl-release-standard-operation-checkpoint-100', expired: false },
  ];
  assert.equal(fullCheckpointMatchesRequestedCohort(checkpointCohort, {
    appSha, shellSha, frameworkSha,
  }), true);
  assert.deepEqual(reconcileAppendFullCheckpointCohort({
    target: checkpointTarget,
    rootArtifacts,
    checkpointCohort,
    appSha,
    shellSha,
    frameworkSha,
  }), checkpointTarget);

  const currentFrameworkSha = '4'.repeat(40);
  assert.equal(fullCheckpointMatchesRequestedCohort(checkpointCohort, {
    appSha, shellSha, frameworkSha: currentFrameworkSha,
  }), false);
  assert.deepEqual(reconcileAppendFullCheckpointCohort({
    target: checkpointTarget,
    rootArtifacts,
    checkpointCohort,
    appSha,
    shellSha,
    frameworkSha: currentFrameworkSha,
  }), {
    state: 'dispatch_required',
    root_source_run_id: '100',
    owner_run_id: null,
    source_run_id: '100',
    source_artifact: 'opl-release-standard-operation-checkpoint-100',
  });
  assert.equal(selectReusableStandardCheckpointArtifact(rootArtifacts, '100'), rootArtifacts[0]!.name);
  assert.throws(() => fullCheckpointMatchesRequestedCohort({
    ...checkpointCohort,
    schema: 'unknown',
  }, { appSha, shellSha, frameworkSha }), /schema is invalid/);
});

test('a new product version requires the prior Standard publication, not optional followers', () => {
  const complete = {
    tag_name: 'v26.8.22',
    assets: [
      { name: 'One-Person-Lab-26.8.22-mac-arm64.dmg' },
      { name: 'opl-app-component-manifest.json' },
    ],
  };
  assert.doesNotThrow(() => assertLatestStandardReleaseComplete(complete));
  assert.throws(
    () => assertLatestStandardReleaseComplete({ ...complete, assets: complete.assets.slice(0, 1) }),
    /Repair that same tag before creating another product version/,
  );
});

test('Stable workflow imports the canonical Latest Standard completeness guard', () => {
  const workflow = fs.readFileSync(path.join(appRoot, '.github/workflows/release-stable.yml'), 'utf8');
  assert.match(
    workflow,
    /import \{ assertLatestStandardReleaseComplete \} from '\.\/app-executor\/scripts\/stable-release-dispatch\.ts';/,
  );
  assert.doesNotMatch(workflow, /assertLatestReleaseSetComplete/);
});

test('Full checkpoint requalification preserves the tag and accepts exact optional harness refs', () => {
  const plan = buildAppendFullPlan({
    attemptId: 'append-full-20260824-aabbccdd',
    sourceRunId: '32665218996',
    sourceArtifact: 'opl-release-append-full-operation-checkpoint-v2-32665218996',
    appSha,
    shellSha,
    frameworkSha,
    smokeHarnessSha: '4'.repeat(40),
    verificationAppSha: '5'.repeat(40),
    frameworkExecutorSha: '6'.repeat(40),
    recoveryRunId: '32665218996',
  });
  assert.equal(plan.version_policy, 'preserve_source_tag');
  assert.deepEqual(JSON.parse(plan.workflow_inputs.framework_ref), {
    source_ref: frameworkSha, executor_ref: '6'.repeat(40),
  });
  assert.equal(plan.cohort?.framework_sha, frameworkSha);
  assert.equal('prior_full_artifact_run_id' in plan.workflow_inputs, false);
  assert.equal(plan.workflow_inputs.smoke_harness_ref, JSON.stringify({
    app_ref: '5'.repeat(40),
    shell_ref: '4'.repeat(40),
  }));
  assert.equal('verification_app_ref' in plan.workflow_inputs, false);
  assert.equal(plan.recovery.verification_app_ref, '5'.repeat(40));
  assert.equal('version' in plan.workflow_inputs, false);
  assert.throws(() => buildAppendFullPlan({
    attemptId: 'append-full-20260824-aabbccdd',
    sourceRunId: '32617588213',
    sourceArtifact: 'opl-release-standard-checkpoint-32617588213',
    appSha,
    shellSha,
    frameworkSha,
    smokeHarnessSha: '4'.repeat(40),
  }), /verification harness refs require a reusable Full checkpoint/);
  assert.throws(() => buildAppendFullPlan({
    attemptId: 'append-full-20260824-aabbccdd',
    sourceRunId: '32617588213',
    sourceArtifact: 'opl-release-standard-checkpoint-32617588213',
    appSha,
    shellSha,
    frameworkSha,
    verificationAppSha: '5'.repeat(40),
  }), /verification harness refs require a reusable Full checkpoint/);
});

test('append_full consumes only a successful exact-cohort Full candidate receipt', () => {
  const root = '32617588213';
  const receipt = { id: 1, name: `opl-full-candidate-receipt-${root}`, expired: false };
  const pack = { id: 2, name: 'opl-full-first-install-26.8.31-mac-arm64', expired: false };
  const cohort = { id: 3, name: 'opl-full-first-install-dmg-26.8.31-mac-arm64-cohort', expired: false };
  const dmgOnly = { id: 4, name: 'opl-full-first-install-dmg-26.8.31-mac-arm64', expired: false };
  assert.equal(selectPriorFullCandidateRunId([receipt, pack, cohort], root), root);
  assert.equal(selectPriorFullCandidateRunId([receipt, pack], root), undefined);
  assert.equal(selectPriorFullCandidateRunId([receipt, pack, { ...cohort, expired: true }], root), undefined);
  assert.equal(selectPriorFullCandidateRunId([receipt, cohort], root), undefined);
  assert.equal(selectPriorFullCandidateRunId([receipt, dmgOnly, cohort], root), undefined);
  assert.equal(selectPriorFullCandidateRunId([receipt], root), undefined);
  assert.equal(selectPriorFullCandidateRunId([pack], root), undefined);
  assert.equal(selectPriorFullCandidateRunId([{ ...receipt, expired: true }, pack, cohort], root), undefined);
  assert.equal(selectPriorFullCandidateRunId([], root), undefined);
});

test('append_full consumes an exact Standard Full candidate through prior_full_artifact_run_id', () => {
  const plan = buildAppendFullPlan({
    attemptId: 'append-full-20260831-aabbccdd',
    sourceRunId: '32617588213',
    sourceArtifact: 'opl-release-standard-checkpoint-32617588213',
    appSha,
    shellSha,
    frameworkSha,
    priorFullArtifactRunId: '32617588213',
  });
  assert.equal(plan.workflow_inputs.prior_full_artifact_run_id, '32617588213');
  assert.equal(plan.workflow_inputs.operation, 'append_full');
  assert.equal(plan.version_policy, 'preserve_source_tag');
});

test('Full target-state reconciliation follows checkpoint retries back to one Standard source', () => {
  const owner = (id: number, source: number, status: string, conclusion: string | null) => ({
    id,
    path: '.github/workflows/release-stable.yml',
    status,
    conclusion,
    event: 'workflow_dispatch',
    head_branch: 'main',
    head_sha: appSha,
    run_attempt: 1,
    created_at: `2026-08-24T00:00:${id % 60}.000Z`,
    display_title: `OPL Stable append_full source:${source} run:${id}`,
  });
  const runs = [
    owner(101, 100, 'completed', 'failure'),
    owner(102, 101, 'completed', 'failure'),
  ];
  assert.deepEqual(reachableAppendFullRuns(runs, '100').map((run) => run.id), [101, 102]);
  assert.deepEqual(reconcileAppendFullTarget({
    runs,
    rootSourceRunId: '100',
    artifactsByRunId: {
      100: [{ id: 1, name: 'opl-release-standard-checkpoint-100', expired: false }],
      101: [{ id: 2, name: 'opl-release-full-checkpoint-101', expired: false }],
      102: [
        { id: 3, name: 'opl-release-append-full-operation-checkpoint-v2-102', expired: false },
        { id: 4, name: 'opl-full-first-install-dmg-26.9.3-mac-arm64-cohort', expired: false },
      ],
    },
  }), {
    state: 'dispatch_required',
    root_source_run_id: '100',
    owner_run_id: null,
    source_run_id: '102',
    source_artifact: 'opl-release-append-full-operation-checkpoint-v2-102',
  });
  assert.deepEqual(reconcileAppendFullTarget({
    runs: [owner(101, 100, 'completed', 'failure')],
    rootSourceRunId: '100',
    artifactsByRunId: {
      100: [{ id: 1, name: 'opl-release-standard-checkpoint-100', expired: false }],
      101: [{ id: 2, name: 'opl-release-append-full-operation-checkpoint-v2-101', expired: false }],
    },
  }), {
    state: 'dispatch_required',
    root_source_run_id: '100',
    owner_run_id: null,
    source_run_id: '100',
    source_artifact: 'opl-release-standard-checkpoint-100',
  });

  assert.deepEqual(reconcileAppendFullTarget({
    runs: [
      owner(101, 100, 'completed', 'cancelled'),
      owner(102, 101, 'completed', 'cancelled'),
    ],
    rootSourceRunId: '100',
    artifactsByRunId: {
      100: [{ id: 1, name: 'opl-release-standard-operation-checkpoint-100', expired: false }],
      101: [
        { id: 3, name: 'opl-full-first-install-dmg-26.11.20-mac-arm64', expired: false },
        { id: 4, name: 'opl-full-first-install-dmg-26.11.20-mac-arm64-cohort', expired: false },
      ],
      102: [{ id: 5, name: 'opl-release-append-full-operation-checkpoint-v2-102', expired: false }],
    },
  }), {
    state: 'dispatch_required',
    root_source_run_id: '100',
    owner_run_id: null,
    source_run_id: '100',
    source_artifact: 'opl-release-standard-operation-checkpoint-100',
    prior_full_artifact_run_id: '101',
  });

  const active = owner(103, 102, 'in_progress', null);
  assert.equal(reconcileAppendFullTarget({
    runs: [...runs, active],
    rootSourceRunId: '100',
    artifactsByRunId: {},
  }).state, 'owner_identified');

  const published = owner(104, 102, 'completed', 'success');
  assert.equal(reconcileAppendFullTarget({
    runs: [...runs, published],
    rootSourceRunId: '100',
    artifactsByRunId: {
      104: [{ id: 4, name: 'opl-release-full-published-104', expired: false }],
    },
  }).state, 'published');
});

test('qualified Standard publication preserves its source tag and derives no new version input', () => {
  const plan = buildPublishQualifiedStandardPlan({
    attemptId: 'publish-qualified-standard-20260824-aabbccdd',
    sourceRunId: '32617588213',
    sourceArtifact: 'opl-release-standard-operation-checkpoint-32617588213',
    frameworkSha,
  });
  assert.equal(plan.operation, 'resume_standard');
  assert.equal(plan.version_policy, 'preserve_source_tag');
  assert.equal('version' in plan.workflow_inputs, false);
});

test('dispatch arguments expose one workflow mutation and never add a version', () => {
  const plan = buildAppendFullPlan({
    attemptId: 'append-full-20260824-aabbccdd',
    sourceRunId: '32617588213',
    sourceArtifact: 'opl-release-standard-operation-checkpoint-32617588213',
    appSha,
    shellSha,
    frameworkSha,
  });
  const args = workflowDispatchArgs('gaofeng21cn/one-person-lab-app', '.github/workflows/release-stable.yml', plan);
  assert.deepEqual(args.slice(0, 7), [
    'workflow',
    'run',
    '.github/workflows/release-stable.yml',
    '--repo',
    'gaofeng21cn/one-person-lab-app',
    '--ref',
    'main',
  ]);
  assert.equal(args.filter((entry) => entry === 'workflow').length, 1);
  assert.equal(args.some((entry) => entry.startsWith('version=')), false);
});

test('an unknown dispatch result performs one mutation and read-only reconciliation without retry', async () => {
  const commands: Array<{ command: string; args: string[] }> = [];
  const plan = buildAppendFullPlan({
    attemptId: 'append-full-20260824-aabbccdd',
    sourceRunId: '32617588213',
    sourceArtifact: 'opl-release-standard-operation-checkpoint-32617588213',
    appSha,
    shellSha,
    frameworkSha,
  });
  const result = await dispatchOnce({
    runner(command, args) {
      commands.push({ command, args });
      if (command === 'gh' && args[0] === 'workflow') {
        return { status: 1, stdout: '', stderr: 'transport outcome unknown' };
      }
      return {
        status: 0,
        stdout: JSON.stringify([{ total_count: 0, workflow_runs: [] }]),
        stderr: '',
      };
    },
    now: () => new Date('2026-08-24T00:00:00.000Z'),
    randomBytes: (size) => Buffer.alloc(size, 1),
    wait: async () => {},
  }, 'gaofeng21cn/one-person-lab-app', '.github/workflows/release-stable.yml', appSha, plan);

  assert.equal(result.status, 'outcome_unknown');
  assert.equal(result.mutation_invocation_count, 1);
  assert.equal(result.mutation_retry_count, 0);
  assert.equal(result.read_only_reconcile_only, true);
  assert.equal(commands.filter(({ command, args }) => command === 'gh' && args[0] === 'workflow').length, 1);
  assert.equal(commands.filter(({ command, args }) => command === 'gh' && args[0] === 'api').length, 6);
});

test('a Standard dispatch identifies its existing run when main advances after source admission', async () => {
  const authority = { operation_id: 'stable-operation-42', authority_id: 'authority-42', authority_digest: 'test' };
  const workflow = '.github/workflows/release-stable.yml';
  const owner = {
    ...appendFullOwnerRun(42, '10'),
    head_sha: 'f'.repeat(40),
    display_title: `OPL Stable standard operation:${authority.operation_id} authority:${authority.authority_id} run:42`,
  };
  let mutations = 0;
  const result = await dispatchOnce({
    runner(command, args) {
      assert.equal(command, 'gh');
      if (args[0] === 'workflow') {
        mutations += 1;
        assert.ok(args.includes(`operation_id=${authority.operation_id}`));
        assert.ok(args.includes(`authority_id=${authority.authority_id}`));
        return { status: 0, stdout: '', stderr: '' };
      }
      assert.equal(args[0], 'api');
      assert.ok(args.includes('GET'));
      return { status: 0, stdout: ownerRunsPayload([owner]), stderr: '' };
    },
    now: () => new Date('2026-08-24T00:00:00.000Z'),
    randomBytes: (size) => Buffer.alloc(size, 1),
    wait: async () => {},
  }, 'gaofeng21cn/one-person-lab-app', workflow, appSha, {
    schema: 'opl_app_stable_dispatch_plan.v1',
    status: 'ready',
    operation: 'standard',
    attempt_id: 'standard-20260824000000-aabbccdd',
    version_policy: 'explicit_new_product_release',
    workflow_inputs: { ...authority, operation: 'standard' },
    source: { run_id: null, artifact: null },
    recovery: {
      requested_run_id: null,
      artifact_producer_run_id: null,
      qualification_run_id: null,
      smoke_harness_ref: null,
      verification_app_ref: null,
    },
    cohort: { app_sha: appSha, shell_sha: shellSha, framework_sha: frameworkSha },
    authority,
  });

  assert.equal(result.status, 'dispatched');
  assert.equal(result.pre_dispatch_executor_sha, appSha);
  assert.equal(result.owner_run?.id, owner.id);
  assert.equal(result.owner_run?.head_sha, owner.head_sha);
  assert.equal(result.mutation_retry_count, 0);
  assert.equal(mutations, 1);
});

function appendFullOwnerRun(
  id: number,
  sourceRunId: string,
  overrides: Record<string, unknown> = {},
) {
  return {
    id,
    path: '.github/workflows/release-stable.yml',
    status: 'in_progress',
    conclusion: null,
    event: 'workflow_dispatch',
    head_branch: 'main',
    head_sha: appSha,
    run_attempt: 1,
    created_at: '2026-08-24T00:00:08Z',
    display_title: `OPL Stable append_full source:${sourceRunId} run:${id}`,
    ...overrides,
  };
}

function staleFailedAppendFullOwner(id: number, sourceRunId: string) {
  return appendFullOwnerRun(id, sourceRunId, {
    status: 'completed',
    conclusion: 'failure',
    created_at: '2026-08-23T23:00:00Z',
  });
}

function ownerRunsPayload(runs: unknown[]) {
  return JSON.stringify([{ total_count: runs.length, workflow_runs: runs }]);
}

test('delayed Full owner identification never issues a second mutation', async () => {
  const commands: Array<{ command: string; args: string[] }> = [];
  let apiReads = 0;
  const plan = buildAppendFullPlan({
    attemptId: 'append-full-20260824-aabbccdd',
    sourceRunId: '10',
    sourceArtifact: 'opl-release-standard-checkpoint-10',
    appSha,
    shellSha,
    frameworkSha,
  });
  const result = await completeAppendFullDispatch({
    runner(command, args) {
      commands.push({ command, args });
      if (command === 'gh' && args[0] === 'workflow') {
        return { status: 0, stdout: '', stderr: '' };
      }
      apiReads += 1;
      const runs = apiReads >= 8 ? [appendFullOwnerRun(99, '10')] : [];
      return { status: 0, stdout: ownerRunsPayload(runs), stderr: '' };
    },
    now: () => new Date('2026-08-24T00:00:00.000Z'),
    randomBytes: (size) => Buffer.alloc(size, 1),
    wait: async () => {},
  }, 'gaofeng21cn/one-person-lab-app', '.github/workflows/release-stable.yml', appSha, plan, '10', 6);

  assert.equal(result.status, 'owner_identified');
  assert.equal(result.owner_run?.id, 99);
  assert.equal(result.mutation_invocation_count, 1);
  assert.equal(result.mutation_retry_count, 0);
  assert.equal(result.redispatch_allowed, false);
  assert.equal(result.human_redispatch_allowed, false);
  assert.equal(commands.filter(({ command, args }) => command === 'gh' && args[0] === 'workflow').length, 1);
});

test('unidentified Full owner after one mutation remains typed unknown without a second mutation', async () => {
  const commands: Array<{ command: string; args: string[] }> = [];
  const plan = buildAppendFullPlan({
    attemptId: 'append-full-20260824-aabbccdd',
    sourceRunId: '10',
    sourceArtifact: 'opl-release-standard-checkpoint-10',
    appSha,
    shellSha,
    frameworkSha,
  });
  const result = await completeAppendFullDispatch({
    runner(command, args) {
      commands.push({ command, args });
      if (command === 'gh' && args[0] === 'workflow') {
        return { status: 1, stdout: '', stderr: 'transport outcome unknown' };
      }
      return { status: 0, stdout: ownerRunsPayload([]), stderr: '' };
    },
    now: () => new Date('2026-08-24T00:00:00.000Z'),
    randomBytes: (size) => Buffer.alloc(size, 1),
    wait: async () => {},
  }, 'gaofeng21cn/one-person-lab-app', '.github/workflows/release-stable.yml', appSha, plan, '10', 4);

  assert.equal(result.status, 'outcome_unknown');
  assert.equal(result.owner_run, null);
  assert.equal(result.mutation_invocation_count, 1);
  assert.equal(result.mutation_retry_count, 0);
  assert.equal(result.redispatch_allowed, false);
  assert.equal(result.human_redispatch_allowed, false);
  assert.equal(commands.filter(({ command, args }) => command === 'gh' && args[0] === 'workflow').length, 1);
});

test('delayed Full owner identification ignores a stale failed reachable run until the new owner appears', async () => {
  const commands: Array<{ command: string; args: string[] }> = [];
  let apiReads = 0;
  const plan = buildAppendFullPlan({
    attemptId: 'append-full-20260824-aabbccdd',
    sourceRunId: '10',
    sourceArtifact: 'opl-release-standard-checkpoint-10',
    appSha,
    shellSha,
    frameworkSha,
  });
  const stale = staleFailedAppendFullOwner(50, '10');
  const result = await completeAppendFullDispatch({
    runner(command, args) {
      commands.push({ command, args });
      if (command === 'gh' && args[0] === 'workflow') {
        return { status: 0, stdout: '', stderr: '' };
      }
      apiReads += 1;
      const runs = apiReads >= 10 ? [stale, appendFullOwnerRun(99, '10')] : [stale];
      return { status: 0, stdout: ownerRunsPayload(runs), stderr: '' };
    },
    now: () => new Date('2026-08-24T00:00:00.000Z'),
    randomBytes: (size) => Buffer.alloc(size, 1),
    wait: async () => {},
  }, 'gaofeng21cn/one-person-lab-app', '.github/workflows/release-stable.yml', appSha, plan, '10', 6);

  assert.equal(result.status, 'owner_identified');
  assert.equal(result.owner_run?.id, 99);
  assert.equal(result.operation_started_at, '2026-08-24T00:00:00.000Z');
  assert.equal(result.mutation_invocation_count, 1);
  assert.equal(result.mutation_retry_count, 0);
  assert.equal(result.redispatch_allowed, false);
  assert.equal(result.human_redispatch_allowed, false);
  assert.ok(apiReads >= 10);
  assert.equal(commands.filter(({ command, args }) => command === 'gh' && args[0] === 'workflow').length, 1);
});

test('stale failed reachable Full owner alone remains outcome_unknown after one mutation', async () => {
  const commands: Array<{ command: string; args: string[] }> = [];
  const plan = buildAppendFullPlan({
    attemptId: 'append-full-20260824-aabbccdd',
    sourceRunId: '10',
    sourceArtifact: 'opl-release-standard-checkpoint-10',
    appSha,
    shellSha,
    frameworkSha,
  });
  const result = await completeAppendFullDispatch({
    runner(command, args) {
      commands.push({ command, args });
      if (command === 'gh' && args[0] === 'workflow') {
        return { status: 1, stdout: '', stderr: 'transport outcome unknown' };
      }
      return {
        status: 0,
        stdout: ownerRunsPayload([staleFailedAppendFullOwner(50, '10')]),
        stderr: '',
      };
    },
    now: () => new Date('2026-08-24T00:00:00.000Z'),
    randomBytes: (size) => Buffer.alloc(size, 1),
    wait: async () => {},
  }, 'gaofeng21cn/one-person-lab-app', '.github/workflows/release-stable.yml', appSha, plan, '10', 4);

  assert.equal(result.status, 'outcome_unknown');
  assert.equal(result.owner_run, null);
  assert.equal(result.operation_started_at, '2026-08-24T00:00:00.000Z');
  assert.equal(result.mutation_invocation_count, 1);
  assert.equal(result.mutation_retry_count, 0);
  assert.equal(result.redispatch_allowed, false);
  assert.equal(result.human_redispatch_allowed, false);
  assert.equal(commands.filter(({ command, args }) => command === 'gh' && args[0] === 'workflow').length, 1);
});

test('Full mutation owner window accepts same-second GitHub created_at and still excludes earlier stale runs', async () => {
  const workflow = '.github/workflows/release-stable.yml';
  const startedAt = '2026-08-24T00:00:08.500Z';
  const sameSecond = appendFullOwnerRun(99, '10', { created_at: '2026-08-24T00:00:08Z' });
  const stale = staleFailedAppendFullOwner(50, '10');
  assert.deepEqual(
    appendFullOwnersFromCurrentMutation({
      runs: [stale, sameSecond],
      rootSourceRunId: '10',
      workflow,
      headSha: appSha,
      operationStartedAt: startedAt,
    }).map((owner) => owner.id),
    [99],
  );

  const plan = buildAppendFullPlan({
    attemptId: 'append-full-20260824-aabbccdd',
    sourceRunId: '10',
    sourceArtifact: 'opl-release-standard-checkpoint-10',
    appSha,
    shellSha,
    frameworkSha,
  });
  let apiReads = 0;
  const result = await completeAppendFullDispatch({
    runner(command, args) {
      if (command === 'gh' && args[0] === 'workflow') {
        return { status: 1, stdout: '', stderr: 'transport outcome unknown' };
      }
      apiReads += 1;
      const runs = apiReads >= 8 ? [stale, sameSecond] : [stale];
      return { status: 0, stdout: ownerRunsPayload(runs), stderr: '' };
    },
    now: () => new Date(startedAt),
    randomBytes: (size) => Buffer.alloc(size, 1),
    wait: async () => {},
  }, 'gaofeng21cn/one-person-lab-app', workflow, appSha, plan, '10', 4);

  assert.equal(result.status, 'owner_identified');
  assert.equal(result.owner_run?.id, 99);
  assert.equal(result.operation_started_at, startedAt);
  assert.equal(result.mutation_invocation_count, 1);
  assert.equal(result.redispatch_allowed, false);
});

test('active owner detection blocks only the canonical Stable workflow writer', () => {
  const base = {
    id: 11,
    path: '.github/workflows/release-stable.yml',
    status: 'in_progress',
    conclusion: null,
    event: 'workflow_dispatch',
    head_branch: 'main',
    head_sha: appSha,
    run_attempt: 1,
    created_at: '2026-08-24T00:00:00Z',
    display_title: 'OPL Stable append_full source:10 run:11',
  };
  assert.deepEqual(activeStableRunIds([base]), [11]);
  assert.deepEqual(activeStableRunIds([{ ...base, run_attempt: 2 }]), [11]);
  assert.deepEqual(activeStableRunIds([{ ...base, status: 'completed', conclusion: 'failure' }]), []);
  assert.deepEqual(activeStableRunIds([{ ...base, path: '.github/workflows/other.yml' }]), []);
  for (const entry of ['Studio release', 'Studio Full append']) {
    assert.deepEqual(activeStableRunIds([{ ...base, display_title: `OPL Stable ${entry} ref:${appSha} run:11` }]), []);
  }
  assert.deepEqual(activeStableRunIds([{ ...base, display_title: 'OPL Stable future_operation run:11' }]), [11]);
});

test('harness override resolves only in the Shell repository before any dispatch', () => {
  const calls: string[][] = [];
  const runtime = {
    runner(command: string, args: string[]) {
      assert.equal(command, 'gh');
      calls.push(args);
      return { status: 0, stdout: `${shellSha}\n`, stderr: '' };
    },
    now: () => new Date(), randomBytes: () => Buffer.alloc(16), wait: async () => {},
  };
  assert.equal(validateShellSmokeHarness(runtime, shellSha), shellSha);
  assert.deepEqual(calls[0], ['api', `repos/gaofeng21cn/opl-studio/git/commits/${shellSha}`, '--jq', '.sha']);
  assert.throws(() => validateShellSmokeHarness({ ...runtime, runner: () => ({ status: 1, stdout: '', stderr: 'Not Found' }) }, appSha), /App commit is not a Shell harness/);
  assert.equal(calls.some(args => args.includes('run')), false);
});


test('Full recovery defaults to checkpoint content without reading moving main refs', () => {
  const checkpoint = { schema: 'opl_app_build_artifact_cohort.v2', build: { kind: 'full' },
    cohort: { app_sha: appSha, shell_sha: shellSha, framework_sha: frameworkSha } };
  const noCurrent = () => { throw new Error('must not resolve moving main for recovery'); };
  assert.deepEqual(resolveAppendFullCohort(checkpoint, {}, noCurrent), { appSha, shellSha, frameworkSha });
  assert.deepEqual(resolveAppendFullCohort(checkpoint, { shellSha: '4'.repeat(40) }, noCurrent),
    { appSha, shellSha: '4'.repeat(40), frameworkSha });
  assert.deepEqual(resolveAppendFullCohort(undefined, { appSha }, (key) => ({ appSha: '5'.repeat(40), shellSha, frameworkSha })[key]),
    { appSha, shellSha, frameworkSha });
  assert.deepEqual(resolveAppendFullCohort(undefined, { appSha, shellSha, frameworkSha }, noCurrent), { appSha, shellSha, frameworkSha });
  assert.throws(() => resolveAppendFullCohort({ ...checkpoint, cohort: {} }, {}, noCurrent), /app_sha is missing/);
});

test('an explicit changed cohort cannot silently discard an exact Full checkpoint', () => {
  const input = {
    target: { state: 'dispatch_required' as const, root_source_run_id: '100', owner_run_id: null,
      source_run_id: '100', source_artifact: 'opl-release-full-checkpoint-100' },
    rootArtifacts: [{ id: 1, name: 'opl-release-standard-operation-checkpoint-100', expired: false }],
    checkpointCohort: { schema: 'opl_app_build_artifact_cohort.v2', build: { kind: 'full' },
      cohort: { app_sha: appSha, shell_sha: shellSha, framework_sha: frameworkSha } },
    appSha, shellSha, frameworkSha: '4'.repeat(40),
  };
  assert.throws(() => reconcileAppendFullCheckpointCohort({ ...input, exactArtifactRequested: true }), /select the original Standard source/);
  assert.throws(() => reconcileAppendFullCheckpointCohort({ ...input, rootArtifacts: [] }), /select the original Standard source/);
});

test('release command errors retain transport context but redact signed URLs and credentials', () => {
  const detail = commandDetail({ status: 1,
    stdout: 'Get "https://blob.example/artifact.zip?sv=test&sig=secret-signature": EOF',
    stderr: 'https://user:secret-password@github.example/path?token=secret-token Authorization: Bearer secret-auth',
    error: new Error('https://s3.example/path?X-Amz-Signature=secret-aws: connection reset'),
  });
  for (const value of ['secret-signature', 'secret-password', 'secret-token', 'secret-auth', 'secret-aws']) {
    assert.equal(detail.includes(value), false);
  }
  assert.match(detail, /blob.example\/artifact.zip/);
  assert.match(detail, /EOF/);
  assert.match(detail, /connection reset/);
  assert.equal(commandDetail({ status: 1, stdout: '', stderr: 'fatal: missing local file' }), 'fatal: missing local file');
});

test('macOS runner failover produces a distinct operation_id while reusing the verified source gate', () => {
  let ranSourceGate = false;
  const reusableSourceGate = {
    schema: 'opl_app_release_source_gate.v1',
    status: 'passed',
    operation_fingerprint: 'opl-desktop-stable-release',
    typed_blocker: null,
    admission: { status: 'passed', immutable_cohort: { app_sha: appSha, shell_sha: shellSha, framework_sha: frameworkSha } },
    checks: [{ id: 'app_frozen_commit_reachable', status: 'passed' }],
  };
  const runtime = {
    runner(command: string, args: string[]) {
      if (command === 'git' && args.join(' ') === 'rev-parse HEAD') {
        return { status: 0, stdout: `${appSha}\n`, stderr: '' };
      }
      if (command === process.execPath && args.includes('--test')) {
        return { status: 0, stdout: '', stderr: '' };
      }
      if (command === process.execPath) {
        ranSourceGate = true;
        return { status: 1, stdout: '', stderr: 'unexpected sourceGate execution' };
      }
      if (command === 'gh' && args.join(' ') === 'api user --jq .login') {
        return { status: 0, stdout: 'gaofeng21cn\n', stderr: '' };
      }
      if (command === 'gh') {
        return { status: 0, stdout: JSON.stringify([{ total_count: 0, workflow_runs: [] }]), stderr: '' };
      }
      return { status: 0, stdout: '', stderr: '' };
    },
    now: () => new Date('2026-12-01T16:00:00.000Z'),
    randomBytes: (size: number) => Buffer.alloc(size, 2),
    wait: async () => {},
  };

  const plan = buildStandardPlan({
    runtime,
    workflow: '.github/workflows/release-stable.yml',
    appSha,
    shellSha,
    frameworkSha,
    desktopAdditionalPlatforms: ['linux-x64', 'windows-x64'],
    productChangeSummary: 'Fail over hosted macOS build to owned ARM64 pool.',
    macosReleaseRunner: 'opl-release-macos-arm64',
    reusableSourceGate,
  });

  assert.equal(ranSourceGate, false);
  const expectedFingerprint = 'opl-desktop-stable-release:macos-runner:opl-release-macos-arm64';
  assert.equal(plan.authority?.operation_id, stableOperationIdForFrozenCohort({
    objectiveFingerprint: expectedFingerprint,
    appSha,
    shellSha,
    frameworkSha,
    criticalBlobs: stableOperationCriticalBlobs(appRoot),
  }));
  assert.notEqual(plan.authority?.operation_id, stableOperationIdForFrozenCohort({
    objectiveFingerprint: 'opl-desktop-stable-release',
    appSha,
    shellSha,
    frameworkSha,
    criticalBlobs: stableOperationCriticalBlobs(appRoot),
  }));

  const decoded = validateStableOperationAuthority(decodeStableOperationAuthorityCarrier({
    carrier: plan.workflow_inputs.authority_carrier!,
    authorityDigest: plan.authority!.authority_digest,
    authorityId: plan.authority!.authority_id,
  }));
  assert.equal(decoded.objective_fingerprint, expectedFingerprint);
  const evidence = verifyPreDispatchAuthorityEvidence({
    expectedAppSha: appSha,
    expectedShellSha: shellSha,
    expectedFrameworkSha: frameworkSha,
    expectedObjectiveFingerprint: decoded.objective_fingerprint,
    expectedOperationId: decoded.operation_id,
    sourceGateReport: decoded.pre_dispatch_evidence.source_gate,
    preNonceGuardReport: decoded.pre_dispatch_evidence.pre_nonce_guard,
  });
  assert.equal(evidence.status, 'passed');

  assert.throws(() => verifyPreDispatchAuthorityEvidence({
    expectedAppSha: appSha,
    expectedShellSha: shellSha,
    expectedFrameworkSha: frameworkSha,
    expectedObjectiveFingerprint: 'opl-desktop-stable-release:other-objective',
    expectedOperationId: decoded.operation_id,
    sourceGateReport: decoded.pre_dispatch_evidence.source_gate,
    preNonceGuardReport: decoded.pre_dispatch_evidence.pre_nonce_guard,
  }), /objective fingerprint/);

  assert.throws(() => buildStandardPlan({
    runtime,
    workflow: '.github/workflows/release-stable.yml',
    appSha,
    shellSha,
    frameworkSha,
    desktopAdditionalPlatforms: [],
    productChangeSummary: 'Invalid pool test',
    macosReleaseRunner: 'invalid-runner-pool',
    reusableSourceGate,
  }), /--macos-release-runner must be macos-latest or opl-release-macos-arm64/);
});
