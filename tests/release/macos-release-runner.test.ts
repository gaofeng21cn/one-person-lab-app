import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_MACOS_RELEASE_RUNNER_LABEL,
  MACOS_RELEASE_RUNNER_VAR,
  enableSelfHostedMacosReleaseRunner,
  getMacosReleaseRunnerStatus,
  restoreHostedMacosReleaseRunner,
  type GhExecutor,
  type GitHubRunner,
} from '../../scripts/toggle-macos-release-runner.ts';

function createFakeGh({
  repo = 'gaofeng21cn/one-person-lab-app',
  variableValue = null as string | null,
  runners = [] as GitHubRunner[],
} = {}) {
  const state = {
    variableValue,
    runners: runners.map((r) => ({ ...r, labels: r.labels.map((l) => ({ ...l })) })),
    calls: [] as Array<{ args: string[]; input?: string }>,
  };

  const execGh: GhExecutor = (args, options) => {
    state.calls.push({ args, input: options?.input });
    if (args[0] === 'api' && args[1] === `repos/${repo}/actions/variables/${MACOS_RELEASE_RUNNER_VAR}`) {
      if (state.variableValue === null) {
        return { status: 1, stdout: '', stderr: 'gh: Not Found (HTTP 404)' };
      }
      return { status: 0, stdout: JSON.stringify({ name: MACOS_RELEASE_RUNNER_VAR, value: state.variableValue }), stderr: '' };
    }
    if (args[0] === 'api' && args[1] === '--paginate' && args[2] === '--slurp' && args[3] === `repos/${repo}/actions/runners?per_page=100`) {
      return { status: 0, stdout: JSON.stringify([{ total_count: state.runners.length, runners: state.runners }]), stderr: '' };
    }
    if (args[0] === 'api' && args[1] === '--method' && args[2] === 'POST') {
      const match = args[3]?.match(/\/actions\/runners\/(\d+)\/labels$/);
      if (!match) return { status: 1, stdout: '', stderr: 'unexpected POST endpoint' };
      const id = Number(match[1]);
      const runner = state.runners.find((r) => r.id === id);
      if (!runner) return { status: 1, stdout: '', stderr: '404 Not Found' };
      const body = JSON.parse(options?.input ?? '{}') as { labels?: string[] };
      for (const name of body.labels ?? []) {
        if (!runner.labels.some((l) => l.name === name)) runner.labels.push({ name, type: 'custom' });
      }
      return { status: 0, stdout: JSON.stringify({ labels: runner.labels }), stderr: '' };
    }
    if (args[0] === 'api' && args[1] === '--method' && args[2] === 'DELETE') {
      if (args[3] === `repos/${repo}/actions/variables/${MACOS_RELEASE_RUNNER_VAR}`) {
        if (state.variableValue === null) return { status: 1, stdout: '', stderr: '404 Not Found' };
        state.variableValue = null;
        return { status: 0, stdout: '', stderr: '' };
      }
      const match = args[3]?.match(/\/actions\/runners\/(\d+)\/labels\/(.+)$/);
      if (match) {
        const id = Number(match[1]);
        const label = decodeURIComponent(match[2]);
        const runner = state.runners.find((r) => r.id === id);
        if (!runner) return { status: 1, stdout: '', stderr: '404 Not Found' };
        runner.labels = runner.labels.filter((l) => l.name !== label);
        return { status: 0, stdout: '', stderr: '' };
      }
    }
    if (args[0] === 'variable' && args[1] === 'set' && args[2] === MACOS_RELEASE_RUNNER_VAR) {
      const bodyIdx = args.indexOf('--body');
      state.variableValue = bodyIdx >= 0 ? args[bodyIdx + 1] : '';
      return { status: 0, stdout: '', stderr: '' };
    }
    return { status: 1, stdout: '', stderr: `Unhandled gh args: ${args.join(' ')}` };
  };

  return { state, execGh };
}

const armMacOnline: GitHubRunner = {
  id: 11,
  name: 'mac-studio-arm64',
  os: 'macOS',
  status: 'online',
  busy: false,
  labels: [{ name: 'self-hosted' }, { name: 'macOS' }, { name: 'ARM64' }],
};

test('status reports github-hosted when variable is unset and identifies eligible ARM64 macOS runners', () => {
  const { execGh } = createFakeGh({
    runners: [
      armMacOnline,
      { id: 12, name: 'linux-box', os: 'Linux', status: 'online', busy: false, labels: [{ name: 'self-hosted' }, { name: 'Linux' }, { name: 'X64' }] },
    ],
  });
  const status = getMacosReleaseRunnerStatus({ repo: 'gaofeng21cn/one-person-lab-app', execGh });
  assert.equal(status.mode, 'github-hosted');
  assert.equal(status.variable_value, null);
  assert.equal(status.runners[0].eligible_arm64_macos, true);
  assert.equal(status.runners[0].has_release_label, false);
  assert.equal(status.runners[1].eligible_arm64_macos, false);
});

test('enable-self-hosted adds label and repo variable, supports dry-run, and is idempotent', () => {
  const { state, execGh } = createFakeGh({ runners: [armMacOnline] });

  const dry = enableSelfHostedMacosReleaseRunner({ repo: 'gaofeng21cn/one-person-lab-app', dryRun: true, execGh });
  assert.equal(dry.changed, false);
  assert.equal(dry.planned_actions.length, 2);
  assert.equal(state.variableValue, null);
  assert.equal(state.runners[0].labels.some((l) => l.name === DEFAULT_MACOS_RELEASE_RUNNER_LABEL), false);

  const applied = enableSelfHostedMacosReleaseRunner({ repo: 'gaofeng21cn/one-person-lab-app', execGh });
  assert.equal(applied.changed, true);
  assert.equal(applied.status.mode, 'self-hosted');
  assert.equal(applied.status.variable_value, DEFAULT_MACOS_RELEASE_RUNNER_LABEL);
  assert.equal(applied.status.runners[0].has_release_label, true);

  const callsBeforeIdempotent = state.calls.length;
  const repeat = enableSelfHostedMacosReleaseRunner({ repo: 'gaofeng21cn/one-person-lab-app', execGh });
  assert.equal(repeat.changed, false);
  assert.deepEqual(repeat.planned_actions, []);
  // Only read calls should have executed (before + after status reads).
  assert.ok(state.calls.slice(callsBeforeIdempotent).every((c) => !c.args.includes('POST') && c.args[0] !== 'variable'));
});

test('enable-self-hosted fails closed when no online ARM64 macOS runner exists or multiple runners are ambiguous', () => {
  const offline = createFakeGh({
    runners: [{ ...armMacOnline, status: 'offline' }],
  });
  assert.throws(
    () => enableSelfHostedMacosReleaseRunner({ repo: 'gaofeng21cn/one-person-lab-app', execGh: offline.execGh }),
    /No online self-hosted macOS arm64 runner/,
  );

  const ambiguous = createFakeGh({
    runners: [armMacOnline, { ...armMacOnline, id: 13, name: 'mac-mini-arm64' }],
  });
  assert.throws(
    () => enableSelfHostedMacosReleaseRunner({ repo: 'gaofeng21cn/one-person-lab-app', execGh: ambiguous.execGh }),
    /Multiple online self-hosted macOS arm64 runners/,
  );

  const selected = enableSelfHostedMacosReleaseRunner({
    repo: 'gaofeng21cn/one-person-lab-app',
    runnerName: 'mac-mini-arm64',
    execGh: ambiguous.execGh,
  });
  assert.equal(selected.changed, true);
  assert.equal(selected.status.runners.find((r) => r.name === 'mac-mini-arm64')?.has_release_label, true);
  assert.equal(selected.status.runners.find((r) => r.name === 'mac-studio-arm64')?.has_release_label, false);
});

test('restore-hosted removes variable and runner label, supports dry-run, and is idempotent', () => {
  const { state, execGh } = createFakeGh({
    variableValue: DEFAULT_MACOS_RELEASE_RUNNER_LABEL,
    runners: [
      { ...armMacOnline, labels: [...armMacOnline.labels, { name: DEFAULT_MACOS_RELEASE_RUNNER_LABEL }] },
    ],
  });

  const dry = restoreHostedMacosReleaseRunner({ repo: 'gaofeng21cn/one-person-lab-app', dryRun: true, execGh });
  assert.equal(dry.changed, false);
  assert.equal(dry.planned_actions.length, 2);
  assert.equal(state.variableValue, DEFAULT_MACOS_RELEASE_RUNNER_LABEL);

  const restored = restoreHostedMacosReleaseRunner({ repo: 'gaofeng21cn/one-person-lab-app', execGh });
  assert.equal(restored.changed, true);
  assert.equal(restored.status.mode, 'github-hosted');
  assert.equal(restored.status.variable_value, null);
  assert.equal(restored.status.runners[0].has_release_label, false);

  const idempotent = restoreHostedMacosReleaseRunner({ repo: 'gaofeng21cn/one-person-lab-app', execGh });
  assert.equal(idempotent.changed, false);
  assert.deepEqual(idempotent.planned_actions, []);
});
