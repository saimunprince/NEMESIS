'use strict';
/**
 * Stand-in DLLs for GPL libraries that a permissively licensed DLL links to but this app never
 * calls (docs/qa/LICENSE_AND_DISTRIBUTION_AUDIT.md, Y-4 / LIC-06).
 *
 * PyAV's Windows wheel ships FFmpeg (LGPL) whose avcodec DLL links to libx264 and libx265, two
 * GPL video encoders. The voice engine uses PyAV (through aiortc) for audio only, so the encoders
 * are never opened, but Windows refuses to load avcodec when a DLL it imports is missing. This tool
 * writes a small DLL of our own with the same file name and the same exported names: every
 * exported function returns 0 (x264/x265 "open" calls then fail cleanly, NULL / error), and every
 * exported variable is zero-filled memory. No code or data of x264 or x265 is in it: only the
 * export names, read from the real DLL's export table so the loader can bind avcodec's imports.
 *
 *   node tools/pe-stub.js <real.dll> <out.dll>       write a stand-in for <real.dll>
 *   node tools/pe-stub.js --exports <file.dll>       print a DLL's exports
 *   node tools/pe-stub.js --imports <file.dll>       print the DLLs and names a DLL imports
 *
 * Used by tools/after-pack.js on Windows builds. Pure Node; writes PE32+ (x64) only.
 */
const fs = require('fs');

// ─── reading ─────────────────────────────────────────────────────────────────

function peHeaders(buf) {
  if (buf.readUInt16LE(0) !== 0x5a4d) throw new Error('not a PE file (no MZ)');
  const pe = buf.readUInt32LE(0x3c);
  if (buf.readUInt32LE(pe) !== 0x4550) throw new Error('not a PE file (no PE signature)');
  const machine = buf.readUInt16LE(pe + 4);
  const sections = buf.readUInt16LE(pe + 6);
  const optSize = buf.readUInt16LE(pe + 20);
  const opt = pe + 24;
  const magic = buf.readUInt16LE(opt);
  const pe32plus = magic === 0x20b;
  const dirBase = opt + (pe32plus ? 112 : 96);
  const dirs = [];
  for (let i = 0; i < 16; i += 1) dirs.push({ rva: buf.readUInt32LE(dirBase + i * 8), size: buf.readUInt32LE(dirBase + i * 8 + 4) });
  const secs = [];
  const secBase = opt + optSize;
  for (let i = 0; i < sections; i += 1) {
    const s = secBase + i * 40;
    secs.push({
      name: buf.toString('latin1', s, s + 8).replace(/\0+$/, ''),
      vsize: buf.readUInt32LE(s + 8),
      va: buf.readUInt32LE(s + 12),
      rawSize: buf.readUInt32LE(s + 16),
      raw: buf.readUInt32LE(s + 20),
      flags: buf.readUInt32LE(s + 36),
    });
  }
  return { machine, pe32plus, dirs, secs };
}

function rvaToOff(h, rva) {
  for (const s of h.secs) {
    if (rva >= s.va && rva < s.va + Math.max(s.vsize, s.rawSize)) return rva - s.va + s.raw;
  }
  throw new Error(`rva 0x${rva.toString(16)} is in no section`);
}

function cstrAt(buf, off) {
  let end = off;
  while (end < buf.length && buf[end] !== 0) end += 1;
  return buf.toString('latin1', off, end);
}

const IMAGE_SCN_MEM_EXECUTE = 0x20000000;

/** { dllName, base, functions: [{ ordinal, name|null, data, forwarder }] } of a DLL's export table. */
function readExports(buf) {
  const h = peHeaders(buf);
  const d = h.dirs[0];
  if (!d.rva) return { dllName: '', base: 1, functions: [] };
  const e = rvaToOff(h, d.rva);
  const dllName = cstrAt(buf, rvaToOff(h, buf.readUInt32LE(e + 12)));
  const base = buf.readUInt32LE(e + 16);
  const nFuncs = buf.readUInt32LE(e + 20);
  const nNames = buf.readUInt32LE(e + 24);
  const funcs = rvaToOff(h, buf.readUInt32LE(e + 28));
  const names = nNames ? rvaToOff(h, buf.readUInt32LE(e + 32)) : 0;
  const ords = nNames ? rvaToOff(h, buf.readUInt32LE(e + 36)) : 0;
  const nameOf = new Map();
  for (let i = 0; i < nNames; i += 1) {
    nameOf.set(buf.readUInt16LE(ords + i * 2), cstrAt(buf, rvaToOff(h, buf.readUInt32LE(names + i * 4))));
  }
  const functions = [];
  for (let i = 0; i < nFuncs; i += 1) {
    const rva = buf.readUInt32LE(funcs + i * 4);
    if (!rva) continue;
    const forwarder = rva >= d.rva && rva < d.rva + d.size;
    const sec = h.secs.find((s) => rva >= s.va && rva < s.va + Math.max(s.vsize, s.rawSize));
    const data = !forwarder && !(sec && (sec.flags & IMAGE_SCN_MEM_EXECUTE));
    functions.push({ ordinal: base + i, name: nameOf.get(i) || null, data, forwarder });
  }
  return { dllName, base, functions };
}

/** [{ dll, names: [string|'#ordinal'] }] of a DLL's import table. */
function readImports(buf) {
  const h = peHeaders(buf);
  const d = h.dirs[1];
  const out = [];
  if (!d.rva) return out;
  let desc = rvaToOff(h, d.rva);
  for (;;) {
    const thunkRva = buf.readUInt32LE(desc) || buf.readUInt32LE(desc + 16);
    const nameRva = buf.readUInt32LE(desc + 12);
    if (!nameRva) break;
    const dll = cstrAt(buf, rvaToOff(h, nameRva));
    const names = [];
    let t = rvaToOff(h, thunkRva);
    for (;;) {
      const lo = buf.readUInt32LE(t);
      const hi = h.pe32plus ? buf.readUInt32LE(t + 4) : 0;
      if (!lo && !hi) break;
      const byOrdinal = h.pe32plus ? (hi & 0x80000000) !== 0 : (lo & 0x80000000) !== 0;
      names.push(byOrdinal ? `#${lo & 0xffff}` : cstrAt(buf, rvaToOff(h, lo) + 2));
      t += h.pe32plus ? 8 : 4;
    }
    out.push({ dll, names });
    desc += 20;
  }
  return out;
}

// ─── writing ─────────────────────────────────────────────────────────────────

const align = (n, a) => Math.ceil(n / a) * a;
const FILE_ALIGN = 0x200;
const SECT_ALIGN = 0x1000;
const DATA_SLOT = 64; // bytes of zeroed memory behind each exported variable

/**
 * A PE32+ DLL named `dllName` exporting `functions` (from readExports): functions return 0,
 * variables are zero-filled. Ordinals and names are kept, so imports by either still bind.
 */
function buildStub({ dllName, base, functions }) {
  if (!functions.length) throw new Error('nothing to export');
  const list = functions.filter((f) => !f.forwarder);
  const maxOrd = Math.max(...list.map((f) => f.ordinal));
  const nFuncs = maxOrd - base + 1;
  const named = list.filter((f) => f.name).sort((a, b) => (Buffer.compare(Buffer.from(a.name, 'latin1'), Buffer.from(b.name, 'latin1'))));
  const vars = list.filter((f) => f.data);

  // .text (RX): DllMain (return TRUE), the shared "return 0" stub, then the export directory.
  const textRva = SECT_ALIGN;
  const code = Buffer.from([
    0xb8, 0x01, 0x00, 0x00, 0x00, 0xc3, // DllMain: mov eax, 1; ret
    0xcc, 0xcc,
    0x31, 0xc0, 0xc3, // stub: xor eax, eax; ret   (rax = 0)
    0xcc, 0xcc, 0xcc, 0xcc, 0xcc,
  ]);
  const entryRva = textRva;
  const stubRva = textRva + 8;
  const expRva = textRva + code.length;
  const exp = [];
  // Layout inside the export area: directory (40), functions (4*n), names (4*k), ordinals (2*k), strings.
  const dirOff = 0;
  const funcsOff = 40;
  const namesOff = funcsOff + 4 * nFuncs;
  const ordsOff = namesOff + 4 * named.length;
  let strOff = ordsOff + 2 * named.length;
  const strings = [];
  const dllNameOff = strOff;
  strings.push(Buffer.from(`${dllName}\0`, 'latin1'));
  strOff += strings[0].length;
  const nameOffs = [];
  for (const f of named) {
    nameOffs.push(strOff);
    const b = Buffer.from(`${f.name}\0`, 'latin1');
    strings.push(b);
    strOff += b.length;
  }
  const expSize = strOff;
  const expBuf = Buffer.alloc(expSize);
  // .data (RW, zero): one slot per variable.
  const textSize = code.length + expSize;
  const dataRva = textRva + align(textSize, SECT_ALIGN);
  const dataSize = Math.max(1, vars.length) * DATA_SLOT;
  const varRva = new Map(vars.map((f, i) => [f.ordinal, dataRva + i * DATA_SLOT]));

  expBuf.writeUInt32LE(0, dirOff); // Characteristics
  expBuf.writeUInt32LE(0, dirOff + 4); // TimeDateStamp (0: reproducible)
  expBuf.writeUInt32LE(expRva + dllNameOff, dirOff + 12);
  expBuf.writeUInt32LE(base, dirOff + 16);
  expBuf.writeUInt32LE(nFuncs, dirOff + 20);
  expBuf.writeUInt32LE(named.length, dirOff + 24);
  expBuf.writeUInt32LE(expRva + funcsOff, dirOff + 28);
  expBuf.writeUInt32LE(expRva + namesOff, dirOff + 32);
  expBuf.writeUInt32LE(expRva + ordsOff, dirOff + 36);
  const present = new Set(list.map((f) => f.ordinal));
  for (let i = 0; i < nFuncs; i += 1) {
    const ord = base + i;
    const rva = !present.has(ord) ? 0 : (varRva.get(ord) || stubRva);
    expBuf.writeUInt32LE(rva, funcsOff + i * 4);
  }
  named.forEach((f, i) => {
    expBuf.writeUInt32LE(expRva + nameOffs[i], namesOff + i * 4);
    expBuf.writeUInt16LE(f.ordinal - base, ordsOff + i * 2);
  });
  Buffer.concat(strings).copy(expBuf, ordsOff + 2 * named.length);
  exp.push(expBuf);

  const headersSize = FILE_ALIGN;
  const textRaw = align(textSize, FILE_ALIGN);
  const sizeOfImage = dataRva + align(dataSize, SECT_ALIGN);
  const out = Buffer.alloc(headersSize + textRaw);

  // DOS header: "MZ", e_lfanew = 0x40.
  out.writeUInt16LE(0x5a4d, 0);
  out.writeUInt32LE(0x40, 0x3c);
  const pe = 0x40;
  out.writeUInt32LE(0x4550, pe);
  // COFF header
  out.writeUInt16LE(0x8664, pe + 4); // AMD64
  out.writeUInt16LE(2, pe + 6); // sections
  out.writeUInt32LE(0, pe + 8); // timestamp
  out.writeUInt16LE(240, pe + 20); // optional header size (PE32+)
  out.writeUInt16LE(0x2022, pe + 22); // EXECUTABLE_IMAGE | LARGE_ADDRESS_AWARE | DLL
  // Optional header (PE32+)
  const o = pe + 24;
  out.writeUInt16LE(0x20b, o);
  out.writeUInt8(14, o + 2);
  out.writeUInt32LE(textRaw, o + 4); // SizeOfCode
  out.writeUInt32LE(0, o + 8); // SizeOfInitializedData
  out.writeUInt32LE(align(dataSize, FILE_ALIGN), o + 12); // SizeOfUninitializedData
  out.writeUInt32LE(entryRva, o + 16);
  out.writeUInt32LE(textRva, o + 20); // BaseOfCode
  out.writeBigUInt64LE(0x180000000n, o + 24); // ImageBase
  out.writeUInt32LE(SECT_ALIGN, o + 32);
  out.writeUInt32LE(FILE_ALIGN, o + 36);
  out.writeUInt16LE(6, o + 40); // OS version 6.0
  out.writeUInt16LE(0, o + 42);
  out.writeUInt16LE(0, o + 44); // image version
  out.writeUInt16LE(0, o + 46);
  out.writeUInt16LE(6, o + 48); // subsystem version 6.0
  out.writeUInt16LE(0, o + 50);
  out.writeUInt32LE(0, o + 52); // Win32VersionValue
  out.writeUInt32LE(sizeOfImage, o + 56);
  out.writeUInt32LE(headersSize, o + 60);
  out.writeUInt32LE(0, o + 64); // CheckSum
  out.writeUInt16LE(2, o + 68); // Subsystem: Windows GUI
  // DllCharacteristics: HIGH_ENTROPY_VA | DYNAMIC_BASE | NX_COMPAT. The code is position
  // independent (no absolute addresses), so no relocations are needed wherever it is loaded.
  out.writeUInt16LE(0x0160, o + 70);
  out.writeBigUInt64LE(0x100000n, o + 72); // stack reserve
  out.writeBigUInt64LE(0x1000n, o + 80); // stack commit
  out.writeBigUInt64LE(0x100000n, o + 88); // heap reserve
  out.writeBigUInt64LE(0x1000n, o + 96); // heap commit
  out.writeUInt32LE(0, o + 104); // LoaderFlags
  out.writeUInt32LE(16, o + 108); // NumberOfRvaAndSizes
  out.writeUInt32LE(expRva, o + 112); // export directory
  out.writeUInt32LE(expSize, o + 116);
  // Section headers
  const s0 = o + 240;
  out.write('.text', s0, 'latin1');
  out.writeUInt32LE(textSize, s0 + 8);
  out.writeUInt32LE(textRva, s0 + 12);
  out.writeUInt32LE(textRaw, s0 + 16);
  out.writeUInt32LE(headersSize, s0 + 20);
  out.writeUInt32LE(0x60000020, s0 + 36); // CODE | EXECUTE | READ
  const s1 = s0 + 40;
  out.write('.bss', s1, 'latin1');
  out.writeUInt32LE(dataSize, s1 + 8);
  out.writeUInt32LE(dataRva, s1 + 12);
  out.writeUInt32LE(0, s1 + 16); // no raw data: zero-filled by the loader
  out.writeUInt32LE(0, s1 + 20);
  out.writeUInt32LE(0xc0000080, s1 + 36); // UNINITIALIZED_DATA | READ | WRITE
  // Section bodies
  code.copy(out, headersSize);
  exp[0].copy(out, headersSize + code.length);
  return out;
}

/** A stand-in for the DLL at `realPath`, as bytes. */
function stubFor(realPath) {
  const ex = readExports(fs.readFileSync(realPath));
  if (!ex.functions.length) throw new Error(`${realPath}: exports nothing`);
  return buildStub(ex);
}

/** True when `buf` is a DLL this tool wrote (the code bytes at its entry point). */
function isStub(buf) {
  try {
    const h = peHeaders(buf);
    const t = h.secs.find((s) => s.name === '.text');
    if (!t || h.secs.length !== 2) return false;
    return buf.subarray(t.raw, t.raw + 11).equals(Buffer.from([0xb8, 1, 0, 0, 0, 0xc3, 0xcc, 0xcc, 0x31, 0xc0, 0xc3]));
  } catch { return false; }
}

if (require.main === module) {
  const [a, b] = process.argv.slice(2);
  if (a === '--exports') {
    const ex = readExports(fs.readFileSync(b));
    console.log(`${ex.dllName}: ${ex.functions.length} exports (base ${ex.base})`);
    for (const f of ex.functions) console.log(`  ${f.ordinal}\t${f.data ? 'data' : 'code'}\t${f.name || ''}`);
  } else if (a === '--imports') {
    for (const imp of readImports(fs.readFileSync(b))) console.log(`${imp.dll}: ${imp.names.length} (${imp.names.slice(0, 8).join(', ')}${imp.names.length > 8 ? ', ...' : ''})`);
  } else if (a && b) {
    fs.writeFileSync(b, stubFor(a));
    console.log(`wrote ${b}`);
  } else {
    console.error('usage: node tools/pe-stub.js <real.dll> <out.dll> | --exports <dll> | --imports <dll>');
    process.exit(2);
  }
}

module.exports = { readExports, readImports, buildStub, stubFor, isStub, peHeaders };
