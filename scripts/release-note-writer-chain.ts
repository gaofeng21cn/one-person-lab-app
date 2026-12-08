import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export type ReleaseNoteWriter = {
  mode: 'online-ai' | 'mechanical'; model?: string;
  attempts: { provider: string; status: 'passed' | 'failed' }[];
  reason?: string;
  policy?: { repository: string; source_commit: string | null; policy_sha256: string };
};
export type WriterOptions = {
  copilotToken?: string; apiKey?: string;
  copilot?: (prompt: string, token: string) => Promise<string>; request?: typeof fetch;
};

export function resolvePreparedSharedWriterModule(): { module: string; sourceCommit: string | null } | null {
  if (process.env.OPL_RELEASE_NOTES_WRITER_MODULE !== undefined) {
    const explicit = process.env.OPL_RELEASE_NOTES_WRITER_MODULE.trim();
    return explicit ? { module: explicit, sourceCommit: process.env.OPL_RELEASE_NOTES_WRITER_SHA ?? null } : null;
  }
  const pointerPath = path.join(process.env.RUNNER_TEMP ?? os.tmpdir(), 'opl-shared-release-note-writer.json');
  if (!fs.existsSync(pointerPath)) {
    return null;
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(pointerPath, 'utf8'));
    if (typeof parsed?.module === 'string' && parsed.module.trim()) {
      return {
        module: parsed.module.trim(),
        sourceCommit: typeof parsed?.source_commit === 'string' ? parsed.source_commit : null,
      };
    }
  } catch {
    return null;
  }
  return null;
}

/** Thin product adapter. Model order, CLI version and transport live in opl-release. */
export async function writeWithReleaseNoteFallback<T>(
  prompt: string, accept: (content: string) => T, mechanical: () => T, options: WriterOptions = {},
): Promise<{ value: T; writer: ReleaseNoteWriter }> {
  let shared;
  try {
    const resolved = resolvePreparedSharedWriterModule();
    if (!resolved) throw new Error('shared_writer_unavailable');
    if (resolved.sourceCommit && !process.env.OPL_RELEASE_NOTES_WRITER_SHA) {
      process.env.OPL_RELEASE_NOTES_WRITER_SHA = resolved.sourceCommit;
    }
    shared = await import(pathToFileURL(resolved.module).href);
    if (typeof shared.writeWithReleaseNoteFallback !== 'function') throw new Error('invalid_shared_writer');
  } catch {
    return { value: mechanical(), writer: { mode: 'mechanical', attempts: [], reason: 'shared_writer_unavailable' } };
  }
  try { return await shared.writeWithReleaseNoteFallback(prompt, accept, mechanical, options); }
  catch {
    return { value: mechanical(), writer: { mode: 'mechanical', attempts: [], reason: 'shared_writer_failed' } };
  }
}
