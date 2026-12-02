#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

type BoundaryOptions = {
  root?: string;
  phase?: string;
  reportPass?: boolean;
};

const defaultAppRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const forbiddenRootPackageFields = [
  'aioncoreVersion',
  'dependencies',
  'electronRebuild',
  'engines',
  'lint-staged',
  'main',
  'optionalDependencies',
  'overrides',
  'patchedDependencies',
  'productName',
  'resolutions',
  'workspaces',
];

const forbiddenRootBuildArtifacts = [
  'index.js',
  path.join('out', 'main', 'index.js'),
  path.join('out', 'preload', 'index.js'),
  path.join('out', 'renderer', 'index.html'),
];

function readJson(filePath: string): any {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function formatPhase(phase: string | undefined): string {
  return phase ? ` (${phase})` : '';
}

function assertRootScripts(packageJson: any, failures: string[]): void {
  if (!packageJson.scripts || typeof packageJson.scripts !== 'object' || Array.isArray(packageJson.scripts)) {
    failures.push('package.json must expose App root wrapper scripts');
    return;
  }

  for (const [scriptName, command] of Object.entries(packageJson.scripts)) {
    if (typeof command !== 'string' || !command.trim()) {
      failures.push(`package.json script ${scriptName} must be a non-empty string`);
    }
  }
}

function assertRootPackageJson(packageJsonPath: string, failures: string[]): void {
  if (!fs.existsSync(packageJsonPath)) {
    failures.push('missing App root package.json');
    return;
  }

  const packageJson = readJson(packageJsonPath);
  if (!packageJson || typeof packageJson !== 'object' || Array.isArray(packageJson)) {
    failures.push('package.json must be an object');
    return;
  }
  if (packageJson.name !== 'one-person-lab-app') {
    failures.push(`package.json name must stay one-person-lab-app, got ${JSON.stringify(packageJson.name)}`);
  }
  if (packageJson.private !== true) {
    failures.push('package.json private must stay true for the App product wrapper');
  }
  if (packageJson.type !== 'module') {
    failures.push(`package.json type must stay module, got ${JSON.stringify(packageJson.type)}`);
  }

  assertRootScripts(packageJson, failures);

  const devDependencies = packageJson.devDependencies;
  if (devDependencies !== undefined && (
    !devDependencies || typeof devDependencies !== 'object' || Array.isArray(devDependencies) ||
    Object.values(devDependencies).some((version) => typeof version !== 'string' || !version.trim())
  )) {
    failures.push('package.json devDependencies must map names to non-empty version strings');
  }

  for (const field of forbiddenRootPackageFields) {
    if (Object.hasOwn(packageJson, field)) {
      failures.push(`package.json must not contain shell package field ${field}`);
    }
  }
}

function assertRootBuildArtifacts(appRoot: string, failures: string[]): void {
  for (const artifact of forbiddenRootBuildArtifacts) {
    const absolutePath = path.join(appRoot, artifact);
    if (fs.existsSync(absolutePath)) {
      failures.push(`shell build artifact must not exist at App root: ${artifact}`);
    }
  }
}

export function assertAppRootBoundary(options: BoundaryOptions = {}): void {
  const appRoot = path.resolve(options.root ?? defaultAppRoot);
  const packageJsonPath = path.join(appRoot, 'package.json');
  const failures: string[] = [];

  assertRootPackageJson(packageJsonPath, failures);
  assertRootBuildArtifacts(appRoot, failures);

  if (failures.length > 0) {
    throw new Error(`App root boundary violation${formatPhase(options.phase)}:\n- ${failures.join('\n- ')}`);
  }

  if (options.reportPass) {
    console.log('PASS: App root package wrapper and shell build artifact boundary are intact');
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  assertAppRootBoundary({ reportPass: true });
}
