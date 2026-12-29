'use strict';
// A saved file that is there but cannot be read is kept beside itself before the first save
// writes a new one: boards.json (electron/services/boards/service.js) and the small JSON files of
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

test('boards.json: a damaged file is kept aside before the first save, a good one is not', () => {
  const B = require('../../electron/services/boards/service');
  const make = (dir) => B.createBoards({ userDataDir: dir, serialAvailable: () => true, listPorts: async () => [], openPort: () => { throw new Error('no port'); }, log: quiet });

  const dir = newDir();
  const half = '{"enabled":true,"boards":[{"id":"b1","name":"Living ro';
  fs.writeFileSync(path.join(dir, 'boards.json'), half);
  const svc = make(dir);
  assert.deepEqual(asides(dir, 'boards.json'), [], 'reading alone moves nothing');
  assert.equal(svc.setHomeAssistant(true).ok, true);
  const kept = asides(dir, 'boards.json');
  assert.equal(kept.length, 1, 'the damaged file is kept');
  assert.equal(fs.readFileSync(path.join(dir, kept[0]), 'utf8'), half);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'boards.json'), 'utf8')).homeAssistant, true);
  svc.setHomeAssistant(false);
  assert.equal(asides(dir, 'boards.json').length, 1, 'only once');
  svc.shutdown();

  const good = newDir();
  fs.writeFileSync(path.join(good, 'boards.json'), JSON.stringify({ enabled: false, boards: [] }));
  const ok = make(good);
  ok.setHomeAssistant(true);
  assert.deepEqual(asides(good, 'boards.json'), []);
  ok.shutdown();

  const none = newDir();
  const fresh = make(none);
  fresh.setHomeAssistant(true);
  assert.deepEqual(asides(none, 'boards.json'), []);
  fresh.shutdown();
});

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
