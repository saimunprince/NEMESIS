'use strict';
// Loop safety for reminders tied to a situation (ported from the owner's ai-os repo,
// src/domain/trigger/trigger.ts): Jarvis's own doings never set one off, and each has a cooldown.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const { createContextReminders, validateAdd, OWN_GRACE_MS, SAME_COOLDOWN_MS } = require('../../electron/services/context-reminders');

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ctx-loop-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const ctx = { clock: 5_000_000, idle: 0, focus: null, own: false, sent: [], notifyOk: true };
  ctx.power = Object.assign(new EventEmitter(), { getSystemIdleTime: () => ctx.idle });
  ctx.svc = createContextReminders({
    file: path.join(dir, 'c.json'),
    getAwareness: () => ({ running: true, currentFocus: () => ctx.focus, micInCall: () => null }),
    powerMonitor: ctx.power,
    notify: async (n) => {
      if (!ctx.notifyOk) return { ok: false, error: 'x' };
      ctx.sent.push(n);
      return { ok: true };
    },
    ownActivity: () => ctx.own,
    now: () => ctx.clock,
    log: { log() {}, warn() {} },
    pollMs: 60_000,
  });
  t.after(() => ctx.svc.stop());
  return ctx;
}

test('a reminder about Jarvis itself is refused (only Jarvis could set it off)', () => {
  assert.equal(validateAdd({ kind: 'app', text: 'x', app: 'Jarvis' }).code, 'own_app');
  assert.equal(validateAdd({ kind: 'app', text: 'x', app: 'Excel' }).ok, true);
});

test('Jarvis opening the app itself does not fire it; the user opening it later does', async (t) => {
  const ctx = setup(t);
  ctx.svc.add({ kind: 'app', text: 'send the invoice', app: 'Excel' });
  ctx.focus = { app: 'chrome', title: 'News' };
  await ctx.svc.tick(); // armed: Excel is not in front
  ctx.own = true; // computer control brings Excel up
  ctx.focus = { app: 'EXCEL', title: 'Book1 - Excel' };
  await ctx.svc.tick();
  ctx.own = false;
  ctx.clock += OWN_GRACE_MS + 1000;
  await ctx.svc.tick(); // still in front: not a change by the user
  assert.equal(ctx.sent.length, 0);
  ctx.focus = { app: 'chrome', title: 'News' };
  await ctx.svc.tick();
  ctx.focus = { app: 'EXCEL', title: 'Book1 - Excel' };
  await ctx.svc.tick();
  assert.equal(ctx.sent.length, 1);
});

test('input while Jarvis drives the PC (and just after) is not "back"', async (t) => {
  const ctx = setup(t);
  ctx.svc.add({ kind: 'back', text: 'Stretch' });
  ctx.idle = 400;
  await ctx.svc.tick(); // away
  ctx.own = true;
  ctx.idle = 0; // Jarvis's own mouse moves
  await ctx.svc.tick();
  ctx.own = false;
  ctx.clock += 5000;
  await ctx.svc.tick(); // inside the 15 s grace
  assert.equal(ctx.sent.length, 0);
  ctx.clock += OWN_GRACE_MS;
  ctx.idle = 2; // the user is really back
  await ctx.svc.tick();
  assert.equal(ctx.sent.length, 1);
});

test('the same reminder made again right after it fired waits out its cooldown', async (t) => {
  const ctx = setup(t);
  const fireBack = async () => {
    ctx.idle = 400;
    await ctx.svc.tick();
    ctx.idle = 1;
    await ctx.svc.tick();
  };
  ctx.svc.add({ kind: 'back', text: 'Stretch' });
  await fireBack();
  assert.equal(ctx.sent.length, 1);
  ctx.svc.add({ kind: 'back', text: 'stretch' }); // the brain made it again at once
  await fireBack();
  assert.equal(ctx.sent.length, 1, 'fired twice inside the cooldown');
  assert.equal(ctx.svc.list().items.length, 1, 'kept, not lost');
  ctx.clock += SAME_COOLDOWN_MS;
  await ctx.svc.tick();
  assert.equal(ctx.sent.length, 2);
});

test('failed deliveries back off: 30 s, then 60 s', async (t) => {
  const ctx = setup(t);
  ctx.notifyOk = false;
  let calls = 0;
  const svcNotify = ctx.sent;
  ctx.svc.add({ kind: 'back', text: 'Stretch' });
  ctx.idle = 400;
  await ctx.svc.tick();
  ctx.idle = 1;
  await ctx.svc.tick(); // try 1 fails
  for (let i = 0; i < 5; i += 1) await ctx.svc.tick(); // no tries inside 30 s
  ctx.clock += 30_000;
  await ctx.svc.tick(); // try 2 fails
  ctx.clock += 30_000;
  ctx.notifyOk = true;
  await ctx.svc.tick(); // only 30 s of a 60 s back-off
  calls = svcNotify.length;
  assert.equal(calls, 0);
  ctx.clock += 30_000;
  await ctx.svc.tick();
  assert.equal(svcNotify.length, 1);
});
