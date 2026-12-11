import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { parse as parseYaml } from 'yaml';
import {
  LINUX_X64_OFFLINE_SEED_ARCHIVE,
  LINUX_X64_OFFLINE_SEED_MANIFEST,
  buildLinuxX64CarrierProfile,
} from '../../scripts/build-linux-x64-offline-seed.ts';

const appRoot = path.resolve(import.meta.dirname, '../..');

test('buildLinuxX64CarrierProfile projects Linux x64 XDG runtime root on shared carrier schema', () => {
  const carrier = buildLinuxX64CarrierProfile({
    schema: 'opl_app_full_payload_carrier_profile.v1',
    carrier_id: 'opl-studio',
    platform: 'darwin',
    arch: 'arm64',
    runtime_install_root_template: '~/Library/Application Support/opl-studio/runtime/current',
    full_runtime_codex_payload_allowed: false,
  });
  assert.equal(carrier.platform, 'linux');
  assert.equal(carrier.arch, 'x64');
  assert.equal(carrier.runtime_install_root_template, '~/.local/share/opl/runtime/current');
  assert.equal(carrier.full_runtime_codex_payload_allowed, false);
  assert.equal(LINUX_X64_OFFLINE_SEED_ARCHIVE, 'opl-offline-seed-linux-x64.tar.zst');
  assert.equal(LINUX_X64_OFFLINE_SEED_MANIFEST, 'full-package-manifest.json');
});

test('build-wsl-base-image.sh passes bash syntax check and pins required base image schema markers', () => {
  const scriptPath = path.join(appRoot, 'scripts', 'build-wsl-base-image.sh');
  const syntax = spawnSync('bash', ['-n', scriptPath], { encoding: 'utf8' });
  assert.equal(syntax.status, 0, syntax.stderr);
  const body = fs.readFileSync(scriptPath, 'utf8');
  assert.match(body, /ubuntu:24\.04/);
  assert.match(body, /opl_windows_wsl_base_ready\.v1/);
  assert.match(body, /opl_windows_wsl_base\.v1/);
  assert.match(body, /\/etc\/opl-studio\/wsl-base-ready\.json/);
  assert.match(body, /gh/);
});

test('release-stable.yml exposes Linux AppImage OTA assets and modular wsl-base / linux-full / windows-full jobs', () => {
  const workflowPath = path.join(appRoot, '.github', 'workflows', 'release-stable.yml');
  const workflow = parseYaml(fs.readFileSync(workflowPath, 'utf8')) as any;
  const options: string[] = workflow.on.workflow_dispatch.inputs.targets.options;
  for (const target of ['wsl-base', 'linux-full', 'windows-full', 'android']) {
    assert.ok(options.includes(target), `targets must include ${target}`);
  }
  const androidJob = workflow.jobs['android'];
  assert.ok(androidJob, 'workflow must define job android');
  assert.equal(androidJob.uses, './.github/workflows/release-android.yml');
  assert.match(String(androidJob.if), /inputs\.targets == 'all'/);
  assert.match(String(androidJob.if), /inputs\.targets == 'android'/);

  const androidWorkflowPath = path.join(appRoot, '.github', 'workflows', 'release-android.yml');
  const androidWorkflow = parseYaml(fs.readFileSync(androidWorkflowPath, 'utf8')) as any;
  assert.ok(androidWorkflow.on.workflow_call, 'release-android.yml must support workflow_call');
  const buildApkStep = androidWorkflow.jobs['build-android'].steps.find(
    (step: any) => step.name === 'Build Debug & Release APK',
  );
  assert.equal(buildApkStep?.env?.OPL_ANDROID_VERSION_NAME, '${{ inputs.version }}');
  assert.match(String(buildApkStep?.run), /scripts\/check-apk\.py/);

  const buildLinuxUpload = workflow.jobs['build-linux'].steps.find(
    (step: any) => step.name === 'Upload Linux AppImage & DEB artifacts',
  );
  assert.ok(buildLinuxUpload);
  assert.match(String(buildLinuxUpload.with.path), /linux-x64\.deb/);
  assert.match(String(buildLinuxUpload.with.path), /linux-x64\.AppImage/);
  assert.doesNotMatch(String(buildLinuxUpload.with.path), /AppImage\.blockmap/);
  assert.match(String(buildLinuxUpload.with.path), /latest-linux\.yml/);

  const macStdStep = workflow.jobs['build-macos-standard'].steps.find(
    (step: any) => step.name === 'Install App tooling and resolve Standard dependencies',
  );
  assert.match(String(macStdStep?.run), /OPL-Fleet-Bridge-Embedded\.tar\.zst/);
  assert.match(String(macStdStep?.run), /OPL-Fleet-Bridge-Embedded\.manifest\.json/);

  const macFullStep = workflow.jobs['build-full'].steps.find(
    (step: any) => step.name === 'Build, notarize, and verify Full macOS DMG',
  );
  assert.match(String(macFullStep?.run), /OPL-Fleet-Bridge-Embedded\.tar\.zst/);
  assert.match(String(macFullStep?.run), /OPL-Fleet-Bridge-Embedded\.manifest\.json/);

  const publishPrep = workflow.jobs['publish-standard'].steps.find(
    (step: any) => step.name === 'Prepare normalized release assets, installer, and notes',
  );
  assert.ok(publishPrep);
  assert.match(String(publishPrep.run), /--skip-linux-desktop-payload/);

  const xplatStdUploadStep = workflow.jobs['publish-cross-platform-standard'].steps.find(
    (step: any) => step.name === 'Upload Windows & Linux Standard and WSL2 base assets',
  );
  assert.ok(xplatStdUploadStep);
  assert.match(String(xplatStdUploadStep.run), /linux-x64\.AppImage/);
  assert.match(String(xplatStdUploadStep.run), /latest-linux\.yml/);
  assert.match(String(xplatStdUploadStep.run), /opl-wsl-base-x64\.tar\.zst/);
  assert.match(String(xplatStdUploadStep.run), /opl-wsl-base-x64\.manifest\.json/);

  for (const jobId of [
    'build-wsl-base',
    'build-linux-full',
    'prepare-wsl-host-full',
    'build-windows-full',
    'publish-cross-platform-full',
  ]) {
    assert.ok(workflow.jobs[jobId], `workflow must define job ${jobId}`);
    assert.match(String(workflow.jobs[jobId].if), /inputs\.targets == 'all'/);
    assert.match(String(workflow.jobs[jobId].if), /inputs\.targets == 'full'/);
  }
  const linuxFullStep = workflow.jobs['build-linux-full'].steps.find(
    (step: any) => String(step.name).startsWith('Materialize Linux x64 Python, uv, Node'),
  );
  assert.ok(linuxFullStep);
  assert.doesNotMatch(String(linuxFullStep.run), /opl-node\.tar\.xz/);
  assert.match(String(linuxFullStep.run), /\*\.tar\.gz\|\*\.tgz/);

  const linuxFullBuildStep = workflow.jobs['build-linux-full'].steps.find(
    (step: any) => step.name === 'Build Linux x64 Full AppImage',
  );
  assert.equal(linuxFullBuildStep?.env?.OPL_EMBED_FULL_RUNTIME, '1');
  assert.match(String(linuxFullBuildStep?.if), /inputs\.targets == 'all'/);
  assert.match(String(linuxFullBuildStep?.if), /inputs\.targets == 'full'/);
  assert.match(String(linuxFullBuildStep?.run), /if \[ -f "one-person-lab-app\/\$\{shell_root\}\/out\/One-Person-Lab-\$\{OPL_RELEASE_VERSION\}-linux-x64\.AppImage\.blockmap" \]/);

  const linuxFullUploadStep = workflow.jobs['build-linux-full'].steps.find(
    (step: any) => step.name === 'Upload Linux x64 Full AppImage artifact',
  );
  assert.ok(linuxFullUploadStep);
  assert.doesNotMatch(String(linuxFullUploadStep.with.path), /AppImage\.blockmap/);

  assert.equal(workflow.on.workflow_dispatch.inputs.publish_release.default, true);
  for (const gatedJobId of [
    'publish-standard',
    'publish-homebrew-standard',
    'publish-cross-platform-standard',
    'publish-full',
    'publish-homebrew',
    'webui',
    'emit-stable-receipt',
    'emit-stable-full-receipt',
    'publish-cross-platform-full',
  ]) {
    assert.match(
      String(workflow.jobs[gatedJobId].if),
      /inputs\.publish_release != false/,
      `${gatedJobId} must be gated by inputs.publish_release != false`,
    );
  }
  assert.equal(androidJob.with.build_runtime, true);
  assert.equal(androidJob.with.studio_ref, '${{ needs.prepare.outputs.shell_ref }}');
  assert.equal(androidJob.with.publish_release, '${{ inputs.publish_release != false }}');

  const prepareWslBuildStep = workflow.jobs['prepare-wsl-host'].steps.find(
    (step: any) => step.name === 'Build Studio WSL guest payload',
  );
  assert.match(String(prepareWslBuildStep?.run), /OPL_WINDOWS_WSL_BASE_EMBED=0/);
  assert.match(String(prepareWslBuildStep?.run), /dl\.medopl\.com\/app-releases\/latest\/opl-wsl-base-x64\.tar\.zst/);

  const xplatUploadStep = workflow.jobs['publish-cross-platform-full'].steps.find(
    (step: any) => step.name === 'Upload Linux & Windows Full and WSL2 base assets without touching Standard feeds',
  );
  assert.ok(xplatUploadStep);
  const uploadScript = String(xplatUploadStep.run);
  assert.match(uploadScript, /One-Person-Lab-Full-\$\{version\}-linux-x64\.AppImage/);
  assert.match(uploadScript, /One-Person-Lab-Full-\$\{version\}-win-x64\.exe/);
  assert.doesNotMatch(uploadScript, /latest\.yml|latest-linux\.yml/);

  assert.equal(androidJob.with.shell_ref, '${{ needs.prepare.outputs.shell_ref }}');
  assert.equal(androidJob.with.framework_ref, '${{ needs.prepare.outputs.framework_ref }}');
  const runtimeJob = androidWorkflow.jobs['build-android-runtime'];
  assert.ok(runtimeJob, 'release-android.yml must define build-android-runtime job');
  const buildRtStep = runtimeJob.steps.find(
    (step: any) => step.name === 'Build normalized Linux ARM64 Zstd runtime archive & manifest',
  );
  assert.match(String(buildRtStep?.run), /scripts\/oci\/build-android-runtime\.mjs/);
  const smokeRtStep = runtimeJob.steps.find(
    (step: any) => String(step.name).includes('/healthz'),
  );
  assert.match(String(smokeRtStep?.run), /\/usr\/local\/bin\/opl-android-studio/);
  assert.match(String(smokeRtStep?.run), /\/healthz/);
  const signRtStep = runtimeJob.steps.find(
    (step: any) => String(step.name).includes('Ed25519 SSHSIG'),
  );
  assert.match(String(signRtStep?.run), /scripts\/oci\/sign-android-runtime\.mjs/);

  // Verify source_run_id promotion coverage for cross-platform Full and Android dry-run builds
  assert.match(String(workflow.jobs['publish-cross-platform-full'].if), /inputs\.source_run_id/);
  const xplatSourceStep = workflow.jobs['publish-cross-platform-full'].steps.find(
    (step: any) => String(step.name).includes('verified source run'),
  );
  assert.ok(xplatSourceStep, 'publish-cross-platform-full must support source_run_id promotion');
  assert.match(String(xplatSourceStep.run), /full-linux-x64-\$\{SOURCE_RUN_ID\}/);
  assert.match(String(xplatSourceStep.run), /full-windows-x64-\$\{SOURCE_RUN_ID\}/);

  const buildAndroidEarlyJob = workflow.jobs['build-android-early'];
  assert.doesNotMatch(String(buildAndroidEarlyJob.if), /publish_release/);
  assert.match(String(androidJob.if), /inputs\.targets == 'android'/);
  assert.match(String(androidJob.if), /inputs\.publish_release != false/);
  assert.equal(androidJob.with.source_run_id, "${{ inputs.source_run_id || '' }}");
  assert.ok(androidWorkflow.on.workflow_call.inputs.source_run_id);
  const androidSourceStep = androidWorkflow.jobs['publish-android'].steps.find(
    (step: any) => String(step.name).includes('verified source run'),
  );
  assert.ok(androidSourceStep, 'publish-android must support source_run_id promotion');

  const publishReleaseStep = workflow.jobs['publish-standard'].steps.find(
    (step: any) => step.name === 'Create or update GitHub Release and upload Standard manifests',
  );
  assert.ok(publishReleaseStep, 'publish-standard must define release publish step');
  assert.match(String(publishReleaseStep.run), /edit_args=\(--draft=false --notes-file stable-notes\.md\)/);
  assert.match(
    String(workflow.jobs['publish-cross-platform-full'].if),
    /inputs\.targets != 'all' && needs\['publish-standard'\]\.result == 'skipped'/,
  );

  // Verify Mac-first decoupling, WSL2 recipe-hash cache, self-hosted hardening, and Android Maven mirror
  assert.ok(workflow.on.workflow_dispatch.inputs.targets.options.includes('macos-standard'));
  const wslBaseSteps = workflow.jobs['build-wsl-base'].steps as any[];
  const wslRestore = wslBaseSteps.find((s) => s.name === 'Restore cached WSL2 base rootfs');
  const wslSave = wslBaseSteps.find((s) => s.name === 'Save cached WSL2 base rootfs');
  assert.match(String(wslRestore?.with?.key), /scripts\/build-wsl-base-image\.sh/);
  assert.match(String(wslSave?.with?.key), /scripts\/build-wsl-base-image\.sh/);

  const settingsGradle = fs.readFileSync(path.join(appRoot, 'android', 'settings.gradle.kts'), 'utf8');
  assert.match(settingsGradle, /maven-central\.storage-download\.googleapis\.com[\s\S]*mavenCentral\(\)/);
  const androidUnitTestStep = androidWorkflow.jobs['build-android'].steps.find(
    (step: any) => step.name === 'Run Android unit tests',
  );
  assert.match(String(androidUnitTestStep?.run), /sleep 15/);
  assert.match(String(buildApkStep?.run), /run_gradle :app:assembleRelease/);

  const fullCheckoutStep = workflow.jobs['build-full'].steps.find(
    (step: any) => step.name === 'Checkout frozen Full sibling repositories',
  );
  assert.match(String(fullCheckoutStep?.run), /rm -rf "\$dest"/);
  const fullMaterializeStep = workflow.jobs['build-full'].steps.find(
    (step: any) => step.name === 'Materialize Python, uv, zstd, OfficeCLI, MinerU, and domain payloads',
  );
  assert.match(String(fullMaterializeStep?.run), /RUNNER_TEMP\/opl-full-bin/);
  assert.match(String(macFullStep?.run), /macos-release-keychain\.ts activate/);
});
