import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { ensurePackagedRuntimeFilesOwnerWritable } from '../../../scripts/build-full-first-install-package/archive-output.ts';
import { directorySizeBytes } from '../../../scripts/build-full-first-install-package/filesystem.ts';
import { createPosixModeTempRoot } from '../native-posix-temp.ts';

test('Full payload staging makes regular files owner-writable without changing executable bits', () => {
  const runtimeRoot = createPosixModeTempRoot('opl-full-runtime-modes-');
  try {
    const dataFile = path.join(runtimeRoot, 'python', '_emoji_codes.py');
    const executableFile = path.join(runtimeRoot, 'bin', 'python3');
    fs.mkdirSync(path.dirname(dataFile), { recursive: true });
    fs.mkdirSync(path.dirname(executableFile), { recursive: true });
    fs.writeFileSync(dataFile, "EMOJI = {'lab': 'test'}\n", 'utf8');
    fs.writeFileSync(executableFile, '#!/bin/sh\nexit 0\n', 'utf8');
    fs.chmodSync(dataFile, 0o444);
    fs.chmodSync(executableFile, 0o555);

    assert.deepEqual(ensurePackagedRuntimeFilesOwnerWritable(runtimeRoot), {
      scanned_files: 2,
      updated_files: 2,
    });
    assert.equal(fs.statSync(dataFile).mode & 0o777, 0o644);
    assert.equal(fs.statSync(executableFile).mode & 0o777, 0o755);
    assert.equal(fs.readFileSync(dataFile, 'utf8'), "EMOJI = {'lab': 'test'}\n");

    assert.deepEqual(ensurePackagedRuntimeFilesOwnerWritable(runtimeRoot), {
      scanned_files: 2,
      updated_files: 0,
    });
  } finally {
    fs.rmSync(runtimeRoot, { recursive: true, force: true });
  }
});

test('directory size counts a nested directory symlink once without following it', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-directory-size-symlink-'));
  try {
    const file = path.join(root, 'real', 'sub', 'f');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'abc', 'utf8');
    fs.mkdirSync(path.join(root, 'plain'), { recursive: true });
    const link = path.join(root, 'plain', 'link');
    fs.symlinkSync('../real', link);

    assert.equal(fs.lstatSync(link).size, 7);
    assert.equal(directorySizeBytes(root), 10);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
