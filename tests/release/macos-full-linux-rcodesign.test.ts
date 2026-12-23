import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { parse as parseYaml } from 'yaml';

import {
  extractMachOEmbeddedCodeSignature,
  inspectMachOLoadCommands,
  isMachOFile,
} from '../../scripts/build-full-first-install-package/macho-inspect.ts';
import {
  extractSubmissionId,
  isCrossTargetMacosBuild,
  isRcodesignConfigured,
  notarizeDmgWithRcodesign,
  signAppBundleShallowWithRcodesign,
  signMachOBinaryWithRcodesign,
} from '../../scripts/build-full-first-install-package/rcodesign-signer.ts';
import {
  createFullDmgImageLinux,
  resolveLinuxDmgCompressorArgs,
  verifyUdifKolyTrailer,
} from '../../scripts/build-full-first-install-package/archive-output.ts';
import { assertStandardBaseProductInputsAtCommit } from '../../scripts/prepare-full-standard-base.ts';
import { isIgnorableCrossTargetSwiftCltRpath } from '../../scripts/build-full-first-install-package/precompression.ts';

function align4(n: number): number {
  return (n + 3) & ~3;
}

function makeDylibCommand(cmd: number, value: string): Buffer {
  const strBytes = Buffer.from(`${value}\0`, 'utf8');
  const cmdsize = align4(24 + strBytes.length);
  const buf = Buffer.alloc(cmdsize);
  buf.writeUInt32LE(cmd, 0);
  buf.writeUInt32LE(cmdsize, 4);
  buf.writeUInt32LE(24, 8);
  strBytes.copy(buf, 24);
  return buf;
}

function makeRpathCommand(value: string): Buffer {
  const strBytes = Buffer.from(`${value}\0`, 'utf8');
  const cmdsize = align4(12 + strBytes.length);
  const buf = Buffer.alloc(cmdsize);
  buf.writeUInt32LE(0x8000001c, 0);
  buf.writeUInt32LE(cmdsize, 4);
  buf.writeUInt32LE(12, 8);
  strBytes.copy(buf, 12);
  return buf;
}

function makeEmbeddedCodeSignature(input: {
  identifier: string;
  teamId?: string;
  flags?: number;
  entitlementsXml?: string;
  includeCms?: boolean;
}): Buffer {
  const identBytes = Buffer.from(`${input.identifier}\0`, 'utf8');
  const teamBytes = input.teamId ? Buffer.from(`${input.teamId}\0`, 'utf8') : Buffer.alloc(0);
  const identOffset = 52;
  const teamOffset = input.teamId ? identOffset + identBytes.length : 0;
  const cdPayloadLen = identOffset + identBytes.length + teamBytes.length;
  const cdBlob = Buffer.alloc(cdPayloadLen);
  cdBlob.writeUInt32BE(0xfade0c02, 0); // CSMAGIC_CODEDIRECTORY
  cdBlob.writeUInt32BE(cdPayloadLen, 4);
  cdBlob.writeUInt32BE(0x20500, 8); // version
  cdBlob.writeUInt32BE(input.flags ?? 0x10000, 12); // flags (CS_RUNTIME)
  cdBlob.writeUInt32BE(identOffset, 20);
  if (input.teamId) cdBlob.writeUInt32BE(teamOffset, 48);
  identBytes.copy(cdBlob, identOffset);
  if (input.teamId) teamBytes.copy(cdBlob, teamOffset);

  const blobs: Array<{ type: number; data: Buffer }> = [{ type: 0, data: cdBlob }];
  if (input.entitlementsXml) {
    const xmlBytes = Buffer.from(input.entitlementsXml, 'utf8');
    const entBlob = Buffer.alloc(8 + xmlBytes.length);
    entBlob.writeUInt32BE(0xfade7171, 0); // CSMAGIC_EMBEDDED_ENTITLEMENTS
    entBlob.writeUInt32BE(entBlob.length, 4);
    xmlBytes.copy(entBlob, 8);
    blobs.push({ type: 5, data: entBlob });
  }
  if (input.includeCms !== false) {
    const cms = Buffer.alloc(16, 0xaa);
    cms.writeUInt32BE(0xfade0b01, 0); // CSMAGIC_BLOBWRAPPER
    cms.writeUInt32BE(cms.length, 4);
    blobs.push({ type: 0x10000, data: cms });
  }

  const headerSize = 12 + blobs.length * 8;
  const totalLen = headerSize + blobs.reduce((sum, b) => sum + b.data.length, 0);
  const superBlob = Buffer.alloc(totalLen);
  superBlob.writeUInt32BE(0xfade0cc0, 0); // CSMAGIC_EMBEDDED_SIGNATURE
  superBlob.writeUInt32BE(totalLen, 4);
  superBlob.writeUInt32BE(blobs.length, 8);
  let cursor = headerSize;
  blobs.forEach((blob, i) => {
    superBlob.writeUInt32BE(blob.type, 12 + i * 8);
    superBlob.writeUInt32BE(cursor, 12 + i * 8 + 4);
    blob.data.copy(superBlob, cursor);
    cursor += blob.data.length;
  });
  return superBlob;
}

function buildSyntheticMachO64(input: {
  installId?: string;
  deps?: string[];
  rpaths?: string[];
  signature?: Buffer;
}): Buffer {
  const cmds: Buffer[] = [];
  if (input.installId) cmds.push(makeDylibCommand(0x0d, input.installId));
  for (const dep of input.deps ?? []) cmds.push(makeDylibCommand(0x0c, dep));
  for (const rpath of input.rpaths ?? []) cmds.push(makeRpathCommand(rpath));
  let sigCmd: Buffer | null = null;
  if (input.signature) {
    sigCmd = Buffer.alloc(16);
    sigCmd.writeUInt32LE(0x1d, 0);
    sigCmd.writeUInt32LE(16, 4);
    cmds.push(sigCmd);
  }
  const sizeofcmds = cmds.reduce((sum, c) => sum + c.length, 0);
  const header = Buffer.alloc(32);
  header.writeUInt32LE(0xfeedfacf, 0); // MH_MAGIC_64
  header.writeUInt32LE(0x0100000c, 4); // CPU_TYPE_ARM64
  header.writeUInt32LE(cmds.length, 16);
  header.writeUInt32LE(sizeofcmds, 20);

  const dataoff = 32 + sizeofcmds;
  if (sigCmd && input.signature) {
    sigCmd.writeUInt32LE(dataoff, 8);
    sigCmd.writeUInt32LE(input.signature.length, 12);
  }
  return Buffer.concat([header, ...cmds, ...(input.signature ? [input.signature] : [])]);
}

function buildFatBinary(slice: Buffer, cputype = 0x0100000c): Buffer {
  const header = Buffer.alloc(28);
  header.writeUInt32BE(0xcafebabe, 0); // FAT_MAGIC
  header.writeUInt32BE(1, 4); // nfat_arch
  header.writeUInt32BE(cputype, 8);
  header.writeUInt32BE(28, 16); // offset
  header.writeUInt32BE(slice.length, 20); // size
  return Buffer.concat([header, slice]);
}

function makeFakeDmg(filePath: string): void {
  const body = Buffer.alloc(1024, 0x11);
  Buffer.from('koly', 'ascii').copy(body, body.length - 512);
  fs.writeFileSync(filePath, body);
}

test('macho-inspect parses 64-bit Mach-O and Fat load commands and embedded signatures', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-macho-test-'));
  try {
    const entXml = '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>com.apple.security.cs.allow-jit</key><true/></dict></plist>';
    const sig = makeEmbeddedCodeSignature({
      identifier: 'org.nodejs.node',
      teamId: 'SVVC4TA784',
      flags: 0x10000,
      entitlementsXml: entXml,
      includeCms: true,
    });
    const macho = buildSyntheticMachO64({
      installId: '@rpath/libtest.dylib',
      deps: ['@rpath/libtest.dylib', '/usr/lib/libSystem.B.dylib', '@loader_path/../lib/libfoo.dylib'],
      rpaths: ['@loader_path/../lib'],
      signature: sig,
    });
    const thinPath = path.join(dir, 'node');
    const fatPath = path.join(dir, 'node-fat');
    const javaClassPath = path.join(dir, 'Demo.class');
    fs.writeFileSync(thinPath, macho);
    fs.writeFileSync(fatPath, buildFatBinary(macho));
    // Java class header shares 0xcafebabe but has high minor/major version word (>16).
    const fakeClass = Buffer.alloc(16);
    fakeClass.writeUInt32BE(0xcafebabe, 0);
    fakeClass.writeUInt32BE(0x00000041, 4);
    fs.writeFileSync(javaClassPath, fakeClass);

    assert.equal(isMachOFile(thinPath), true);
    assert.equal(isMachOFile(fatPath), true);
    assert.equal(isMachOFile(javaClassPath), false);

    for (const target of [thinPath, fatPath]) {
      assert.deepEqual(inspectMachOLoadCommands(target), {
        installIds: ['@rpath/libtest.dylib'],
        dependencies: ['@rpath/libtest.dylib', '/usr/lib/libSystem.B.dylib', '@loader_path/../lib/libfoo.dylib'],
        rpaths: ['@loader_path/../lib'],
      });
      const parsedSig = extractMachOEmbeddedCodeSignature(target);
      assert.equal(parsedSig.signed, true);
      assert.equal(parsedSig.identifier, 'org.nodejs.node');
      assert.equal(parsedSig.teamIdentifier, 'SVVC4TA784');
      assert.equal(parsedSig.hardenedRuntime, true);
      assert.equal(parsedSig.hasCmsSignature, true);
      assert.equal(parsedSig.entitlementsXml, entXml);
    }

    if (process.platform === 'darwin' && isMachOFile(process.execPath)) {
      const realLoads = inspectMachOLoadCommands(process.execPath);
      assert.ok(realLoads.dependencies.some((dep) => dep.startsWith('/usr/lib/')));
      const realSig = extractMachOEmbeddedCodeSignature(process.execPath);
      assert.equal(realSig.signed, true);
      assert.ok(realSig.identifier);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('rcodesign helpers preserve entitlements, pass exact flags, and clean up secret files', () => {
  assert.equal(isCrossTargetMacosBuild({ OPL_FULL_TARGET_PLATFORM: 'darwin' }, 'linux'), true);
  assert.equal(isCrossTargetMacosBuild({ OPL_FULL_TARGET_PLATFORM: 'darwin' }, 'darwin'), false);
  assert.equal(isRcodesignConfigured({
    OPL_MACOS_SIGNER: 'rcodesign',
    OPL_RCODESIGN_P12_FILE: '/tmp/cert.p12',
    OPL_RCODESIGN_P12_PASSWORD_FILE: '/tmp/cert.pass',
  }), true);
  assert.equal(extractSubmissionId('created submission 11111111-2222-3333-4444-555555555555'), '11111111-2222-3333-4444-555555555555');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-rcodesign-test-'));
  try {
    const entXml = '<?xml version="1.0"?><plist><dict><key>com.apple.security.cs.allow-jit</key><true/></dict></plist>';
    const binary = path.join(dir, 'officecli');
    fs.writeFileSync(binary, buildSyntheticMachO64({
      signature: makeEmbeddedCodeSignature({ identifier: 'io.officecli', teamId: 'OLDTEAM123', entitlementsXml: entXml }),
    }));
    const env = {
      OPL_RCODESIGN_BIN: 'rcodesign',
      OPL_MACOS_SIGNER: 'rcodesign',
      OPL_RCODESIGN_P12_FILE: path.join(dir, 'cert.p12'),
      OPL_RCODESIGN_P12_PASSWORD_FILE: path.join(dir, 'cert.pass'),
      EXPECTED_TEAM_ID: 'SVVC4TA784',
      APPLE_API_KEY_BASE64: Buffer.from('FAKE-P8-KEY').toString('base64'),
      APPLE_API_KEY_ID: 'KEY123',
      APPLE_API_ISSUER_ID: 'ISSUER456',
    };
    const calls: string[][] = [];
    const seenEntPaths: string[] = [];
    const postBin = signMachOBinaryWithRcodesign(binary, {
      env,
      runCapture: (_cmd, args) => {
        calls.push(args);
        const entIdx = args.indexOf('--entitlements-xml-file');
        if (entIdx >= 0) {
          seenEntPaths.push(args[entIdx + 1]);
          assert.equal(fs.readFileSync(args[entIdx + 1], 'utf8'), entXml);
        }
        fs.writeFileSync(binary, buildSyntheticMachO64({
          signature: makeEmbeddedCodeSignature({ identifier: 'io.officecli', teamId: 'SVVC4TA784', entitlementsXml: entXml }),
        }));
        return { status: 0, stdout: 'signed ok', stderr: '' };
      },
    });
    assert.equal(postBin?.teamIdentifier, 'SVVC4TA784');
    assert.equal(calls[0].includes('--code-signature-flags'), true);
    assert.equal(calls[0].includes('runtime'), true);
    assert.equal(calls[0].includes('--for-notarization'), true);
    assert.equal(calls[0].includes('--binary-identifier'), true);
    assert.equal(seenEntPaths.length, 1);
    assert.equal(fs.existsSync(seenEntPaths[0]), false);

    // Shallow bundle signing preserves main + inner resource entitlements and swaps atomically.
    const appPath = path.join(dir, 'One Person Lab.app');
    const mainExe = path.join(appPath, 'Contents', 'MacOS', 'One Person Lab');
    const innerExe = path.join(appPath, 'Contents', 'Resources', 'app.asar.unpacked', 'node_modules', '@pnpm', 'exe', 'pnpm');
    fs.mkdirSync(path.dirname(mainExe), { recursive: true });
    fs.mkdirSync(path.dirname(innerExe), { recursive: true });
    fs.writeFileSync(path.join(appPath, 'Contents', 'Info.plist'), '<plist><dict><key>CFBundleExecutable</key><string>One Person Lab</string></dict></plist>');
    fs.writeFileSync(mainExe, buildSyntheticMachO64({
      signature: makeEmbeddedCodeSignature({ identifier: 'cn.onepersonlab.opl', teamId: 'SVVC4TA784', entitlementsXml: entXml }),
    }));
    fs.writeFileSync(innerExe, buildSyntheticMachO64({
      signature: makeEmbeddedCodeSignature({ identifier: 'pnpm', teamId: 'SVVC4TA784', entitlementsXml: entXml }),
    }));
    const bundleCalls: string[][] = [];
    signAppBundleShallowWithRcodesign(appPath, {
      env,
      runCapture: (_cmd, args) => {
        bundleCalls.push(args);
        const outDir = args[args.length - 1];
        fs.cpSync(appPath, outDir, { recursive: true });
        fs.mkdirSync(path.join(outDir, 'Contents', '_CodeSignature'), { recursive: true });
        fs.writeFileSync(path.join(outDir, 'Contents', '_CodeSignature', 'CodeResources'), '<plist/>');
        return { status: 0, stdout: '', stderr: '' };
      },
    });
    assert.equal(bundleCalls[0].includes('--shallow'), true);
    assert.equal(bundleCalls[0].some((arg) => arg.startsWith('Contents/Resources/app.asar.unpacked/node_modules/@pnpm/exe/pnpm:')), false);
    assert.equal(fs.existsSync(path.join(appPath, 'Contents', '_CodeSignature', 'CodeResources')), true);

    // DMG signing, API key encoding, notarization, and cleanup.
    const dmgPath = path.join(dir, 'One-Person-Lab-Full-1.0.10-mac-arm64.dmg');
    const receiptPath = path.join(dir, 'receipt.json');
    makeFakeDmg(dmgPath);
    const notaryCalls: string[][] = [];
    let leakedSecretFile = '';
    const receipt = notarizeDmgWithRcodesign({
      dmgPath,
      outputPath: receiptPath,
      env,
      runCapture: (_cmd, args) => {
        notaryCalls.push(args);
        if (args[0] === 'encode-app-store-connect-api-key') {
          fs.writeFileSync(args[2], '{"key_id":"KEY123"}');
          leakedSecretFile = args[2];
        }
        if (args[0] === 'notary-submit') {
          return { status: 0, stdout: 'submission ID: aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee\nAccepted', stderr: '' };
        }
        return { status: 0, stdout: '', stderr: '' };
      },
    });
    assert.equal(receipt.status, 'passed');
    assert.equal(receipt.notarization.id, 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee');
    assert.equal(notaryCalls.map((args) => args[0]).join(','), 'sign,encode-app-store-connect-api-key,notary-submit');
    assert.equal(notaryCalls[2].includes('--wait'), true);
    assert.equal(notaryCalls[2].includes('--staple'), true);
    assert.equal(fs.existsSync(leakedSecretFile), false);
    assert.equal(JSON.parse(fs.readFileSync(receiptPath, 'utf8')).credential_mode, 'app_store_connect_api_key_rcodesign');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Linux DMG helper maps compression formats, validates HFS+ root, and checks koly trailer', () => {
  assert.deepEqual(resolveLinuxDmgCompressorArgs('ULMO', '9'), { compressor: 'lzma', args: ['-c', 'lzma', '-l', '5'] });
  assert.deepEqual(resolveLinuxDmgCompressorArgs('UDZO', '9'), { compressor: 'zlib', args: ['-c', 'zlib', '-l', '9'] });
  assert.deepEqual(resolveLinuxDmgCompressorArgs('ULFO', '9'), { compressor: 'lzfse', args: ['-c', 'lzfse'] });

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-linux-dmg-test-'));
  const prevEnv = {
    mkfs: process.env.OPL_MKFS_HFSPLUS_BIN,
    hfs: process.env.OPL_HFSPLUS_BIN,
    dmg: process.env.OPL_DMG_BIN,
  };
  try {
    const fakeTool = path.join(dir, 'tool');
    fs.writeFileSync(fakeTool, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    process.env.OPL_MKFS_HFSPLUS_BIN = fakeTool;
    process.env.OPL_HFSPLUS_BIN = fakeTool;
    process.env.OPL_DMG_BIN = fakeTool;
    const staging = path.join(dir, 'stage');
    fs.mkdirSync(path.join(staging, 'One Person Lab.app'), { recursive: true });
    const targetDmg = path.join(dir, 'out.dmg');
    const calls: string[][] = [];
    const info = createFullDmgImageLinux(targetDmg, staging, 'One Person Lab Full', 'ULMO', '9', {
      runCommand: (cmd, args) => {
        calls.push([cmd, ...args]);
        if (args[0] === '-c') makeFakeDmg(args[args.length - 1]);
        return { status: 0, stdout: '', stderr: '' } as any;
      },
      runCaptureCommand: () => ({ status: 0, stdout: 'Applications\nOne Person Lab.app\n', stderr: '' } as any),
    });
    assert.equal(info.method, 'linux_hfsplus_libdmg');
    assert.equal(info.compressor, 'lzma');
    assert.doesNotThrow(() => verifyUdifKolyTrailer(targetDmg));
    assert.equal(calls.some((c) => c.includes('clone_link') && c.includes('addall')), true);
    assert.equal(calls.some((c) => c.includes('-c') && c.includes('lzma') && c.includes('build')), true);

    const badDmg = path.join(dir, 'bad.dmg');
    fs.writeFileSync(badDmg, Buffer.alloc(1024, 0));
    assert.throws(() => verifyUdifKolyTrailer(badDmg), /koly trailer/);
  } finally {
    if (prevEnv.mkfs === undefined) delete process.env.OPL_MKFS_HFSPLUS_BIN; else process.env.OPL_MKFS_HFSPLUS_BIN = prevEnv.mkfs;
    if (prevEnv.hfs === undefined) delete process.env.OPL_HFSPLUS_BIN; else process.env.OPL_HFSPLUS_BIN = prevEnv.hfs;
    if (prevEnv.dmg === undefined) delete process.env.OPL_DMG_BIN; else process.env.OPL_DMG_BIN = prevEnv.dmg;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('packaging advance verification matches committed product inputs and release-stable.yml wires Linux rcodesign + real macOS verification', () => {
  const repoRoot = path.resolve(import.meta.dirname, '../..');
  const head = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: repoRoot, encoding: 'utf8' }).stdout.trim();
  assert.doesNotThrow(() => assertStandardBaseProductInputsAtCommit(repoRoot, head));

  const wf = parseYaml(fs.readFileSync(path.join(repoRoot, '.github/workflows/release-stable.yml'), 'utf8')) as any;
  const stdSteps = wf.jobs['build-macos-standard'].steps as any[];
  assert.equal(stdSteps.some((s) => s.name === 'Prepare rcodesign credentials (Linux)'), false);

  const fullSteps = wf.jobs['build-full'].steps as any[];
  assert.ok(fullSteps.find((s) => s.name === 'Resolve published Standard base (Linux cross-assembly)'));
  assert.ok(fullSteps.find((s) => s.name === 'Setup Linux tools for macOS Full cross-assembly (rcodesign + mozilla/libdmg-hfsplus)'));
  assert.ok(fullSteps.find((s) => s.name === 'Materialize darwin-arm64 payloads on Linux'));
  assert.ok(fullSteps.find((s) => s.name === 'Prepare rcodesign credentials (Linux)'));
  assert.ok(fullSteps.find((s) => s.name === 'Cleanup rcodesign credentials (Linux)' && String(s.if).includes('always()')));

  const vmSteps = wf.jobs['vm-smoke-full'].steps as any[];
  const realVerify = vmSteps.find((s) => s.name === 'Verify Full DMG signature, staple, Gatekeeper, and native trust on real macOS');
  assert.ok(realVerify);
  assert.match(String(realVerify.run), /hdiutil verify/);
  assert.match(String(realVerify.run), /xcrun stapler validate/);
  assert.match(String(realVerify.run), /spctl --assess --type execute/);
  assert.match(String(realVerify.run), /verify-full-runtime-native-trust\.ts/);
});

test('isIgnorableCrossTargetSwiftCltRpath allows unmodified nested helper Swift CLT rpath only on cross-target Linux', () => {
  const prevTarget = process.env.OPL_FULL_TARGET_PLATFORM;
  try {
    process.env.OPL_FULL_TARGET_PLATFORM = 'darwin';
    const rel = 'Contents/Resources/app.asar.unpacked/node_modules/@deepseek-ai/dsh-cua-macos/native/bin/darwin-arm64/hash/DSH Computer Use.app/Contents/MacOS/dsh-cua-native';
    const rpath = '/Library/Developer/CommandLineTools/usr/lib/swift-6.2/macosx';
    const expected = process.platform !== 'darwin';
    assert.equal(isIgnorableCrossTargetSwiftCltRpath(rel, rpath, '/tmp/dsh-cua-native', ['/usr/lib/swift', rpath], ['/usr/lib/swift/libswiftCore.dylib'], new Set()), expected);
    assert.equal(isIgnorableCrossTargetSwiftCltRpath(rel, rpath, '/tmp/dsh-cua-native', ['/usr/lib/swift', rpath], ['@rpath/libmissing.dylib'], new Set()), false);
    assert.equal(isIgnorableCrossTargetSwiftCltRpath(rel, '/opt/homebrew/lib', '/tmp/dsh-cua-native', ['/usr/lib/swift', '/opt/homebrew/lib'], [], new Set()), false);
    assert.equal(isIgnorableCrossTargetSwiftCltRpath('Contents/Resources/other/bin', rpath, '/tmp/bin', [rpath], [], new Set()), false);
  } finally {
    if (prevTarget === undefined) delete process.env.OPL_FULL_TARGET_PLATFORM;
    else process.env.OPL_FULL_TARGET_PLATFORM = prevTarget;
  }
});
