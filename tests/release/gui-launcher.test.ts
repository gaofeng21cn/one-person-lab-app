import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  buildNativeCandidateOpenArgs,
  createGuiLaunchPlan,
  parseGuiLauncherArgs,
  resolveGuiRuntimeIdentity,
} from "../../scripts/gui-launcher.ts";

function fakeRuntimePath(): { binDir: string; env: NodeJS.ProcessEnv; cleanup: () => void } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "opl-gui-launcher-"));
  const binDir = path.join(root, "bin");
  fs.mkdirSync(binDir);
  for (const [name, version] of [
    ["opl", "opl-framework 9.8.7"],
    ["codex", "codex-cli 6.5.4"],
  ] as const) {
    const executable = path.join(binDir, name);
    fs.writeFileSync(executable, `#!/bin/sh\nprintf '%s\\n' '${version}'\n`, { mode: 0o755 });
  }
  const env = { ...process.env, PATH: `${binDir}${path.delimiter}${process.env.PATH ?? ""}` };
  delete env.OPL_APP_SHELL_ROOT;
  return {
    binDir,
    env,
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}

function fakeAppRoot(): { appRoot: string; cleanup: () => void } {
  const appRoot = fs.mkdtempSync(path.join(os.tmpdir(), "opl-gui-launcher-app-"));
  const contractsDir = path.join(appRoot, "contracts");
  fs.mkdirSync(contractsDir);
  for (const name of ["app-shell-adapter.json"]) {
    fs.copyFileSync(path.join(process.cwd(), "contracts", name), path.join(contractsDir, name));
  }
  const nativeRoot = path.join(appRoot, "shells", "opl-studio");
  fs.mkdirSync(nativeRoot, { recursive: true });
  fs.writeFileSync(path.join(nativeRoot, "package.json"), '{"private":true}\n');
  return {
    appRoot,
    cleanup: () => fs.rmSync(appRoot, { recursive: true, force: true }),
  };
}

test("GUI launcher parses the explicit candidate safety controls", () => {
  assert.deepEqual(
    parseGuiLauncherArgs([
      "--shell",
      "opl-studio",
      "--candidate",
      "--mode",
      "packaged",
      "--rebuild",
      "--plan",
      "--workspace",
      "/tmp",
      "--allow-actions",
    ]),
    {
      shell: "opl-studio",
      candidate: true,
      mode: "packaged",
      rebuild: true,
      plan: true,
      workspace: "/tmp",
      allowActions: true,
    },
  );
  assert.throws(() => parseGuiLauncherArgs(["--shell", "removed-shell"]), /Unsupported GUI shell/);
  assert.throws(() => parseGuiLauncherArgs(["--shell", "opl-studio", "--rebuild"]), /require --candidate/);
  assert.throws(() => parseGuiLauncherArgs(["--candidate", "--mode", "dev"]), /requires packaged mode/);
});

test("GUI Runtime resolver returns absolute executable identity and a stable cohort ref", () => {
  const fixture = fakeRuntimePath();
  try {
    const first = resolveGuiRuntimeIdentity({ env: fixture.env });
    const second = resolveGuiRuntimeIdentity({ env: fixture.env });
    assert.equal(first.opl_path, path.join(fixture.binDir, "opl"));
    assert.equal(first.opl_version, "opl-framework 9.8.7");
    assert.equal(first.codex_path, path.join(fixture.binDir, "codex"));
    assert.equal(first.codex_version, "codex-cli 6.5.4");
    assert.match(first.runtime_cohort_ref, /^sha256:[a-f0-9]{64}$/);
    assert.equal(first.runtime_cohort_ref, second.runtime_cohort_ref);
  } finally {
    fixture.cleanup();
  }
});

test("OPL Studio candidate open args preserve one instance and default to read-only actions", () => {
  const fixture = fakeRuntimePath();
  try {
    const identity = resolveGuiRuntimeIdentity({ env: fixture.env });
    const args = buildNativeCandidateOpenArgs({
      appPath: "/tmp/Native Candidate.app",
      runtimeIdentity: identity,
      workspace: "/tmp/workspace",
      allowActions: false,
      env: fixture.env,
    });
    assert.equal(args.includes("-n"), false);
    assert.equal(args.includes("--new"), false);
    assert(args.includes("OPL_NATIVE_WORKBENCH_READ_ONLY=1"));
    assert(args.includes(`OPL_APP_OPL_BIN=${identity.opl_path}`));
    assert(args.includes(`OPL_CODEX_BIN=${identity.codex_path}`));
    assert(args.includes("OPL_NATIVE_WORKBENCH_CODEX_CWD=/tmp/workspace"));
    assert(args.some((entry) => entry.startsWith("OPL_APP_RUNTIME_IDENTITY_JSON=")));
  } finally {
    fixture.cleanup();
  }
});

test("Naming the DSH implementation opens the same installed App as the default launcher", () => {
  const fixture = fakeRuntimePath();
  const appFixture = fakeAppRoot();
  try {
    const installedAppPath = path.join(appFixture.appRoot, "One Person Lab.app");
    fs.mkdirSync(installedAppPath);
    const options = { appRoot: appFixture.appRoot, env: fixture.env, installedAppPath };
    const defaultPlan = createGuiLaunchPlan({ ...options, args: parseGuiLauncherArgs(["--plan"]) });
    const explicitPlan = createGuiLaunchPlan({
      ...options,
      args: parseGuiLauncherArgs(["--shell", "opl-studio", "--plan"]),
    });
    assert.deepEqual(explicitPlan, defaultPlan);
    assert.deepEqual(explicitPlan.command.args, [installedAppPath]);
    assert.equal(explicitPlan.bundle_id, "cn.onepersonlab.opl");
    assert.equal(explicitPlan.bundle_identity_isolated, false);
    assert.equal(explicitPlan.candidate_actions, "not_applicable");
    assert.equal(explicitPlan.build_required, false);
  } finally {
    appFixture.cleanup();
    fixture.cleanup();
  }
});

test("Candidate plan remains launch-scoped and cannot mutate release adoption", () => {
  const fixture = fakeRuntimePath();
  const appFixture = fakeAppRoot();
  try {
    const plan = createGuiLaunchPlan({
      args: parseGuiLauncherArgs(["--candidate", "--rebuild", "--plan"]),
      appRoot: appFixture.appRoot,
      env: fixture.env,
      arch: "arm64",
    });
    assert.equal(plan.shell, "opl-studio");
    assert.equal(plan.bundle_identity_isolated, true);
    assert.equal(plan.candidate_actions, "dry_run_only");
    assert.equal(plan.release_adoption_changed, false);
    assert.equal(plan.updater_channel_changed, false);
    assert.equal(
      plan.app_path,
      path.join(appFixture.appRoot, "shells", "opl-studio", "out", "mac-arm64", "One Person Lab Preview.app"),
    );
    assert.deepEqual(plan.package_command, {
      executable: "npm",
      args: ["run", "package"],
      cwd: path.join(appFixture.appRoot, "shells", "opl-studio"),
    });
    assert.equal(plan.command.executable, "/usr/bin/open");
    assert.equal(plan.command.args[0], plan.app_path);
    assert.equal(plan.command.args.includes("-n"), false);
    const intelPlan = createGuiLaunchPlan({
      args: parseGuiLauncherArgs(["--candidate", "--plan"]),
      appRoot: appFixture.appRoot,
      env: fixture.env,
      arch: "x64",
    });
    assert.equal(
      intelPlan.app_path,
      path.join(appFixture.appRoot, "shells", "opl-studio", "out", "mac", "One Person Lab Preview.app"),
    );
  } finally {
    appFixture.cleanup();
    fixture.cleanup();
  }
});
