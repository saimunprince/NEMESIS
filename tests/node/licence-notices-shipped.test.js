'use strict';
// LIC-FREEFALL (final QA): freefall's MIT notice travels with the product. The installer copies
// licenses/ to resources/licenses/ (electron-builder.yml extraResources); the same text is in
// docs/THIRD_PARTY_NOTICES.md section 3a and docs/SOURCE_PROVENANCE.md. Reads files only; no build.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const yaml = require('js-yaml');

const ROOT = path.join(__dirname, '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');
const builder = yaml.load(read('electron-builder.yml'));
const NOTICE = 'licenses/freefall-MIT.txt';

/** The MIT text from "MIT License" to the closing "SOFTWARE." of a file or a fenced block. */
function mitText(text, after = 0) {
  const start = text.indexOf('MIT License\n\nCopyright (c) 2026 Freefall contributors', after);
  assert.ok(start >= 0, 'freefall MIT text not found');
  const end = text.indexOf('OTHER DEALINGS IN THE\nSOFTWARE.', start);
  assert.ok(end > start, 'MIT text not complete');
  return text.slice(start, end + 'OTHER DEALINGS IN THE\nSOFTWARE.'.length);
}

test('LIC-FREEFALL: the installer copies the licenses folder on every target', () => {
  const entry = (builder.extraResources || []).find((e) => e && e.from === 'licenses');
  assert.ok(entry, 'electron-builder.yml extraResources has no licenses entry');
  assert.equal(entry.to, 'licenses');
  assert.equal(entry.filter, undefined, 'the whole folder ships, nothing filtered out');
  // Not overridden per platform: no target-level extraResources replaces the shared list.
  for (const key of ['win', 'linux', 'mac', 'nsis', 'deb', 'pacman']) assert.equal((builder[key] || {}).extraResources, undefined, key);
  assert.ok(fs.existsSync(path.join(ROOT, NOTICE)), `${NOTICE} is missing`);
});

test('LIC-FREEFALL: the shipped notice carries the full MIT text, the same in every copy', () => {
  const shipped = read(NOTICE);
  const text = mitText(shipped);
  assert.match(text, /Permission is hereby granted, free of charge/);
  assert.match(text, /The above copyright notice and this permission notice shall be included in all\ncopies or substantial portions of the Software\./);
  assert.match(shipped, /github\.com\/walidboulanouar\/freefall, commit 67d3757/);
  const notices = read('docs/THIRD_PARTY_NOTICES.md');
  const section = notices.indexOf('## 3a. Code adapted from freefall');
  assert.ok(section > 0, 'THIRD_PARTY_NOTICES.md has no freefall section');
  assert.equal(mitText(notices, section), text, 'THIRD_PARTY_NOTICES.md differs from the shipped notice');
  const provenance = read('docs/SOURCE_PROVENANCE.md');
  assert.equal(mitText(provenance, provenance.indexOf('### freefall licence notice (MIT)')), text, 'SOURCE_PROVENANCE.md differs');
});

test('LIC-FREEFALL: every engine file with the freefall attribution is named in the shipped notice', () => {
  const shipped = read(NOTICE);
  const engine = path.join(ROOT, 'jarvis-voice', 'jarvis_voice');
  const attributed = [];
  (function walk(dir) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { if (e.name !== '__pycache__') walk(p); continue; }
      if (!e.name.endsWith('.py')) continue;
      if (fs.readFileSync(p, 'utf8').includes('Parts adapted from freefall (')) attributed.push(path.relative(engine, p).split(path.sep).join('/'));
    }
  })(engine);
  assert.ok(attributed.length >= 7, `found ${attributed.length} attributed files`);
  const flat = shipped.replace(/\s+/g, ' ');
  for (const rel of attributed) assert.ok(flat.includes(rel), `${rel} is not named in ${NOTICE}`);
  const data = JSON.parse(read('jarvis-voice/tests/freefall_typed_cases.json'));
  assert.match(JSON.stringify(data.about || ''), /freefall/i, 'the test data names freefall');
  // The test data stays in the repository (electron-builder.yml filters out tests/), so the shipped
  // notice names it as repository-only rather than as part of resources/jarvis-voice.
  assert.ok(flat.includes('jarvis-voice/tests/freefall_typed_cases.json'), 'the test data is not named');
  assert.match(flat, /freefall_typed_cases\.json \(attribution in its "about" field\); it is repository-only and is not in the installer/);
  const notices = read('docs/THIRD_PARTY_NOTICES.md').replace(/\s+/g, ' ');
  assert.match(notices, /freefall_typed_cases\.json` \(attribution in its `about` field\); it is repository-only and is not in the installer/);
});
