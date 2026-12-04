#!/usr/bin/env node

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const defaultAppRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const supportedShells = ['opl-studio'] as const;

export type GuiShellId = (typeof supportedShells)[number];
export type GuiLaunchMode = 'packaged' | 'dev';

export type GuiLauncherArgs = {
  shell?: GuiShellId;
  candidate: boolean;
  mode?: GuiLaunchMode;
  rebuild: boolean;
  plan: boolean;
  workspace?: string;
  allowActions: boolean;
};

export type RuntimeExecutableIdentity = {
  schema: 'app_runtime_executable_identity.v1';
  opl_path: string;
  opl_version: string;
  codex_path: string;
  codex_version: string;
  agy_path?: string | null;
  agy_version?: string | null;
  runtime_cohort_ref: string;
};

type LaunchProfile = {
  supported_modes: GuiLaunchMode[];
  bundle_id: string;
  bundle_relative_paths: Record<string, string>;
  package_command?: string[];
};

type ShellCandidateRegistry = {
  interactive_launcher_policy: {
    selectable_shells: string[];
    selection_mutates_release_adoption: boolean;
    candidate_launch_implies_adoption: boolean;
    launch_profiles: Record<string, LaunchProfile>;
  };
};

type ActiveShellAdapter = {
  active_shell: string;
};

export type GuiLaunchPlan = {
  status: 'gui_launch_planned';
  shell: GuiShellId;
  mode: GuiLaunchMode;
  shell_root: string | null;
  app_path: string | null;
  bundle_id: string;
  bundle_identity_isolated: boolean;
  build_required: boolean;
  rebuild_requested: boolean;
  workspace: string | null;
  candidate_actions: 'not_applicable' | 'dry_run_only' | 'explicitly_allowed';
  runtime_identity: RuntimeExecutableIdentity;
  package_command: { executable: string; args: string[]; cwd: string } | null;
  command: { executable: string; args: string[]; cwd: string };
  release_adoption_changed: false;
  updater_channel_changed: false;
};

export type GuiLauncherResult = Omit<GuiLaunchPlan, 'status'> & {
  status: 'gui_launch_planned' | 'gui_launched';
};

function readJson<T>(filePath: string): T {
  return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T;
}

function assertGuiShell(value: string): asserts value is GuiShellId {
  if (!supportedShells.includes(value as GuiShellId)) {
    throw new Error(`Unsupported GUI shell ${JSON.stringify(value)}; expected ${supportedShells.join(' or ')}`);
  }
}

function assertLaunchMode(value: string): asserts value is GuiLaunchMode {
  if (value !== 'packaged' && value !== 'dev') {
    throw new Error(`Unsupported GUI launch mode ${JSON.stringify(value)}; expected packaged or dev`);
  }
}

export function parseGuiLauncherArgs(argv: string[]): GuiLauncherArgs {
  const { values } = parseArgs({
    args: argv,
    options: {
      shell: { type: 'string' },
      candidate: { type: 'boolean', default: false },
      mode: { type: 'string' },
      rebuild: { type: 'boolean', default: false },
      plan: { type: 'boolean', default: false },
      workspace: { type: 'string' },
      'allow-actions': { type: 'boolean', default: false },
    },
    allowPositionals: false,
    strict: true,
  });

  if (values.shell !== undefined) assertGuiShell(values.shell);
  if (values.mode !== undefined) assertLaunchMode(values.mode);
  if (!values.candidate && (values.rebuild || values.workspace !== undefined || values['allow-actions'])) {
    throw new Error('--rebuild, --workspace and --allow-actions require --candidate');
  }
  if (values.candidate && values.mode === 'dev') {
    throw new Error('--candidate requires packaged mode');
  }
  return {
    shell: values.shell,
    candidate: values.candidate,
    mode: values.mode,
    rebuild: values.rebuild,
    plan: values.plan,
    workspace: values.workspace,
    allowActions: values['allow-actions'],
  };
}

function executableCandidates(name: string, env: NodeJS.ProcessEnv): string[] {
  if (path.isAbsolute(name)) return [name];
  return (env.PATH ?? '')
    .split(path.delimiter)
    .filter(Boolean)
    .map((entry) => path.join(entry, name));
}

export function resolveExecutable(name: string, env: NodeJS.ProcessEnv): string {
  for (const candidate of executableCandidates(name, env)) {
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      return path.resolve(candidate);
    } catch {
      // Continue through PATH until an executable candidate is found.
    }
  }
  throw new Error(`Unable to resolve executable ${name} from PATH`);
}

function readOplPackageVersion(executable: string): string | null {
  let current = path.dirname(fs.realpathSync(executable));
  while (true) {
    const packagePath = path.join(current, 'package.json');
    if (fs.existsSync(packagePath)) {
      const packageJson = readJson<{ name?: string; version?: string }>(packagePath);
      if (packageJson.name === 'opl-framework' && packageJson.version) {
        return `${packageJson.name} ${packageJson.version}`;
      }
    }
    const parent = path.dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

function readExecutableVersion(executable: string, env: NodeJS.ProcessEnv): string {
  const result = spawnSync(executable, ['--version'], { encoding: 'utf8', env });
  if (result.status !== 0) {
    throw new Error(`Unable to read ${executable} version: ${(result.stderr || result.stdout).trim()}`);
  }
  const version = result.stdout.trim() || result.stderr.trim();
  if (!version) throw new Error(`Executable ${executable} returned an empty version`);
  return version.split(/\r?\n/, 1)[0];
}

function resolveOptionalAgyExecutable(env: NodeJS.ProcessEnv, explicitCommand?: string): string | null {
  const override = explicitCommand?.trim() || env.OPL_AGY_BIN?.trim();
  if (override) {
    try {
      fs.accessSync(override, fs.constants.X_OK);
      return path.resolve(override);
    } catch {
      return null;
    }
  }
  for (const candidate of executableCandidates('agy', env)) {
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      return path.resolve(candidate);
    } catch {
      // Optional backend CLI: fail open when absent from PATH.
    }
  }
  return null;
}

export function resolveGuiRuntimeIdentity(options: {
  env?: NodeJS.ProcessEnv;
  oplCommand?: string;
  codexCommand?: string;
  agyCommand?: string;
} = {}): RuntimeExecutableIdentity {
  const env = options.env ?? process.env;
  const oplPath = resolveExecutable(options.oplCommand ?? 'opl', env);
  const codexPath = resolveExecutable(options.codexCommand ?? 'codex', env);
  const oplVersion = readOplPackageVersion(oplPath) ?? readExecutableVersion(oplPath, env);
  const codexVersion = readExecutableVersion(codexPath, env);
  const agyPath = resolveOptionalAgyExecutable(env, options.agyCommand);
  let agyVersion: string | null = null;
  if (agyPath) {
    try {
      agyVersion = readExecutableVersion(agyPath, env);
    } catch {
      agyVersion = null;
    }
  }
  const cohortPayload = JSON.stringify({
    opl_path: oplPath,
    opl_version: oplVersion,
    codex_path: codexPath,
    codex_version: codexVersion,
    ...(agyPath ? { agy_path: agyPath, agy_version: agyVersion } : {}),
  });
  const cohortHash = crypto.createHash('sha256').update(cohortPayload).digest('hex');
  return {
    schema: 'app_runtime_executable_identity.v1',
    opl_path: oplPath,
    opl_version: oplVersion,
    codex_path: codexPath,
    codex_version: codexVersion,
    agy_path: agyPath,
    agy_version: agyVersion,
    runtime_cohort_ref: `sha256:${cohortHash}`,
  };
}

export function buildNativeCandidateOpenArgs(options: {
  appPath: string;
  runtimeIdentity: RuntimeExecutableIdentity;
  workspace: string;
  allowActions: boolean;
  env?: NodeJS.ProcessEnv;
}): string[] {
  const env = options.env ?? process.env;
  const injectedEnvironment: Record<string, string> = {
    PATH: env.PATH ?? '',
    OPL_APP_OPL_BIN: options.runtimeIdentity.opl_path,
    OPL_CODEX_BIN: options.runtimeIdentity.codex_path,
    ...(options.runtimeIdentity.agy_path ? { OPL_AGY_BIN: options.runtimeIdentity.agy_path } : {}),
    OPL_NATIVE_WORKBENCH_CODEX_CWD: options.workspace,
    OPL_NATIVE_WORKBENCH_READ_ONLY: options.allowActions ? '0' : '1',
    OPL_APP_RUNTIME_IDENTITY_JSON: JSON.stringify(options.runtimeIdentity),
  };
  return [
    options.appPath,
    ...Object.entries(injectedEnvironment).flatMap(([name, value]) => ['--env', `${name}=${value}`]),
  ];
}

function resolveShellRoot(appRoot: string, shell: GuiShellId, env: NodeJS.ProcessEnv): string | null {
  const override = env.OPL_APP_SHELL_ROOT?.trim();
  if (override) return path.resolve(override);
  const localRoot = path.join(appRoot, 'shells', shell);
  const siblingRoot = path.resolve(appRoot, '..', 'opl-studio');
  for (const candidate of [localRoot, siblingRoot]) {
    if (fs.existsSync(path.join(candidate, 'package.json'))) return candidate;
  }
  return null;
}

function validateLauncherContracts(
  registry: ShellCandidateRegistry,
  activeAdapter: ActiveShellAdapter,
): LaunchProfile {
  if (registry.interactive_launcher_policy.selectable_shells.join(',') !== supportedShells.join(',')) {
    throw new Error('Launcher contract selectable_shells must contain only opl-studio');
  }
  if (
    registry.interactive_launcher_policy.selection_mutates_release_adoption ||
    registry.interactive_launcher_policy.candidate_launch_implies_adoption
  ) {
    throw new Error('Launcher contract must keep local selection separate from release adoption');
  }
  assertGuiShell(activeAdapter.active_shell);
  const profile = registry.interactive_launcher_policy.launch_profiles['opl-studio'];
  if (!profile) throw new Error('Launcher contract is missing the opl-studio launch profile');
  return profile;
}

function resolveWorkspace(workspace: string | undefined): string {
  const resolved = path.resolve(workspace ?? process.cwd());
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
    throw new Error(`GUI workspace is not a directory: ${resolved}`);
  }
  return resolved;
}

export function createGuiLaunchPlan(options: {
  args: GuiLauncherArgs;
  appRoot?: string;
  env?: NodeJS.ProcessEnv;
  installedAppPath?: string;
  arch?: NodeJS.Architecture;
}): GuiLaunchPlan {
  const appRoot = path.resolve(options.appRoot ?? defaultAppRoot);
  const env = options.env ?? process.env;
  const args = options.args;
  const activeAdapter = readJson<ShellCandidateRegistry & ActiveShellAdapter>(
    path.join(appRoot, 'contracts/app-shell-adapter.json'),
  );
  const candidateProfile = validateLauncherContracts(activeAdapter, activeAdapter);
  const shell = args.shell ?? activeAdapter.active_shell;
  assertGuiShell(shell);
  const mode = args.mode ?? 'packaged';
  const shellRoot = resolveShellRoot(appRoot, shell, env);
  const runtimeIdentity = resolveGuiRuntimeIdentity({ env });
  const plan: GuiLaunchPlan = {
    status: 'gui_launch_planned',
    shell,
    mode,
    shell_root: shellRoot,
    app_path: null,
    bundle_id: 'cn.onepersonlab.opl',
    bundle_identity_isolated: false,
    build_required: false,
    rebuild_requested: args.rebuild,
    workspace: null,
    candidate_actions: 'not_applicable',
    runtime_identity: runtimeIdentity,
    package_command: null,
    command: { executable: '/usr/bin/open', args: [], cwd: appRoot },
    release_adoption_changed: false,
    updater_channel_changed: false,
  };

  if (args.candidate) {
    if (!shellRoot) throw new Error(`Missing ${shell} checkout for local candidate testing`);
    const relativePath = candidateProfile.bundle_relative_paths[options.arch ?? process.arch];
    if (!relativePath || !candidateProfile.package_command || !candidateProfile.supported_modes.includes(mode)) {
      throw new Error('The local candidate requires a supported macOS package profile');
    }
    const appPath = path.join(shellRoot, relativePath);
    const workspace = resolveWorkspace(args.workspace);
    const [executable, ...packageArgs] = candidateProfile.package_command;
    const openArgs = buildNativeCandidateOpenArgs({ appPath, runtimeIdentity, workspace, allowActions: args.allowActions, env });
    return {
      ...plan,
      app_path: appPath,
      bundle_id: candidateProfile.bundle_id,
      bundle_identity_isolated: true,
      build_required: args.rebuild || !fs.existsSync(appPath),
      workspace,
      candidate_actions: args.allowActions ? 'explicitly_allowed' : 'dry_run_only',
      package_command: { executable, args: packageArgs, cwd: shellRoot },
      command: { executable: '/usr/bin/open', args: openArgs, cwd: shellRoot },
    };
  }

  if (mode === 'dev') {
    if (!shellRoot) throw new Error(`Missing ${shell} checkout for dev launch`);
    return { ...plan, command: { executable: 'npm', args: ['run', 'dev:desktop'], cwd: shellRoot } };
  }

  const appPath = options.installedAppPath ?? '/Applications/One Person Lab.app';
  if (!fs.existsSync(appPath)) throw new Error(`One Person Lab is not installed at ${appPath}`);
  return { ...plan, app_path: appPath, command: { ...plan.command, args: [appPath] } };
}

function runChecked(command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv, label: string): void {
  const result = spawnSync(command, args, { cwd, env, encoding: 'utf8', stdio: 'inherit' });
  if (result.status !== 0) throw new Error(`${label} failed with exit code ${result.status ?? 'unknown'}`);
}

function readAppBundleIdentifier(appPath: string): string {
  const plistPath = path.join(appPath, 'Contents', 'Info.plist');
  if (!fs.existsSync(plistPath)) throw new Error(`App bundle is missing Info.plist: ${appPath}`);
  const result = spawnSync('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleIdentifier', plistPath], {
    encoding: 'utf8',
  });
  const stdout = result.stdout ?? '';
  const stderr = result.stderr ?? '';
  const bundleId = stdout.trim();
  if (result.status !== 0 || !bundleId) {
    const detail = stderr.trim() || stdout.trim() || result.error?.message || `exit ${result.status ?? 'unknown'}`;
    throw new Error(`Unable to read CFBundleIdentifier from ${appPath}: ${detail}`);
  }
  return bundleId;
}

export function executeGuiLaunchPlan(plan: GuiLaunchPlan, env: NodeJS.ProcessEnv = process.env, appRoot = defaultAppRoot): void {
  if (plan.build_required) {
    if (!plan.package_command) {
      throw new Error(`No candidate package command is declared for ${plan.shell}`);
    }
    runChecked(
      plan.package_command.executable,
      plan.package_command.args,
      plan.package_command.cwd,
      { ...env, OPL_APP_REPO_ROOT: path.resolve(appRoot) },
      `${plan.shell} package`,
    );
  }
  if (plan.app_path && readAppBundleIdentifier(plan.app_path) !== plan.bundle_id) {
    throw new Error(`Unexpected bundle identifier at ${plan.app_path}; expected ${plan.bundle_id}`);
  }
  runChecked(plan.command.executable, plan.command.args, plan.command.cwd, env, `${plan.shell} launch`);
}

export function runGuiLauncher(argv: string[], options: {
  appRoot?: string;
  env?: NodeJS.ProcessEnv;
} = {}): GuiLauncherResult {
  const args = parseGuiLauncherArgs(argv);
  const plan = createGuiLaunchPlan({ args, appRoot: options.appRoot, env: options.env });
  if (!args.plan) executeGuiLaunchPlan(plan, options.env, options.appRoot);
  return { ...plan, status: args.plan ? 'gui_launch_planned' : 'gui_launched' };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const result = runGuiLauncher(process.argv.slice(2));
    console.log(JSON.stringify(result, null, 2));
  } catch (error) {
    console.error(JSON.stringify({
      status: 'gui_launch_blocked',
      error: error instanceof Error ? error.message : String(error),
      release_adoption_changed: false,
      updater_channel_changed: false,
    }, null, 2));
    process.exitCode = 1;
  }
}
