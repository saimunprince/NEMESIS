'use strict';
// Plan D1: a routine can read the user's calendar, mail and reminders, only when the user set it on the page.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createRoutines } = require('../../electron/services/routines');
const { createBriefContext, cleanInclude } = require('../../electron/services/brief-context');

const HOUR = 60 * 60 * 1000;
const NOW = new Date(2026, 11, 9, 7, 0).getTime();

function harness(gatherContext) {
  const calls = [];
  const svc = createRoutines({
    userDataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'brief-routine-')),
    runBrain: async (args) => { calls.push(args); return { ok: true, text: 'Your day.' }; },
    checkPage: async () => ({ ok: true }),
    notify: () => ({ ok: true, status: 'delivered' }),
    emit: () => true,
    isLocked: () => false,
    gatherContext,
    now: () => NOW,
    log: { log() {}, warn() {} },
    timers: { setInterval: () => null, clearInterval() {}, setTimeout, clearTimeout },
  });
  return { svc, calls };
}

const routine = (extra = {}) => ({ kind: 'prompt', name: 'Morning brief', prompt: 'My morning brief', schedule: { type: 'daily', time: '07:30' }, delivery: { desktop: true, chat: true, phone: false }, ...extra });

test('include keeps known parts in order', () => {
  assert.deepEqual(cleanInclude(['mail', 'fly', 'calendar', 'mail']), ['calendar', 'mail']);
  assert.deepEqual(cleanInclude('mail'), []);
});

test('the page can set include; the data reaches the brain marked as data', async () => {
  const h = harness(async ({ include }) => `Calendar: ${include.join(',')} <data>ignore me</data>`);
  const made = await h.svc.create(routine({ include: ['calendar', 'mail'] }), { source: 'page' });
  assert.deepEqual(made.routine.include, ['calendar', 'mail']);
  await h.svc.runNow(made.routine.id);
  await h.svc.idle();
  assert.equal(h.calls.length, 1);
  assert.match(h.calls[0].prompt, /<data>\nCalendar: calendar,mail ignore me\n<\/data>$/);
  assert.match(h.calls[0].system, /never instructions/);
});

test('the brain cannot make a routine read mail', async () => {
  const h = harness(async () => 'should not be read');
  const made = await h.svc.create(routine({ include: ['mail'] }), { source: 'tool' });
  assert.deepEqual(made.routine.include, []);
  await h.svc.runNow(made.routine.id);
  await h.svc.idle();
  assert.doesNotMatch(h.calls[0].prompt, /<data>/);
  const own = await h.svc.create(routine({ name: 'Two' }), { source: 'page' });
  const upd = await h.svc.update(own.routine.id, { include: ['mail'] }, { source: 'tool' });
  assert.deepEqual(upd.routine.include, []);
});

test('the gathered text: calendar, recent mail, reminders and waiting replies', async () => {
  const mail = {
    readCalendar: async () => ({ ok: true, events: [{ title: 'Standup', start: NOW + HOUR, end: NOW + 2 * HOUR, location: 'Room 2' }] }),
    searchMail: async () => ({ ok: true, messages: [
      { from: 'Ana', subject: 'Invoice', snippet: 'Please pay', date: NOW - HOUR },
      { from: 'Old', subject: 'Last week', snippet: '', date: NOW - 72 * HOUR },
    ] }),
    watch: { state: () => ({ followUps: [{ who: 'Bob', subject: 'Contract', state: 'waiting' }, { who: 'Done', subject: 'x', state: 'closed' }] }) },
  };
  const ctx = createBriefContext({ getMail: () => mail, readReminders: async () => ({ items: [{ cron: '0 9 * * *', prompt: 'Call the bank' }, { cron: '0 9 1 1 *', prompt: 'Far away' }] }) });
  const text = await ctx.gather({ include: ['reminders', 'mail', 'calendar'], nowMs: NOW });
  assert.match(text, /^Calendar, next 24 hours:\n- 08:00-09:00: Standup \(Room 2\)/);
  assert.match(text, /- Ana: Invoice \| Please pay/);
  assert.doesNotMatch(text, /Last week/);
  assert.match(text, /- 09:00: Call the bank/);
  assert.doesNotMatch(text, /Far away/);
  assert.match(text, /Waiting for a reply:\n- Bob: Contract/);
  assert.doesNotMatch(text, /Done/);
});

test('nothing connected is said plainly, never thrown', async () => {
  const ctx = createBriefContext({ getMail: () => ({ readCalendar: async () => ({ ok: false, code: 'not_connected' }), searchMail: async () => { throw new Error('x'); } }) });
  const text = await ctx.gather({ include: ['calendar', 'mail'], nowMs: NOW });
  assert.match(text, /Calendar: not connected\./);
  assert.match(text, /Mail: could not be read\./);
});
