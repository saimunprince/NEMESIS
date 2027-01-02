'use strict';
// A saved file that is there but cannot be read is kept beside itself before the first save
// writes a new one: the small JSON files of
// main.js's jsonPair (user_profile.json), through electron/services/set-aside.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dirs = [];
const newDir = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-damaged-')); dirs.push(d); return d; };
test.after(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });
const quiet = { log() {}, warn() {} };
const asides = (dir, name) => fs.readdirSync(dir).filter((n) => n.startsWith(`${name}.damaged-`));

test('setAsideUnlessJson: keeps a file that is not JSON, leaves JSON and a missing file alone', () => {
  const { setAsideUnlessJson } = require('../../electron/services/set-aside');
  const dir = newDir();
  const file = path.join(dir, 'user_profile.json');
  assert.equal(setAsideUnlessJson(file, { log: quiet }), '', 'no file');
  fs.writeFileSync(file, 'null');
  assert.equal(setAsideUnlessJson(file, { log: quiet }), '', 'null is what an empty profile looks like');
  fs.writeFileSync(file, JSON.stringify({ name: 'A' }));
  assert.equal(setAsideUnlessJson(file, { log: quiet }), '');
  assert.deepEqual(asides(dir, 'user_profile.json'), []);
  const half = '{"name":"A","abou';
  fs.writeFileSync(file, half);
  const aside = setAsideUnlessJson(file, { log: quiet, now: () => 42 });
  assert.equal(aside, `${file}.damaged-42`);
  assert.equal(fs.readFileSync(aside, 'utf8'), half);
  assert.equal(fs.existsSync(file), false);
});

test('main.js: the small JSON stores keep a damaged file before they save over it', () => {
  const main = fs.readFileSync(path.join(__dirname, '..', '..', 'electron', 'main.js'), 'utf8');
  const writer = main.slice(main.indexOf('function writeJson('), main.indexOf('const OK = '));
  assert.match(writer, /setAsideUnlessJson\(file[^)]*\);[\s\S]*writeAtomic\(file/, 'kept aside before the write');
  // Every small JSON file of main.js is written through it: the profile, the wake word, the language.
  assert.match(main, /writeJson\(file\(\), /);
  assert.match(main, /writeJson\(WAKE_FILE\(\), /);
  assert.match(main, /writeJson\(languageFile\(\), /);
  assert.doesNotMatch(main.replace(writer, ''), /fs\.writeFileSync\((?:file\(\)|WAKE_FILE\(\)|languageFile\(\))/);
});
