'use strict';
// Guard against Electron APIs that Electron 45 removed or deprecated (found by diffing the
// 33.x and 45.6.0 electron.d.ts). Scans electron/**/*.js as text, so it runs in plain Node.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..', 'electron');

function sourceFiles(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== 'node_modules') sourceFiles(p, out); } else if (p.endsWith('.js')) out.push(p);
  }
  return out;
}

function findHits(patterns, { skip = [] } = {}) {
  const hits = [];
  for (const file of sourceFiles(ROOT)) {
    const rel = path.relative(ROOT, file).split(path.sep).join('/');
    if (skip.includes(rel)) continue;
    fs.readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
      if (/^\s*(\/\/|\*|\/\*)/.test(line)) return;
      for (const re of patterns) if (re.test(line)) hits.push(`${rel}:${i + 1}: ${line.trim().slice(0, 120)}`);
    });
  }
  return hits;
}

test("Electron's own clipboard is not called with the removed sync helpers", () => {
  // `clipboard.x(` with nothing before `clipboard` = the Electron module, not a compat wrapper.
  const removed = 'readHTML|readImage|writeHTML|writeImage|readRTF|writeRTF|readBookmark|writeBookmark|readBuffer|writeBuffer|readFindText|writeFindText|availableFormats';
  const hits = findHits([new RegExp(`(?<![.\\w])clipboard\\.(${removed})\\b`)], { skip: ['services/clipboard-compat.js'] });
  assert.deepStrictEqual(hits, []);
});

test('no API that Electron 45 removed or deprecated is used', () => {
  const hits = findHits([
    /\.(isUnityRunning|isAeroGlassEnabled|getBitmap|setPreloads|getPreloads|findFrameByRoutingId|getFromVersionID)\s*\(/,
    /\.routingId\b/,
    /'plugin-crashed'/,
    /\bquotas\s*:/,
    /\b(openAsHidden|wasOpenedAsHidden|restoreState)\b/,
  ]);
  assert.deepStrictEqual(hits, []);
});

test("'console-message' handlers take the event object, not the deprecated positional arguments", () => {
  const hits = findHits([/on\(\s*'console-message'\s*,\s*\(\s*\w+\s*,/]);
  assert.deepStrictEqual(hits, []);
});

test('safeStorage sync calls stay inside key-store.js (which prefers the async API after init)', () => {
  const hits = findHits([/\b(encryptString|decryptString|isEncryptionAvailable)\s*\(/], { skip: ['services/key-store.js'] });
  assert.deepStrictEqual(hits, []);
});
