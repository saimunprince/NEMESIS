'use strict';
// Circuit breaker for routines (origin: ERIX core/loopguard/guard.py tests, adapted).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createRoutines, BREAKER_FAILS } = require('../../electron/services/routines');

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const NOW = new Date(2026, 11, 9, 7, 0).getTime();

function harness({ maxRuns } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'routines-breaker-'));
  const clock = { t: NOW };
  const notes = [];
  let calls = 0;
  let good = false;
  const svc = createRoutines({
    userDataDir: dir,
    runBrain: async () => { calls += 1; return good ? { ok: true, text: 'Done.' } : { ok: false, code: 'boom', message: 'The brain failed.' }; },
    notify: (n) => { notes.push(n); return { ok: true, status: 'delivered' }; },
    emit: () => true,
    now: () => clock.t,
    log: { log() {}, warn() {} },
    timers: { setInterval: () => null, clearInterval() {}, setTimeout, clearTimeout },
  });
  if (maxRuns) svc.setSettings({ maxRunsPerDay: maxRuns });
  const step = async (ms) => { clock.t += ms; svc.tick(); await svc.idle(); };
  return { svc, dir, clock, notes, step, calls: () => calls, heal: () => { good = true; }, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}
const hourly = { kind: 'prompt', name: 'Prices', prompt: 'Gold price today', schedule: { type: 'hours', every: 1 }, delivery: { desktop: true, chat: false, phone: false } };

test('three failures in a row: the routine rests, the user is told once, a good run closes it', async (t) => {
  const h = harness();
  t.after(h.cleanup);
  const { routine } = await h.svc.create(hourly);
  assert.equal(BREAKER_FAILS, 3);
  await h.step(HOUR);
  await h.step(HOUR);
  assert.equal(h.notes.length, 2);
  assert.ok(h.notes.every((n) => n.title.startsWith('Routine did not run')));
  await h.step(HOUR); // third failure: trips
  assert.equal(h.notes.length, 3);
  assert.equal(h.notes[2].title, 'Routine paused for a while: Prices');
  assert.match(h.notes[2].body, /Failed 3 times in a row; Jarvis waits 1 hour/);
  let r = h.svc.list().routines.find((x) => x.id === routine.id);
  assert.equal(r.backoff.failures, 3);
  assert.equal(r.backoff.until, NOW + 4 * HOUR);

  await h.step(HOUR); // after the wait: one trial, fails again → 2 h, no new alert
  assert.equal(h.calls(), 4);
  assert.equal(h.notes.length, 3);
  r = h.svc.list().routines.find((x) => x.id === routine.id);
  assert.equal(r.backoff.until, NOW + 6 * HOUR);
  assert.match(r.history[0].note, /waits 2 hours/);

  await h.step(HOUR); // resting: the slot passes without a run
  assert.equal(h.calls(), 4);
  assert.equal(h.notes.length, 3);

  h.heal();
  await h.step(HOUR); // trial works
  assert.equal(h.calls(), 5);
  r = h.svc.list().routines.find((x) => x.id === routine.id);
  assert.equal(r.backoff, null);
  assert.equal(r.lastStatus, 'ok');
  assert.match(r.history[0].note, /Working again after 4 failed tries/);
  assert.equal(h.notes.length, 4);
  assert.equal(h.notes[3].title, 'Routine: Prices');
});

test('the wait doubles and stops at 24 hours; survives a restart', async (t) => {
  const h = harness({ maxRuns: 48 });
  t.after(h.cleanup);
  const { routine } = await h.svc.create({ ...hourly, schedule: { type: 'hours', every: 24 } });
  const waits = [];
  for (let i = 0; i < 9; i++) {
    await h.svc.runNow(routine.id); // Run now is always allowed, even while resting
    await h.svc.idle();
    const r = h.svc.list().routines.find((x) => x.id === routine.id);
    if (r.backoff) waits.push((r.backoff.until - h.clock.t) / HOUR);
    h.clock.t += MIN;
  }
  assert.deepEqual(waits, [1, 2, 4, 8, 16, 24, 24]);
  const titles = h.notes.map((n) => n.title);
  assert.equal(titles.filter((x) => x.startsWith('Routine paused')).length, 1);
  // A restart keeps the rest.
  const again = createRoutines({ userDataDir: h.dir, notify: () => ({ ok: true }), now: () => h.clock.t, log: { log() {}, warn() {} }, timers: { setInterval: () => null, clearInterval() {}, setTimeout, clearTimeout } });
  assert.ok(again.list().routines.find((x) => x.id === routine.id).backoff);
});

test('a skipped run (daily limit) does not count; editing the routine clears the rest', async (t) => {
  const h = harness({ maxRuns: 2 });
  t.after(h.cleanup);
  const { routine } = await h.svc.create(hourly);
  await h.step(HOUR);
  await h.step(HOUR);
  await h.step(HOUR); // skipped: limit of 2 reached
  let r = h.svc.list().routines.find((x) => x.id === routine.id);
  assert.equal(r.lastStatus, 'skipped');
  assert.equal(r.backoff, null);

  await h.svc.setSettings({ maxRunsPerDay: 10 });
  await h.step(HOUR); // third real failure → trips
  r = h.svc.list().routines.find((x) => x.id === routine.id);
  assert.ok(r.backoff);
  const res = await h.svc.update(routine.id, { prompt: 'Gold price in Dhaka today' });
  assert.equal(res.ok, true);
  assert.equal(res.routine.backoff, null);
});
