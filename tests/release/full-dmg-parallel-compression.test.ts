import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import zlib from 'node:zlib';
import { createFullDmgImage, createTarZst } from '../../scripts/build-full-first-install-package/archive-output.ts';

test('ULMO uses all available compression tasks and cleans its intermediate image on success and failure', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-parallel-ulmo-'));
  const bin = path.join(root, 'bin');
  const log = path.join(root, 'commands.jsonl');
  const previous = { PATH: process.env.PATH, fail: process.env.OPL_TEST_CONVERT_FAIL };
  fs.mkdirSync(bin);
  const nodeBin = `'${process.execPath.replaceAll("'", "'\\''")}'`;
  fs.writeFileSync(path.join(bin, 'hdiutil'), `#!/bin/sh
exec ${nodeBin} --input-type=commonjs - "$@" <<'__OPL_TEST_NODE_EOF__'
const fs = require('node:fs');
const args = process.argv.slice(2);
if (args[0] === 'info') process.exit(0);
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + '\\n');
if (args[0] === 'convert' && process.env.OPL_TEST_CONVERT_FAIL === '1') process.exit(7);
fs.writeFileSync(args[0] === 'create' ? args[1] : args[args.indexOf('-o') + 1], 'image');
__OPL_TEST_NODE_EOF__
`, { mode: 0o755 });
  process.env.PATH = `${bin}${path.delimiter}${previous.PATH ?? ''}`;
  const stage = path.join(root, 'staging');
  fs.mkdirSync(stage);
  const target = path.join(root, 'Full.dmg');
  const scratchDirs = () => fs.readdirSync(root).filter((name) => name.startsWith('.opl-full-compression-'));
  try {
    const result = createFullDmgImage(target, stage, 'Full', 'ULMO');
    assert.equal(result.tasks, os.availableParallelism());
    const commands = fs.readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
    assert.equal(commands.length, 2);
    assert.equal(commands[0][0], 'create');
    assert.equal(commands[0][commands[0].indexOf('-format') + 1], 'UDRW');
    assert.equal(path.relative(stage, commands[0][1]).startsWith('..'), true);
    assert.deepEqual(commands[1], ['convert', commands[0][1], '-format', 'ULMO', '-tasks', String(os.availableParallelism()), '-o', target, '-ov']);
    assert.deepEqual(scratchDirs(), []);
    assert.equal(fs.existsSync(target), true);
    process.env.OPL_TEST_CONVERT_FAIL = '1';
    assert.throws(() => createFullDmgImage(target, stage, 'Full', 'ULMO'), /Command failed: hdiutil convert/);
    assert.deepEqual(scratchDirs(), []);
    assert.equal(fs.existsSync(target), false);
    delete process.env.OPL_TEST_CONVERT_FAIL;
    fs.writeFileSync(log, '');
    assert.equal(createFullDmgImage(target, stage, 'Full', 'UDZO', '9').method, 'direct_create');
    const direct = JSON.parse(fs.readFileSync(log, 'utf8').trim());
    assert.deepEqual(direct.slice(-2), ['-imagekey', 'zlib-level=9']);
  } finally {
    if (previous.PATH === undefined) delete process.env.PATH; else process.env.PATH = previous.PATH;
    if (previous.fail === undefined) delete process.env.OPL_TEST_CONVERT_FAIL; else process.env.OPL_TEST_CONVERT_FAIL = previous.fail;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Regression (SM-060b): createTarZst stages via sibling temp file with fsync and preserves existing archive on failure', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-tar-zst-atomic-'));
  try {
    const src = path.join(root, 'src');
    fs.mkdirSync(src);
    fs.writeFileSync(path.join(src, 'hello.txt'), 'deterministic payload\n');
    const archive = path.join(root, 'out', 'seed.tar.zst');
    createTarZst(archive, src, ['hello.txt']);
    assert.equal(fs.existsSync(archive), true);
    const baselineBytes = fs.readFileSync(archive);
    assert.ok(baselineBytes.length > 0);
    assert.deepEqual(fs.readdirSync(path.join(root, 'out')), ['seed.tar.zst']);

    // Failure during tar (missing entry) must NOT destroy or truncate the existing valid archive!
    assert.throws(() => createTarZst(archive, src, ['nonexistent-entry.txt']));
    assert.deepEqual(fs.readFileSync(archive), baselineBytes);
    assert.deepEqual(fs.readdirSync(path.join(root, 'out')), ['seed.tar.zst']);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('createTarZst passes explicit compression level without --long and produces Node zlib compatible output', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-tar-zst-level15-'));
  const bin = path.join(root, 'bin');
  const argsLog = path.join(root, 'zstd-args.jsonl');
  const previousPath = process.env.PATH;
  try {
    const src = path.join(root, 'src');
    fs.mkdirSync(src);
    const body = 'opl-full-runtime deterministic payload line\n'.repeat(128);
    fs.writeFileSync(path.join(src, 'hello.txt'), body);

    const realOut = path.join(root, 'real.tar.zst');
    createTarZst(realOut, src, ['hello.txt'], { level: 15 });
    const rawTar = zlib.zstdDecompressSync(fs.readFileSync(realOut));
    assert.equal(rawTar.toString('utf8').includes('opl-full-runtime deterministic payload line'), true);

    fs.mkdirSync(bin);
    const nodeBin = `'${process.execPath.replaceAll("'", "'\\''")}'`;
    fs.writeFileSync(path.join(bin, 'zstd'), `#!/bin/sh
exec ${nodeBin} --input-type=commonjs - "$@" <<'__OPL_TEST_ZSTD_EOF__'
const fs = require('node:fs');
const zlib = require('node:zlib');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(argsLog)}, JSON.stringify(args) + '\\n');
const outIndex = args.indexOf('-o');
const inFile = args[outIndex - 1];
const outFile = args[outIndex + 1];
fs.writeFileSync(outFile, zlib.zstdCompressSync(fs.readFileSync(inFile)));
__OPL_TEST_ZSTD_EOF__
`, { mode: 0o755 });
    process.env.PATH = `${bin}${path.delimiter}${previousPath ?? ''}`;
    const mockedOut = path.join(root, 'mocked.tar.zst');
    createTarZst(mockedOut, src, ['hello.txt'], { level: 15 });
    const recordedLines = fs.readFileSync(argsLog, 'utf8').trim().split('\n');
    const recorded = JSON.parse(recordedLines[0]!) as string[];
    assert.equal(recorded.includes('-T0'), true);
    assert.equal(recorded.includes('-15'), true);
    assert.equal(recorded.some((flag) => flag.startsWith('--long')), false);

    const defaultOut = path.join(root, 'default.tar.zst');
    createTarZst(defaultOut, src, ['hello.txt']);
    const afterDefaultLines = fs.readFileSync(argsLog, 'utf8').trim().split('\n');
    const defaultRecorded = JSON.parse(afterDefaultLines[1]!) as string[];
    assert.equal(defaultRecorded.includes('-T0'), true);
    assert.equal(defaultRecorded.includes('-19'), true);
    assert.equal(defaultRecorded.includes('--long=27'), true);
  } finally {
    if (previousPath === undefined) delete process.env.PATH; else process.env.PATH = previousPath;
    fs.rmSync(root, { recursive: true, force: true });
  }
});
