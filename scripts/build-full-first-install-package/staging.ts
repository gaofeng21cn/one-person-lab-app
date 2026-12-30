import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { directorySizeBytes } from './filesystem.ts';
import { stageCatalogV2Seeds, verifyCatalogV2Seeds } from './catalog-v2-seeds.ts';
import { readGitHead } from './git.ts';
import { ensureFullRuntimeNativeTrust } from './runtime-native-trust.ts';
import { assertFullRuntimeCurrentness } from './runtime-currentness.ts';
import {
  buildResolvedFullPayloadRefs,
  resolveMasScholarSkillsFullRuntimeSource,
  writeFullRuntimeManifest,
} from './manifest-checksum.ts';
import { commandOutput } from './process.ts';
import { isCrossTargetMacosBuild } from './rcodesign-signer.ts';
import {
  assertMaterializedFlowCapabilityBuildLock,
} from './flow-capability-build-lock.ts';
import { assertOfficeCliBinaryMatchesRelease } from './upstream-release.ts';
import {
  buildRuntimeCacheContext,
  runCachedLayer,
} from './runtime-cache.ts';
import {
  assertOplRuntimeProductionDependencies,
  assertPackagedCatalogSeedPayloadsComplete,
  buildDomainLayer,
  buildOplLayer,
  buildSkillsLayer,
  buildToolchainLayer,
  fullFrameworkApiVersion,
  writeDomainMarkers,
} from './runtime-layers.ts';

function resolvedDependencyVersion(dependencyId: string): string {
  const depsPath = process.env.OPL_DEPENDENCY_RESOLUTION_PATH?.trim() || '';
  if (depsPath && fs.existsSync(depsPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(depsPath, 'utf8'));
      const entry = (parsed.dependencies ?? []).find((item: any) => item.dependency_id === dependencyId);
      if (typeof entry?.version === 'string' && entry.version.trim()) return entry.version.trim();
    } catch {
      // Fall through to input manifest.
    }
  }
  const manifestPath = process.env.OPL_FULL_RESOLVED_INPUT_MANIFEST?.trim() || '';
  if (manifestPath && fs.existsSync(manifestPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      const v = parsed.toolchain?.[dependencyId]?.version ?? parsed.runtime_payloads?.[dependencyId.replaceAll('-', '_')]?.version;
      if (typeof v === 'string' && v.trim()) return v.trim();
    } catch {
      // Return empty.
    }
  }
  return '';
}

function readPackagedComponentVersion(
  crossTarget: boolean,
  dependencyId: string,
  executablePath: string,
  args: string[],
  formatCrossTarget: (version: string) => string,
): string {
  if (!crossTarget) {
    return commandOutput(executablePath, args);
  }
  const version = resolvedDependencyVersion(dependencyId);
  if (!version) {
    throw new Error(`Cross-target macOS build is missing resolved version metadata for ${dependencyId}.`);
  }
  return formatCrossTarget(version);
}

export async function prepareRuntime(options, sources, sourceResolutions = {}) {
  const masScholarSkillsSource = sourceResolutions.masScholarSkills
    ?? resolveMasScholarSkillsFullRuntimeSource(options);
  const resolvedSelectedBundleDescriptor = sourceResolutions.resolvedSelectedBundleDescriptor ?? null;
  const flowCapabilityBuildLock = sourceResolutions.flowCapabilityBuildLock;
  if (!flowCapabilityBuildLock) {
    throw new Error('Full runtime preparation requires the Framework-generated Flow capability build lock.');
  }
  const stagingRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-full-runtime-'));
  const runtimeRoot = path.join(stagingRoot, 'current');
  fs.mkdirSync(path.join(runtimeRoot, 'bin'), { recursive: true });

  const packagedAt = new Date().toISOString();
  const {
    selectedPackageSet,
    layerKeyInputs: cacheKeyInputs,
    layers: cacheKeys,
  } = buildRuntimeCacheContext(
    options,
    sources,
    undefined,
    resolvedSelectedBundleDescriptor,
    flowCapabilityBuildLock,
  );
  const cacheEvents = [
    await runCachedLayer(options, 'toolchain', cacheKeys.toolchain, runtimeRoot, (layerRoot) => {
      buildToolchainLayer(layerRoot, sources, flowCapabilityBuildLock);
    }),
    await runCachedLayer(options, 'domain-runtime', cacheKeys['domain-runtime'], runtimeRoot, (layerRoot) => {
      buildDomainLayer(layerRoot, options);
    }),
    await runCachedLayer(options, 'opl-runtime', cacheKeys['opl-runtime'], runtimeRoot, async (layerRoot) => {
      buildOplLayer(layerRoot, options);
      if (options.catalogIndexPath) {
        await stageCatalogV2Seeds(layerRoot, options.catalogIndexPath, selectedPackageSet.packages);
      }
    }),
    await runCachedLayer(options, 'skills', cacheKeys.skills, runtimeRoot, (layerRoot) => {
      buildSkillsLayer(layerRoot, options, resolvedSelectedBundleDescriptor);
    }),
  ];
  const framework = path.join(runtimeRoot, 'opl');
  const frameworkApiVersion = fullFrameworkApiVersion(framework);
  assertOplRuntimeProductionDependencies(framework);
  writeDomainMarkers(runtimeRoot, options, packagedAt);
  const v2SeedSizes = new Map<string, number>();
  const mediaSeedBytes = await verifyCatalogV2Seeds(runtimeRoot, selectedPackageSet.packages, v2SeedSizes);
  assertPackagedCatalogSeedPayloadsComplete(runtimeRoot, selectedPackageSet.packages);
  const nativeTrust = ensureFullRuntimeNativeTrust(runtimeRoot);
  const flowCapabilityAssembly = assertMaterializedFlowCapabilityBuildLock(runtimeRoot);
  const selectedFlowCapabilities = new Set(
    flowCapabilityBuildLock.items.map((item) => item.capability_ref),
  );

  const crossTarget = isCrossTargetMacosBuild();
  const officeCliVersion = selectedFlowCapabilities.has('cli:officecli')
    ? readPackagedComponentVersion(
        crossTarget,
        'officecli',
        path.join(runtimeRoot, 'bin', 'officecli'),
        ['--version'],
        (v) => v,
      )
    : null;
  if (officeCliVersion) {
    assertOfficeCliBinaryMatchesRelease(officeCliVersion, options.officeCliRelease);
  }
  const components = {
    ...(mediaSeedBytes !== null || fs.existsSync(path.join(runtimeRoot, 'modules', 'mac-media-assets', 'opl-package.json')) ? {
      mac_media_assets: { source_path: options.macMediaAssetsRoot, git_commit: readGitHead(options.macMediaAssetsRoot),
        size_bytes: mediaSeedBytes ?? directorySizeBytes(path.join(runtimeRoot, 'modules', 'mac-media-assets')) },
    } : {}),
    med_autocast: { source_path: options.macRoot, git_commit: readGitHead(options.macRoot), size_bytes: directorySizeBytes(path.join(runtimeRoot, 'modules', 'med-autocast')) },
    opl_autocast: { source_path: options.oplAutocastRoot, git_commit: readGitHead(options.oplAutocastRoot), size_bytes: directorySizeBytes(path.join(runtimeRoot, 'modules', 'opl-autocast')) },
    opl_autocast_assets: {
      source_path: options.oplAutocastAssetsRoot,
      git_commit: readGitHead(options.oplAutocastAssetsRoot),
      size_bytes: v2SeedSizes.get('opl-autocast-assets') ?? directorySizeBytes(path.join(runtimeRoot, 'modules', 'opl-autocast-assets')),
    },
    opl: {
      source_path: options.frameworkRoot, git_commit: readGitHead(options.frameworkRoot), size_bytes: directorySizeBytes(framework),
      ...(frameworkApiVersion === '2.0' ? {
        framework_api_version: frameworkApiVersion,
        framework_daemon_version: JSON.parse(fs.readFileSync(path.join(framework, 'packages', 'daemon', 'package.json'), 'utf8')).version,
      } : {}),
    },
    mas: { source_path: options.masRoot, git_commit: readGitHead(options.masRoot), size_bytes: directorySizeBytes(path.join(runtimeRoot, 'modules', 'mas')) },
    mas_scholar_skills: {
      source_path: options.masScholarSkillsRoot,
      git_commit: readGitHead(options.masScholarSkillsRoot),
      size_bytes: directorySizeBytes(path.join(runtimeRoot, 'modules', 'mas-scholar-skills')),
    },
    mag: { source_path: options.magRoot, git_commit: readGitHead(options.magRoot), size_bytes: directorySizeBytes(path.join(runtimeRoot, 'modules', 'mag')) },
    rca: { source_path: options.rcaRoot, git_commit: readGitHead(options.rcaRoot), size_bytes: directorySizeBytes(path.join(runtimeRoot, 'modules', 'rca')) },
    meta_agent: { source_path: options.metaAgentRoot, git_commit: readGitHead(options.metaAgentRoot), size_bytes: directorySizeBytes(path.join(runtimeRoot, 'modules', 'meta-agent')) },
    bookforge: { source_path: options.bookforgeRoot, git_commit: readGitHead(options.bookforgeRoot), size_bytes: directorySizeBytes(path.join(runtimeRoot, 'modules', 'bookforge')) },
    opl_flow: { source_path: options.oplFlowRoot, git_commit: readGitHead(options.oplFlowRoot), size_bytes: directorySizeBytes(path.join(runtimeRoot, 'modules', 'opl-flow')) },
    node: { source_path: sources.nodeToolchain.nodeBin, version: readPackagedComponentVersion(crossTarget, 'node', path.join(runtimeRoot, 'node', 'bin', 'node'), ['--version'], (v) => (v.startsWith('v') ? v : `v${v}`)), size_bytes: directorySizeBytes(path.join(runtimeRoot, 'node')) },
    python: { source_path: sources.pythonRoot, version: readPackagedComponentVersion(crossTarget, 'python', path.join(runtimeRoot, 'python', path.basename(sources.pythonRoot), 'bin', 'python3'), ['--version'], (v) => `Python ${v}`), size_bytes: directorySizeBytes(path.join(runtimeRoot, 'python')) },
    uv: { source_path: sources.uvBin, version: readPackagedComponentVersion(crossTarget, 'uv', path.join(runtimeRoot, 'uv', 'bin', 'uv'), ['--version'], (v) => `uv ${v}`), size_bytes: directorySizeBytes(path.join(runtimeRoot, 'uv')) },
    ...(selectedFlowCapabilities.has('cli:officecli')
      ? {
          officecli: {
            source_path: sources.officeCliBin,
            version: officeCliVersion,
            size_bytes: directorySizeBytes(path.join(runtimeRoot, 'bin', 'officecli')),
          },
        }
      : {}),
    ...(selectedFlowCapabilities.has('cli:mineru-open-api')
      ? {
          mineru_open_api: {
            source_path: sources.mineruOpenApiBin,
            version: readPackagedComponentVersion(crossTarget, 'mineru-open-api', sources.mineruOpenApiBin, ['version'], (v) => v),
            size_bytes: directorySizeBytes(path.join(runtimeRoot, 'bin', 'mineru-open-api')),
          },
        }
      : {}),
    skills: {
      source_path: resolvedSelectedBundleDescriptor
        ? 'resolved_selected_bundle_descriptor'
        : 'owner_package_plugin_carriers_only',
      size_bytes: directorySizeBytes(path.join(runtimeRoot, 'skills')),
    },
  };
  const optionalComponents = { bun: { status: 'not_packaged' } };

  const resolvedRefs = buildResolvedFullPayloadRefs(options, sources, components, {
    masScholarSkills: masScholarSkillsSource,
    resolvedSelectedBundleDescriptor,
    flowCapabilityBuildLock,
  });
  const manifest = writeFullRuntimeManifest(
    runtimeRoot,
    options,
    packagedAt,
    components,
    resolvedRefs,
    optionalComponents,
    nativeTrust,
    selectedPackageSet,
  );
  const currentness = assertFullRuntimeCurrentness(runtimeRoot, {
    frameworkRoot: options.frameworkRoot,
    masRoot: options.masRoot,
    masScholarSkillsRoot: options.masScholarSkillsRoot,
    masScholarSkillsRef: options.masScholarSkillsRef,
    resolvedSelectedBundleDescriptor,
  });

  return {
    stagingRoot,
    runtimeRoot,
    manifest,
    runtime_cache: {
      mode: options.runtimeCacheMode,
      dir: options.runtimeCacheDir || null,
      keys: cacheKeys,
      key_inputs: cacheKeyInputs,
      selected_package_set: selectedPackageSet,
      resolved_selected_bundle_descriptor: resolvedSelectedBundleDescriptor,
      flow_capability_build_lock: flowCapabilityBuildLock,
      flow_capability_assembly: flowCapabilityAssembly,
      events: cacheEvents,
      currentness,
    },
    resolved_refs: resolvedRefs,
  };
}
