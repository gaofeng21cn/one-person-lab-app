import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { parse as parseYaml } from 'yaml';
import { validateWorkflows } from '../../scripts/validate-workflows.ts';

const appRoot = path.resolve(import.meta.dirname, '../..');

test('repository ships exactly the 5 flat workflows and all local references are valid', () => {
  const issues = validateWorkflows(appRoot);
  assert.deepEqual(issues, []);
});

test('.opl-release.json lanes match actual flat workflow files and run-name patterns', () => {
  const config = JSON.parse(fs.readFileSync(path.join(appRoot, '.opl-release.json'), 'utf8'));
  const laneNames = config.lanes.map((lane: any) => lane.lane);
  assert.deepEqual(laneNames, ['nightly', 'stable', 'stable-full', 'android']);

  const stableWf = parseYaml(fs.readFileSync(path.join(appRoot, '.github/workflows/release-stable.yml'), 'utf8')) as any;
  assert.equal(typeof stableWf['run-name'], 'string');
  const stableLane = config.lanes.find((l: any) => l.lane === 'stable');
  const fullLane = config.lanes.find((l: any) => l.lane === 'stable-full');
  assert.match('OPL Stable Release 26.12.4 [targets:all]', new RegExp(stableLane.title_pattern));
  assert.match('OPL Stable Release 26.12.4 [targets:standard]', new RegExp(stableLane.title_pattern));
  assert.match('OPL Stable Release 26.12.4 [targets:macos-standard]', new RegExp(stableLane.title_pattern));
  assert.match('OPL Stable Release 26.12.4 [targets:android]', new RegExp(stableLane.title_pattern));
  assert.match('OPL Stable Release 26.12.4 [targets:linux-full]', new RegExp(stableLane.title_pattern));
  assert.match('OPL Stable Release 26.12.4 [targets:windows-full]', new RegExp(stableLane.title_pattern));
  assert.match('OPL Stable Release 26.12.4 [targets:wsl-base]', new RegExp(stableLane.title_pattern));
  assert.match('OPL Stable Release 26.12.4 [targets:all]', new RegExp(fullLane.title_pattern));
  assert.match('OPL Stable Release 26.12.4 [targets:full]', new RegExp(fullLane.title_pattern));
  assert.match('OPL Stable Release 26.12.4 [targets:macos-full]', new RegExp(fullLane.title_pattern));
  assert.match('OPL Stable Release 26.12.4 [targets:linux-full]', new RegExp(fullLane.title_pattern));
  assert.match('OPL Stable Release 26.12.4 [targets:windows-full]', new RegExp(fullLane.title_pattern));
  assert.equal(stableWf.on.workflow_dispatch.inputs.targets.options.includes('macos-full'), true);
});

test('validateWorkflows rejects Bash 4+ case-modification expansions incompatible with macOS /bin/bash 3.2', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-bash32-check-'));
  try {
    fs.mkdirSync(path.join(tmpDir, '.github', 'workflows'), { recursive: true });
    fs.copyFileSync(path.join(appRoot, '.opl-release.json'), path.join(tmpDir, '.opl-release.json'));
    for (const name of ['ci.yml', 'release-nightly.yml', 'release-webui.yml', 'release-android.yml', 'cleanup-pr-caches.yml', 'dependabot-auto-merge.yml']) {
      fs.writeFileSync(path.join(tmpDir, '.github', 'workflows', name), 'name: stub\non: workflow_dispatch\njobs: {}\n');
    }
    fs.writeFileSync(
      path.join(tmpDir, '.github', 'workflows', 'release-stable.yml'),
      [
        'name: stub',
        'on: workflow_dispatch',
        'jobs:',
        '  build-full:',
        '    runs-on: macos-15',
        '    steps:',
        '      - name: Bad bash4 upper',
        '        run: echo "OPL_FULL_${tool^^}_BIN=/tmp/xberg" >> "$GITHUB_ENV"',
        '',
      ].join('\n'),
    );
    const issues = validateWorkflows(tmpDir);
    assert.equal(issues.length, 1);
    assert.match(issues[0]!.message, /Bash 4\+ case expansion/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('release workflows unlock parallel WebUI/Android prebuilds, scoped concurrency, cache, and reusable VM attestation', () => {
  const stableWf = parseYaml(fs.readFileSync(path.join(appRoot, '.github/workflows/release-stable.yml'), 'utf8')) as any;
  const androidWf = parseYaml(fs.readFileSync(path.join(appRoot, '.github/workflows/release-android.yml'), 'utf8')) as any;
  const ciWf = parseYaml(fs.readFileSync(path.join(appRoot, '.github/workflows/ci.yml'), 'utf8')) as any;
  const setupDepsAction = parseYaml(fs.readFileSync(path.join(appRoot, '.github/actions/setup-active-shell-deps/action.yml'), 'utf8')) as any;

  assert.match(String(stableWf.concurrency.group), /inputs\.targets/);
  assert.deepEqual(stableWf.jobs.webui.needs, ['prepare']);
  assert.deepEqual(stableWf.jobs['build-android-early'].needs, ['prepare']);
  assert.deepEqual(stableWf.jobs['publish-standard'].needs, ['prepare', 'build-macos-standard', 'vm-smoke-standard']);
  assert.deepEqual(stableWf.jobs['publish-homebrew-standard'].needs, ['prepare', 'publish-standard']);
  assert.deepEqual(stableWf.jobs['publish-homebrew'].needs, ['prepare', 'publish-standard', 'publish-homebrew-standard', 'publish-full']);
  assert.deepEqual(stableWf.jobs['build-full'].needs, ['prepare', 'build-macos-standard']);
  assert.deepEqual(stableWf.jobs.android.needs, ['prepare', 'publish-standard', 'build-android-early']);
  assert.match(String(stableWf.jobs.android.with.prebuilt_in_current_run), /build-android-early/);
  assert.doesNotMatch(String(stableWf.jobs['build-android-early'].if), /publish_release/);
  assert.match(String(stableWf.jobs.android.if), /inputs\.publish_release != false/);
  assert.ok(androidWf.on.workflow_call.inputs.prebuilt_in_current_run);
  assert.match(String(androidWf.concurrency.group), /inputs\.version/);

  const vmStep = stableWf.jobs['vm-smoke-standard'].steps.find(
    (s: any) => s.name === 'Verify live in-VM 7-Surface UI Walkthrough Atlas (Standard)',
  );
  assert.match(String(vmStep?.run), /standard-clean-vm-qualification\.json/);
  assert.match(String(vmStep?.run), /dsh_composition_id/);

  const pubStdStep = stableWf.jobs['publish-standard'].steps.find(
    (s: any) => s.name === 'Create or update GitHub Release and upload Standard manifests',
  );
  assert.match(String(pubStdStep?.run), /clean_vm_ui_qualification/);

  const restoreStep = setupDepsAction.runs.steps.find((s: any) => s.id === 'restore-shell-install-cache');
  assert.ok(restoreStep);
  assert.doesNotMatch(String(restoreStep.if), /github\.event_name == 'push'/);
  assert.match(String(restoreStep.with.path), /electron/);

  const depStep = ciWf.jobs['release-tests'].steps.find(
    (s: any) => s.name === 'Verify four-platform build dependency resolution',
  );
  assert.ok(depStep);
  assert.ok(depStep.env?.GH_TOKEN);
  assert.match(String(depStep.run), /linux arm64/);
});

test('release workflows split Standard DMG from updater zip, slim smoke downloads, and skip binary recompression', () => {
  const stableWf = parseYaml(fs.readFileSync(path.join(appRoot, '.github/workflows/release-stable.yml'), 'utf8')) as any;
  const androidWf = parseYaml(fs.readFileSync(path.join(appRoot, '.github/workflows/release-android.yml'), 'utf8')) as any;
  const nightlyWf = parseYaml(fs.readFileSync(path.join(appRoot, '.github/workflows/release-nightly.yml'), 'utf8')) as any;

  const macStdSteps = stableWf.jobs['build-macos-standard'].steps as any[];
  const buildMacStdStep = macStdSteps.find((s) => s.name === 'Build, notarize, staple, and verify macOS Standard bundle');
  assert.match(String(buildMacStdStep?.run), /--mac zip --arm64 --prepackaged/);
  assert.match(String(buildMacStdStep?.run), /--upsert/);
  const installToolingStep = macStdSteps.find((s) => s.name === 'Install App tooling and resolve Standard dependencies');
  assert.match(String(installToolingStep?.run), /scripts\/fetch-fleet-bridge-embedded\.ts/);
  const dmgUpload = macStdSteps.find((s) => s.name === 'Upload macOS Standard DMG artifacts');
  const updaterUpload = macStdSteps.find((s) => s.name === 'Upload macOS Standard updater artifacts');
  const prebuiltMetaUpload = macStdSteps.find((s) => s.name === 'Upload prebuilt Standard base metadata');
  assert.ok(dmgUpload && updaterUpload && prebuiltMetaUpload);
  assert.equal(dmgUpload.with.name, 'standard-macos-arm64-dmg-${{ github.run_id }}');
  assert.equal(updaterUpload.with.name, 'standard-macos-arm64-updater-${{ github.run_id }}');
  assert.equal(prebuiltMetaUpload.with.name, 'prebuilt-standard-base-macos-arm64-${{ github.run_id }}');
  assert.equal(prebuiltMetaUpload.with.name.startsWith('standard-macos-arm64-'), false);
  assert.equal(dmgUpload.with['compression-level'], 0);
  assert.equal(updaterUpload.with['compression-level'], 0);
  assert.equal(prebuiltMetaUpload.with['compression-level'], 0);
  const dmgPaths = String(dmgUpload.with.path).split('\n').map((line) => line.trim()).filter(Boolean);
  const updaterPaths = String(updaterUpload.with.path).split('\n').map((line) => line.trim()).filter(Boolean);
  assert.equal(dmgPaths.some((p) => p.endsWith('-mac-arm64.dmg')), true);
  assert.equal(dmgPaths.some((p) => p.endsWith('qualification-input-manifest.json')), true);
  assert.equal(dmgPaths.some((p) => p.endsWith('.zip')), false);
  assert.equal(updaterPaths.some((p) => p.endsWith('-mac-arm64.zip')), true);
  assert.equal(updaterPaths.filter((p) => dmgPaths.includes(p)).length, 0);

  const vmStdSteps = stableWf.jobs['vm-smoke-standard'].steps as any[];
  const vmStdLocalCache = vmStdSteps.find((s) => s.name === 'Restore local Standard DMG cache');
  const vmStdFast = vmStdSteps.find((s) => s.name === 'Fast multi-stream download Standard DMG artifacts');
  const vmStdDownload = vmStdSteps.find((s) => s.name === 'Download Standard DMG artifacts');
  assert.equal(vmStdLocalCache?.id, 'local_dmg');
  assert.equal(vmStdFast?.id, 'fast_std_dmg');
  assert.equal(vmStdDownload?.with?.name, 'standard-macos-arm64-dmg-${{ github.run_id }}');
  assert.match(String(vmStdDownload?.if), /steps\.local_dmg\.outputs\.hit != 'true'/);
  assert.match(String(vmStdDownload?.if), /steps\.fast_std_dmg\.outputs\.hit != 'true'/);

  const buildFullJob = stableWf.jobs['build-full'];
  assert.match(String(buildFullJob.if), /inputs\.targets == 'macos-full'/);
  const buildFullSteps = buildFullJob.steps as any[];
  const prebuiltLocal = buildFullSteps.find((s) => s.name === 'Restore local prebuilt Standard base cache');
  const prebuiltDownloadZip = buildFullSteps.find((s) => s.name === 'Download prebuilt Standard base zip');
  const fullResolveDeps = buildFullSteps.find((s) => s.name === 'Resolve Full dependencies and sibling source pins');
  const fullMaterialize = buildFullSteps.find((s) => s.name === 'Materialize Python, uv, zstd, OfficeCLI, MinerU, and domain payloads');
  assert.equal(prebuiltLocal?.id, 'prebuilt_standard_local');
  assert.equal(prebuiltDownloadZip?.with?.name, 'standard-macos-arm64-updater-${{ github.run_id }}');
  assert.equal(prebuiltDownloadZip?.with?.pattern, undefined);
  assert.match(String(fullResolveDeps?.run), /npm_config_cache=\$HOME\/\.opl-ci-cache\/npm/);
  assert.match(String(fullResolveDeps?.run), /ELECTRON_CACHE=\$HOME\/\.opl-ci-cache\/electron/);
  assert.match(String(fullResolveDeps?.run), /UV_CACHE_DIR=\$HOME\/\.opl-ci-cache\/uv/);
  assert.match(String(fullMaterialize?.run), /go install -ldflags="-s -w" \./);
  assert.match(String(fullMaterialize?.run), /steps\.prebuilt_standard\.outputs\.available.*!=.*"true"/);

  const vmFullJob = stableWf.jobs['vm-smoke-full'];
  assert.match(String(vmFullJob.if), /!cancelled\(\)/);
  assert.match(String(vmFullJob.if), /needs\['build-full'\]\.result == 'success'/);
  assert.match(String(vmFullJob.if), /inputs\.targets == 'macos-full'/);
  const vmFullSteps = vmFullJob.steps as any[];
  const vmFullLocal = vmFullSteps.find((s) => s.name === 'Restore local Full DMG cache');
  const vmFullFast = vmFullSteps.find((s) => s.name === 'Fast multi-stream download Full DMG artifacts');
  const vmFullDownload = vmFullSteps.find((s) => s.name === 'Download Full DMG artifacts');
  assert.equal(vmFullLocal?.id, 'local_full_dmg');
  assert.equal(vmFullFast?.id, 'fast_full_dmg');
  assert.match(String(vmFullDownload?.if), /steps\.local_full_dmg\.outputs\.hit != 'true'/);
  assert.match(String(vmFullDownload?.if), /steps\.fast_full_dmg\.outputs\.hit != 'true'/);

  const linuxFullBuild = (stableWf.jobs['build-linux-full'].steps as any[]).find(
    (s) => String(s.run ?? '').includes('mineru-open-api'),
  );
  assert.match(String(linuxFullBuild?.run), /go install -ldflags="-s -w" \./);
  for (const jobName of ['publish-cross-platform-standard', 'publish-cross-platform-full'] as const) {
    const warmStep = (stableWf.jobs[jobName].steps as any[]).find((s) => String(s.name ?? '').startsWith('Warm dl.medopl.com'));
    assert.match(String(warmStep?.run), /xargs -r -n 1 -P 6/);
  }

  const vmFullFrameworkCheckout = (stableWf.jobs['vm-smoke-full'].steps as any[]).find(
    (s) => String(s.with?.repository ?? '').endsWith('/one-person-lab') || s.with?.path === 'one-person-lab',
  );
  assert.equal(vmFullFrameworkCheckout, undefined);

  const wslBaseUploadManifest = (stableWf.jobs['build-wsl-base'].steps as any[]).find(
    (s) => s.name === 'Upload WSL2 base manifest metadata',
  );
  assert.equal(wslBaseUploadManifest?.with?.name, 'opl-wsl-base-manifest-x64-${{ github.run_id }}');
  assert.equal(wslBaseUploadManifest?.with?.path, 'dist/wsl-base/opl-wsl-base-x64.manifest.json');
  const wslHostDownload = (stableWf.jobs['prepare-wsl-host'].steps as any[]).find(
    (s) => s.name === 'Download pre-baked WSL2 base metadata if built',
  );
  assert.equal(wslHostDownload?.with?.name, 'opl-wsl-base-manifest-x64-${{ github.run_id }}');

  const pubStdSteps = stableWf.jobs['publish-standard'].steps as any[];
  assert.equal(
    pubStdSteps.find((s) => s.with?.name === 'standard-vm-qualification-${{ github.run_id }}'),
    undefined,
  );

  for (const [wfLabel, job, stepName, expectedLevel] of [
    ['stable:build-windows', stableWf.jobs['build-windows'], 'Upload Windows artifacts', 0],
    ['stable:build-linux', stableWf.jobs['build-linux'], 'Upload Linux AppImage & DEB artifacts', 0],
    ['stable:vm-smoke-standard', stableWf.jobs['vm-smoke-standard'], 'Upload Standard clean-VM & UI Walkthrough logs', 0],
    ['stable:vm-smoke-full', stableWf.jobs['vm-smoke-full'], 'Upload Full clean-VM smoke logs', 0],
    ['stable:build-full', stableWf.jobs['build-full'], 'Upload Full DMG artifacts', 0],
    ['stable:build-wsl-base', stableWf.jobs['build-wsl-base'], 'Upload WSL2 base rootfs artifact', 0],
    ['stable:build-linux-full:seed', stableWf.jobs['build-linux-full'], 'Upload shared linux-x64 Full offline seed', 0],
    ['stable:build-linux-full:appimage', stableWf.jobs['build-linux-full'], 'Upload Linux x64 Full AppImage artifact', 0],
    ['stable:prepare-wsl-host-full', stableWf.jobs['prepare-wsl-host-full'], 'Upload Studio Full WSL guest payload', 0],
    ['stable:build-windows-full', stableWf.jobs['build-windows-full'], 'Upload Windows Full artifacts', 0],
    ['android:build-android', androidWf.jobs['build-android'], 'Upload APK build artifacts', 0],
    ['android:build-android-runtime', androidWf.jobs['build-android-runtime'], 'Upload ARM64 runtime artifacts', 0],
    ['nightly:build-macos', nightlyWf.jobs['build-macos'], 'Upload Nightly macOS assets', 0],
  ] as const) {
    const uploadStep = (job.steps as any[]).find((s) => s.name === stepName);
    assert.ok(uploadStep, `${wfLabel}:${stepName}`);
    assert.equal(uploadStep.with['compression-level'], expectedLevel, `${wfLabel}:${stepName}`);
  }
});
