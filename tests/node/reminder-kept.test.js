'use strict';
// Plan R5: a repeating reminder lives on after the harness's 7 days, until the user removes it.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createReminderWatch } = require('../../electron/services/reminder-watch');

const at = (y, mo, d, h, mi, s = 0) => new Date(y, mo - 1, d, h, mi, s).getTime();
const daily = (id, createdAt, prompt = 'Take the medicine') => ({ id, cron: '0 9 * * *', prompt, recurring: true, createdAt });

function setup(t, items, { live = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reminder-kept-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const stateFile = path.join(dir, 'reminder-watch.json');
  fs.writeFileSync(stateFile, JSON.stringify({ version: 1, baseline: 0, fired: {} }));
  const ctx = { clock: 0, live, items, sent: [] };
  ctx.make = () => createReminderWatch({
    readReminders: async () => (ctx.fail ? { ok: false, code: 'unreadable', items: [] } : { ok: true, items: ctx.items }),
    isSessionLive: async () => ctx.live,
    notify: async (n) => { ctx.sent.push(n); },
    stateFile,
    now: () => ctx.clock,
    log: { log() {}, warn() {} },
    graceMs: 0,
  });
  ctx.watch = ctx.make();
  return ctx;
}

test('after the harness ends it, the app keeps notifying, even in a live conversation', async (t) => {
  const created = at(2026, 12, 1, 8, 0);
  const ctx = setup(t, [daily('m1', created)], { live: true });
  ctx.clock = at(2026, 12, 3, 9, 1);
  await ctx.watch.tick();
  assert.equal(ctx.sent.length, 0, 'inside its 7 days a live conversation has it (the harness says it)');

  // Day 8: the harness dropped it from its file.
  ctx.items = [];
  ctx.clock = at(2026, 12, 9, 9, 1);
  await ctx.watch.tick();
  assert.equal(ctx.sent.length, 1);
  assert.equal(ctx.sent[0].body, 'Take the medicine');
  assert.deepEqual(ctx.watch.kept().map((r) => r.id), ['m1']);

  // A restart keeps it.
  ctx.watch = ctx.make();
  ctx.clock = at(2026, 12, 10, 9, 1);
  await ctx.watch.tick();
  assert.equal(ctx.sent.length, 2);
});

test('still in the harness file but past 7 days: the app shows it', async (t) => {
  const ctx = setup(t, [daily('m2', at(2026, 12, 1, 8, 0))], { live: true });
  ctx.clock = at(2026, 12, 2, 9, 1);
  await ctx.watch.tick();
  ctx.clock = at(2026, 12, 12, 9, 1);
  await ctx.watch.tick();
  assert.equal(ctx.sent.length, 1);
});

test('removed in Settings: no more notices, also while the harness still lists it', async (t) => {
  const ctx = setup(t, [daily('m3', at(2026, 12, 1, 8, 0))]);
  ctx.clock = at(2026, 12, 2, 9, 1);
  await ctx.watch.tick();
  ctx.clock = at(2026, 12, 9, 9, 1);
  await ctx.watch.tick();
  const before = ctx.sent.length;
  assert.equal(ctx.watch.forget('m3'), true);
  assert.deepEqual(ctx.watch.kept(), []);
  ctx.clock = at(2026, 12, 10, 9, 1);
  await ctx.watch.tick();
  assert.equal(ctx.sent.length, before);
  assert.equal(ctx.watch.forget('m3'), false);
});

test('deleted by the user before its 7 days: dropped, not carried on', async (t) => {
  const ctx = setup(t, [daily('m4', at(2026, 12, 1, 8, 0))]);
  ctx.clock = at(2026, 12, 2, 10, 0);
  await ctx.watch.tick();
  ctx.items = [];
  ctx.clock = at(2026, 12, 3, 10, 0);
  await ctx.watch.tick();
  ctx.clock = at(2026, 12, 9, 9, 1);
  await ctx.watch.tick();
  assert.deepEqual(ctx.watch.kept(), []);
  assert.equal(ctx.sent.filter((n) => n.body === 'Take the medicine').length, 1, 'only the 2 Dec slot while it existed');
});

test('a failed read of the harness file keeps the kept copies and the Settings removals', async (t) => {
  const ctx = setup(t, [daily('m5', at(2026, 12, 1, 8, 0)), daily('m6', at(2026, 12, 1, 8, 0), 'Water the plants')]);
  ctx.clock = at(2026, 12, 2, 9, 1);
  await ctx.watch.tick();
  ctx.clock = at(2026, 12, 9, 9, 1);
  await ctx.watch.tick();
  assert.equal(ctx.watch.forget('m6'), true);
  assert.deepEqual(ctx.watch.kept().map((r) => r.id), ['m5']);
  const shown = ctx.sent.filter((n) => n.body === 'Water the plants').length;

  // The harness file is caught half-written: the reader says the read failed.
  ctx.fail = true;
  ctx.clock = at(2026, 12, 9, 12, 0);
  await ctx.watch.tick();
  ctx.fail = false;
  ctx.watch = ctx.make();
  assert.deepEqual(ctx.watch.kept().map((r) => r.id), ['m5'], 'kept copy survives a failed read');
  ctx.clock = at(2026, 12, 10, 9, 1);
  await ctx.watch.tick();
  assert.equal(ctx.sent.filter((n) => n.body === 'Water the plants').length, shown, 'm6 stays removed');
});
