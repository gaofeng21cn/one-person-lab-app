import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { resolveActiveShellPaths } from '../app-shell-adapter.ts';

import { requirePath } from './filesystem.ts';
import { findExecutable } from './process.ts';
import { assertFullRuntimeSourcePortable } from './precompression.ts';
import { FULL_CARRIER_ADAPTERS } from './flow-capability-build-lock.ts';
import { isMachOFile } from './macho-inspect.ts';
import { isCrossTargetMacosBuild } from './rcodesign-signer.ts';

function existingFile(candidate) {
  return fs.existsSync(candidate) && fs.statSync(candidate).isFile();
}

function firstExistingFile(candidates) {
  return candidates.filter(Boolean).find((candidate) => existingFile(candidate));
}

function findCompanionBinary(input) {
  const candidates = [
    input.explicitBin,
    input.envBin,
    findExecutable(input.name) || '',
    path.join(os.homedir(), '.local', 'bin', input.name),
  ];
  const found = firstExistingFile(candidates);
  if (!found) {
    throw new Error(`${input.name} binary not found. Install ${input.name} or pass ${input.flagName} / set ${input.envName}.`);
  }
  return found;
}

export function resolveFlowRuntimeSources(options, selectedFlowCliIds) {
  return Object.fromEntries(selectedFlowCliIds.map((name) => {
    const ref = `cli:${name}`;
    if (!Object.hasOwn(FULL_CARRIER_ADAPTERS, ref)) {
      throw new Error(`Full runtime has no source adapter for selected Flow CLI: ${name}.`);
    }
    const { sourceKey } = FULL_CARRIER_ADAPTERS[ref];
    const envSuffix = name.toUpperCase().replaceAll('-', '_');
    const envName = `OPL_FULL_${envSuffix}_BIN`;
    return [sourceKey, findCompanionBinary({
      name,
      explicitBin: options[sourceKey] || process.env[envName],
      envBin: process.env[`OPL_${envSuffix}_BIN`],
      flagName: `--${name}-bin`,
      envName,
    })];
  }));
}

function requireNodeToolchainFile(nodeBinDir, name) {
  const filePath = path.join(nodeBinDir, name);
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    throw new Error(`Node toolchain file not found: ${filePath}`);
  }
  return filePath;
}

function requireNodeToolchainDirectory(directoryPath) {
  if (!fs.existsSync(directoryPath) || !fs.statSync(directoryPath).isDirectory()) {
    throw new Error(`Node toolchain directory not found: ${directoryPath}`);
  }
  return directoryPath;
}

function readDependencyResolutionVersion(dependencyId: string): string | null {
  const depsPath = process.env.OPL_DEPENDENCY_RESOLUTION_PATH?.trim() || '';
  if (!depsPath || !fs.existsSync(depsPath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(depsPath, 'utf8'));
    const entry = (parsed.dependencies ?? []).find((item: any) => item.dependency_id === dependencyId);
    return typeof entry?.version === 'string' && entry.version.trim() ? entry.version.trim() : null;
  } catch {
    return null;
  }
}

export function findNodeToolchain(explicitNodeBin, guiRoot) {
  const candidates = [
    explicitNodeBin,
    process.execPath,
  ];
  const found = firstExistingFile(candidates);
  if (!found) {
    throw new Error('Node binary not found. Pass --node-bin or set OPL_FULL_NODE_BIN.');
  }
  const shell = resolveActiveShellPaths({ shellRoot: guiRoot });
  const relativeManifest = shell.contract.shell_contract.paths.desktop_release_carrier_manifest;
  if (typeof relativeManifest !== 'string') throw new Error('Selected carrier has no desktop release manifest.');
  const carrier = JSON.parse(fs.readFileSync(path.join(shell.shellRoot, relativeManifest), 'utf8'));
  const adapter = carrier.node_host_runtime;
  if (typeof adapter !== 'string' || path.isAbsolute(adapter) || adapter.split(/[\\/]/).some(part => !part || part === '..' || part === '.')) {
    throw new Error('Selected carrier must declare its Node Host runtime admission adapter.');
  }
  const hostRuntimeModule = createRequire(import.meta.url)(path.join(shell.shellRoot, adapter));
  let nodeBin: string;
  if (isCrossTargetMacosBuild()) {
    if (!isMachOFile(found)) {
      throw new Error(`Cross-target macOS Node binary must be a Mach-O executable: ${found}`);
    }
    const nodeVersion = (process.env.OPL_FULL_NODE_VERSION?.trim() || readDependencyResolutionVersion('node') || '').replace(/^v/, '');
    if (!nodeVersion) {
      throw new Error('Cross-target macOS build requires OPL_FULL_NODE_VERSION or OPL_DEPENDENCY_RESOLUTION_PATH with node version.');
    }
    hostRuntimeModule.assertPatchedHostNode(nodeVersion);
    nodeBin = path.resolve(found);
  } else {
    const admitted = hostRuntimeModule.resolveHostNode({ nodeExecutable: found });
    nodeBin = admitted.command;
  }
  const nodeBinDir = path.dirname(nodeBin);
  assertFullRuntimeSourcePortable(path.dirname(path.dirname(fs.realpathSync(nodeBin))), 'Full Node toolchain');
  const npmBin = requireNodeToolchainFile(nodeBinDir, 'npm');
  const npxBin = requireNodeToolchainFile(nodeBinDir, 'npx');
  // Homebrew's unversioned Node links npm outside its Cellar prefix. Resolve
  // the sibling launchers rather than assuming a lib directory beside Node.
  const npmRoot = path.dirname(path.dirname(fs.realpathSync(npmBin)));
  const npxRoot = path.dirname(path.dirname(fs.realpathSync(npxBin)));
  const packageRoot = fs.existsSync(path.join(npmRoot, 'package.json'))
    ? npmRoot
    : path.join(path.dirname(nodeBinDir), 'lib', 'node_modules', 'npm');
  if (npmRoot !== npxRoot) {
    throw new Error('Node toolchain npm and npx must resolve to the same package.');
  }
  return {
    nodeBin,
    npmBin,
    npxBin,
    npmRoot: fs.realpathSync(requireNodeToolchainDirectory(packageRoot)),
  };
}

function findPythonRoot(explicitPythonRoot) {
  if (explicitPythonRoot) {
    return requirePath(explicitPythonRoot, 'Python root');
  }

  const pythonSuffix = !isCrossTargetMacosBuild() && process.platform === 'linux' && process.arch === 'x64'
    ? 'x86_64-unknown-linux-gnu'
    : 'macos-aarch64-none';
  const uvPythonRoot = path.join(os.homedir(), '.local', 'share', 'uv', 'python');
  const candidates = fs.existsSync(uvPythonRoot)
    ? fs.readdirSync(uvPythonRoot)
        .filter((entry) => entry.startsWith('cpython-3.12.') && entry.endsWith(`-${pythonSuffix}`))
        .sort()
        .reverse()
        .map((entry) => path.join(uvPythonRoot, entry))
    : [];
  const found = candidates.find((candidate) => fs.existsSync(path.join(candidate, 'bin', 'python3')));
  if (!found) {
    throw new Error('uv-managed Python 3.12 arm64 root not found. Pass --python-root or set OPL_FULL_PYTHON_ROOT.');
  }
  return found;
}

export function resolveRuntimeSources(options, selectedFlowCliIds) {
  if (!Array.isArray(selectedFlowCliIds)) {
    throw new Error('Full runtime source resolution requires the Framework-generated Flow CLI selection.');
  }
  if (options.includeBunRuntime) {
    throw new Error('Bun is build-only and cannot be included in the Full runtime.');
  }
  const flowSources = resolveFlowRuntimeSources(options, selectedFlowCliIds);
  const nodeToolchain = findNodeToolchain(options.nodeBin, options.guiRoot);
  const pythonRoot = findPythonRoot(options.pythonRoot);
  const uvBin = requirePath(options.uvBin, 'uv binary');
  return {
    nodeToolchain,
    pythonRoot,
    uvBin,
    ...flowSources,
    mineruRepoRoot: fs.existsSync(path.join(options.mineruRoot, '.git')) ? options.mineruRoot : null,
  };
}
