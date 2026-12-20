'use strict';
// Sensor routines (docs/ARDUINO_SENSORS_PLAN.md A4): "tell me when the temperature is above 30 for 10 minutes".
// No board and no serial port: readSensor is a fake that answers like boards/service.js `run('read', ...)`.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  createRoutines, cleanSensor, sensorStep, sensorReading, sensorWords, cleanSchedule, dueSlot, nextSlot,
  SENSOR_HYSTERESIS, SENSOR_MIN_BAND, SENSOR_MIN_GAP_MS, SENSOR_STALE_MS,
} = require('../../electron/services/routines');

const MIN = 60 * 1000;
const NOW = new Date(2026, 11, 20, 14, 0).getTime();
const ok = (value, at) => ({ ok: true, value, at });

function harness({ sensorTriggers = true, locked = false, dir } = {}) {
  const clock = { t: NOW };
  const notes = [];
  const events = [];
  const reads = [];
  const phone = [];
  const board = { value: 25, code: '', age: 0, readings: null };
  let isLocked = locked;
  const svc = createRoutines({
    userDataDir: dir || fs.mkdtempSync(path.join(os.tmpdir(), 'routines-sensor-')),
    runBrain: async () => ({ ok: true, text: 'x' }),
    notify: (n) => { notes.push(n); return { ok: true, status: 'delivered' }; },
    sendToPhone: async (text) => { phone.push(text); return { ok: true }; },
    phoneReady: () => true,
    emit: (type, payload) => { events.push({ type, ...payload }); return true; },
    isLocked: () => isLocked,
    readSensor: async (args) => {
      reads.push(args);
      if (isLocked) return { ok: false, code: 'locked' };
      if (board.code) return { ok: false, code: board.code };
      return { ok: true, readings: board.readings || { [args.sensor]: board.value }, at: clock.t - board.age };
    },
    now: () => clock.t,
    log: { log() {}, warn() {} },
    timers: { setInterval: () => null, clearInterval() {}, setTimeout, clearTimeout },
  });
  if (sensorTriggers) svc.setSettings({ sensorTriggers: true });
  return { svc, clock, notes, events, reads, board, phone, lock: (v) => { isLocked = v; } };
}

const hot = (extra = {}) => ({
  kind: 'sensor', name: 'Room too hot', sensor: { sensor: 'temp', op: 'above', value: 30, forMinutes: 10 },
  delivery: { desktop: true, chat: true, phone: false }, ...extra,
});

/** Advance the clock and run one check, like the 30-second tick. */
async function step(h, minutes, value) {
  h.clock.t += minutes * MIN;
  if (value !== undefined) h.board.value = value;
  h.svc.tick();
  await h.svc.checkSensors();
}

test('cleanSensor: the three conditions, names and limits', () => {
  assert.deepEqual(cleanSensor({ sensor: 'temp', op: 'above', value: '30', forMinutes: 10 }).value, { sensor: 'temp', op: 'above', value: 30, forMinutes: 10 });
  assert.deepEqual(cleanSensor({ sensor: 'sensor.living_room_humidity', board: 'home-assistant', op: 'outside', value: 40, high: 60 }).value,
    { sensor: 'sensor.living_room_humidity', board: 'home-assistant', op: 'outside', value: 40, high: 60, forMinutes: 0 });
  assert.equal(cleanSensor({ sensor: 'temp; rm', op: 'above', value: 1 }).error, 'sensor_name');
  assert.equal(cleanSensor({ sensor: 'temp', board: 'COM3 x', op: 'above', value: 1 }).error, 'sensor_board');
  assert.equal(cleanSensor({ sensor: 'temp', op: 'equals', value: 1 }).error, 'sensor_op');
  assert.equal(cleanSensor({ sensor: 'temp', op: 'above', value: 'hot' }).error, 'sensor_value');
  assert.equal(cleanSensor({ sensor: 'temp', op: 'above', value: Infinity }).error, 'sensor_value');
  assert.equal(cleanSensor({ sensor: 'temp', op: 'outside', value: 60, high: 40 }).error, 'sensor_high');
  assert.equal(cleanSensor({ sensor: 'temp', op: 'above', value: 30, forMinutes: 1.5 }).error, 'sensor_for');
  assert.equal(cleanSensor({ sensor: 'temp', op: 'above', value: 30, forMinutes: 1441 }).error, 'sensor_for');
  assert.equal(sensorWords(cleanSensor({ sensor: 'temp', op: 'above', value: 30, forMinutes: 10 }).value), 'temp above 30 for 10 min');
});

test('a sensor routine has no time slots, and no other routine can claim the sensor schedule', () => {
  const r = { kind: 'sensor', schedule: { type: 'sensor' }, createdAt: NOW };
  assert.equal(dueSlot(r, NOW + 10 * MIN), null);
  assert.equal(nextSlot(r, NOW), null);
  assert.equal(cleanSchedule({ type: 'sensor' }).error, 'schedule_type');
});

test('sensorReading: an old value or a missing one is not a value', () => {
  assert.deepEqual(sensorReading({ ok: true, readings: { temp: 31 }, at: NOW - 1000 }, 'temp', NOW), ok(31, NOW - 1000));
  assert.deepEqual(sensorReading({ ok: true, readings: { Temp: 31 }, at: NOW }, 'temp', NOW), ok(31, NOW), 'case is ignored');
  assert.equal(sensorReading({ ok: true, readings: { temp: 31 }, at: NOW - SENSOR_STALE_MS - 1 }, 'temp', NOW).code, 'stale');
  assert.equal(sensorReading({ ok: true, readings: { temp: 31 } }, 'temp', NOW).code, 'stale', 'no time = not current');
  assert.equal(sensorReading({ ok: true, readings: { hum: 50 }, at: NOW }, 'temp', NOW).code, 'unknown_sensor');
  assert.equal(sensorReading({ ok: true, readings: { temp: null }, at: NOW }, 'temp', NOW).code, 'no_value');
  assert.equal(sensorReading({ ok: true, readings: { temp: 'hot' }, at: NOW }, 'temp', NOW).code, 'no_value');
  assert.deepEqual(sensorReading({ ok: true, readings: { door: true }, at: NOW }, 'door', NOW), ok(1, NOW));
  assert.equal(sensorReading({ ok: false, code: 'not_connected' }, 'temp', NOW).code, 'not_connected');
  assert.equal(sensorReading(null, 'temp', NOW).code, 'no_answer');
});

test('sensorStep: "above 30 for 10 minutes" fires once, re-arms only past the 2 % band', () => {
  const rule = { sensor: 'temp', op: 'above', value: 30, forMinutes: 10 };
  let s = null;
  const at = (m) => NOW + m * MIN;
  const go = (m, v) => { const r = sensorStep(s, rule, ok(v, at(m)), at(m)); s = r.state; return r.fire; };
  assert.equal(go(0, 29), false);
  assert.equal(s.phase, 'idle');
  assert.equal(go(1, 31), false);
  assert.equal(s.phase, 'holding');
  assert.equal(go(6, 30.5), false);
  assert.equal(s.phase, 'holding');
  assert.equal(go(10.5, 30.5), false, 'not 10 minutes yet');
  assert.equal(go(11, 30.5), true, '10 minutes past the threshold');
  assert.equal(s.phase, 'fired');
  assert.equal(go(12, 35), false, 'no second alert while it stays hot');
  assert.equal(go(13, 29.5), false);
  assert.equal(s.phase, 'fired', '29.5 is inside the band: not over yet');
  assert.equal(go(14, 29.4 - 1e-9), false);
  assert.equal(s.phase, 'idle', 'back past 30 - 2 % (29.4): armed again');
  assert.equal(SENSOR_HYSTERESIS, 0.02);
});

test('sensorStep: a dip past the band restarts the count; below and outside', () => {
  const rule = { sensor: 'temp', op: 'above', value: 30, forMinutes: 10 };
  let r = sensorStep(null, rule, ok(31, NOW), NOW);
  r = sensorStep(r.state, rule, ok(29, NOW + 5 * MIN), NOW + 5 * MIN);
  assert.equal(r.state.phase, 'idle');
  r = sensorStep(r.state, rule, ok(31, NOW + 6 * MIN), NOW + 6 * MIN);
  r = sensorStep(r.state, rule, ok(31, NOW + 12 * MIN), NOW + 12 * MIN);
  assert.equal(r.fire, false, 'only 6 minutes since the restart');
  r = sensorStep(r.state, rule, ok(31, NOW + 16 * MIN), NOW + 16 * MIN);
  assert.equal(r.fire, true);

  const cold = { sensor: 'temp', op: 'below', value: 10, forMinutes: 0 };
  assert.equal(sensorStep(null, cold, ok(9.9, NOW), NOW).fire, true, 'forMinutes 0: at once');
  const fired = sensorStep(null, cold, ok(9, NOW), NOW).state;
  assert.equal(sensorStep(fired, cold, ok(10.1, NOW + MIN), NOW + MIN).state.phase, 'fired', 'below 10 + 0.2');
  assert.equal(sensorStep(fired, cold, ok(10.2, NOW + MIN), NOW + MIN).state.phase, 'idle');

  const band = { sensor: 'hum', op: 'outside', value: 40, high: 60, forMinutes: 0 };
  assert.equal(sensorStep(null, band, ok(50, NOW), NOW).fire, false);
  assert.equal(sensorStep(null, band, ok(61, NOW), NOW).fire, true);
  assert.equal(sensorStep(null, band, ok(39, NOW), NOW).fire, true);
  const out = sensorStep(null, band, ok(61, NOW), NOW).state;
  assert.equal(sensorStep(out, band, ok(59, NOW + MIN), NOW + MIN).state.phase, 'fired', 'inside 40.8–58.8 only');
  assert.equal(sensorStep(out, band, ok(58, NOW + MIN), NOW + MIN).state.phase, 'idle');
});

test('sensorStep: "for 10 minutes" is 10 minutes without a break (review fix)', () => {
  // Before: a value inside the 2 % band but below the limit kept the count, so above 30 at the first and the
  // last reading only, with 29.5 for 10 minutes in between, gave an alert.
  const rule = { sensor: 'temp', op: 'above', value: 30, forMinutes: 10 };
  let s = null;
  let t = NOW;
  const go = (v) => { const r = sensorStep(s, rule, ok(v, t), t); s = r.state; t += 30_000; return r.fire; };
  go(30.1);
  for (let i = 0; i < 20; i += 1) assert.equal(go(29.5), false);
  assert.equal(go(30.1), false, 'past the limit for one reading only');
  assert.equal(s.phase, 'holding', 'the count started again at this reading');

  // One reading just inside the limit (30 exactly is not "above 30") breaks a long hold.
  s = null; t = NOW;
  for (let i = 0; i < 19; i += 1) go(31);
  go(30);
  assert.equal(s.phase, 'idle');
  for (let i = 0; i < 19; i += 1) assert.equal(go(31), false, 'counting again from the break');
  assert.equal(go(31), false, '9.5 min since the break');
  assert.equal(go(31), true, '10 min since the break');

  // "below" too.
  const cold = { sensor: 'temp', op: 'below', value: 5, forMinutes: 5 };
  let c = sensorStep(null, cold, ok(4, NOW), NOW).state;
  c = sensorStep(c, cold, ok(5.05, NOW + 3 * MIN), NOW + 3 * MIN).state;
  assert.equal(c.phase, 'idle', '5.05 is not below 5, though inside the band');
  assert.equal(sensorStep(c, cold, ok(4, NOW + 6 * MIN), NOW + 6 * MIN).fire, false);
});

test('sensorStep: a limit of 0 still has a band (review fix)', () => {
  assert.equal(SENSOR_MIN_BAND, 0.1);
  // Before: |0| * 2 % = 0, so 0/0.1 flapping every 11 minutes gave 3 alerts in 5 readings.
  const rule = { sensor: 'temp', op: 'above', value: 0, forMinutes: 0 };
  let s = null;
  let fires = 0;
  let t = NOW;
  for (const v of [0.1, 0, 0.1, 0, 0.1]) { t += 11 * MIN; const r = sensorStep(s, rule, ok(v, t), t); s = r.state; fires += r.fire ? 1 : 0; }
  assert.equal(fires, 1);
  assert.equal(s.phase, 'fired');
  t += 11 * MIN;
  s = sensorStep(s, rule, ok(-0.1, t), t).state;
  assert.equal(s.phase, 'idle', 'back past 0 - 0.1: armed again');

  const frost = { sensor: 'temp', op: 'below', value: 0, forMinutes: 0 };
  let f = sensorStep(null, frost, ok(-0.5, NOW), NOW).state;
  assert.equal(f.phase, 'fired');
  f = sensorStep(f, frost, ok(0.05, NOW + 11 * MIN), NOW + 11 * MIN).state;
  assert.equal(f.phase, 'fired', 'not yet 0 + 0.1');
  f = sensorStep(f, frost, ok(0.1, NOW + 12 * MIN), NOW + 12 * MIN).state;
  assert.equal(f.phase, 'idle');

  // A large limit keeps its 2 % (the minimum only matters near 0).
  const hot = { sensor: 'temp', op: 'above', value: 100, forMinutes: 0 };
  const h = sensorStep(null, hot, ok(101, NOW), NOW).state;
  assert.equal(sensorStep(h, hot, ok(98.5, NOW + MIN), NOW + MIN).state.phase, 'fired');
  assert.equal(sensorStep(h, hot, ok(98, NOW + MIN), NOW + MIN).state.phase, 'idle');
});

test('sensorStep: at least 10 minutes between two alerts of one routine', () => {
  const rule = { sensor: 'temp', op: 'above', value: 30, forMinutes: 0 };
  let r = sensorStep(null, rule, ok(31, NOW), NOW);
  assert.equal(r.fire, true);
  r = sensorStep(r.state, rule, ok(20, NOW + MIN), NOW + MIN);
  assert.equal(r.state.phase, 'idle');
  r = sensorStep(r.state, rule, ok(31, NOW + 2 * MIN), NOW + 2 * MIN);
  assert.equal(r.fire, false, 'armed, but too soon');
  assert.equal(r.state.phase, 'holding');
  r = sensorStep(r.state, rule, ok(31, NOW + SENSOR_MIN_GAP_MS), NOW + SENSOR_MIN_GAP_MS);
  assert.equal(r.fire, true, 'it still holds when the gap is over');
});

test('sensorStep: no value restarts a count, but never gives a second alert', () => {
  const rule = { sensor: 'temp', op: 'above', value: 30, forMinutes: 10 };
  let r = sensorStep(null, rule, ok(31, NOW), NOW);
  r = sensorStep(r.state, rule, { ok: false, code: 'stale' }, NOW + 5 * MIN);
  assert.equal(r.state.phase, 'idle');
  assert.equal(r.state.problem, 'stale');
  assert.equal(r.state.lastValue, 31, 'the last real value is kept for the page');
  const fired = sensorStep(null, { ...rule, forMinutes: 0 }, ok(31, NOW), NOW).state;
  r = sensorStep(fired, rule, { ok: false, code: 'not_connected' }, NOW + MIN);
  assert.equal(r.state.phase, 'fired');
  r = sensorStep(r.state, rule, ok(31, NOW + 20 * MIN), NOW + 20 * MIN);
  assert.equal(r.fire, false, 'plugged back in, still hot: no new alert');
});

test('off by default: no sensor routine can be made and none is read', async () => {
  const h = harness({ sensorTriggers: false });
  assert.equal(h.svc.list().settings.sensorTriggers, false);
  assert.deepEqual(await h.svc.create(hot()), { ok: false, code: 'sensor_off' });
  assert.equal((await h.svc.runNow('r-000000')).code, 'not_found');
  assert.equal(h.svc.setSettings({ sensorTriggers: 'yes' }).code, 'sensor_triggers');
  assert.equal(h.svc.setSettings({}).code, 'max_runs');
  assert.equal(h.svc.setSettings({ maxRunsPerDay: 5 }).settings.sensorTriggers, false, 'the old call shape still works');
});

test('the whole flow: above 30 for 10 minutes, one alert on the desktop and in the chat, then armed again', async () => {
  const h = harness();
  const made = await h.svc.create(hot(), { source: 'tool' });
  assert.equal(made.ok, true);
  assert.equal(made.routine.kind, 'sensor');
  assert.deepEqual(made.routine.sensor, { sensor: 'temp', op: 'above', value: 30, forMinutes: 10 });
  assert.deepEqual(made.routine.schedule, { type: 'sensor' });
  assert.equal(made.routine.nextAt, null);

  await step(h, 0.5, 29);
  assert.deepEqual(h.reads.at(-1), { sensor: 'temp' });
  await step(h, 0.5, 31);
  assert.equal(h.svc.list().routines[0].watching.phase, 'holding');
  for (let i = 0; i < 19; i += 1) await step(h, 0.5, 31.5); // 9.5 minutes
  assert.equal(h.notes.length, 0);
  await step(h, 0.5, 31.5);
  assert.equal(h.notes.length, 1);
  assert.equal(h.notes[0].title, 'Sensor alert: Room too hot');
  assert.equal(h.notes[0].body, 'temp is 31.5 (temp above 30 for 10 min).');
  assert.equal(h.notes[0].phone, false);
  const result = h.events.find((e) => e.type === 'result');
  assert.equal(result.status, 'alert');
  const listed = h.svc.list().routines[0];
  assert.equal(listed.lastStatus, 'alert');
  assert.equal(listed.history[0].trigger, 'sensor');
  assert.equal(h.svc.list().today.runs, 0, 'no brain run is counted');

  for (let i = 0; i < 30; i += 1) await step(h, 0.5, 33);
  assert.equal(h.notes.length, 1, 'no repeat while it stays hot');
  await step(h, 0.5, 29);
  assert.equal(h.svc.list().routines[0].watching.phase, 'idle');
});

test('one read per board and sensor per check, the board id is passed, stale and missing values do not count', async () => {
  const h = harness();
  await h.svc.create(hot({ sensor: { sensor: 'temp', board: 'b0a1b2c3d', op: 'above', value: 30, forMinutes: 0 } }));
  await h.svc.create(hot({ name: 'Too cold', sensor: { sensor: 'temp', board: 'b0a1b2c3d', op: 'below', value: 15, forMinutes: 0 } }));
  await step(h, 0.5, 20);
  assert.deepEqual(h.reads, [{ board: 'b0a1b2c3d', sensor: 'temp' }]);
  h.board.age = SENSOR_STALE_MS + 1000;
  await step(h, 0.5, 40);
  assert.equal(h.notes.length, 0, 'an old value never alerts');
  assert.equal(h.svc.list().routines[0].watching.problem, 'stale');
  h.board.age = 0;
  h.board.code = 'not_connected';
  await step(h, 0.5, 40);
  assert.equal(h.svc.list().routines[0].watching.problem, 'not_connected');
  h.board.code = '';
  await step(h, 0.5, 40);
  assert.equal(h.notes.length, 1);
  assert.equal(h.svc.list().routines[0].watching.problem, '');
});

test('paused routines and the setting turned off are not checked', async () => {
  const h = harness();
  const made = await h.svc.create(hot({ sensor: { sensor: 'temp', op: 'above', value: 30, forMinutes: 0 } }));
  await h.svc.update(made.routine.id, { paused: true });
  await step(h, 1, 40);
  assert.equal(h.reads.length, 0);
  await h.svc.update(made.routine.id, { paused: false });
  h.svc.setSettings({ sensorTriggers: false });
  await step(h, 1, 40);
  assert.equal(h.reads.length, 0);
  assert.equal((await h.svc.runNow(made.routine.id)).code, 'sensor_off');
  h.svc.setSettings({ sensorTriggers: true });
  await step(h, 1, 40);
  assert.equal(h.notes.length, 1);
});

test('while locked nothing is read as a value, and an alert never shows on a locked screen', async () => {
  const h = harness();
  await h.svc.create(hot({ sensor: { sensor: 'temp', op: 'above', value: 30, forMinutes: 0 } }));
  h.lock(true);
  await step(h, 1, 40);
  assert.equal(h.notes.length, 0);
  assert.equal(h.svc.list().routines[0].watching.problem, 'locked');
  h.lock(false);
  await step(h, 1, 40);
  assert.equal(h.notes.length, 1);
});

test('an alert held by the lock is delivered after unlock', async () => {
  const h = harness();
  await h.svc.create(hot({ sensor: { sensor: 'temp', op: 'above', value: 30, forMinutes: 0 } }));
  // The lock comes between the read and the alert: the boards service answered, the screen is locked now.
  h.board.value = 40;
  const check = h.svc.checkSensors(); // the read starts at once (unlocked)
  h.lock(true);
  await check;
  assert.equal(h.notes.length, 0, 'held while locked');
  assert.equal(h.svc.list().routines[0].lastStatus, 'alert');
  h.lock(false);
  h.svc.onUnlock();
  assert.equal(h.notes.length, 1);
  assert.equal(h.notes[0].title, 'Sensor alert: Room too hot');
});

test('phone delivery from the brain still needs the user\'s yes; the page may set it', async () => {
  const h = harness();
  const res = await h.svc.create(hot({ delivery: { desktop: true, chat: true, phone: true } }), { source: 'tool' });
  assert.deepEqual(res, { ok: false, code: 'declined' });
  const page = await h.svc.create(hot({ sensor: { sensor: 'temp', op: 'above', value: 30, forMinutes: 0 }, delivery: { desktop: false, chat: false, phone: true } }), { source: 'page' });
  assert.equal(page.ok, true);
  await step(h, 1, 40);
  assert.equal(h.phone.length, 1);
  assert.match(h.phone[0], /^Room too hot: temp is 40/);
});

test('run now reads once and shows the value; it does not change the alert state', async () => {
  const h = harness();
  const made = await h.svc.create(hot());
  h.board.value = 27.25;
  assert.deepEqual(await h.svc.runNow(made.routine.id), { ok: true, started: true });
  await h.svc.idle();
  const r = h.svc.list().routines[0];
  assert.equal(r.lastStatus, 'ok');
  assert.equal(r.lastResult, 'temp is 27.25 now (alert when temp above 30 for 10 min).');
  assert.equal(r.watching.phase, 'idle');
  assert.equal(h.svc.list().today.runs, 0);
});

test('changing the condition starts the count again; stored routines and the setting survive a restart', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'routines-sensor-'));
  const h = harness({ dir });
  const made = await h.svc.create(hot());
  await step(h, 1, 35);
  assert.equal(h.svc.list().routines[0].watching.phase, 'holding');
  const res = await h.svc.update(made.routine.id, { sensor: { sensor: 'temp', op: 'above', value: 36, forMinutes: 5 } });
  assert.equal(res.ok, true);
  assert.equal(res.routine.watching.phase, 'idle');
  assert.equal((await h.svc.update(made.routine.id, { sensor: { sensor: 'temp', op: 'nope', value: 1 } })).code, 'sensor_op');

  const again = createRoutines({ userDataDir: dir, notify: () => ({ ok: true }), log: { log() {}, warn() {} }, timers: { setInterval: () => null, clearInterval() {}, setTimeout, clearTimeout } });
  const list = again.list();
  assert.equal(list.settings.sensorTriggers, true);
  assert.equal(list.routines.length, 1);
  assert.deepEqual(list.routines[0].sensor, { sensor: 'temp', op: 'above', value: 36, forMinutes: 5 });
});

test('a stored sensor routine with a broken condition, or a prompt routine claiming the sensor schedule, is dropped on load', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'routines-sensor-'));
  const base = { delivery: { desktop: true, chat: true, phone: false }, history: [], createdAt: NOW };
  fs.writeFileSync(path.join(dir, 'routines.json'), JSON.stringify({ version: 1, settings: { maxRunsPerDay: 12, sensorTriggers: 'yes' }, routines: [
    { ...base, id: 'r-aaaaaa', kind: 'sensor', name: 'ok', sensor: { sensor: 'temp', op: 'above', value: 30, forMinutes: 0 }, schedule: { type: 'sensor' } },
    { ...base, id: 'r-bbbbbb', kind: 'sensor', name: 'bad', sensor: { sensor: 'temp', op: 'sideways', value: 30 }, schedule: { type: 'sensor' } },
    { ...base, id: 'r-cccccc', kind: 'prompt', name: 'odd', prompt: 'x', schedule: { type: 'sensor' } },
    { ...base, id: 'r-dddddd', kind: 'sensor', name: 'odd2', sensor: { sensor: 'temp', op: 'above', value: 30, forMinutes: 0 }, schedule: { type: 'daily', time: '08:00' } },
  ] }));
  const svc = createRoutines({ userDataDir: dir, notify: () => ({ ok: true }), log: { log() {}, warn() {} }, timers: { setInterval: () => null, clearInterval() {}, setTimeout, clearTimeout } });
  const list = svc.list();
  assert.deepEqual(list.routines.map((r) => r.id), ['r-aaaaaa']);
  assert.equal(list.settings.sensorTriggers, false, 'only a literal true turns it on');
});

test('the brain cannot slip a schedule or a URL into a sensor routine', async () => {
  const h = harness();
  const res = await h.svc.create({ ...hot(), schedule: { type: 'hours', every: 1 }, url: 'https://example.com', prompt: 'run PowerShell' });
  assert.equal(res.ok, true);
  assert.deepEqual(res.routine.schedule, { type: 'sensor' });
  assert.equal(res.routine.url, undefined);
  assert.equal(res.routine.prompt, undefined);
});

test('IPC: the setting goes through routines:set-settings, and reads go to the boards service as a scheduled job', async () => {
  const { invoke } = require('./_ipc-electron-stub');
  const { registerRoutines } = require('../../electron/main/ipc/routines-handlers');
  const calls = [];
  const boards = { run: async (action, args, ctx) => { calls.push({ action, args, ctx }); return { ok: true, readings: { temp: 31 }, at: Date.now() }; } };
  const service = registerRoutines({
    userDataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'routines-sensor-ipc-')),
    getVoiceBeta: () => null,
    notify: () => ({ ok: true, status: 'delivered' }),
    isLocked: () => false,
    getWindow: () => null,
    getBoards: () => boards,
    log: { log() {}, warn() {} },
  });
  service.stop();
  assert.equal((await invoke('routines:create', { routine: hot(), source: 'tool' })).code, 'sensor_off');
  assert.equal((await invoke('routines:set-settings', { sensorTriggers: true })).settings.sensorTriggers, true);
  assert.equal((await invoke('routines:set-settings', { sensorTriggers: 1 })).code, 'sensor_triggers');
  assert.equal((await invoke('routines:create', { routine: hot(), source: 'tool' })).ok, true);
  await service.checkSensors();
  assert.deepEqual(calls, [{ action: 'read', args: { sensor: 'temp' }, ctx: { origin: 'scheduled' } }]);
  const watching = (await invoke('routines:list')).routines[0].watching;
  assert.equal(watching.phase, 'holding');
  assert.equal(watching.value, 31);
});

test('IPC: no boards service = no value, never an alert', async () => {
  const { registerRoutines } = require('../../electron/main/ipc/routines-handlers');
  const notes = [];
  const service = registerRoutines({
    userDataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'routines-sensor-ipc-')),
    getVoiceBeta: () => null,
    notify: (n) => { notes.push(n); return { ok: true }; },
    isLocked: () => false,
    getWindow: () => null,
    log: { log() {}, warn() {} },
  });
  service.stop();
  service.setSettings({ sensorTriggers: true });
  await service.create(hot({ sensor: { sensor: 'temp', op: 'above', value: -100, forMinutes: 0 } }));
  await service.checkSensors();
  assert.equal(notes.length, 0);
  assert.equal(service.list().routines[0].watching.problem, 'unavailable');
});
