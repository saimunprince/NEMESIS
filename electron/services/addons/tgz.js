'use strict';
/**
 * Takes one regular file out of a .tgz (an npm package tarball) without unpacking the rest, as a
 * stream, so a 300+ MB binary never sits in memory. Pure Node (zlib); no tar package needed.
 *
 * Understands ustar headers (name + prefix), pax extended headers ('x', for long names) and GNU
 * long names ('L'). Global pax headers ('g') and every other entry are skipped.
 */
const fs = require('fs');
const zlib = require('zlib');

const BLOCK = 512;

function cstr(buf, start, len) {
  const slice = buf.subarray(start, start + len);
  const nul = slice.indexOf(0);
  return slice.subarray(0, nul < 0 ? slice.length : nul).toString('utf8');
}

function octal(buf, start, len) {
  const text = cstr(buf, start, len).trim();
  return text ? parseInt(text, 8) : 0;
}

function paxPath(data) {
  // "<len> path=<value>\n" records.
  const text = data.toString('utf8');
  let i = 0;
  while (i < text.length) {
    const sp = text.indexOf(' ', i);
    if (sp < 0) break;
    const len = parseInt(text.slice(i, sp), 10);
    if (!len) break;
    const record = text.slice(sp + 1, i + len - 1);
    const eq = record.indexOf('=');
    if (eq > 0 && record.slice(0, eq) === 'path') return record.slice(eq + 1);
    i += len;
  }
  return null;
}

/**
 * Write the entry named `entryName` (e.g. "package/bin/claude.exe") of `tgzPath` to `dest`.
 * Resolves with its size; rejects with code 'entry_missing' when the archive has no such file.
 */
function extractEntry(tgzPath, entryName, dest) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (err, v) => { if (settled) return; settled = true; if (err) reject(err); else resolve(v); };
    const input = fs.createReadStream(tgzPath);
    const gunzip = zlib.createGunzip();

    let pending = Buffer.alloc(0);
    // state: header | data | pad | done
    let state = 'header';
    let remaining = 0;
    let padding = 0;
    let longName = null;
    let collect = null; // Buffer[] while reading a pax / long-name body
    let collectKind = '';
    let out = null;
    let written = 0;
    let found = false;

    const stopAll = () => { input.unpipe(gunzip); input.destroy(); gunzip.destroy(); };

    const onEntryEnd = () => {
      if (collect) {
        const body = Buffer.concat(collect);
        if (collectKind === 'x') longName = paxPath(body) || longName;
        else if (collectKind === 'L') longName = cstr(body, 0, body.length);
        collect = null;
        collectKind = '';
      }
    };

    const consume = (chunk) => {
      pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
      while (pending.length) {
        if (state === 'header') {
          if (pending.length < BLOCK) return;
          const h = pending.subarray(0, BLOCK);
          pending = pending.subarray(BLOCK);
          if (h.every((b) => b === 0)) continue; // end-of-archive blocks
          const size = octal(h, 124, 12);
          const type = String.fromCharCode(h[156] || 48);
          const magic = cstr(h, 257, 6);
          const prefix = magic.startsWith('ustar') ? cstr(h, 345, 155) : '';
          let name = cstr(h, 0, 100);
          if (prefix) name = `${prefix}/${name}`;
          if (longName && type !== 'x' && type !== 'L' && type !== 'g') { name = longName; longName = null; }
          remaining = size;
          padding = (BLOCK - (size % BLOCK)) % BLOCK;
          if (type === 'x' || type === 'L') { collect = []; collectKind = type; }
          else if ((type === '0' || type === '\0' || type === '7') && name === entryName) {
            found = true;
            out = fs.createWriteStream(dest, { mode: 0o755 });
            out.on('error', (err) => { stopAll(); finish(err); });
          }
          state = remaining ? 'data' : (padding ? 'pad' : 'header');
          if (!remaining) {
            onEntryEnd();
            if (out) { const o = out; out = null; o.end(() => { stopAll(); finish(null, 0); }); state = 'done'; return; }
          }
        } else if (state === 'data') {
          const take = Math.min(remaining, pending.length);
          const part = pending.subarray(0, take);
          pending = pending.subarray(take);
          remaining -= take;
          if (collect) collect.push(Buffer.from(part));
          else if (out) { written += part.length; if (!out.write(part)) { gunzip.pause(); out.once('drain', () => gunzip.resume()); } }
          if (remaining === 0) {
            onEntryEnd();
            if (out) {
              const o = out;
              out = null;
              state = 'done';
              o.end(() => { stopAll(); finish(null, written); });
              return;
            }
            state = padding ? 'pad' : 'header';
          }
        } else if (state === 'pad') {
          const take = Math.min(padding, pending.length);
          pending = pending.subarray(take);
          padding -= take;
          if (padding === 0) state = 'header';
        } else {
          return;
        }
      }
    };

    gunzip.on('data', (c) => { try { consume(c); } catch (err) { stopAll(); finish(err); } });
    gunzip.on('end', () => {
      if (settled) return;
      if (!found) { const e = new Error(`${entryName} is not in the archive`); e.code = 'entry_missing'; finish(e); return; }
      if (state !== 'done') { const e = new Error('The archive ended early'); e.code = 'truncated'; finish(e); }
    });
    gunzip.on('error', (err) => { if (!settled) { err.code = err.code || 'bad_archive'; finish(err); } });
    input.on('error', (err) => finish(err));
    input.pipe(gunzip);
  });
}

module.exports = { extractEntry, paxPath };
