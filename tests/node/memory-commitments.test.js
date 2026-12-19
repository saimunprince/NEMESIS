'use strict';
// Plan R3 (an idea seen in Roamies, README only): commitments. What the user said they would do is
// noticed by the memory digest; services/memory/commitments.js lists it, closes, moves and forgets it,
// and nudges once when it is due, on the same terms as follow-ups.js. Everything runs on a real
// memory store (node:sqlite shim) with a test clock and a fake notification sink: no network, no
// window, no microphone or camera.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { MemoryService } = require('../../electron/services/memory/service');
const { createCommitmentNudge, DEFAULT_TIMES, KIND, FILE_NAME, MAX_AHEAD_MS } = require('../../electron/services/memory/commitments');

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const quietLog = { log() {}, warn() {} };

function tmpDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* Windows may hold a file a moment */ } });
  return dir;
}

function memory(t, clock) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-commit-mem-'));
  const svc = new MemoryService({ baseDir: dir, now: () => clock.t });
  assert.equal(svc.init().ok, true, svc.reason);
  t.after(() => { svc.shutdown(); try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* Windows */ } });
  return svc;
}

/** A commitment as the digest stores it (straight into the store: the digest's own path is tested below). */
function noticed(svc, what, dueTs, { createdBy = 'digest', clock } = {}) {
  const made = svc.store.addIntention({
    what, cueType: 'time', dueTs,
    expiryTs: dueTs ? dueTs + 14 * DAY : clock.t + 30 * DAY,
    createdBy, actor: createdBy, cause: 'test',
  });
  assert.equal(made.ok, true, made.reason);
  return made.id;
}

/** The digest, run for real over one voice chat with a model answer the test writes. */
async function digestChat(svc, clock, { lines, answer, title = 'Evening chat' }) {
  svc.appendTurns({ channel: 'voice', sessionId: 'chat-1', title, turns: lines.map((text, i) => ({ speaker: i % 2 ? 'assistant' : 'user', text, ts: clock.t - (lines.length - i) * 1000 })) });
  svc.setLlm(async () => ({ text: JSON.stringify(answer), costUsd: 0 }));
  for (let i = 0; i < 6; i++) {
    clock.t += HOUR;
    await svc.tick();
    if (svc.listIntentions({ status: 'open' }).items.length) break;
  }
}

// ── due times, from what the digest parsed ───────────────────────────────────

test('due times: Bangla and English lines the digest parsed become commitments with the right due time, dated first', async (t) => {
  // 19 Dec 2026, 21:00 local: "kal" is 20 Dec.
  const clock = { t: new Date(2026, 11, 19, 21, 0).getTime() };
  const svc = memory(t, clock);
  const bn = 'kal dentist-ke phone korbo';
  const en = "I'll send the invoice tomorrow at 5 pm";
  const undated = 'I should fix the shelf some day';
  await digestChat(svc, clock, {
    lines: [bn, 'Thik ache.', en, 'Okay.', undated, 'Sure.'],
    answer: {
      intentions: [
        // A date only: the digest makes it 09:00 that day.
        { what: 'dentist-ke phone kora', what_en: 'call the dentist', due: '2026-12-20', quote: bn, turn: 1 },
        { what: 'send the invoice', what_en: 'send the invoice', due: '2026-12-20T17:00', quote: en, turn: 3 },
        { what: 'fix the shelf', what_en: 'fix the shelf', due: null, quote: undated, turn: 5 },
      ],
    },
  });

  const list = svc.listCommitments({});
  assert.equal(list.ok, true);
  assert.deepEqual(list.items.map((c) => c.what), ['dentist-ke phone kora', 'send the invoice', 'fix the shelf']);
  const [dentist, invoice, shelf] = list.items;
  assert.equal(dentist.dueTs, new Date(2026, 11, 20, 9, 0).getTime(), 'a date alone is due at 09:00');
  assert.equal(invoice.dueTs, new Date(2026, 11, 20, 17, 0).getTime());
  assert.equal(shelf.dueTs, null, 'no time said: listed without one');
  for (const c of list.items) {
    assert.equal(c.by, 'digest');
    assert.equal(c.due, false);
    assert.equal(c.nudged, false);
    assert.equal(c.from.chat, 'Evening chat', 'which chat');
    assert.equal(new Date(c.from.day).getDate(), 19, 'which day it was said');
  }
  assert.equal(dentist.quote, bn);

  // Not due before its time; due at 09:00; the one without a time is never due.
  clock.t = new Date(2026, 11, 20, 8, 59).getTime();
  assert.equal(svc.commitmentDue({ since: 0 }), null);
  clock.t = new Date(2026, 11, 20, 9, 0).getTime();
  assert.equal(svc.commitmentDue({ since: 0 }).what, 'dentist-ke phone kora');
  svc.commitmentNudged(dentist.id);
  assert.equal(svc.commitmentDue({ since: 0 }), null, 'nudged once: never again');
  clock.t = new Date(2026, 11, 20, 17, 0).getTime();
  assert.equal(svc.commitmentDue({ since: 0 }).what, 'send the invoice');
  svc.commitmentNudged(invoice.id);
  clock.t += 10 * DAY;
  assert.equal(svc.commitmentDue({ since: 0 }), null, 'the undated one is never nudged');
  assert.equal(svc.listCommitments({}).items.some((c) => c.what === 'fix the shelf'), true);
});

test('due times: a commitment past its expiry leaves the list; events are not commitments', (t) => {
  const clock = { t: new Date(2026, 11, 19, 10, 0).getTime() };
  const svc = memory(t, clock);
  noticed(svc, 'return the library book', clock.t + HOUR, { clock });
  svc.store.addIntention({ what: 'job interview at the bank', cueType: 'event', dueTs: clock.t + 2 * HOUR, expiryTs: clock.t + 7 * DAY, createdBy: 'digest' });
  assert.deepEqual(svc.listCommitments({}).items.map((c) => c.what), ['return the library book']);
  clock.t += HOUR + 14 * DAY + 1;
  assert.deepEqual(svc.listCommitments({}).items, []);
});

// ── Done, Change time, Forget ────────────────────────────────────────────────

test('done closes it; change time takes only a future time and it is nudged once more at the new time', (t) => {
  const clock = { t: new Date(2026, 11, 19, 10, 0).getTime() };
  const svc = memory(t, clock);
  const a = noticed(svc, 'pay the electricity bill', clock.t - MIN, { clock });
  const b = noticed(svc, 'book the train tickets', clock.t + HOUR, { clock });
  svc.commitmentNudged(a);

  assert.equal(svc.commitmentDone({ id: b }).ok, true);
  assert.equal(svc.listCommitments({}).items.some((c) => c.id === b), false);
  assert.equal(svc.store.getIntention(b).status, 'done', 'kept in the history as done');
  assert.equal(svc.commitmentDone({ id: b }).reason, 'not_found', 'only an open one');

  assert.equal(svc.commitmentReschedule({ id: a, dueTs: clock.t - 1 }).reason, 'bad_time', 'not in the past');
  assert.equal(svc.commitmentReschedule({ id: a, dueTs: clock.t + MAX_AHEAD_MS + 1 }).reason, 'bad_time', 'not years away');
  assert.equal(svc.commitmentReschedule({ id: a, dueTs: 'soon' }).reason, 'bad_time');
  assert.equal(svc.commitmentReschedule({ id: 0, dueTs: clock.t + HOUR }).reason, 'bad_id');
  const moved = svc.commitmentReschedule({ id: a, dueTs: clock.t + 2 * HOUR });
  assert.equal(moved.ok, true);
  const view = svc.listCommitments({}).items.find((c) => c.id === a);
  assert.equal(view.dueTs, clock.t + 2 * HOUR);
  assert.equal(view.nudged, false, 'a new time may be nudged again');
  const audit = svc.store.listAudit({ targetKind: 'intention', targetId: a });
  assert.equal(audit[0].op, 'reschedule');
  assert.equal(String(audit[0].after).includes('electricity'), false, 'the history keeps times, not words');
  clock.t += 2 * HOUR;
  assert.equal(svc.commitmentDue({ since: 0 }).id, a);
});

test('a button names the row by its own key: a wrong key touches nothing, the right one works', (t) => {
  const clock = { t: new Date(2026, 11, 19, 10, 0).getTime() };
  const svc = memory(t, clock);
  const a = noticed(svc, 'fix the bicycle brake', clock.t + HOUR, { clock });
  const [view] = svc.listCommitments({}).items;
  assert.equal(view.id, a);
  assert.match(view.uid, /^i_[0-9a-f]+$/, 'the list gives each row its own key');
  const other = 'i_0123456789abcdef';
  assert.equal(svc.commitmentDone({ id: a, uid: other }).reason, 'not_found');
  assert.equal(svc.commitmentReschedule({ id: a, uid: other, dueTs: clock.t + 2 * HOUR }).reason, 'not_found');
  assert.equal(svc.commitmentForget({ id: a, uid: other }).reason, 'not_found');
  assert.equal(svc.commitmentForget({ id: a, uid: '' }).reason, 'not_found', 'an empty key is not "no key"');
  assert.equal(svc.commitmentForget({ id: a, uid: 7 }).reason, 'not_found');
  const row = svc.store.getIntention(a);
  assert.equal(row.status, 'open');
  assert.equal(Number(row.due_ts), clock.t + HOUR);
  assert.equal(svc.store.q('select count(*) as n from tombstones').get().n, 0);
  assert.equal(svc.commitmentReschedule({ id: a, uid: view.uid, dueTs: clock.t + 2 * HOUR }).ok, true);
  assert.equal(svc.commitmentForget({ id: a, uid: view.uid }).ok, true);
  assert.equal(svc.store.getIntention(a), null);
});

test('forget is for good: gone from the store, its history and the brain\'s context, and the digest cannot make it again', async (t) => {
  const clock = { t: new Date(2026, 11, 19, 21, 0).getTime() };
  const svc = memory(t, clock);
  const said = 'I will call Karim about the flat tomorrow';
  const answer = { intentions: [{ what: 'call Karim about the flat', what_en: 'call Karim about the flat', due: '2026-12-20T11:00', quote: said, turn: 1 }] };
  await digestChat(svc, clock, { lines: [said, 'Okay, noted.', 'Thanks, that is all.', 'Good night.'], answer });
  const [c] = svc.listCommitments({}).items;
  assert.equal(c.what, 'call Karim about the flat');
  const row = svc.store.getIntention(c.id);
  assert.ok(svc.contextBlock({ mind: 'voice' }).text.includes('call Karim'), 'the brain sees it before');

  assert.deepEqual(svc.commitmentForget({ id: c.id }), { ok: true, id: c.id });
  assert.equal(svc.store.getIntention(c.id), null, 'the row is deleted');
  assert.deepEqual(svc.listCommitments({}).items, []);
  assert.equal(svc.contextBlock({ mind: 'voice' }).text.includes('Karim'), false, 'and gone from the brain\'s context');
  const history = svc.store.listAudit({ targetKind: 'intention', targetId: c.id });
  assert.equal(JSON.stringify(history).includes('Karim'), false, 'its history keeps no words');
  assert.equal(history[0].op, 'hard_forget');
  // The line it came from is hidden from search, as a forgotten memory's line is.
  const turn = svc.store.getTurn(Number(row.source_turn));
  assert.ok(turn.flags & require('../../electron/services/memory/config').TURN_FLAGS.forgotten);
  assert.equal(svc.commitmentForget({ id: c.id }).reason, 'not_found');

  // The same words from the digest again: refused.
  const again = svc.store.addIntention({ what: 'call Karim about the flat', cueType: 'time', dueTs: clock.t + DAY, createdBy: 'digest' });
  assert.deepEqual(again, { ok: false, reason: 'forgotten' });
  // The user asking for it by name still works (a tombstone never blocks the user's own request).
  assert.equal(svc.store.addIntention({ what: 'call Karim about the flat', cueType: 'time', dueTs: clock.t + DAY, createdBy: 'voice' }).ok, true);
  // A forgotten commitment never blocks a memory with the same words, and the other way round.
  assert.equal(svc.remember({ text: 'call Karim about the flat', source: 'user' }).ok, true);
});

// ── the nudge: same rules as follow-ups.js ───────────────────────────────────

function nudgeRig(t, { clock, svc, shared = false, enabled = true, times = {} } = {}) {
  const dir = tmpDir(t, 'jarvis-commit-nudge-');
  const ctx = { locked: false, quiet: false, silenced: new Set(), sent: [], failNext: false, source: true };
  ctx.make = () => createCommitmentNudge({
    userDataDir: dir,
    getSource: () => (ctx.source ? { memory: svc, shared } : null),
    notify: async (alert) => {
      if (ctx.failNext) { ctx.failNext = false; return { ok: false, error: 'not_delivered' }; }
      ctx.sent.push(alert);
      return { ok: true, status: 'delivered' };
    },
    isLocked: () => ctx.locked,
    isQuiet: () => ctx.quiet,
    isSuppressed: (kind) => ctx.silenced.has(kind),
    now: () => clock.t,
    log: quietLog,
    times,
  });
  ctx.nudge = ctx.make();
  ctx.dir = dir;
  if (enabled) assert.equal(ctx.nudge.setSettings({ enabled: true }).ok, true);
  return ctx;
}

test('nudge: off by default, and the switch is kept in its own file', async (t) => {
  const clock = { t: new Date(2026, 11, 19, 10, 0).getTime() };
  const svc = memory(t, clock);
  const rig = nudgeRig(t, { clock, svc, enabled: false });
  assert.deepEqual(rig.nudge.getSettings(), { enabled: false });
  noticed(svc, 'water the plants', clock.t + MIN, { clock });
  clock.t += 2 * MIN;
  assert.deepEqual(await rig.nudge.tick(), { nudged: null, held: 'off' });
  assert.equal(rig.sent.length, 0);
  assert.equal(rig.nudge.setSettings({ enabled: 'yes' }).code, 'bad_request');
  assert.equal(rig.nudge.setSettings({ enabled: true }).ok, true);
  assert.equal(JSON.parse(fs.readFileSync(path.join(rig.dir, FILE_NAME), 'utf8')).enabled, true);
  assert.deepEqual(rig.make().getSettings(), { enabled: true }, 'read back after a restart');
  // It was due before the switch went on: listed, not nudged.
  assert.deepEqual(await rig.nudge.tick(), { nudged: null, held: '' });
  assert.equal(svc.listCommitments({}).items.length, 1);
});

test('nudge: not while locked, not in quiet hours, not when silenced; once, one at a time, with a gap', async (t) => {
  const clock = { t: new Date(2026, 11, 19, 10, 0).getTime() };
  const svc = memory(t, clock);
  const rig = nudgeRig(t, { clock, svc });
  const first = noticed(svc, 'send the invoice to Rahim', clock.t + 5 * MIN, { clock });
  const second = noticed(svc, 'call the plumber', clock.t + 6 * MIN, { clock });
  clock.t += 7 * MIN;

  rig.locked = true;
  assert.equal((await rig.nudge.tick()).held, 'locked');
  rig.locked = false;
  rig.quiet = true;
  assert.equal((await rig.nudge.tick()).held, 'quiet');
  rig.quiet = false;
  rig.silenced.add(KIND);
  assert.equal((await rig.nudge.tick()).held, 'silenced');
  rig.silenced.clear();
  assert.equal(rig.sent.length, 0, 'nothing went out while held');
  assert.equal(svc.listCommitments({}).items.every((c) => !c.nudged), true, 'and nothing was marked');

  // A failed delivery marks nothing: tried again next time.
  rig.failNext = true;
  assert.equal((await rig.nudge.tick()).held, 'notify_failed');
  assert.deepEqual(await rig.nudge.tick(), { nudged: first, held: '' });
  assert.equal(rig.sent.length, 1);
  assert.equal(rig.sent[0].title, 'You said you would do this');
  assert.match(rig.sent[0].body, /send the invoice to Rahim/);
  assert.equal(rig.sent[0].priority, 'normal', 'never urgent: quiet hours hold it');
  assert.equal(rig.sent[0].phone, true);

  // At most one at a time: the second waits for the gap.
  assert.equal((await rig.nudge.tick()).held, 'gap');
  clock.t += DEFAULT_TIMES.gapMs;
  assert.deepEqual(await rig.nudge.tick(), { nudged: second, held: '' });
  clock.t += DEFAULT_TIMES.gapMs;
  assert.deepEqual(await rig.nudge.tick(), { nudged: null, held: '' }, 'each one once');
  assert.equal(rig.sent.length, 2);
  assert.equal(svc.listCommitments({}).items.every((c) => c.nudged), true);
});

test('nudge: a commitment that fell due long ago is listed, not nudged; a late one says when it was due', async (t) => {
  const clock = { t: new Date(2026, 11, 19, 10, 0).getTime() };
  const svc = memory(t, clock);
  const rig = nudgeRig(t, { clock, svc });
  noticed(svc, 'renew the passport', clock.t + HOUR, { clock });
  // The PC was off for two days.
  clock.t += 2 * DAY;
  assert.deepEqual(await rig.nudge.tick(), { nudged: null, held: '' });
  assert.equal(svc.listCommitments({}).items[0].due, true);
  // Off for half an hour only: nudged, with the time it was due.
  const late = noticed(svc, 'feed the cat', clock.t + MIN, { clock });
  clock.t += 31 * MIN;
  assert.deepEqual(await rig.nudge.tick(), { nudged: late, held: '' });
  assert.match(rig.sent[0].body, /It was due/);
});

test('nudge: only the digest\'s commitments; a reminder asked for by name stays with the reminder watch', async (t) => {
  const clock = { t: new Date(2026, 11, 19, 10, 0).getTime() };
  const svc = memory(t, clock);
  const rig = nudgeRig(t, { clock, svc });
  const asked = noticed(svc, 'take the medicine', clock.t + MIN, { createdBy: 'voice', clock });
  const said = noticed(svc, 'post the parcel', clock.t + MIN, { clock });
  clock.t += 2 * MIN;

  // Before anyone hands the switch to the memory: the reminder watch shows both, as before R3.
  const baseline = clock.t - HOUR;
  assert.deepEqual(svc.dueTimedFollowUps({ since: baseline }).map((r) => r.id).sort(), [asked, said].sort());
  // Switch on (commitments-handlers.js hands it over): the digest's one is the nudge's.
  svc.setCommitmentsGate(() => rig.nudge.enabled());
  assert.deepEqual(svc.dueTimedFollowUps({ since: baseline }).map((r) => r.id), [asked]);
  assert.deepEqual(await rig.nudge.tick(), { nudged: said, held: '' });
  clock.t += DEFAULT_TIMES.gapMs;
  assert.deepEqual(await rig.nudge.tick(), { nudged: null, held: '' }, 'the asked-for reminder is not nudged twice');
  // Switch off again: the reminder watch reads the digest's commitments exactly as before.
  const later = noticed(svc, 'collect the dry cleaning', clock.t + MIN, { clock });
  clock.t += 2 * MIN;
  assert.equal(rig.nudge.setSettings({ enabled: false }).ok, true);
  assert.deepEqual(svc.dueTimedFollowUps({ since: baseline }).map((r) => r.id).sort(), [asked, later].sort());
});

test('nudge: while People keeps a memory per person the notification carries no words, and nobody\'s memory means no nudge', async (t) => {
  const clock = { t: new Date(2026, 11, 19, 10, 0).getTime() };
  const svc = memory(t, clock);
  const rig = nudgeRig(t, { clock, svc, shared: true });
  noticed(svc, 'buy a birthday present for Rina', clock.t + MIN, { clock });
  clock.t += 2 * MIN;
  rig.source = false;
  assert.equal((await rig.nudge.tick()).held, 'nobody');
  rig.source = true;
  const res = await rig.nudge.tick();
  assert.ok(res.nudged);
  assert.equal(JSON.stringify(rig.sent[0]).includes('Rina'), false);
  assert.equal(JSON.stringify(rig.sent[0]).includes('birthday'), false);
  assert.equal(rig.sent[0].phone, false, 'and nothing goes to the account\'s phone');
});

test('memory paused: nothing is nudged', async (t) => {
  const clock = { t: new Date(2026, 11, 19, 10, 0).getTime() };
  const svc = memory(t, clock);
  const rig = nudgeRig(t, { clock, svc });
  noticed(svc, 'send the report', clock.t + MIN, { clock });
  clock.t += 2 * MIN;
  svc.setPaused(true);
  assert.deepEqual(await rig.nudge.tick(), { nudged: null, held: '' });
  svc.setPaused(false);
  assert.ok((await rig.nudge.tick()).nudged);
});
