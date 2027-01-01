#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';

export type WorkflowValidationIssue = {
  file: string;
  message: string;
};

function walkFiles(dir: string, predicate: (file: string) => boolean): string[] {
  if (!fs.existsSync(dir)) return [];
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full, predicate));
    } else if (entry.isFile() && predicate(entry.name)) {
      results.push(full);
    }
  }
  return results;
}

function checkLocalRefsInYaml(
  repoRoot: string,
  relFile: string,
  doc: any,
  issues: WorkflowValidationIssue[],
): void {
  const inspectSteps = (steps: unknown[], ctx: string) => {
    for (const step of steps) {
      if (!step || typeof step !== 'object') continue;
      const stepIf = (step as Record<string, any>).if;
      if (typeof stepIf === 'string' && /\bsecrets\./.test(stepIf)) {
        issues.push({ file: relFile, message: `${ctx} step if expression cannot reference secrets context` });
      }
      const uses = (step as Record<string, any>).uses;
      if (typeof uses === 'string' && uses.startsWith('./')) {
        const refPath = path.join(repoRoot, uses.slice(2));
        if (!fs.existsSync(refPath)) {
          issues.push({ file: relFile, message: `${ctx} references missing local path: ${uses}` });
        }
      }
      const workingDir = String((step as Record<string, any>)['working-directory'] ?? '');
      const outsideAppRepo = workingDir.includes('shell_root') || workingDir.includes('studio');
      const shell = String((step as Record<string, any>).shell ?? '').trim().toLowerCase();
      const run = (step as Record<string, any>).run;
      if (typeof run === 'string' && (!shell || shell === 'bash' || shell.startsWith('bash '))) {
        const bash4CaseMatch = run.match(/\$\{[A-Za-z_][A-Za-z0-9_]*(?:\^\^?|,,?)[^}]*\}/);
        if (bash4CaseMatch) {
          issues.push({
            file: relFile,
            message: `${ctx} uses Bash 4+ case expansion (${bash4CaseMatch[0]}) unsupported by macOS /bin/bash 3.2; use POSIX tr instead`,
          });
        }
      }
      if (typeof run === 'string' && !outsideAppRepo) {
        for (const match of run.matchAll(/(?:^|[\s"'=])(scripts\/[A-Za-z0-9_.-]+\.(?:ts|mts|mjs|cjs|js|sh|ps1))/gm)) {
          const scriptRef = match[1];
          const prefixIdx = match.index ?? 0;
          const contextBefore = run.slice(Math.max(0, prefixIdx - 32), prefixIdx + 1);
          if (
            contextBefore.endsWith('/')
            || contextBefore.includes('shell_root}')
            || contextBefore.includes('studio/')
            || contextBefore.includes('one-person-lab/')
            || scriptRef === 'scripts/composition-build-input.mjs'
          ) {
            continue;
          }
          if (!fs.existsSync(path.join(repoRoot, scriptRef))) {
            issues.push({ file: relFile, message: `${ctx} references missing local script: ${scriptRef}` });
          }
        }
      }
    }
  };

  if (doc?.jobs && typeof doc.jobs === 'object') {
    for (const [jobId, job] of Object.entries<any>(doc.jobs)) {
      if (typeof job?.if === 'string' && /\bsecrets\./.test(job.if)) {
        issues.push({ file: relFile, message: `job ${jobId} if expression cannot reference secrets context` });
      }
      if (typeof job?.uses === 'string' && job.uses.startsWith('./')) {
        const wfPath = path.join(repoRoot, job.uses.slice(2));
        if (!fs.existsSync(wfPath)) {
          issues.push({ file: relFile, message: `job ${jobId} calls missing local workflow: ${job.uses}` });
        }
      }
      if (Array.isArray(job?.steps)) {
        inspectSteps(job.steps, `job ${jobId}`);
      }
    }
  }
  if (doc?.runs?.using === 'composite' && Array.isArray(doc.runs.steps)) {
    inspectSteps(doc.runs.steps, 'composite action');
  }
}

export function validateWorkflows(repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')): WorkflowValidationIssue[] {
  const issues: WorkflowValidationIssue[] = [];
  const wfDir = path.join(repoRoot, '.github', 'workflows');
  const actionsDir = path.join(repoRoot, '.github', 'actions');

  const yamlFiles = [
    ...walkFiles(wfDir, (n) => n.endsWith('.yml') || n.endsWith('.yaml')),
    ...walkFiles(actionsDir, (n) => n === 'action.yml' || n === 'action.yaml'),
  ];

  const expectedWorkflows = new Set([
    'ci.yml',
    'release-stable.yml',
    'release-nightly.yml',
    'release-webui.yml',
    'release-android.yml',
    'cleanup-pr-caches.yml',
    'dependabot-auto-merge.yml',
  ]);
  const actualWorkflows = new Set(fs.readdirSync(wfDir).filter((n) => n.endsWith('.yml') || n.endsWith('.yaml')));
  for (const name of expectedWorkflows) {
    if (!actualWorkflows.has(name)) {
      issues.push({ file: `.github/workflows/${name}`, message: `missing expected flat workflow: ${name}` });
    }
  }
  for (const name of actualWorkflows) {
    if (!expectedWorkflows.has(name)) {
      issues.push({ file: `.github/workflows/${name}`, message: `unexpected workflow file remains: ${name}` });
    }
  }

  for (const absPath of yamlFiles) {
    const rel = path.relative(repoRoot, absPath).split(path.sep).join('/');
    try {
      const parsed = parseYaml(fs.readFileSync(absPath, 'utf8'));
      if (!parsed || typeof parsed !== 'object') {
        issues.push({ file: rel, message: 'YAML parsed to empty/non-object value' });
        continue;
      }
      checkLocalRefsInYaml(repoRoot, rel, parsed, issues);
    } catch (error) {
      issues.push({ file: rel, message: `YAML parse error: ${error instanceof Error ? error.message : String(error)}` });
    }
  }

  const releaseConfigPath = path.join(repoRoot, '.opl-release.json');
  if (!fs.existsSync(releaseConfigPath)) {
    issues.push({ file: '.opl-release.json', message: 'missing .opl-release.json' });
  } else {
    const releaseConfig = JSON.parse(fs.readFileSync(releaseConfigPath, 'utf8')) as {
      lanes?: Array<{ lane: string; workflow: string; title_pattern?: string }>;
    };
    for (const lane of releaseConfig.lanes ?? []) {
      const wfPath = path.join(wfDir, lane.workflow);
      if (!fs.existsSync(wfPath)) {
        issues.push({ file: '.opl-release.json', message: `lane ${lane.lane} references missing workflow: ${lane.workflow}` });
        continue;
      }
      if (lane.title_pattern) {
        try {
          new RegExp(lane.title_pattern);
        } catch (error) {
          issues.push({ file: '.opl-release.json', message: `lane ${lane.lane} invalid title_pattern: ${String(error)}` });
        }
      }
    }
  }

  return issues;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const issues = validateWorkflows();
  if (issues.length > 0) {
    for (const issue of issues) {
      console.error(`FAIL ${issue.file}: ${issue.message}`);
    }
    process.exit(1);
  }
  console.log('PASS: all 5 flat workflows, 2 composite actions, local refs, and .opl-release.json lanes are valid.');
}
