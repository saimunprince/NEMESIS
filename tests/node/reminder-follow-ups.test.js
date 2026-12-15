// Follow-ups with a due time raise a desktop notification through the reminder watch
// (plan D3 follow-up): once per follow-up, never after the brain raised it, missed-while-asleep
// shown once, waiting through a live conversation and Face Lock, phone only on the reminder terms.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { MemoryService } = require('../../electron/services/memory/service');
const { createReminderWatch } = require('../../electron/services/reminder-watch');
const { createNotifyCenter } = require('../../electron/services/notify-center');

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

function tmpDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* Windows may hold a file a moment */ } });
  return dir;
}

/** A real memory store, a watch reading from it, and a fake notification sink. */
function setup(t, { start = new Date(2026, 11, 9, 10, 0).getTime(), seedState = null, notify = null } = {}) {
  const ctx = { clock: start, live: false, held: false, sent: [] };
  const memDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-fu-remind-mem-'));
  const svc = new MemoryService({ baseDir: memDir, now: () => ctx.clock });
  assert.equal(svc.init().ok, true, svc.reason);
  t.after(() => {
    svc.shutdown();
    try { fs.rmSync(memDir, { recursive: true, force: true }); } catch { /* ignore */ }
  });
  const stateFile = path.join(tmpDir(t, 'jarvis-fu-remind-'), 'reminder-watch.json');
  if (seedState) fs.writeFileSync(stateFile, JSON.stringify(seedState));
  ctx.svc = svc;
  ctx.stateFile = stateFile;
  ctx.make = () => createReminderWatch({
    readReminders: async () => [],
    isSessionLive: async () => ctx.live,
    isFollowUpHeld: () => ctx.held,
    readFollowUps: (opts) => svc.dueTimedFollowUps(opts),
    markFollowUpRaised: (id) => svc.markFollowUpAsked(id),
    notify: notify || (async (n) => { ctx.sent.push(n); return { ok: true, status: 'delivered' }; }),
    stateFile,
    now: () => ctx.clock,
    log: { log() {}, warn() {} },
    graceMs: 0,
  });
  ctx.watch = ctx.make();
  ctx.row = (id) => svc.listIntentions({ status: 'open' }).items.find((i) => Number(i.id) === Number(id));
  return ctx;
}

test('a timed follow-up notifies once when due, and is marked raised in memory', async (t) => {
  const ctx = setup(t);
  await ctx.watch.tick(); // first run: the baseline is now
  const made = ctx.svc.followUp({ what: 'Send the budget to Karim', when: '+30m', source: 'voice' });
  assert.equal(made.ok, true);
  ctx.clock += 29 * MIN;
  await ctx.watch.tick();
  assert.equal(ctx.sent.length, 0, 'not due yet');
  ctx.clock += 2 * MIN;
  const r = await ctx.watch.tick();
  const key = `followup-due:${made.id}:${made.dueTs}`;
  assert.deepEqual(r.notified, [key]);
  assert.deepEqual(ctx.sent, [{ key, title: 'Follow-up', body: 'Send the budget to Karim', priority: 'urgent', phone: true }]);
  assert.equal(Number(ctx.row(made.id).surfaced_count), 1, 'marked raised');
  assert.equal(ctx.row(made.id).status, 'open', 'still open: the user closes it');
  await ctx.watch.tick();
  ctx.clock += 5 * MIN;
  await ctx.watch.tick();
  await ctx.make().tick(); // restart
  assert.equal(ctx.sent.length, 1, 'once, also after a restart');
});

test('meeting notes "Remind me" (memory:follow-up with a date) is shown the same way', async (t) => {
  const ctx = setup(t);
  await ctx.watch.tick();
  // remindAction (services/meeting.ts) sends { what, source: 'user', when }: the same follow-up channel.
  const due = new Date(2026, 11, 10, 9, 0).getTime();
  const made = ctx.svc.followUp({ what: 'Rina: Share the slides', when: '2026-12-10 09:00', source: 'user' });
  assert.equal(made.ok, true);
  assert.equal(made.dueTs, due);
  ctx.clock = due + MIN;
  await ctx.watch.tick();
  assert.equal(ctx.sent.length, 1);
  assert.equal(ctx.sent[0].title, 'Follow-up');
  assert.equal(ctx.sent[0].body, 'Rina: Share the slides');
});

test('one the brain already raised is never notified', async (t) => {
  const ctx = setup(t);
  await ctx.watch.tick();
  const made = ctx.svc.followUp({ what: 'Call the plumber', when: '+10m', source: 'voice' });
  ctx.clock += 11 * MIN;
  // The brain's due list surfaces it (the same mark the app's raised check reads).
  const due = ctx.svc.dueIntentions({ surface: true });
  assert.deepEqual(due.items.map((i) => Number(i.id)), [made.id]);
  const r = await ctx.watch.tick();
  assert.deepEqual(r.notified, []);
  assert.equal(ctx.sent.length, 0);
});

test('the brain\'s follow_up tool told it a due one is already there: marked raised, not notified', async (t) => {
  const ctx = setup(t);
  await ctx.watch.tick();
  const made = ctx.svc.followUp({ what: 'Call the bank about the card', when: '+10m', source: 'voice' });
  ctx.live = true;
  ctx.clock += 11 * MIN;
  // In the live conversation the brain saves the same follow-up again (the user brought it up).
  const again = ctx.svc.followUp({ what: 'Call the bank about the card', source: 'voice' });
  assert.equal(again.ok, true);
  assert.equal(again.duplicate, true);
  assert.equal(again.due, true);
  assert.equal(again.dueTs, made.dueTs);
  assert.match(again.message, /due now/);
  assert.equal(Number(ctx.row(made.id).surfaced_count), 1, 'marked raised');
  assert.equal(ctx.row(made.id).status, 'open', 'still open: the user closes it');
  ctx.live = false;
  ctx.clock += MIN;
  const r = await ctx.watch.tick();
  assert.deepEqual(r.notified, []);
  assert.equal(ctx.sent.length, 0);
  // Saved again once more: still marked once.
  ctx.svc.followUp({ what: 'Call the bank about the card', source: 'voice' });
  assert.equal(Number(ctx.row(made.id).surfaced_count), 1);
});

test('only what the brain was told is due is marked: not due yet, or "Remind me" from the user, still notifies', async (t) => {
  const ctx = setup(t);
  await ctx.watch.tick();
  const early = ctx.svc.followUp({ what: 'Renew the car insurance', when: '+30m', source: 'voice' });
  const fromUser = ctx.svc.followUp({ what: 'Rina: Share the slides', when: '+10m', source: 'user' });
  ctx.clock += 11 * MIN;
  // The brain re-saves one that is not due yet: the plain answer, nothing marked.
  const notDue = ctx.svc.followUp({ what: 'Renew the car insurance', source: 'voice' });
  assert.equal(notDue.duplicate, true);
  assert.equal(notDue.due, undefined);
  assert.doesNotMatch(notDue.message, /due now/);
  assert.equal(Number(ctx.row(early.id).surfaced_count), 0);
  // The meeting card's "Remind me" clicked twice on a due one: the user's click, not the brain.
  const click = ctx.svc.followUp({ what: 'Rina: Share the slides', source: 'user' });
  assert.equal(click.duplicate, true);
  assert.equal(Number(ctx.row(fromUser.id).surfaced_count), 0);
  await ctx.watch.tick();
  assert.deepEqual(ctx.sent.map((n) => n.body), ['Rina: Share the slides']);
  ctx.clock += 20 * MIN;
  await ctx.watch.tick();
  assert.deepEqual(ctx.sent.map((n) => n.body), ['Rina: Share the slides', 'Renew the car insurance']);
});

test('during a live conversation it waits; afterwards it is shown unless the brain raised it meanwhile', async (t) => {
  const ctx = setup(t);
  await ctx.watch.tick();
  const a = ctx.svc.followUp({ what: 'Pay the electricity bill', when: '+10m', source: 'voice' });
  const b = ctx.svc.followUp({ what: 'Book the train tickets', when: '+10m', source: 'voice' });
  ctx.live = true;
  ctx.clock += 11 * MIN;
  const r = await ctx.watch.tick();
  assert.equal(r.waiting.length, 2);
  assert.equal(ctx.sent.length, 0);
  assert.equal(Number(ctx.row(a.id).surfaced_count), 0, 'nothing marked while waiting');
  ctx.svc.markFollowUpAsked(b.id); // raised in the conversation
  ctx.live = false;
  ctx.clock += MIN;
  await ctx.watch.tick();
  assert.deepEqual(ctx.sent.map((n) => n.body), ['Pay the electricity bill']);
});

test('missed while the PC was asleep: shown once as missed, with the time it was due', async (t) => {
  const ctx = setup(t);
  await ctx.watch.tick();
  const made = ctx.svc.followUp({ what: 'Water the plants', when: 'today 11:30', source: 'voice' });
  assert.equal(made.ok, true);
  ctx.live = true; // a missed one is shown whatever the conversation does, like a missed reminder
  ctx.clock = new Date(2026, 11, 10, 8, 0).getTime(); // next morning
  const r = await ctx.watch.tick();
  const key = `followup-due:${made.id}:${made.dueTs}`;
  assert.deepEqual(r.missed, [key]);
  assert.deepEqual(ctx.sent, [{ key, title: 'Missed follow-up', body: 'Was due at 11:30 on 9 Dec: Water the plants', priority: 'urgent', phone: true }]);
  await ctx.make().tick();
  assert.equal(ctx.sent.length, 1);
});

test('due before the check existed, or older than the kept history, is never shown', async (t) => {
  // A state file from before follow-ups were checked (no followUpBaseline): the first tick sets it.
  const start = new Date(2026, 11, 9, 10, 0).getTime();
  const up = setup(t, { start, seedState: { version: 1, baseline: start - 30 * DAY, fired: {} } });
  const old = up.svc.followUp({ what: 'Due before the upgrade', when: '+10m', source: 'voice' });
  assert.equal(old.ok, true);
  up.clock += 11 * MIN;
  await up.watch.tick();
  assert.equal(up.sent.length, 0);
  assert.ok(JSON.parse(fs.readFileSync(up.stateFile, 'utf8')).followUpBaseline > old.dueTs, 'baseline saved');
  assert.equal(Number(up.row(old.id).surfaced_count), 0, 'left alone');

  // Over 8 days late (the PC was off): skipped, not shown as missed.
  const ctx = setup(t, { start });
  await ctx.watch.tick();
  const stale = ctx.svc.followUp({ what: 'Ages ago', when: '+5m', source: 'voice' });
  ctx.clock += 9 * DAY;
  await ctx.watch.tick();
  assert.equal(ctx.sent.length, 0);
  assert.equal(Number(ctx.row(stale.id).surfaced_count), 0);
});

test('event follow-ups and undated follow-ups are not this watch\'s', async (t) => {
  const ctx = setup(t);
  await ctx.watch.tick();
  assert.equal(ctx.svc.followUp({ what: 'Dentist', when: '+1h', event: true, source: 'voice' }).ok, true);
  assert.equal(ctx.svc.followUp({ what: 'Read that book some day', source: 'voice' }).ok, true);
  ctx.clock += 3 * HOUR;
  await ctx.watch.tick();
  assert.equal(ctx.sent.length, 0);
});

test('behind Face Lock it waits; a failed notification is not recorded and is tried again', async (t) => {
  let fail = true;
  const sent = [];
  const ctx = setup(t, { notify: async (n) => { if (fail) return { ok: false, error: 'not_delivered' }; sent.push(n); return { ok: true }; } });
  await ctx.watch.tick();
  const made = ctx.svc.followUp({ what: 'Renew the passport', when: '+10m', source: 'voice' });
  ctx.held = true;
  ctx.clock += 11 * MIN;
  assert.deepEqual((await ctx.watch.tick()).notified, []);
  ctx.held = false;
  assert.deepEqual((await ctx.watch.tick()).notified, []);
  assert.equal(Number(ctx.row(made.id).surfaced_count), 0, 'not marked after a failed notification');
  fail = false;
  assert.equal((await ctx.watch.tick()).notified.length, 1);
  assert.equal(sent.length, 1);
  assert.equal(Number(ctx.row(made.id).surfaced_count), 1);
});

test('memory off or paused: nothing is read or shown', async (t) => {
  const ctx = setup(t);
  await ctx.watch.tick();
  ctx.svc.followUp({ what: 'Ping Sara', when: '+10m', source: 'voice' });
  ctx.svc.setPaused(true);
  ctx.clock += 11 * MIN;
  await ctx.watch.tick();
  assert.equal(ctx.sent.length, 0);
  ctx.svc.setPaused(false);
  await ctx.watch.tick();
  assert.equal(ctx.sent.length, 1);
});

test('through the notification centre: quiet hours do not hold it, the phone gets it only when phone alerts are on', async (t) => {
  const dir = tmpDir(t, 'jarvis-fu-remind-nc-');
  const shown = [];
  const phone = [];
  const start = new Date(2026, 11, 9, 23, 0).getTime(); // inside quiet hours
  let clock = start;
  const nc = createNotifyCenter({
    userDataDir: dir,
    showNotification: (n) => shown.push(n),
    sendToPhone: (text) => { phone.push(text); return Promise.resolve(); },
    now: () => clock,
    log: { log() {}, warn() {} },
  });
  assert.equal(nc.setSettings({ quietHours: { enabled: true, start: '22:00', end: '07:00' } }).ok, true);
  const ctx = setup(t, { start, notify: (n) => nc.notify(n) });
  const sync = () => { clock = ctx.clock; };
  await ctx.watch.tick();
  ctx.svc.followUp({ what: 'Take the medicine', when: '+10m', source: 'voice' });
  ctx.clock += 11 * MIN; sync();
  await ctx.watch.tick();
  assert.equal(shown.length, 1, 'urgent, like a reminder: shown inside quiet hours');
  assert.equal(shown[0].urgent, true);
  assert.equal(phone.length, 0, 'phone alerts are off by default');

  assert.equal(nc.setSettings({ phoneAlerts: true }).ok, true);
  ctx.svc.followUp({ what: 'Lock the door', when: '+10m', source: 'voice' });
  ctx.clock += 11 * MIN; sync();
  await ctx.watch.tick();
  assert.equal(shown.length, 2);
  assert.deepEqual(phone, ['Follow-up: Lock the door']);
});
