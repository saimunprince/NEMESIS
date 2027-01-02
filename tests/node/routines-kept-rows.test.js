'use strict';
// Sensor routines went with the Boards feature. What they left in the user's routines.json (rows of
// kind 'sensor', settings.sensorTriggers) is the user's data: it stays in the file through every
// save, and is never listed, run, changed or deleted by the app. electron/services/routines.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createRoutines, cleanInput, cleanSchedule } = require('../../electron/services/routines');

const NOW = new Date(2026, 11, 9, 7, 0).getTime();
const DAY = 24 * 60 * 60 * 1000;

const SENSOR = {
  id: 'r-sensor0001',
  kind: 'sensor',
  name: 'Room too warm',
  sensor: { sensor: 'temp', board: 'b1', op: 'above', value: 30, forMinutes: 10 },
  schedule: { type: 'sensor' },
  delivery: { desktop: true, chat: true, phone: false },
  paused: false,
  done: false,
  createdAt: NOW - 3 * DAY,
  watching: { phase: 'fired', since: NOW - DAY, value: 31.5, at: NOW - DAY, problem: '' },
  lastRunAt: NOW - DAY,
  lastStatus: 'alert',
  history: [{ at: NOW - DAY, slot: null, trigger: 'sensor', status: 'alert', text: 'temp is 31.5', error: '', note: '', ms: 3, delivered: ['desktop', 'chat'] }],
};
const PROMPT = {
  id: 'r-prompt0001',
  kind: 'prompt',
  name: 'Morning',
  prompt: 'Weather in Dhaka today',
  schedule: { type: 'daily', time: '08:00' },
  delivery: { desktop: true, chat: true, phone: false },
  paused: false,
  done: false,
  createdAt: NOW - 3 * DAY,
  history: [],
};

function world(stored) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'routines-kept-'));
  const file = path.join(dir, 'routines.json');
  if (stored) fs.writeFileSync(file, JSON.stringify(stored));
  const clock = { t: NOW };
  const brain = [];
  const notes = [];
  const make = () => createRoutines({
    userDataDir: dir,
    runBrain: async (args) => { brain.push(args); return { ok: true, text: 'Sunny.', sources: [] }; },
    checkPage: async () => ({ ok: true, first: true, hash: 'h1', text: 'a', title: 'Page' }),
    notify: (n) => { notes.push(n); return { ok: true, status: 'delivered' }; },
    sendToPhone: async () => ({ ok: true }),
    phoneReady: () => true,
    emit: () => true,
    isLocked: () => false,
    confirmOffPc: async () => false,
    now: () => clock.t,
    log: { log() {}, warn() {} },
    timers: { setInterval: () => null, clearInterval() {}, setTimeout, clearTimeout },
  });
  const onDisk = () => JSON.parse(fs.readFileSync(file, 'utf8'));
  return { dir, file, clock, brain, notes, make, onDisk };
}

test('a stored sensor routine and the sensor switch stay in routines.json through every save, field for field', async () => {
  const w = world({ version: 1, settings: { maxRunsPerDay: 12, sensorTriggers: true }, day: { key: '', runs: 0 }, routines: [SENSOR, PROMPT] });
  const svc = w.make();

  // Never shown.
  const listed = svc.list();
  assert.deepEqual(listed.routines.map((r) => r.id), [PROMPT.id]);
  assert.deepEqual(listed.settings, { maxRunsPerDay: 12 });

  // Saves of every kind: a setting, a new routine, a change, a delete.
  assert.equal(svc.setSettings({ maxRunsPerDay: 9 }).ok, true);
  assert.deepEqual(w.onDisk().routines.find((r) => r.id === SENSOR.id), SENSOR);
  const made = await svc.create({ kind: 'prompt', name: 'Evening', prompt: 'Tomorrow in short', schedule: { type: 'daily', time: '21:00' }, delivery: { desktop: true, chat: false, phone: false } }, 'page');
  assert.equal(made.ok, true);
  assert.equal((await svc.update(PROMPT.id, { paused: true }, 'page')).ok, true);
  assert.equal(svc.remove(made.routine.id).ok, true);

  const after = w.onDisk();
  assert.deepEqual(after.routines.find((r) => r.id === SENSOR.id), SENSOR, 'the sensor row is as it was stored');
  assert.equal(after.routines.filter((r) => r.kind === 'sensor').length, 1, 'once, not doubled by the saves');
  assert.equal(after.settings.sensorTriggers, true);
  assert.equal(after.settings.maxRunsPerDay, 9);
  assert.deepEqual(after.routines.map((r) => r.id).sort(), [PROMPT.id, SENSOR.id].sort());

  // A restart reads the same file and keeps it again.
  const again = w.make();
  assert.deepEqual(again.list().routines.map((r) => r.id), [PROMPT.id]);
  assert.equal(again.setSettings({ maxRunsPerDay: 10 }).ok, true);
  assert.deepEqual(w.onDisk().routines.find((r) => r.id === SENSOR.id), SENSOR);
  assert.equal(w.onDisk().settings.sensorTriggers, true);
});

test('a stored sensor routine is never run, changed or deleted by the app', async () => {
  const w = world({ version: 1, settings: { maxRunsPerDay: 12, sensorTriggers: true }, day: { key: '', runs: 0 }, routines: [SENSOR] });
  const svc = w.make();
  assert.deepEqual(svc.list().routines, []);

  assert.equal((await svc.runNow(SENSOR.id)).code, 'not_found');
  assert.equal((await svc.update(SENSOR.id, { paused: true }, 'page')).code, 'not_found');
  assert.equal(svc.remove(SENSOR.id).code, 'not_found');

  // Time passes and the scheduler looks: nothing is read, asked or told.
  for (let i = 0; i < 5; i += 1) { w.clock.t += 6 * 60 * 60 * 1000; await svc.tick(); await svc.idle(); }
  assert.deepEqual(w.brain, []);
  assert.deepEqual(w.notes, []);

  // The row is still in the file when something else saves.
  assert.equal(svc.setSettings({ maxRunsPerDay: 5 }).ok, true);
  assert.deepEqual(w.onDisk().routines, [SENSOR]);
});

test('a sensor routine can no longer be made, and the sensor switch is not a setting any more', async () => {
  assert.equal(cleanSchedule({ type: 'sensor' }).error, 'schedule_type');
  assert.ok(cleanInput({ kind: 'sensor', name: 'Warm', sensor: SENSOR.sensor, schedule: { type: 'sensor' }, delivery: SENSOR.delivery }).error);

  const w = world(null);
  const svc = w.make();
  const made = await svc.create({ kind: 'sensor', name: 'Warm', sensor: SENSOR.sensor, schedule: { type: 'sensor' }, delivery: SENSOR.delivery }, 'tool');
  assert.equal(made.ok, false);
  assert.deepEqual(svc.list().routines, []);

  // A file that never had the switch does not get one; asking to turn it on changes nothing.
  svc.setSettings({ sensorTriggers: true });
  assert.equal('sensorTriggers' in svc.list().settings, false);
  svc.setSettings({ maxRunsPerDay: 7 });
  assert.equal('sensorTriggers' in w.onDisk().settings, false);
  assert.deepEqual(w.onDisk().routines, []);
});
