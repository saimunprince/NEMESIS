'use strict';
// Plan R15: routine controls. Each routine shows its last run, how it ran and its result; Pause /
// Resume; Run now goes through the same queue and rules as a scheduled run. Idea seen in Roamies
// (README only), no code taken. Fakes only: no brain, no window.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createRoutines, BREAKER_FAILS } = require('../../electron/services/routines');

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const at = (y, mo, d, h, mi) => new Date(y, mo - 1, d, h, mi).getTime();
const NOW = at(2026, 12, 9, 7, 0);

function harness({ brain, locked = false } = {}) {
  const clock = { t: NOW };
  const brainCalls = [];
  let isLocked = locked;
  const svc = createRoutines({
    userDataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'routines-controls-')),
    runBrain: async (args) => { brainCalls.push(args); return brain ? brain(args) : { ok: true, text: 'Sunny.' }; },
    notify: () => ({ ok: true, status: 'delivered' }),
    emit: () => true,
    isLocked: () => isLocked,
    now: () => clock.t,
    log: { log() {}, warn() {} },
    timers: { setInterval: () => null, clearInterval() {}, setTimeout, clearTimeout },
  });
  return { svc, clock, brainCalls, lock: (v) => { isLocked = v; } };
}

const routine = { kind: 'prompt', name: 'Morning', prompt: 'Weather in Dhaka', schedule: { type: 'daily', time: '08:00' }, delivery: { desktop: true, chat: true, phone: false } };

test('a new routine says it has not run; after Run now it shows when, how and the result', async () => {
  const h = harness();
  const made = await h.svc.create(routine);
  let r = h.svc.list().routines[0];
  assert.equal(r.lastRunAt, null);
  assert.equal(r.lastTrigger, null);
  assert.equal((await h.svc.runNow(made.routine.id)).ok, true);
  await h.svc.idle();
  r = h.svc.list().routines[0];
  assert.equal(r.lastRunAt, NOW);
  assert.equal(r.lastStatus, 'ok');
  assert.equal(r.lastTrigger, 'manual');
  assert.equal(r.lastResult, 'Sunny.');
  assert.equal(r.history[0].trigger, 'manual');
});

test('Run now uses the same path as a scheduled run: the same brain request, daily cap, lock and one-at-a-time', async () => {
  const h = harness();
  const made = await h.svc.create(routine);
  await h.svc.runNow(made.routine.id);
  await h.svc.idle();
  h.clock.t = at(2026, 12, 9, 8, 1);
  h.svc.tick();
  await h.svc.idle();
  assert.equal(h.brainCalls.length, 2);
  // Same system prompt for both: memory and web search only, never the screen.
  assert.equal(h.brainCalls[0].system, h.brainCalls[1].system);
  assert.match(h.brainCalls[0].system, /cannot use the screen, the mouse, the keyboard/);
  assert.equal(h.svc.list().routines[0].lastTrigger, 'schedule');
  // Both count towards the daily cap.
  assert.equal(h.svc.list().today.runs, 2);
  // Locked: refused, nothing runs.
  h.lock(true);
  assert.equal((await h.svc.runNow(made.routine.id)).code, 'locked');
  h.lock(false);
  // One at a time: a second press while it runs is refused.
  let release;
  const slow = harness({ brain: () => new Promise((resolve) => { release = () => resolve({ ok: true, text: 'Done.' }); }) });
  const s = await slow.svc.create(routine);
  assert.equal((await slow.svc.runNow(s.routine.id)).ok, true);
  await new Promise((r) => setImmediate(r));
  assert.equal((await slow.svc.runNow(s.routine.id)).code, 'busy');
  release();
  await slow.svc.idle();
});

test('Run now respects the daily cap', async () => {
  const h = harness();
  const made = await h.svc.create(routine);
  h.svc.setSettings({ maxRunsPerDay: 1 });
  await h.svc.runNow(made.routine.id);
  await h.svc.idle();
  assert.equal((await h.svc.runNow(made.routine.id)).code, 'daily_limit');
});

test('Pause stops scheduled runs; Resume does not run what was skipped while paused', async () => {
  const h = harness();
  const made = await h.svc.create(routine);
  await h.svc.update(made.routine.id, { paused: true });
  assert.equal(h.svc.list().routines[0].nextAt, null);
  h.clock.t = at(2026, 12, 9, 9, 0);
  h.svc.tick();
  await h.svc.idle();
  assert.equal(h.brainCalls.length, 0);
  await h.svc.update(made.routine.id, { paused: false });
  h.svc.tick();
  await h.svc.idle();
  assert.equal(h.brainCalls.length, 0, 'the 08:00 slot missed while paused is not run on resume');
  assert.equal(h.svc.list().routines[0].nextAt, at(2026, 12, 10, 8, 0));
});

test('resting after failures: "next" is the first slot after the rest, not one that will be skipped', async () => {
  const h = harness({ brain: () => ({ ok: false, code: 'down' }) });
  const made = await h.svc.create(routine); // daily at 08:00
  h.clock.t = at(2026, 12, 9, 7, 30);
  for (let i = 0; i < BREAKER_FAILS; i += 1) {
    await h.svc.runNow(made.routine.id);
    await h.svc.idle();
  }
  const r = h.svc.list().routines[0];
  assert.ok(r.backoff, 'resting');
  assert.equal(r.backoff.failures, BREAKER_FAILS);
  assert.equal(r.backoff.until, at(2026, 12, 9, 8, 30));
  // Today's 08:00 falls inside the rest and passes without a run, so the next run is tomorrow.
  assert.equal(r.nextAt, at(2026, 12, 10, 8, 0));
  assert.equal(r.lastStatus, 'error');
  h.clock.t = at(2026, 12, 9, 8, 1);
  h.svc.tick();
  await h.svc.idle();
  assert.equal(h.brainCalls.length, BREAKER_FAILS, 'the 08:00 slot did not run');
});
