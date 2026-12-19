'use strict';
/**
 * Pack the phone page for hosting (Cloudflare Pages, project "jarvis-phone"):
 *   node tools/pack-phone.js  →  release/phone-site.zip
 * Upload it under Workers & Pages → jarvis-phone → Create deployment.
 * config.json carries only the project's public address and publishable key.
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const ROOT = path.resolve(__dirname, '..');
const cloud = JSON.parse(fs.readFileSync(path.join(ROOT, 'electron', 'cloud.json'), 'utf8'));
// Private extras (TURN link with its key) live in phone.local.json, kept out of git.
const extras = fs.existsSync(path.join(ROOT, 'phone.local.json')) ? JSON.parse(fs.readFileSync(path.join(ROOT, 'phone.local.json'), 'utf8')) : {};
const files = {};
// vendor/: the account service's client, pinned and kept with the page (remediation D01).
const PAGE_FILES = ['index.html', 'app.js', 'style.css', 'manifest.json', 'logo.png', 'emblem.png', 'sw.js', 'orbitron-700.woff2', '_worker.js', 'vendor/supabase-js-2.120.1.umd.js', 'vendor/supabase-js-2.120.1.LICENSE.txt'];
for (const name of PAGE_FILES) {
  const file = path.join(ROOT, 'phone', name);
  if (fs.existsSync(file)) files[name] = fs.readFileSync(file);
}
// Every local file the page loads must be in the pack, or the hosted page breaks.
const html = String(files['index.html'] || '');
const missing = [...html.matchAll(/<(?:script|link)\b[^>]*\b(?:src|href)="\.\/([^"]+)"/g)].map((m) => m[1]).filter((name) => !files[name]);
if (!files['index.html'] || missing.length) {
  console.error('pack-phone: the page needs files that are not packed:', missing.join(', ') || 'index.html');
  process.exit(1);
}
files['config.json'] = Buffer.from(JSON.stringify({ supabaseUrl: cloud.supabaseUrl, publishableKey: cloud.publishableKey, turnUrl: extras.turnUrl || undefined }, null, 2));
files['_headers'] = Buffer.from('/*\n  Cache-Control: no-store\n  X-Content-Type-Options: nosniff\n  Referrer-Policy: no-referrer\n  Permissions-Policy: microphone=(self), camera=(self)\n');

// A plain zip (stored + deflated entries), enough for an upload.
const crcTable = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
const crc32 = (buf) => { let c = -1; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ -1) >>> 0; };
const local = [], central = [];
let offset = 0;
for (const [name, data] of Object.entries(files)) {
  const packed = zlib.deflateRawSync(data);
  const nameBuf = Buffer.from(name);
  const crc = crc32(data);
  const head = Buffer.alloc(30);
  head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(20, 4); head.writeUInt16LE(0, 6); head.writeUInt16LE(8, 8);
  head.writeUInt32LE(0, 10); head.writeUInt32LE(crc, 14); head.writeUInt32LE(packed.length, 18); head.writeUInt32LE(data.length, 22);
  head.writeUInt16LE(nameBuf.length, 26); head.writeUInt16LE(0, 28);
  local.push(head, nameBuf, packed);
  const dir = Buffer.alloc(46);
  dir.writeUInt32LE(0x02014b50, 0); dir.writeUInt16LE(20, 4); dir.writeUInt16LE(20, 6); dir.writeUInt16LE(0, 8); dir.writeUInt16LE(8, 10);
  dir.writeUInt32LE(0, 12); dir.writeUInt32LE(crc, 16); dir.writeUInt32LE(packed.length, 20); dir.writeUInt32LE(data.length, 24);
  dir.writeUInt16LE(nameBuf.length, 28); dir.writeUInt32LE(offset, 42);
  central.push(dir, nameBuf);
  offset += 30 + nameBuf.length + packed.length;
}
const centralBuf = Buffer.concat(central);
const end = Buffer.alloc(22);
end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 8); end.writeUInt16LE(Object.keys(files).length, 10);
end.writeUInt32LE(centralBuf.length, 12); end.writeUInt32LE(offset, 16);
const out = path.join(ROOT, 'release', 'phone-site.zip');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, Buffer.concat([...local, centralBuf, end]));
console.log('written', out, Object.keys(files).join(', '));
