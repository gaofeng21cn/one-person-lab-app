import fs from 'node:fs';

const MH_MAGIC_64_LE = 0xfeedfacf;
const MH_CIGAM_64_BE = 0xcffaedfe;
const MH_MAGIC_32_LE = 0xfeedface;
const MH_CIGAM_32_BE = 0xcefaedfe;
const FAT_MAGIC_BE = 0xcafebabe;
const FAT_CIGAM_LE = 0xbebafeca;
const FAT_MAGIC_64_BE = 0xcafebabf;
const FAT_CIGAM_64_LE = 0xbfbafeca;

const CPU_TYPE_ARM64 = 0x0100000c;

const LC_LOAD_DYLIB = 0x0c;
const LC_ID_DYLIB = 0x0d;
const LC_RPATH = 0x8000001c;
const LC_CODE_SIGNATURE = 0x1d;
const LC_LAZY_LOAD_DYLIB = 0x20;
const LC_LOAD_UPWARD_DYLIB = 0x80000023;
const LC_REEXPORT_DYLIB = 0x8000001f;
const LC_LOAD_WEAK_DYLIB = 0x80000018;

const DYLIB_LOAD_COMMANDS = new Set([
  LC_LOAD_DYLIB,
  LC_LOAD_WEAK_DYLIB,
  LC_REEXPORT_DYLIB,
  LC_LAZY_LOAD_DYLIB,
  LC_LOAD_UPWARD_DYLIB,
]);

const CSMAGIC_EMBEDDED_SIGNATURE = 0xfade0cc0;
const CSMAGIC_CODEDIRECTORY = 0xfade0c02;
const CSMAGIC_EMBEDDED_ENTITLEMENTS = 0xfade7171;
const CSMAGIC_BLOBWRAPPER = 0xfade0b01;
const CS_RUNTIME = 0x10000;

const MACH_O_FIRST4_HEX = new Set([
  'cafebabe',
  'cafebabf',
  'cefaedfe',
  'cffaedfe',
  'feedface',
  'feedfacf',
  'bebafeca',
  'bfbafeca',
]);

type MachOSlice = {
  offset: number;
  size: number;
  cputype: number;
  littleEndian: boolean;
  is64: boolean;
  ncmds: number;
  sizeofcmds: number;
  headerSize: number;
};

export type MachOLoadCommands = {
  installIds: string[];
  dependencies: string[];
  rpaths: string[];
};

export type MachOEmbeddedCodeSignature = {
  signed: boolean;
  entitlementsXml: string | null;
  identifier: string | null;
  teamIdentifier: string | null;
  flags: number;
  hardenedRuntime: boolean;
  hasCmsSignature: boolean;
};

export function isMachOFile(filePath: string): boolean {
  let fd: number;
  try {
    fd = fs.openSync(filePath, 'r');
  } catch {
    return false;
  }
  try {
    const header = Buffer.alloc(4);
    if (fs.readSync(fd, header, 0, header.length, 0) !== header.length) {
      return false;
    }
    if (!MACH_O_FIRST4_HEX.has(header.toString('hex'))) {
      return false;
    }
    // Java class files share 0xcafebabe with universal Mach-O binaries.
    // For fat headers, verify nfat_arch is a sane Mach-O architecture count.
    const magicBE = header.readUInt32BE(0);
    if (magicBE === FAT_MAGIC_BE || magicBE === FAT_MAGIC_64_BE) {
      const rest = Buffer.alloc(4);
      if (fs.readSync(fd, rest, 0, 4, 4) !== 4) return false;
      const nfat = rest.readUInt32BE(0);
      return nfat >= 1 && nfat <= 16;
    }
    return true;
  } finally {
    fs.closeSync(fd);
  }
}

function readSliceHeader(buffer: Buffer, offset: number, size: number): MachOSlice | null {
  if (offset < 0 || size < 28 || offset + 28 > buffer.length) return null;
  const leMagic = buffer.readUInt32LE(offset);
  let littleEndian: boolean;
  let is64: boolean;
  if (leMagic === MH_MAGIC_64_LE) {
    littleEndian = true;
    is64 = true;
  } else if (leMagic === MH_CIGAM_64_BE) {
    littleEndian = false;
    is64 = true;
  } else if (leMagic === MH_MAGIC_32_LE) {
    littleEndian = true;
    is64 = false;
  } else if (leMagic === MH_CIGAM_32_BE) {
    littleEndian = false;
    is64 = false;
  } else {
    return null;
  }
  const headerSize = is64 ? 32 : 28;
  if (offset + headerSize > buffer.length) return null;
  const readU32 = (pos: number) => (littleEndian ? buffer.readUInt32LE(pos) : buffer.readUInt32BE(pos));
  return {
    offset,
    size,
    cputype: readU32(offset + 4),
    littleEndian,
    is64,
    ncmds: readU32(offset + 16),
    sizeofcmds: readU32(offset + 20),
    headerSize,
  };
}

function listSlices(buffer: Buffer): MachOSlice[] {
  if (buffer.length < 8) return [];
  const magicBE = buffer.readUInt32BE(0);
  const magicLE = buffer.readUInt32LE(0);
  if (magicBE === FAT_MAGIC_BE || magicLE === FAT_CIGAM_LE || magicBE === FAT_MAGIC_64_BE || magicLE === FAT_CIGAM_64_LE) {
    const isFat64 = magicBE === FAT_MAGIC_64_BE || magicLE === FAT_CIGAM_64_LE;
    const isFatBE = magicBE === FAT_MAGIC_BE || magicBE === FAT_MAGIC_64_BE;
    const readFatU32 = (pos: number) => (isFatBE ? buffer.readUInt32BE(pos) : buffer.readUInt32LE(pos));
    const readFatU64 = (pos: number) => Number(isFatBE ? buffer.readBigUInt64BE(pos) : buffer.readBigUInt64LE(pos));
    const nfat = readFatU32(4);
    if (nfat < 1 || nfat > 16) return [];
    const archEntrySize = isFat64 ? 32 : 20;
    const slices: MachOSlice[] = [];
    for (let i = 0; i < nfat; i += 1) {
      const entryOffset = 8 + i * archEntrySize;
      if (entryOffset + archEntrySize > buffer.length) break;
      const sliceOffset = isFat64 ? readFatU64(entryOffset + 8) : readFatU32(entryOffset + 8);
      const sliceSize = isFat64 ? readFatU64(entryOffset + 16) : readFatU32(entryOffset + 12);
      const parsed = readSliceHeader(buffer, sliceOffset, sliceSize);
      if (parsed) slices.push(parsed);
    }
    return slices;
  }
  const single = readSliceHeader(buffer, 0, buffer.length);
  return single ? [single] : [];
}

function readCString(buffer: Buffer, start: number, end: number): string {
  const safeStart = Math.max(0, start);
  const safeEnd = Math.min(buffer.length, end);
  if (safeStart >= safeEnd) return '';
  let nul = safeStart;
  while (nul < safeEnd && buffer[nul] !== 0) {
    nul += 1;
  }
  return buffer.toString('utf8', safeStart, nul);
}

export function inspectMachOLoadCommands(filePath: string): MachOLoadCommands {
  const buffer = fs.readFileSync(filePath);
  const slices = listSlices(buffer);
  if (slices.length === 0) {
    throw new Error(`Not a valid Mach-O binary: ${filePath}`);
  }
  const installIds = new Set<string>();
  const dependencies = new Set<string>();
  const rpaths = new Set<string>();
  for (const slice of slices) {
    const readU32 = (pos: number) => (slice.littleEndian ? buffer.readUInt32LE(pos) : buffer.readUInt32BE(pos));
    let cursor = slice.offset + slice.headerSize;
    const end = Math.min(buffer.length, slice.offset + slice.headerSize + slice.sizeofcmds);
    for (let i = 0; i < slice.ncmds; i += 1) {
      if (cursor + 8 > end) break;
      const cmd = readU32(cursor);
      const cmdsize = readU32(cursor + 4);
      if (cmdsize < 8 || cursor + cmdsize > end) break;
      if (cmd === LC_ID_DYLIB && cmdsize >= 24) {
        const nameOffset = readU32(cursor + 8);
        const value = readCString(buffer, cursor + nameOffset, cursor + cmdsize);
        if (value) installIds.add(value);
      } else if (DYLIB_LOAD_COMMANDS.has(cmd) && cmdsize >= 24) {
        const nameOffset = readU32(cursor + 8);
        const value = readCString(buffer, cursor + nameOffset, cursor + cmdsize);
        if (value) dependencies.add(value);
      } else if (cmd === LC_RPATH && cmdsize >= 12) {
        const pathOffset = readU32(cursor + 8);
        const value = readCString(buffer, cursor + pathOffset, cursor + cmdsize);
        if (value) rpaths.add(value);
      }
      cursor += cmdsize;
    }
  }
  return {
    installIds: [...installIds],
    dependencies: [...dependencies],
    rpaths: [...rpaths],
  };
}

export function extractMachOEmbeddedCodeSignature(filePath: string): MachOEmbeddedCodeSignature {
  const empty: MachOEmbeddedCodeSignature = {
    signed: false,
    entitlementsXml: null,
    identifier: null,
    teamIdentifier: null,
    flags: 0,
    hardenedRuntime: false,
    hasCmsSignature: false,
  };
  const buffer = fs.readFileSync(filePath);
  const slices = listSlices(buffer);
  if (slices.length === 0) return empty;
  const preferredSlice = slices.find((slice) => slice.cputype === CPU_TYPE_ARM64) ?? slices[0];
  const readU32 = (pos: number) => (preferredSlice.littleEndian ? buffer.readUInt32LE(pos) : buffer.readUInt32BE(pos));
  let cursor = preferredSlice.offset + preferredSlice.headerSize;
  const end = Math.min(buffer.length, preferredSlice.offset + preferredSlice.headerSize + preferredSlice.sizeofcmds);
  let dataoff = 0;
  let datasize = 0;
  for (let i = 0; i < preferredSlice.ncmds; i += 1) {
    if (cursor + 8 > end) break;
    const cmd = readU32(cursor);
    const cmdsize = readU32(cursor + 4);
    if (cmdsize < 8 || cursor + cmdsize > end) break;
    if (cmd === LC_CODE_SIGNATURE && cmdsize >= 16) {
      dataoff = readU32(cursor + 8);
      datasize = readU32(cursor + 12);
      break;
    }
    cursor += cmdsize;
  }
  if (datasize < 12) return empty;
  const sigStart = preferredSlice.offset + dataoff;
  const sigEnd = Math.min(buffer.length, sigStart + datasize, preferredSlice.offset + preferredSlice.size);
  if (sigStart + 12 > sigEnd) return empty;
  if (buffer.readUInt32BE(sigStart) !== CSMAGIC_EMBEDDED_SIGNATURE) return empty;
  const superLen = Math.min(buffer.readUInt32BE(sigStart + 4), sigEnd - sigStart);
  const count = buffer.readUInt32BE(sigStart + 8);
  let entitlementsXml: string | null = null;
  let identifier: string | null = null;
  let teamIdentifier: string | null = null;
  let flags = 0;
  let hasCmsSignature = false;
  let foundCodeDir = false;

  for (let i = 0; i < count; i += 1) {
    const idxPos = sigStart + 12 + i * 8;
    if (idxPos + 8 > sigStart + superLen) break;
    const blobOffset = buffer.readUInt32BE(idxPos + 4);
    const blobStart = sigStart + blobOffset;
    if (blobStart + 8 > sigEnd) continue;
    const blobMagic = buffer.readUInt32BE(blobStart);
    const blobLen = buffer.readUInt32BE(blobStart + 4);
    const blobEnd = Math.min(sigEnd, blobStart + blobLen);
    if (blobLen < 8 || blobEnd > sigEnd) continue;

    if (blobMagic === CSMAGIC_EMBEDDED_ENTITLEMENTS && blobLen > 8) {
      const xml = buffer.toString('utf8', blobStart + 8, blobEnd).replace(/\0+$/, '');
      if (xml.trim()) entitlementsXml = xml;
    } else if (blobMagic === CSMAGIC_CODEDIRECTORY && blobLen >= 40 && !foundCodeDir) {
      foundCodeDir = true;
      const version = buffer.readUInt32BE(blobStart + 8);
      flags = buffer.readUInt32BE(blobStart + 12);
      const identOffset = buffer.readUInt32BE(blobStart + 20);
      if (identOffset > 0 && blobStart + identOffset < blobEnd) {
        const parsedIdent = readCString(buffer, blobStart + identOffset, blobEnd);
        if (parsedIdent) identifier = parsedIdent;
      }
      if (version >= 0x20200 && blobLen >= 52) {
        const teamOffset = buffer.readUInt32BE(blobStart + 48);
        if (teamOffset > 0 && blobStart + teamOffset < blobEnd) {
          const parsedTeam = readCString(buffer, blobStart + teamOffset, blobEnd);
          if (parsedTeam) teamIdentifier = parsedTeam;
        }
      }
    } else if (blobMagic === CSMAGIC_BLOBWRAPPER) {
      hasCmsSignature = blobLen > 8;
    }
  }

  return {
    signed: foundCodeDir,
    entitlementsXml,
    identifier,
    teamIdentifier,
    flags,
    hardenedRuntime: (flags & CS_RUNTIME) !== 0,
    hasCmsSignature,
  };
}
