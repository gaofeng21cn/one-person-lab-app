#!/usr/bin/env node

import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { ownedMacReleaseRunner } from './macos-release-runner.ts';

export const DEFAULT_MACOS_RELEASE_RUNNER_LABEL = ownedMacReleaseRunner;
export const MACOS_RELEASE_RUNNER_VAR = 'OPL_MACOS_RELEASE_RUNNER';

export type GhExecResult = {
  status: number;
  stdout: string;
  stderr: string;
};

export type GhExecutor = (args: string[], options?: { input?: string }) => GhExecResult;

export type RunnerLabel = {
  name: string;
  type?: string;
};

export type GitHubRunner = {
  id: number;
  name: string;
  os: string;
  status: string;
  busy: boolean;
  labels: RunnerLabel[];
};

export type MacosReleaseRunnerStatus = {
  repository: string;
  variable_name: string;
  variable_value: string | null;
  label: string;
  mode: 'self-hosted' | 'github-hosted' | 'custom';
  runners: Array<{
    id: number;
    name: string;
    os: string;
    status: string;
    busy: boolean;
    labels: string[];
    has_release_label: boolean;
    eligible_arm64_macos: boolean;
  }>;
};

export type RunnerActionResult = {
  action: 'enable-self-hosted' | 'restore-hosted';
  repository: string;
  label: string;
  dry_run: boolean;
  changed: boolean;
  planned_actions: string[];
  status: MacosReleaseRunnerStatus;
};

export function defaultGhExecutor(args: string[], options?: { input?: string }): GhExecResult {
  try {
    const stdout = execFileSync('gh', args, {
      encoding: 'utf8',
      input: options?.input,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    return { status: 0, stdout, stderr: '' };
  } catch (error: any) {
    return {
      status: typeof error?.status === 'number' ? error.status : 1,
      stdout: String(error?.stdout ?? ''),
      stderr: String(error?.stderr ?? error?.message ?? ''),
    };
  }
}

function runGhOrThrow(execGh: GhExecutor, args: string[], options?: { input?: string }): string {
  const result = execGh(args, options);
  if (result.status !== 0) {
    const detail = (result.stderr || result.stdout || `exit ${result.status}`).trim();
    throw new Error(`gh ${args.join(' ')} failed: ${detail}`);
  }
  return result.stdout;
}

export function resolveRepository(repoArg: string | undefined, execGh: GhExecutor = defaultGhExecutor): string {
  if (repoArg?.trim()) {
    const trimmed = repoArg.trim();
    if (!/^[\w.-]+\/[\w.-]+$/.test(trimmed)) {
      throw new Error(`Invalid repository format: ${trimmed}`);
    }
    return trimmed;
  }
  const result = execGh(['repo', 'view', '--json', 'nameWithOwner', '-q', '.nameWithOwner']);
  const detected = result.status === 0 ? result.stdout.trim() : '';
  if (/^[\w.-]+\/[\w.-]+$/.test(detected)) {
    return detected;
  }
  return 'gaofeng21cn/one-person-lab-app';
}

function getRepoVariable(repo: string, name: string, execGh: GhExecutor): string | null {
  const result = execGh(['api', `repos/${repo}/actions/variables/${name}`]);
  if (result.status !== 0) {
    const combined = `${result.stderr}\n${result.stdout}`;
    if (/404|Not Found/i.test(combined)) return null;
    throw new Error(`Failed to read variable ${name}: ${combined.trim()}`);
  }
  const parsed = JSON.parse(result.stdout) as { value?: unknown };
  return typeof parsed.value === 'string' ? parsed.value : null;
}

function listRepoRunners(repo: string, execGh: GhExecutor): GitHubRunner[] {
  const raw = runGhOrThrow(execGh, ['api', '--paginate', '--slurp', `repos/${repo}/actions/runners?per_page=100`]);
  const pages = JSON.parse(raw) as Array<{ runners?: GitHubRunner[] }> | { runners?: GitHubRunner[] };
  if (Array.isArray(pages)) {
    return pages.flatMap((page) => page.runners ?? []);
  }
  return pages.runners ?? [];
}

function isArm64MacosRunner(runner: GitHubRunner): boolean {
  const os = (runner.os || '').toLowerCase();
  const labels = (runner.labels ?? []).map((l) => l.name.toLowerCase());
  const isMac = os === 'macos' || labels.includes('macos');
  const isArm64 = labels.includes('arm64');
  const isSelfHosted = labels.includes('self-hosted');
  return isMac && isArm64 && isSelfHosted;
}

export function getMacosReleaseRunnerStatus({
  repo,
  label = DEFAULT_MACOS_RELEASE_RUNNER_LABEL,
  execGh = defaultGhExecutor,
}: {
  repo: string;
  label?: string;
  execGh?: GhExecutor;
}): MacosReleaseRunnerStatus {
  const variableValue = getRepoVariable(repo, MACOS_RELEASE_RUNNER_VAR, execGh);
  const rawRunners = listRepoRunners(repo, execGh);
  const runners = rawRunners.map((runner) => {
    const labelNames = (runner.labels ?? []).map((entry) => entry.name);
    return {
      id: runner.id,
      name: runner.name,
      os: runner.os,
      status: runner.status,
      busy: Boolean(runner.busy),
      labels: labelNames,
      has_release_label: labelNames.includes(label),
      eligible_arm64_macos: isArm64MacosRunner(runner),
    };
  });
  const mode: MacosReleaseRunnerStatus['mode'] =
    variableValue === null || variableValue.trim() === ''
      ? 'github-hosted'
      : variableValue === label
        ? 'self-hosted'
        : 'custom';
  return {
    repository: repo,
    variable_name: MACOS_RELEASE_RUNNER_VAR,
    variable_value: variableValue,
    label,
    mode,
    runners,
  };
}

export function enableSelfHostedMacosReleaseRunner({
  repo,
  runnerName,
  label = DEFAULT_MACOS_RELEASE_RUNNER_LABEL,
  dryRun = false,
  execGh = defaultGhExecutor,
}: {
  repo: string;
  runnerName?: string;
  label?: string;
  dryRun?: boolean;
  execGh?: GhExecutor;
}): RunnerActionResult {
  const before = getMacosReleaseRunnerStatus({ repo, label, execGh });
  const candidates = before.runners.filter((runner) => {
    if (!runner.eligible_arm64_macos || runner.status !== 'online') return false;
    if (runnerName && runner.name !== runnerName) return false;
    return true;
  });
  if (candidates.length === 0) {
    const qualifier = runnerName ? ` named "${runnerName}"` : '';
    throw new Error(`No online self-hosted macOS arm64 runner${qualifier} found in ${repo}.`);
  }
  if (candidates.length > 1) {
    throw new Error(
      `Multiple online self-hosted macOS arm64 runners found (${candidates.map((c) => c.name).join(', ')}); pass --runner <name> to select one.`,
    );
  }
  const target = candidates[0];
  const plannedActions: string[] = [];

  if (!target.has_release_label) {
    plannedActions.push(`add label ${label} to runner ${target.name} (id=${target.id})`);
    if (!dryRun) {
      runGhOrThrow(
        execGh,
        ['api', '--method', 'POST', `repos/${repo}/actions/runners/${target.id}/labels`, '--input', '-'],
        { input: JSON.stringify({ labels: [label] }) },
      );
    }
  }
  if (before.variable_value !== label) {
    plannedActions.push(`set repository variable ${MACOS_RELEASE_RUNNER_VAR}=${label}`);
    if (!dryRun) {
      runGhOrThrow(execGh, ['variable', 'set', MACOS_RELEASE_RUNNER_VAR, '--repo', repo, '--body', label]);
    }
  }

  const after = dryRun ? before : getMacosReleaseRunnerStatus({ repo, label, execGh });
  return {
    action: 'enable-self-hosted',
    repository: repo,
    label,
    dry_run: dryRun,
    changed: plannedActions.length > 0 && !dryRun,
    planned_actions: plannedActions,
    status: after,
  };
}

export function restoreHostedMacosReleaseRunner({
  repo,
  label = DEFAULT_MACOS_RELEASE_RUNNER_LABEL,
  dryRun = false,
  execGh = defaultGhExecutor,
}: {
  repo: string;
  label?: string;
  dryRun?: boolean;
  execGh?: GhExecutor;
}): RunnerActionResult {
  const before = getMacosReleaseRunnerStatus({ repo, label, execGh });
  const plannedActions: string[] = [];

  if (before.variable_value !== null) {
    plannedActions.push(`delete repository variable ${MACOS_RELEASE_RUNNER_VAR}`);
    if (!dryRun) {
      const del = execGh(['api', '--method', 'DELETE', `repos/${repo}/actions/variables/${MACOS_RELEASE_RUNNER_VAR}`]);
      if (del.status !== 0 && !/404|Not Found/i.test(`${del.stderr}\n${del.stdout}`)) {
        throw new Error(`Failed to delete ${MACOS_RELEASE_RUNNER_VAR}: ${(del.stderr || del.stdout).trim()}`);
      }
    }
  }

  for (const runner of before.runners) {
    if (!runner.has_release_label) continue;
    plannedActions.push(`remove label ${label} from runner ${runner.name} (id=${runner.id})`);
    if (!dryRun) {
      const del = execGh([
        'api',
        '--method',
        'DELETE',
        `repos/${repo}/actions/runners/${runner.id}/labels/${encodeURIComponent(label)}`,
      ]);
      if (del.status !== 0 && !/404|Not Found/i.test(`${del.stderr}\n${del.stdout}`)) {
        throw new Error(`Failed to remove label ${label} from ${runner.name}: ${(del.stderr || del.stdout).trim()}`);
      }
    }
  }

  const after = dryRun ? before : getMacosReleaseRunnerStatus({ repo, label, execGh });
  return {
    action: 'restore-hosted',
    repository: repo,
    label,
    dry_run: dryRun,
    changed: plannedActions.length > 0 && !dryRun,
    planned_actions: plannedActions,
    status: after,
  };
}

function main() {
  const { positionals, values } = parseArgs({
    args: process.argv.slice(2),
    allowPositionals: true,
    strict: true,
    options: {
      repo: { type: 'string' },
      runner: { type: 'string' },
      label: { type: 'string', default: DEFAULT_MACOS_RELEASE_RUNNER_LABEL },
      'dry-run': { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
    },
  });
  const command = positionals[0];
  if (!command || !['status', 'enable-self-hosted', 'restore-hosted'].includes(command)) {
    throw new Error(
      'Usage: toggle-macos-release-runner.ts <status|enable-self-hosted|restore-hosted> [--repo <owner/repo>] [--runner <name>] [--label <label>] [--dry-run] [--json]',
    );
  }
  const repo = resolveRepository(values.repo);
  const label = values.label || DEFAULT_MACOS_RELEASE_RUNNER_LABEL;
  let output: MacosReleaseRunnerStatus | RunnerActionResult;
  if (command === 'status') {
    output = getMacosReleaseRunnerStatus({ repo, label });
  } else if (command === 'enable-self-hosted') {
    output = enableSelfHostedMacosReleaseRunner({
      repo,
      runnerName: values.runner,
      label,
      dryRun: Boolean(values['dry-run']),
    });
  } else {
    output = restoreHostedMacosReleaseRunner({
      repo,
      label,
      dryRun: Boolean(values['dry-run']),
    });
  }

  if (values.json) {
    process.stdout.write(`${JSON.stringify(output, null, 2)}\n`);
    return;
  }
  const status = 'status' in output ? output.status : output;
  process.stdout.write(
    `Repository: ${status.repository}\nMode: ${status.mode} (${status.variable_name}=${status.variable_value ?? '<unset>'})\n`,
  );
  if ('planned_actions' in output) {
    process.stdout.write(
      `Action: ${output.action} (dry_run=${output.dry_run}, changed=${output.changed})\n` +
        (output.planned_actions.length ? output.planned_actions.map((a) => `  - ${a}`).join('\n') + '\n' : '  - no changes needed\n'),
    );
  }
  for (const runner of status.runners) {
    process.stdout.write(
      `Runner ${runner.name} (id=${runner.id}): os=${runner.os} status=${runner.status} busy=${runner.busy} labels=[${runner.labels.join(', ')}]\n`,
    );
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
