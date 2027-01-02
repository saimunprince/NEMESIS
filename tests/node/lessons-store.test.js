'use strict';
// P13 lessons from failures: the app's side (electron/services/lessons-store.js + lessons-handlers.js).
// The engine (jarvis_voice/lessons.py) writes lessons.json in the shape used below.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createLessonsStore, MAX_LESSONS } = require('../../electron/services/lessons-store');
const { registerLessons } = require('../../electron/main/ipc/lessons-handlers');

const DAY = 86400 * 1000;
const NOW = 1_800_000_000_000;

function fakeIpc() {
  const handlers = new Map();
  return { handlers, handle: (ch, fn) => handlers.set(ch, fn), call: (ch, arg) => handlers.get(ch)({}, arg) };
}

function setup() {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lessons-'));
  const dir = path.join(userDataDir, 'voice-beta-agent', 'lessons');
  fs.mkdirSync(dir, { recursive: true });
  const write = (lessons) => fs.writeFileSync(path.join(dir, 'lessons.json'), JSON.stringify({ version: 1, lessons }));
  return { userDataDir, dir, write };
}

const lesson = (tool, kind, last, extra = {}) => ({ tool, kind, lesson: `(${kind})`, count: 1, first: last, last, ...extra });

test('on by default; lists the engine lessons newest first, drops broken and stale rows', () => {
  const { userDataDir, write } = setup();
  const store = createLessonsStore({ userDataDir, now: () => NOW });
  // Version 1: the list also carries the switch of "ways that worked", off until turned on.
  assert.deepEqual(store.list(), { ok: true, enabled: true, lessons: [], max: MAX_LESSONS, procedures: { enabled: false, count: 0 } });
  write([
    lesson('Glob', 'not_found', NOW - 2 * DAY, { count: 3 }),
    lesson('web_search', 'timeout', NOW - DAY),
    lesson('../evil', 'not_found', NOW),
    lesson('Read', 'made_up_kind', NOW),
    lesson('Old', 'timeout', NOW - 60 * DAY),
    'junk',
  ]);
  const { lessons } = store.list();
  assert.deepEqual(lessons.map((l) => [l.tool, l.kind, l.count]), [['web_search', 'timeout', 1], ['Glob', 'not_found', 3]]);
  // Only what the engine is allowed to keep comes through: no error text field exists to leak.
  assert.deepEqual(Object.keys(lessons[0]).sort(), ['count', 'first', 'kind', 'last', 'tool']);
});

test('switch off / on is saved for the engine; clear deletes and stamps cleared_at', () => {
  const { userDataDir, dir, write } = setup();
  let now = NOW;
  const store = createLessonsStore({ userDataDir, now: () => now });
  write([lesson('Glob', 'not_found', NOW - DAY)]);
  fs.writeFileSync(path.join(dir, 'procedures.json'), JSON.stringify({ version: 1, procedures: [] }));
  assert.equal(store.setEnabled(false).enabled, false);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8')).enabled, false);
  assert.equal(store.setEnabled(true).enabled, true);
  now = NOW + 1000;
  const cleared = store.clear();
  assert.deepEqual(cleared.lessons, []);
  assert.equal(fs.existsSync(path.join(dir, 'lessons.json')), false);
  // The ways that worked (engine procedures.py) live beside the lessons and are cleared with them.
  assert.equal(fs.existsSync(path.join(dir, 'procedures.json')), false);
  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8'));
  assert.equal(saved.cleared_at, NOW + 1000);
  assert.equal(saved.enabled, true, 'clearing keeps the switch');
  // An engine that still held an older lesson writes it back: it stays hidden.
  write([lesson('Glob', 'not_found', NOW - DAY), lesson('Read', 'refused', NOW + 2000)]);
  assert.deepEqual(store.list().lessons.map((l) => l.tool), ['Read']);
});

test('lessons:list / set / clear channels: checked input, refused while locked', async () => {
  const { userDataDir, write } = setup();
  const ipc = fakeIpc();
  let locked = false;
  registerLessons({ userDataDir, isLocked: () => locked, ipcMain: ipc, log: { warn() {} } });
  assert.deepEqual([...ipc.handlers.keys()], ['lessons:list', 'lessons:set', 'lessons:clear']);
  write([lesson('Glob', 'not_found', Date.now())]);
  assert.equal((await ipc.call('lessons:list')).lessons.length, 1);
  assert.equal((await ipc.call('lessons:set', 'x')).code, 'bad_request');
  assert.equal((await ipc.call('lessons:set', { enabled: 'no' })).code, 'bad_request');
  assert.equal((await ipc.call('lessons:set', { enabled: false })).enabled, false);
  locked = true;
  assert.equal((await ipc.call('lessons:list')).code, 'locked');
  assert.equal((await ipc.call('lessons:set', { enabled: true })).code, 'locked');
  assert.equal((await ipc.call('lessons:clear')).code, 'locked');
  locked = false;
  assert.deepEqual((await ipc.call('lessons:clear')).lessons, []);
});

// Version 1: "ways that worked" (jarvis_voice/procedures.py) has a switch in Settings, off by default.
test('ways that worked: off by default; the switch writes the file the engine reads; clear removes them', () => {
  const { userDataDir, dir } = setup();
  const store = createLessonsStore({ userDataDir, now: () => NOW });
  const file = path.join(dir, 'procedures-settings.json');
  assert.equal(fs.existsSync(file), false);
  assert.deepEqual(store.list().procedures, { enabled: false, count: 0 });

  assert.deepEqual(store.setProceduresEnabled(true).procedures, { enabled: true, count: 0 });
  // procedures.py switched_on(): exactly {"enabled": true}.
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { enabled: true });
  // The lessons switch and its file are untouched by it.
  assert.equal(store.list().enabled, true);
  assert.equal(fs.existsSync(path.join(dir, 'settings.json')), false);

  // Anything but a true boolean in the file is off.
  for (const body of ['{"enabled":"true"}', '{"enabled":1}', '[]', 'not json']) {
    fs.writeFileSync(file, body);
    assert.equal(store.list().procedures.enabled, false, body);
  }

  store.setProceduresEnabled(true);
  const way = (first) => ({ task: 'open the report', steps: ['Glob', 'Read'], machine: 'Windows', first, last: first });
  fs.writeFileSync(path.join(dir, 'procedures.json'), JSON.stringify({ version: 1, procedures: [way(NOW - DAY), way(NOW - 2 * DAY), 'broken'] }));
  assert.equal(store.list().procedures.count, 2);
  const cleared = store.clear();
  assert.equal(fs.existsSync(path.join(dir, 'procedures.json')), false);
  assert.deepEqual(cleared.procedures, { enabled: true, count: 0 }, 'clearing removes the saved ways and keeps the switch');

  assert.deepEqual(store.setProceduresEnabled(false).procedures, { enabled: false, count: 0 });
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { enabled: false });
});

test('lessons:set { procedures }: checked input, one switch per call, refused while locked', async () => {
  const { userDataDir, dir } = setup();
  const ipc = fakeIpc();
  let locked = false;
  registerLessons({ userDataDir, isLocked: () => locked, ipcMain: ipc, log: { warn() {} } });
  const file = path.join(dir, 'procedures-settings.json');

  assert.deepEqual((await ipc.call('lessons:set', { procedures: true })).procedures, { enabled: true, count: 0 });
  assert.equal((await ipc.call('lessons:list')).enabled, true, 'the lessons switch did not move');
  for (const bad of [{ procedures: 'yes' }, { procedures: 1 }, { procedures: true, enabled: true }, {}]) {
    assert.equal((await ipc.call('lessons:set', bad)).code, 'bad_request', JSON.stringify(bad));
  }
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { enabled: true });

  locked = true;
  assert.equal((await ipc.call('lessons:set', { procedures: false })).code, 'locked');
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { enabled: true }, 'nothing changes while locked');
});
