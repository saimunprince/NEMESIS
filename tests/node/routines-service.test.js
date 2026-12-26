'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createRoutines, cleanSchedule, dueSlot, nextSlot } = require('../../electron/services/routines');

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const at = (y, mo, d, h, mi) => new Date(y, mo - 1, d, h, mi).getTime();
// Wednesday 9 Dec 2026, 07:00 local.
const NOW = at(2026, 12, 9, 7, 0);

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'routines-'));
}

function harness(opts = {}) {
  const clock = { t: opts.now ?? NOW };
  const notes = [];
  const events = [];
  const phone = [];
  const brainCalls = [];
  let locked = Boolean(opts.locked);
  const dir = opts.dir || tmpDir();
  const svc = createRoutines({
    userDataDir: dir,
    runBrain: opts.runBrain || (async (args) => { brainCalls.push(args); return { ok: true, text: 'Sunny, 18°C. (met.no)', sources: [] }; }),
    checkPage: opts.checkPage || (async () => ({ ok: true, first: true, hash: 'h1', text: 'a', title: 'Page' })),
    notify: (n) => { notes.push(n); return { ok: true, status: 'delivered' }; },
    sendToPhone: async (text, o) => { phone.push({ text, o }); return { ok: true }; },
    phoneReady: () => opts.phoneReady !== false,
    emit: (type, payload) => { events.push({ type, ...payload }); return opts.windowOpen !== false; },
    isLocked: () => locked,
    confirmOffPc: opts.confirmOffPc || (async () => false),
    now: () => clock.t,
    log: { log() {}, warn() {} },
    timers: { setInterval: () => null, clearInterval() {}, setTimeout, clearTimeout },
  });
  return { svc, clock, notes, events, phone, brainCalls, dir, lock: (v) => { locked = v; } };
}

const daily = (time = '08:00') => ({ type: 'daily', time });
const promptRoutine = (extra = {}) => ({ kind: 'prompt', name: 'Morning', prompt: 'Weather in Dhaka today', schedule: daily(), delivery: { desktop: true, chat: true, phone: false }, ...extra });

test('cleanSchedule accepts the five shapes and refuses bad ones', () => {
  assert.deepEqual(cleanSchedule({ type: 'daily', time: '08:00' }).value, { type: 'daily', time: '08:00' });
  assert.deepEqual(cleanSchedule({ type: 'weekdays', time: '18:30' }).value, { type: 'weekdays', time: '18:30' });
  assert.deepEqual(cleanSchedule({ type: 'weekly', time: '09:00', day: 5 }).value, { type: 'weekly', time: '09:00', day: 5 });
  assert.deepEqual(cleanSchedule({ type: 'hours', every: 3 }).value, { type: 'hours', every: 3 });
  assert.equal(cleanSchedule({ type: 'once', at: NOW + HOUR }, { nowMs: NOW }).value.at, NOW + HOUR);
  assert.equal(cleanSchedule({ type: 'daily', time: '25:00' }).error, 'schedule_time');
  assert.equal(cleanSchedule({ type: 'hours', every: 0 }).error, 'schedule_every');
  assert.equal(cleanSchedule({ type: 'hours', every: 25 }).error, 'schedule_every');
  assert.equal(cleanSchedule({ type: 'weekly', time: '09:00', day: 7 }).error, 'schedule_day');
  assert.equal(cleanSchedule({ type: 'once', at: NOW - HOUR }, { nowMs: NOW }).error, 'schedule_past');
  assert.equal(cleanSchedule({ type: 'cron', expr: '* * * * *' }).error, 'schedule_type');
});

test('dueSlot / nextSlot: daily, weekdays and every N hours', () => {
  const r = { schedule: { type: 'daily', time: '08:00' }, lastSlot: NOW, createdAt: NOW };
  assert.equal(dueSlot(r, NOW + 30 * MIN), null);
  assert.equal(dueSlot(r, at(2026, 12, 9, 8, 0)), at(2026, 12, 9, 8, 0));
  assert.equal(nextSlot(r, NOW), at(2026, 12, 9, 8, 0));
  // Missed three days: only the latest slot is due.
  assert.equal(dueSlot(r, at(2026, 12, 12, 9, 0)), at(2026, 12, 12, 8, 0));
  // Weekdays: Saturday 12 Dec → next is Monday 14 Dec.
  const wd = { schedule: { type: 'weekdays', time: '08:00' }, lastSlot: at(2026, 12, 12, 9, 0), createdAt: NOW };
  assert.equal(nextSlot(wd, at(2026, 12, 12, 9, 0)), at(2026, 12, 14, 8, 0));
  const h = { schedule: { type: 'hours', every: 2 }, anchor: NOW, lastSlot: NOW, createdAt: NOW };
  assert.equal(dueSlot(h, NOW + HOUR), null);
  assert.equal(dueSlot(h, NOW + 2 * HOUR + MIN), NOW + 2 * HOUR);
  assert.equal(nextSlot(h, NOW + 2 * HOUR + MIN), NOW + 4 * HOUR);
});

test('create → list → scheduled run delivers to desktop and chat, history kept, persisted', async () => {
  const h = harness();
  const made = await h.svc.create(promptRoutine(), { source: 'page' });
  assert.equal(made.ok, true);
  assert.equal(made.routine.nextAt, at(2026, 12, 9, 8, 0));
  h.svc.tick();
  await h.svc.idle();
  assert.equal(h.brainCalls.length, 0, 'nothing due before 08:00');
  h.clock.t = at(2026, 12, 9, 8, 0) + 10 * 1000;
  h.svc.tick();
  await h.svc.idle();
  assert.equal(h.brainCalls.length, 1);
  assert.match(h.brainCalls[0].prompt, /Weather in Dhaka today/);
  assert.match(h.brainCalls[0].system, /cannot use the screen/);
  assert.equal(h.notes.length, 1);
  assert.match(h.notes[0].title, /Routine: Morning/);
  assert.equal(h.notes[0].phone, false);
  const result = h.events.find((e) => e.type === 'result');
  assert.equal(result.text, 'Sunny, 18°C. (met.no)');
  const listed = h.svc.list();
  assert.equal(listed.routines[0].lastStatus, 'ok');
  assert.equal(listed.routines[0].history.length, 1);
  assert.deepEqual(listed.routines[0].history[0].delivered, ['desktop', 'chat']);
  assert.equal(listed.today.runs, 1);
  // Same slot again: no second run.
  h.svc.tick();
  await h.svc.idle();
  assert.equal(h.brainCalls.length, 1);
  // Persisted: a new service on the same folder sees it.
  const again = harness({ dir: h.dir, now: h.clock.t });
  assert.equal(again.svc.list().routines[0].history.length, 1);
});

test('a slot missed while Jarvis was off runs once on start and says so', async () => {
  const first = harness();
  await first.svc.create(promptRoutine(), { source: 'page' });
  // Jarvis starts again on Friday at 10:00: Wed, Thu and Fri 08:00 were missed.
  const later = harness({ dir: first.dir, now: at(2026, 12, 11, 10, 0) });
  later.svc.tick();
  await later.svc.idle();
  later.svc.tick();
  await later.svc.idle();
  assert.equal(later.brainCalls.length, 1, 'only once');
  const h0 = later.svc.list().routines[0].history[0];
  assert.equal(h0.trigger, 'missed');
  assert.match(h0.note, /Missed at 08:00 .*ran once on start/);
});

test('locked: nothing runs; after unlock it runs once and the history says so', async () => {
  const h = harness();
  await h.svc.create(promptRoutine(), { source: 'page' });
  h.lock(true);
  h.clock.t = at(2026, 12, 9, 8, 1);
  h.svc.tick();
  await h.svc.idle();
  assert.equal(h.brainCalls.length, 0);
  assert.equal(h.svc.list().routines[0].waiting, 'locked');
  assert.equal((await h.svc.runNow(h.svc.list().routines[0].id)).code, 'locked');
  assert.equal((await h.svc.create(promptRoutine())).code, 'locked');
  h.lock(false);
  h.clock.t = at(2026, 12, 9, 8, 20);
  h.svc.onUnlock();
  await h.svc.idle();
  assert.equal(h.brainCalls.length, 1);
  const entry = h.svc.list().routines[0].history[0];
  assert.equal(entry.trigger, 'after-unlock');
  assert.match(entry.note, /ran after unlock/);
});

test('a result that finishes while locked is held and delivered after unlock', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const h = harness({ runBrain: async () => { await gate; return { ok: true, text: 'Done.' }; } });
  const { routine } = await h.svc.create(promptRoutine(), { source: 'page' });
  await h.svc.runNow(routine.id);
  h.lock(true);
  release();
  await h.svc.idle();
  assert.equal(h.notes.length, 0, 'nothing shown on a locked screen');
  assert.equal(h.events.filter((e) => e.type === 'result').length, 0);
  h.lock(false);
  h.svc.tick();
  assert.equal(h.notes.length, 1);
  assert.equal(h.events.filter((e) => e.type === 'result').length, 1);
});

test('daily cap: over the limit a run is skipped and recorded, Run now refused', async () => {
  const h = harness();
  assert.equal(h.svc.setSettings({ maxRunsPerDay: 1 }).ok, true);
  assert.equal(h.svc.setSettings({ maxRunsPerDay: 0 }).code, 'max_runs');
  const { routine } = await h.svc.create(promptRoutine({ schedule: { type: 'hours', every: 1 } }), { source: 'page' });
  h.clock.t = NOW + HOUR + MIN;
  h.svc.tick();
  await h.svc.idle();
  assert.equal(h.brainCalls.length, 1);
  assert.equal((await h.svc.runNow(routine.id)).code, 'daily_limit');
  h.clock.t = NOW + 2 * HOUR + MIN;
  h.svc.tick();
  await h.svc.idle();
  assert.equal(h.brainCalls.length, 1, 'cap holds');
  const entry = h.svc.list().routines[0].history[0];
  assert.equal(entry.status, 'skipped');
  assert.equal(entry.error, 'daily_limit');
  assert.match(h.notes[h.notes.length - 1].title, /did not run/);
});

test('brain failure is recorded as the last error', async () => {
  const h = harness({ runBrain: async () => ({ ok: false, code: 'no_key', message: 'Add a key' }) });
  const { routine } = await h.svc.create(promptRoutine(), { source: 'page' });
  await h.svc.runNow(routine.id);
  await h.svc.idle();
  const r = h.svc.list().routines[0];
  assert.equal(r.lastStatus, 'error');
  assert.match(r.lastError, /Add a key/);
  assert.equal(r.history[0].trigger, 'manual');
});

test('phone delivery: the brain needs the user\'s yes; the page does not', async () => {
  const asked = [];
  const h = harness({ confirmOffPc: async (q) => { asked.push(q); return false; } });
  const phoneRoutine = promptRoutine({ delivery: { desktop: true, chat: false, phone: true } });
  assert.equal((await h.svc.create(phoneRoutine, { source: 'tool' })).code, 'declined');
  assert.equal(asked.length, 1);
  assert.equal(h.svc.list().routines.length, 0);
  const yes = harness({ confirmOffPc: async () => true });
  const made = await yes.svc.create(phoneRoutine, { source: 'tool' });
  assert.equal(made.ok, true);
  await yes.svc.runNow(made.routine.id);
  await yes.svc.idle();
  assert.equal(yes.phone.length, 1);
  assert.match(yes.phone[0].text, /^Morning: /);
  // Turning the phone on later by the brain asks again.
  const h2 = harness({ confirmOffPc: async () => false });
  const plain = await h2.svc.create(promptRoutine(), { source: 'tool' });
  assert.equal((await h2.svc.update(plain.routine.id, { delivery: { desktop: true, chat: true, phone: true } }, { source: 'tool' })).code, 'declined');
  // Page form: no dialog.
  const h3 = harness({ confirmOffPc: async () => { throw new Error('must not ask'); } });
  assert.equal((await h3.svc.create(phoneRoutine, { source: 'page' })).ok, true);
});

test('phone not set up: recorded, nothing sent', async () => {
  const h = harness({ phoneReady: false });
  const { routine } = await h.svc.create(promptRoutine({ delivery: { desktop: false, chat: false, phone: true } }), { source: 'page' });
  await h.svc.runNow(routine.id);
  await h.svc.idle();
  assert.equal(h.phone.length, 0);
  assert.deepEqual(h.svc.list().routines[0].history[0].delivered, ['phone:not_set_up']);
});

test('pause, edit, delete; once-routine ends after its run', async () => {
  const h = harness();
  const { routine } = await h.svc.create(promptRoutine({ schedule: { type: 'once', at: NOW + HOUR } }), { source: 'page' });
  await h.svc.update(routine.id, { paused: true });
  h.clock.t = NOW + HOUR + MIN;
  h.svc.tick();
  await h.svc.idle();
  assert.equal(h.brainCalls.length, 0, 'paused');
  const edited = await h.svc.update(routine.id, { paused: false, name: 'Evening', schedule: { type: 'once', at: NOW + 3 * HOUR } });
  assert.equal(edited.routine.name, 'Evening');
  h.clock.t = NOW + 3 * HOUR + MIN;
  h.svc.tick();
  await h.svc.idle();
  assert.equal(h.brainCalls.length, 1);
  assert.equal(h.svc.list().routines[0].done, true);
  assert.equal(h.svc.list().routines[0].nextAt, null);
  assert.equal(h.svc.remove(routine.id).ok, true);
  assert.equal(h.svc.list().routines.length, 0);
  assert.equal(h.svc.remove(routine.id).code, 'not_found');
});

test('bad input is refused', async () => {
  const h = harness();
  assert.equal((await h.svc.create({ kind: 'shell', name: 'x' }, { source: 'page' })).code, 'kind');
  assert.equal((await h.svc.create(promptRoutine({ prompt: 'x'.repeat(1001) }), { source: 'page' })).code, 'prompt_long');
  assert.equal((await h.svc.create({ kind: 'watch', name: 'w', url: 'file:///c:/x', schedule: daily() }, { source: 'page' })).code, 'url');
  assert.equal((await h.svc.create({ kind: 'watch', name: 'w', url: 'https://a:b@example.com', schedule: daily() }, { source: 'page' })).code, 'url');
});

test('watch: first look is a baseline, no change is quiet, a change notifies with a summary', async () => {
  const answers = [
    { ok: true, first: true, hash: 'a', text: 'Price 100', title: 'Shop' },
    { ok: true, changed: false, hash: 'a', text: 'Price 100', title: 'Shop' },
    { ok: true, changed: true, hash: 'b', text: 'Price 90', title: 'Shop', summary: 'New or changed: Price 90' },
  ];
  const seen = [];
  const h = harness({ checkPage: async (url, prev) => { seen.push(prev); return answers.shift(); } });
  const { routine } = await h.svc.create({ kind: 'watch', name: 'Price', url: 'https://shop.example.com/item', schedule: { type: 'hours', every: 1 }, delivery: { desktop: true, chat: false } }, { source: 'page' });
  for (let i = 1; i <= 3; i += 1) {
    h.clock.t = NOW + i * HOUR + MIN;
    h.svc.tick();
    await h.svc.idle();
  }
  assert.equal(seen[0], null);
  assert.equal(seen[1].hash, 'a');
  assert.equal(h.notes.length, 1, 'only the change is told');
  assert.match(h.notes[0].title, /Page changed: Price/);
  assert.match(h.notes[0].body, /Price 90/);
  const hist = h.svc.list().routines[0].history.map((e) => e.status);
  assert.deepEqual(hist, ['changed', 'nochange', 'baseline']);
  assert.equal(h.brainCalls.length, 0, 'page watching never uses the brain');
  assert.equal(h.svc.list().today.runs, 0, 'and does not count against the cap');
  assert.equal(routine.url, 'https://shop.example.com/item');
});

test('watch: every N hours below 1 is refused', () => {
  assert.equal(cleanSchedule({ type: 'hours', every: 0 }, { kind: 'watch' }).error, 'schedule_every');
});

test('a broken file is kept as .bad and the service starts empty', () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, 'routines.json'), '{nope');
  const h = harness({ dir });
  assert.equal(h.svc.list().routines.length, 0);
  assert.ok(fs.existsSync(path.join(dir, 'routines.json.bad')));
});

test('stop() also cancels the first pass that start() set up', () => {
  const pending = new Set();
  const svc = createRoutines({
    userDataDir: tmpDir(),
    notify: () => ({ ok: true }),
    log: { log() {}, warn() {} },
    timers: {
      setInterval: () => ({ interval: true }),
      clearInterval() {},
      setTimeout: (fn) => { const h = { fn }; pending.add(h); return h; },
      clearTimeout: (h) => { pending.delete(h); },
    },
  });
  svc.start();
  assert.equal(pending.size, 1);
  svc.stop();
  assert.equal(pending.size, 0, 'no tick runs after stop (for example during Delete all my data)');
});
