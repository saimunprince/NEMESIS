'use strict';
// The owner's rule (docs/PLATFORM_ARCHITECTURE.md sections 1 and 8.2): an if/else on the OS name
// spread through the code is platform detection, not cross-platform architecture. Only the
// platform layer reads the OS. Files that did so before the layer existed are listed, with their
// line counts, in platform-guard-allowlist.json; that list may only shrink.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const { scanAll } = require('../../tools/platform-guard');
const allow = require('./platform-guard-allowlist.json');

const found = scanAll();

for (const side of ['node', 'python']) {
  test(`${side}: no new OS check outside the platform layer`, () => {
    const added = [];
    for (const [file, lines] of Object.entries(found[side])) {
      const entry = allow[side][file];
      if (!entry) added.push(`${file}: ${lines} line(s) read the OS. Use the platform layer (electron/platform) instead.`);
      else if (lines > entry.lines) added.push(`${file}: ${lines} lines read the OS, the allowlist has ${entry.lines}. Use the platform layer instead of adding one.`);
    }
    assert.deepEqual(added, []);
  });

  test(`${side}: the allowlist is not stale (a check that was moved is written down)`, () => {
    const stale = [];
    for (const [file, entry] of Object.entries(allow[side])) {
      const now = found[side][file] || 0;
      if (now < entry.lines) stale.push(`${file}: allowlist says ${entry.lines}, the file now has ${now}. Lower it in platform-guard-allowlist.json${now ? '' : ' (remove the entry)'}.`);
    }
    assert.deepEqual(stale, []);
  });
}

test('every allowlist entry gives a reason', () => {
  for (const side of ['node', 'python']) {
    for (const [file, entry] of Object.entries(allow[side])) assert.ok(entry.reason && entry.reason.length > 10, `${side} ${file}`);
  }
});

test('the scan really finds checks (a broken scan would pass everything)', () => {
  assert.ok(Object.keys(found.node).length > 10);
  assert.ok(Object.keys(found.python).length > 5);
  assert.ok(found.node['electron/main.js'] > 0);
  assert.ok(found.python['jarvis-voice/jarvis_voice/hostos.py'] > 0);
});

test('the platform layer itself is not scanned, and it is where the OS is read', () => {
  assert.equal(Object.keys(found.node).some((f) => f.startsWith('electron/platform/')), false);
  const resolver = fs.readFileSync(path.join(__dirname, '..', '..', 'electron', 'platform', 'index.js'), 'utf8');
  assert.match(resolver, /process\.platform/);
});
