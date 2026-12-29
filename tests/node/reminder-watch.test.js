const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createReminderWatch } = require('../../electron/services/reminder-watch');

const MIN = 60 * 1000;
const at = (y, mo, d, h, mi, s = 0) => new Date(y, mo - 1, d, h, mi, s).getTime();

function setup(t, { items = [], live = false, start = at(2026, 12, 2, 13, 0), graceMs = 0, seedState = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reminder-watch-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const stateFile = path.join(dir, 'sub', 'reminder-watch.json');
  if (seedState) {
    fs.mkdirSync(path.dirname(stateFile), { recursive: true });
    fs.writeFileSync(stateFile, JSON.stringify({ version: 1, baseline: 0, fired: {} }));
  }
  const ctx = { clock: start, live, items, sent: [], stateFile };
  ctx.make = () => createReminderWatch({
    readReminders: async () => ({ ok: true, items: ctx.items }),
    isSessionLive: async () => ctx.live,
    notify: async (n) => { ctx.sent.push(n); },
    stateFile,
    now: () => ctx.clock,
    log: { log() {}, warn() {} },
    graceMs,
  });
  ctx.watch = ctx.make();
  return ctx;
}

const oneShot = (id, cronExpr, createdAt, prompt = 'Call the bank') => ({ id, cron: cronExpr, prompt, recurring: false, createdAt });

test('a due one-shot reminder notifies exactly once', async (t) => {
  const ctx = setup(t, { items: [oneShot('a1', '30 14 2 12 *', at(2026, 12, 2, 13, 0))] });
  ctx.clock = at(2026, 12, 2, 14, 29);
  await ctx.watch.tick();
  assert.equal(ctx.sent.length, 0, 'not due yet');
  ctx.clock = at(2026, 12, 2, 14, 30, 10);
  await ctx.watch.tick();
  await ctx.watch.tick();
  ctx.clock += 5 * MIN;
  await ctx.watch.tick();
  assert.equal(ctx.sent.length, 1);
  assert.deepEqual(ctx.sent[0], {
    key: `reminder:a1:${at(2026, 12, 2, 14, 30)}`,
    title: 'Reminder', body: 'Call the bank', priority: 'urgent', phone: true,
  });
});

test('state survives a restart: no second notification', async (t) => {
  const ctx = setup(t, { items: [oneShot('a1', '30 14 2 12 *', at(2026, 12, 2, 13, 0))] });
  ctx.clock = at(2026, 12, 2, 14, 31);
  await ctx.watch.tick();
  assert.equal(ctx.sent.length, 1);
  const saved = JSON.parse(fs.readFileSync(ctx.stateFile, 'utf8'));
  assert.equal(saved.fired[`reminder:a1:${at(2026, 12, 2, 14, 30)}`].by, 'notify');
  assert.deepEqual(fs.readdirSync(path.dirname(ctx.stateFile)), ['reminder-watch.json'], 'no temp file left');
  const again = ctx.make();
  ctx.clock += MIN;
  await again.tick();
  assert.equal(ctx.sent.length, 1);
});

test('skipped while a voice conversation is live (the harness fires it), even after it ends', async (t) => {
  const ctx = setup(t, { live: true, items: [oneShot('a1', '30 14 2 12 *', at(2026, 12, 2, 13, 0))] });
  ctx.clock = at(2026, 12, 2, 14, 30, 5);
  const r = await ctx.watch.tick();
  assert.equal(ctx.sent.length, 0);
  assert.equal(r.handledByVoice.length, 1);
  ctx.live = false;
  ctx.clock += 2 * MIN;
  await ctx.watch.tick();
  assert.equal(ctx.sent.length, 0);
});

test('a one-shot missed by more than 2 hours is shown once, as missed, with its time', async (t) => {
  const ctx = setup(t, { live: true, items: [oneShot('a1', '30 10 2 12 *', at(2026, 12, 2, 9, 0))] });
  ctx.clock = at(2026, 12, 2, 12, 31);
  const r = await ctx.watch.tick();
  const key = `reminder:a1:${at(2026, 12, 2, 10, 30)}`;
  assert.deepEqual(r.missed, [key]);
  assert.deepEqual(r.skipped, []);
  assert.deepEqual(ctx.sent, [{ key, title: 'Missed reminder', body: 'Was due at 10:30: Call the bank', priority: 'urgent', phone: true }]);
  assert.equal(JSON.parse(fs.readFileSync(ctx.stateFile, 'utf8')).fired[key].by, 'missed');
  await ctx.watch.tick();
  await ctx.make().tick();
  assert.equal(ctx.sent.length, 1, 'once, also after a restart');
  // Within 2 hours: the ordinary reminder.
  ctx.live = false;
  ctx.items = [oneShot('a2', '45 10 2 12 *', at(2026, 12, 2, 9, 0))];
  await ctx.watch.tick();
  assert.equal(ctx.sent.length, 2);
  assert.equal(ctx.sent[1].title, 'Reminder');
});

test('a missed one-shot from another day names the day; older than the kept history is skipped', async (t) => {
  const ctx = setup(t, { items: [oneShot('a1', '30 10 2 12 *', at(2026, 12, 2, 9, 0))] });
  ctx.clock = at(2026, 12, 4, 8, 0);
  await ctx.watch.tick();
  assert.equal(ctx.sent[0].body, 'Was due at 10:30 on 2 Dec: Call the bank');

  const old = setup(t, { items: [oneShot('b1', '30 10 2 12 *', at(2026, 12, 2, 9, 0))] });
  old.clock = at(2026, 12, 20, 8, 0);
  const r = await old.watch.tick();
  assert.equal(old.sent.length, 0);
  assert.equal(r.skipped.length, 1);
});

test('a missed one-shot from before the first run, and a stale recurring slot, stay silent', async (t) => {
  const first = setup(t, { seedState: false, start: at(2026, 12, 2, 13, 0), items: [oneShot('a1', '30 10 2 12 *', at(2026, 12, 2, 9, 0))] });
  first.clock = at(2026, 12, 2, 13, 1);
  assert.equal((await first.watch.tick()).skipped.length, 1);
  assert.equal(first.sent.length, 0);

  // Daily at 10:30, read at 13:00 the same day: over 2 hours late, and recurring.
  const ctx = setup(t, { items: [{ id: 'r1', cron: '30 10 * * *', prompt: 'Stretch', recurring: true, createdAt: at(2026, 12, 1, 9, 0) }] });
  ctx.clock = at(2026, 12, 2, 13, 0);
  const r = await ctx.watch.tick();
  assert.equal(ctx.sent.length, 0);
  assert.deepEqual(r.missed, []);
});

test('a notification the centre could not show ({ ok: false }) is not recorded and is tried again', async (t) => {
  const ctx = setup(t, { items: [oneShot('a1', '30 14 2 12 *', at(2026, 12, 2, 13, 0))] });
  let shown = false;
  const watch = createReminderWatch({
    readReminders: async () => ({ ok: true, items: ctx.items }),
    notify: async (n) => { if (!shown) return { ok: false, error: 'not_delivered' }; ctx.sent.push(n); return { ok: true, status: 'delivered' }; },
    stateFile: ctx.stateFile, now: () => ctx.clock, log: { log() {}, warn() {} }, graceMs: 0,
  });
  ctx.clock = at(2026, 12, 2, 14, 31);
  assert.deepEqual((await watch.tick()).notified, []);
  assert.deepEqual(JSON.parse(fs.readFileSync(ctx.stateFile, 'utf8')).fired, {});
  shown = true;
  assert.equal((await watch.tick()).notified.length, 1);
  assert.equal(ctx.sent.length, 1);
});

test('grace period lets the conversation open for the reminder first', async (t) => {
  const ctx = setup(t, { graceMs: 90 * 1000, items: [oneShot('a1', '30 14 2 12 *', at(2026, 12, 2, 13, 0))] });
  ctx.clock = at(2026, 12, 2, 14, 30, 20);
  const r = await ctx.watch.tick();
  assert.equal(r.waiting.length, 1);
  assert.equal(ctx.sent.length, 0);
  ctx.clock = at(2026, 12, 2, 14, 32);
  await ctx.watch.tick();
  assert.equal(ctx.sent.length, 1);
});

test('recurring: each slot once, only the latest missed slot, the app carries it on after 7 days', async (t) => {
  const created = at(2026, 12, 2, 8, 0);
  const ctx = setup(t, { items: [{ id: 'r1', cron: '0 * * * *', prompt: 'Stand up and stretch', recurring: true, createdAt: created }] });
  ctx.clock = at(2026, 12, 2, 13, 0, 30);
  await ctx.watch.tick();
  ctx.clock = at(2026, 12, 2, 13, 30);
  await ctx.watch.tick();
  assert.equal(ctx.sent.length, 1);
  assert.equal(ctx.sent[0].key, `reminder:r1:${at(2026, 12, 2, 13, 0)}`);
  // App asleep from 13:30 to 16:10: only the 16:00 slot is shown.
  ctx.clock = at(2026, 12, 2, 16, 10);
  await ctx.watch.tick();
  assert.equal(ctx.sent.length, 2);
  assert.equal(ctx.sent[1].key, `reminder:r1:${at(2026, 12, 2, 16, 0)}`);
  // 7 days after creation the harness has ended it; plan R5: the app carries on with it.
  ctx.clock = created + 7 * 24 * 60 * MIN + 3 * 60 * MIN;
  await ctx.watch.tick();
  assert.equal(ctx.sent.length, 3);
  assert.deepEqual(ctx.watch.kept().map((r) => r.id), ['r1']);
});

test('first run (no state file): nothing from before the start is shown', async (t) => {
  const ctx = setup(t, { seedState: false, start: at(2026, 12, 2, 14, 40), items: [oneShot('a1', '30 14 2 12 *', at(2026, 12, 2, 13, 0)), oneShot('a2', '50 14 2 12 *', at(2026, 12, 2, 13, 0))] });
  await ctx.watch.tick();
  assert.equal(ctx.sent.length, 0);
  ctx.clock = at(2026, 12, 2, 14, 51);
  await ctx.watch.tick();
  assert.deepEqual(ctx.sent.map((n) => n.key), [`reminder:a2:${at(2026, 12, 2, 14, 50)}`]);
});

test('body is clipped to 200 characters; notify failure retries next tick', async (t) => {
  const ctx = setup(t, { items: [oneShot('a1', '30 14 2 12 *', at(2026, 12, 2, 13, 0), 'x'.repeat(500))] });
  let fail = true;
  const watch = createReminderWatch({
    readReminders: async () => ctx.items,
    isSessionLive: () => false,
    notify: async (n) => { if (fail) throw new Error('offline'); ctx.sent.push(n); },
    stateFile: ctx.stateFile,
    now: () => ctx.clock,
    log: { log() {}, warn() {} },
    graceMs: 0,
  });
  ctx.clock = at(2026, 12, 2, 14, 31);
  await watch.tick();
  assert.equal(ctx.sent.length, 0);
  fail = false;
  await watch.tick();
  assert.equal(ctx.sent.length, 1);
  assert.equal(ctx.sent[0].body.length, 200);
});

test('session state unknown: waits instead of risking a double reminder', async (t) => {
  const ctx = setup(t, { items: [oneShot('a1', '30 14 2 12 *', at(2026, 12, 2, 13, 0))] });
  let broken = true;
  const watch = createReminderWatch({
    readReminders: async () => ctx.items,
    isSessionLive: async () => { if (broken) throw new Error('engine busy'); return false; },
    notify: async (n) => { ctx.sent.push(n); },
    stateFile: ctx.stateFile,
    now: () => ctx.clock,
    log: { log() {}, warn() {} },
    graceMs: 0,
  });
  ctx.clock = at(2026, 12, 2, 14, 31);
  await watch.tick();
  assert.equal(ctx.sent.length, 0);
  broken = false;
  await watch.tick();
  assert.equal(ctx.sent.length, 1);
});

// Production readiness (29 Dec 2026): a state file that cannot be read was replaced at once by a fresh one,
// and the recurring reminders kept after they ended (which live only in this file) were gone for good.
test('a damaged state file is kept aside, not written over; a missing one is a plain fresh start', async (t) => {
  const ctx = setup(t, { seedState: false });
  await ctx.watch.tick();
  const dir = path.dirname(ctx.stateFile);
  assert.deepEqual(fs.readdirSync(dir), ['reminder-watch.json'], 'no file yet: nothing is set aside');

  for (const damaged of ['{"version":1,"fired":{"a":1},"kept":{"r1":{"ended":tr', JSON.stringify({ version: 1, kept: { r1: { ended: true } } })]) {
    for (const name of fs.readdirSync(dir)) fs.rmSync(path.join(dir, name));
    fs.writeFileSync(ctx.stateFile, damaged);
    const watch = ctx.make();
    await watch.tick();
    const aside = fs.readdirSync(dir).filter((n) => n.startsWith('reminder-watch.json.damaged-'));
    assert.equal(aside.length, 1, 'the damaged file is kept');
    assert.equal(fs.readFileSync(path.join(dir, aside[0]), 'utf8'), damaged, 'with its bytes as they were');
    assert.deepEqual(JSON.parse(fs.readFileSync(ctx.stateFile, 'utf8')).fired, {}, 'and a new state was started');
  }
});
