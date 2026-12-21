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
  assert.deepEqual(store.list(), { ok: true, enabled: true, lessons: [], max: MAX_LESSONS });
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
