#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { parseArgs as parseNodeArgs } from 'node:util';

import { listFullRuntimeNativeExecutables } from './build-full-first-install-package/runtime-native-trust.ts';
import {
  isDeveloperIdApplicationSignature,
  parseMacosCodeSignatureOutput,
} from './macos-code-signature.ts';

function parseArgs(argv: string[]) {
  const { values } = parseNodeArgs({
    args: argv,
    options: {
      'runtime-root': { type: 'string' },
      output: { type: 'string' },
      'require-spctl': { type: 'boolean' },
      'expected-team-id': { type: 'string' },
    },
    allowPositionals: false,
  });
  const parsed = {
    runtimeRoot: values['runtime-root'] ? path.resolve(values['runtime-root']) : '',
    output: values.output ? path.resolve(values.output) : '',
    requireSpctl: Boolean(values['require-spctl']),
    expectedTeamId: values['expected-team-id']?.trim() || '',
  };

  if (!parsed.runtimeRoot) {
    throw new Error('Pass --runtime-root <path>.');
  }
  return parsed;
}

function runCapture(command: string, args: string[]) {
  return spawnSync(command, args, {
    encoding: 'utf8',
    stdio: 'pipe',
  });
}

function hasExtendedAttribute(filePath: string, attributeName: string) {
  return runCapture('xattr', ['-p', attributeName, filePath]).status === 0;
}

function readCodeSignature(filePath: string) {
  const result = runCapture('codesign', ['-dv', '--verbose=4', filePath]);
  const output = `${result.stdout || ''}${result.stderr || ''}`;
  return parseMacosCodeSignatureOutput(output);
}

type VerifiedExecutableReport = {
  relative_path: string;
  assessment_kind: 'launched_executable' | 'loadable_native_code';
  codesign_status: 'passed' | 'failed_allowed_unsigned';
  spctl_status: 'passed' | 'failed_allowed_unsigned' | 'not_required';
  team_identifier: string | null;
  signature: string | null;
  signature_kind: ReturnType<typeof parseMacosCodeSignatureOutput>['signature_kind'];
  quarantine_status: 'present' | 'absent';
  provenance_status: 'present' | 'absent';
};

type VerificationDiagnostics = {
  codesign_stderr: string;
  spctl_stderr: string;
};

function singleLineStderr(result: { stdout?: string | null; stderr?: string | null; status?: number | null }) {
  if (result.status === 0) return '';
  const combined = `${result.stderr || ''}\n${result.stdout || ''}`.trim();
  return combined ? combined.replace(/\s+/g, ' ').slice(0, 500) : '';
}

function verifyExecutable(entry: { path: string; relative_path: string; requires_spctl: boolean }, requireSpctl: boolean): {
  report: VerifiedExecutableReport;
  diagnostics: VerificationDiagnostics;
} {
  const codesignResult = runCapture('codesign', ['--verify', '--strict', '--verbose=2', entry.path]);
  const shouldAssessSpctl = requireSpctl && entry.requires_spctl;
  const spctlResult = shouldAssessSpctl
    ? runCapture('spctl', ['--assess', '--type', 'execute', '--verbose=4', entry.path])
    : { status: 0, stdout: '', stderr: '' };
  const signature = readCodeSignature(entry.path);
  const codesignPassed = codesignResult.status === 0;
  const spctlPassed = spctlResult.status === 0;
  return {
    report: {
      relative_path: entry.relative_path,
      assessment_kind: entry.requires_spctl ? 'launched_executable' : 'loadable_native_code',
      codesign_status: codesignPassed ? 'passed' : 'failed_allowed_unsigned',
      spctl_status: shouldAssessSpctl ? (spctlPassed ? 'passed' : 'failed_allowed_unsigned') : 'not_required',
      team_identifier: signature.team_identifier,
      signature: signature.signature,
      signature_kind: signature.signature_kind,
      quarantine_status: hasExtendedAttribute(entry.path, 'com.apple.quarantine') ? 'present' : 'absent',
      provenance_status: hasExtendedAttribute(entry.path, 'com.apple.provenance') ? 'present' : 'absent',
    },
    diagnostics: {
      codesign_stderr: singleLineStderr(codesignResult),
      spctl_stderr: shouldAssessSpctl ? singleLineStderr(spctlResult) : '',
    },
  };
}

function isTrusted(entry: VerifiedExecutableReport, expectedTeamId: string) {
  return entry.codesign_status === 'passed'
    && (entry.spctl_status === 'passed' || entry.spctl_status === 'not_required')
    && entry.quarantine_status === 'absent'
    && isDeveloperIdApplicationSignature(entry, expectedTeamId);
}

function formatUntrustedExecutablesError(
  executables: VerifiedExecutableReport[],
  diagnosticsByPath: Map<string, VerificationDiagnostics>,
  expectedTeamId: string,
) {
  const untrusted = executables.filter((entry) => !isTrusted(entry, expectedTeamId));
  const detailLines = untrusted.slice(0, 25).map((entry) => {
    const diag = diagnosticsByPath.get(entry.relative_path);
    const extra = [
      diag?.codesign_stderr ? `codesign_stderr=${JSON.stringify(diag.codesign_stderr)}` : '',
      diag?.spctl_stderr ? `spctl_stderr=${JSON.stringify(diag.spctl_stderr)}` : '',
    ].filter(Boolean).join(' ');
    return `- ${entry.relative_path}: codesign=${entry.codesign_status} spctl=${entry.spctl_status} quarantine=${entry.quarantine_status} kind=${entry.signature_kind} team=${entry.team_identifier ?? 'missing'} signature=${entry.signature ?? 'missing'}${extra ? ` ${extra}` : ''}`;
  });
  if (untrusted.length > 25) {
    detailLines.push(`  ... ${untrusted.length - 25} more untrusted executable(s) omitted`);
  }
  return [
    `Full runtime native executable trust verification failed (${untrusted.length}/${executables.length} untrusted):`,
    ...detailLines,
  ].join('\n');
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  if (process.platform !== 'darwin') {
    throw new Error('Full runtime native trust verification must run on macOS.');
  }
  if (!fs.existsSync(options.runtimeRoot) || !fs.statSync(options.runtimeRoot).isDirectory()) {
    throw new Error(`Full runtime root not found: ${options.runtimeRoot}`);
  }
  if (options.expectedTeamId && !/^[A-Z0-9]{10}$/.test(options.expectedTeamId)) {
    throw new Error('--expected-team-id must be an exact 10-character Apple Team ID.');
  }

  const diagnosticsByPath = new Map<string, VerificationDiagnostics>();
  const executables = listFullRuntimeNativeExecutables(options.runtimeRoot).map((entry) => {
    const { report, diagnostics } = verifyExecutable(entry, options.requireSpctl);
    diagnosticsByPath.set(report.relative_path, diagnostics);
    return report;
  });
  const payload = {
    schema: 'opl_full_runtime_native_trust.v1',
    runtime_root: options.runtimeRoot,
    require_spctl: options.requireSpctl,
    expected_team_identifier: options.expectedTeamId || null,
    status: executables.every((entry) => isTrusted(entry, options.expectedTeamId))
      ? 'passed'
      : executables.every((entry) => entry.quarantine_status === 'absent') ? 'local_authorized_unsigned' : 'failed',
    executable_count: executables.length,
    executables,
  };

  const output = `${JSON.stringify(payload, null, 2)}\n`;
  if (options.output) {
    fs.mkdirSync(path.dirname(options.output), { recursive: true });
    fs.writeFileSync(options.output, output, 'utf8');
  } else {
    process.stdout.write(output);
  }
  if (
    payload.status !== 'passed'
    && (options.expectedTeamId || payload.status !== 'local_authorized_unsigned')
  ) {
    throw new Error(formatUntrustedExecutablesError(executables, diagnosticsByPath, options.expectedTeamId));
  }
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
