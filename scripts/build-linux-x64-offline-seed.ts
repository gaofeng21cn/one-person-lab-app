#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  FULL_OFFLINE_SEED_FILENAME,
  FULL_OFFLINE_SEED_SCHEMA,
  createTarZst,
} from './build-full-first-install-package/archive-output.ts';
import { materializeFullAgyOfflineSeed } from './build-full-first-install-package/agy-offline-seed.ts';
import { materializeFullCodexOfflineSeed } from './build-full-first-install-package/codex-offline-seed.ts';
import { parseArgs } from './build-full-first-install-package/env.ts';
import {
  compileFlowCapabilityBuildLock,
  compileFlowCapabilityStrategyForFull,
  selectedFlowFullCapabilityRefs,
  selectedFlowFullCliIds,
} from './build-full-first-install-package/flow-capability-build-lock.ts';
import {
  ensurePackagedRuntimeFilesOwnerWritable,
} from './build-full-first-install-package/archive-output.ts';
import {
  assertNoExternalSymlinks,
  requirePath,
} from './build-full-first-install-package/filesystem.ts';
import { writeJsonFile, resolveMasScholarSkillsFullRuntimeSource } from './build-full-first-install-package/manifest-checksum.ts';
import { resolveRuntimeSources } from './build-full-first-install-package/runtime-sources.ts';
import { prepareRuntime } from './build-full-first-install-package/staging.ts';
import { resolveOfficeCliReleaseSource } from './build-full-first-install-package/upstream-release.ts';
import { fileSha256 } from './release-file-helpers.ts';

export const LINUX_X64_OFFLINE_SEED_ARCHIVE = 'opl-offline-seed-linux-x64.tar.zst';
export const LINUX_X64_OFFLINE_SEED_MANIFEST = 'full-package-manifest.json';

export function buildLinuxX64CarrierProfile(baseCarrier: Record<string, any>) {
  return {
    ...baseCarrier,
    platform: 'linux',
    arch: 'x64',
    runtime_install_root_template: '~/.local/share/opl/runtime/current',
  };
}

export async function buildLinuxX64OfflineSeed(argv = process.argv.slice(2)) {
  const options = parseArgs(argv);
  fs.mkdirSync(options.outDir, { recursive: true });

  for (const [label, source] of [
    ['Official software catalog index', options.catalogIndexPath],
    ['GUI root', options.guiRoot],
    ['Framework root', options.frameworkRoot],
    ['MAS root', options.masRoot],
    ['MAC root', options.macRoot],
    ['OPL AutoCast root', options.oplAutocastRoot],
    ['OPL AutoCast Assets root', options.oplAutocastAssetsRoot],
    ['MAS Scholar Skills root', options.masScholarSkillsRoot],
    ['MAG root', options.magRoot],
    ['RCA root', options.rcaRoot],
    ['OPL Meta Agent root', options.metaAgentRoot],
    ['OPL Book Forge root', options.bookforgeRoot],
    ['OPL Flow root', options.oplFlowRoot],
  ]) {
    requirePath(source, label);
  }

  const flowCapabilityStrategy = compileFlowCapabilityStrategyForFull({
    frameworkRoot: options.frameworkRoot,
    flowRoot: options.oplFlowRoot,
  });
  const selectedRefs = new Set(selectedFlowFullCapabilityRefs(flowCapabilityStrategy));
  if (selectedRefs.has('cli:officecli')) {
    requirePath(options.officeCliRoot, 'OfficeCLI root');
  }
  options.officeCliRelease = selectedRefs.has('cli:officecli')
    ? resolveOfficeCliReleaseSource(options.officeCliRoot, options.officeCliRef)
    : null;
  const sources = resolveRuntimeSources(options, selectedFlowFullCliIds(flowCapabilityStrategy));
  const flowCapabilityBuildLock = compileFlowCapabilityBuildLock({
    frameworkRoot: options.frameworkRoot,
    flowRoot: options.oplFlowRoot,
    strategy: flowCapabilityStrategy,
    sources,
  });
  const prepared = await prepareRuntime(options, sources, {
    masScholarSkills: resolveMasScholarSkillsFullRuntimeSource(options),
    flowCapabilityBuildLock,
  });

  try {
    materializeFullCodexOfflineSeed(prepared, { os: 'linux', cpu: 'x64' });
    materializeFullAgyOfflineSeed(prepared, { platform: 'linux-x64' });

    assertNoExternalSymlinks(prepared.runtimeRoot, 'Packaged Linux x64 Full runtime');
    ensurePackagedRuntimeFilesOwnerWritable(prepared.runtimeRoot);

    const seedPath = path.join(options.outDir, LINUX_X64_OFFLINE_SEED_ARCHIVE);
    createTarZst(seedPath, prepared.runtimeRoot, ['.'], { level: 19, long: 27 });
    const sizeBytes = fs.statSync(seedPath).size;
    const sha256 = fileSha256(seedPath);

    const updatedManifest = {
      ...prepared.manifest,
      carrier: buildLinuxX64CarrierProfile(prepared.manifest.carrier ?? {}),
      offline_seed: {
        schema: FULL_OFFLINE_SEED_SCHEMA,
        format: 'tar.zst',
        relative_path: FULL_OFFLINE_SEED_FILENAME,
        sha256,
        size_bytes: sizeBytes,
      },
    };
    const manifestPath = path.join(options.outDir, LINUX_X64_OFFLINE_SEED_MANIFEST);
    writeJsonFile(manifestPath, updatedManifest);
    return {
      status: 'linux_x64_offline_seed_ready',
      archive_path: seedPath,
      manifest_path: manifestPath,
      sha256,
      size_bytes: sizeBytes,
    };
  } finally {
    fs.rmSync(prepared.stagingRoot, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = await buildLinuxX64OfflineSeed();
  console.log(JSON.stringify(result, null, 2));
}
