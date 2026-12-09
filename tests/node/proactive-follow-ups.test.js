'use strict';
// Automatic follow-ups (ported from the owner's Zoya repo: tests/test_open_loops.py,
// tests/test_evening_winddown.py), on JARVIS's own memory follow-ups (intentions, cue_type 'event').

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { MemoryService } = require('../../electron/services/memory/service');
const { EVENTS } = require('../../electron/services/memory/config');
const { createFollowUps } = require('../../electron/services/follow-ups');

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const pad = (n) => String(n).padStart(2, '0');
const iso = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`; };

function tmpDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-followups-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function memory(t, start = new Date(2026, 11, 9, 10, 0).getTime()) {
  const clock = { t: start };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-followups-mem-'));
  const svc = new MemoryService({ baseDir: dir, now: () => clock.t });
  assert.equal(svc.init().ok, true, svc.reason);
  t.after(() => {
    svc.shutdown();
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* Windows may hold the file a moment */ }
  });
  return { svc, clock };
}

/** A finished conversation and a fake digest model answering `reply`. */
async function digestWith(svc, clock, lines, reply) {
  const turns = lines.map(([speaker, text], i) => ({ speaker, text, ts: clock.t - (lines.length - i) * 1000 }));
  const res = svc.appendTurns({ channel: 'voice', sessionId: 's1', turns });
  svc.digest.llm = async () => ({ text: JSON.stringify(reply), costUsd: 0 });
  return svc.digest.digestSession(res.sessionKey, clock.t);
}

const events = (svc) => svc.listIntentions({ status: 'open' }).items.filter((i) => i.cue_type === 'event');

// ── picking up events (digest) ──

test('a future event the user mentioned becomes a follow-up due ~45 min after it', async (t) => {
  const { svc, clock } = memory(t);
  const when = clock.t + 29 * HOUR; // tomorrow 15:00
  const out = await digestWith(svc, clock, [['user', 'kal 3 tay amar interview ache bank e'], ['user', 'ektu nervous lagche']], {
    events: [{ what: 'interview at the bank', what_en: 'interview at the bank', when: iso(when), confidence: 0.9, quote: 'kal 3 tay amar interview ache', turn: 1 }],
  });
  assert.equal(out.events, 1);
  const [row] = events(svc);
  assert.equal(row.due_ts, when + EVENTS.askAfterMs);
  assert.equal(row.expiry_ts, row.due_ts + 7 * DAY);
  assert.equal(row.cue_text, iso(when));
});

test('the gate: low confidence, made-up quote, unreadable or long-past time are refused', async (t) => {
  const { svc, clock } = memory(t);
  const soon = iso(clock.t + 5 * HOUR);
  const out = await digestWith(svc, clock, [['user', 'parcel ashbe friday bikel e'], ['user', 'ar exam ache']], {
    events: [
      { what: 'weak guess', when: soon, confidence: 0.3, quote: 'parcel ashbe friday bikel e', turn: 1 },
      { what: 'invented', when: soon, confidence: 0.9, quote: 'meeting with the minister today', turn: 1 },
      { what: 'no time', when: 'someday', confidence: 0.9, quote: 'parcel ashbe friday bikel e', turn: 1 },
      { what: 'old thing', when: iso(clock.t - DAY), confidence: 0.9, quote: 'parcel ashbe friday bikel e', turn: 1 },
    ],
  });
  assert.equal(out.events, 0);
  assert.deepEqual(out.rejected.filter((r) => r.kind === 'event').map((r) => r.why).sort(), ['bad_when', 'low_confidence', 'past', 'quote_not_found']);
});

test('the same event is not filed twice, and not again as a plain follow-up', async (t) => {
  const { svc, clock } = memory(t);
  const when = iso(clock.t + 6 * HOUR);
  const ev = { what: 'dentist appointment', what_en: 'dentist appointment', when, confidence: 0.9, quote: 'aj bikel e dentist appointment', turn: 1 };
  const out = await digestWith(svc, clock, [['user', 'aj bikel e dentist appointment'], ['user', 'mone rakhis']], {
    events: [ev], intentions: [{ what: 'dentist appointment', due: when, quote: 'aj bikel e dentist appointment', turn: 1 }],
  });
  assert.equal(out.events, 1);
  assert.equal(out.intentions, 0);
  clock.t += MIN;
  const again = await digestWith(svc, clock, [['user', 'aj bikel e dentist appointment ache abar bolchi'], ['user', 'ok']], {
    events: [{ ...ev, quote: 'aj bikel e dentist appointment ache abar bolchi' }],
  });
  assert.equal(again.events, 0);
  assert.equal(events(svc).length, 1);
});

test('when follow-ups are switched off, no events are picked up', async (t) => {
  const { svc, clock } = memory(t);
  svc.setEventFollowUpsGate(() => false);
  const out = await digestWith(svc, clock, [['user', 'kal amar exam ache sokal e'], ['user', 'hmm']], {
    events: [{ what: 'exam', when: iso(clock.t + DAY), confidence: 0.9, quote: 'kal amar exam ache sokal e', turn: 1 }],
  });
  assert.equal(out.events, 0);
  assert.equal(out.rejected[0].why, 'follow_ups_off');
});

test('the digest closes it when the user already said how it went', async (t) => {
  const { svc, clock } = memory(t);
  svc.followUp({ what: 'client call', when: '+1h', event: true });
  const [row] = events(svc);
  clock.t += 3 * HOUR;
  await digestWith(svc, clock, [['user', 'client call ta khub bhalo gelo'], ['user', 'deal hoye geche']], {
    resolved: [{ id: row.uid.slice(0, 10), how: 'done' }],
  });
  assert.equal(events(svc).length, 0);
});

// ── the follow_up tool ──

test('follow_up with event: due 45 min after the event; an event needs a time', (t) => {
  const { svc, clock } = memory(t);
  const res = svc.followUp({ what: 'exam', when: '+2h', event: true });
  assert.equal(res.ok, true);
  assert.match(res.message, /ask how it went once/);
  assert.equal(events(svc)[0].due_ts, clock.t + 2 * HOUR + EVENTS.askAfterMs);
  assert.equal(svc.followUp({ what: 'trip', event: true }).reason, 'bad_when');
});

test('the voice memory card tells the brain to ask once, after the event', (t) => {
  const { svc, clock } = memory(t);
  svc.followUp({ what: 'interview', when: '+1h', event: true });
  assert.match(svc.contextBlock({ mind: 'voice' }).text, /ask how it went afterwards/);
  clock.t += 2 * HOUR;
  assert.match(svc.contextBlock({ mind: 'voice' }).text, /is over: ask once how it went/);
});

// ── asking (follow-ups.js) ──

function watcher(t, svc, clock, over = {}) {
  const sent = [];
  const gates = { locked: false, quiet: false, silenced: false, ok: true };
  const fu = createFollowUps({
    userDataDir: tmpDir(t),
    memory: svc,
    notify: async (n) => { if (!gates.ok) return { ok: false }; sent.push(n); return { ok: true, status: 'delivered' }; },
    isLocked: () => gates.locked,
    isQuiet: () => gates.quiet,
    isSuppressed: () => gates.silenced,
    now: () => clock.t,
    log: { log() {}, warn() {} },
    ...over,
  });
  return { fu, sent, gates };
}

test('asks once when due, never before, and never again', async (t) => {
  const { svc, clock } = memory(t);
  svc.followUp({ what: 'interview at the bank', when: '+1h', event: true });
  const { fu, sent } = watcher(t, svc, clock);
  clock.t += HOUR + 30 * MIN; // event over, but not 45 min yet
  assert.equal((await fu.tick()).asked, null);
  clock.t += 20 * MIN;
  const r = await fu.tick();
  assert.ok(r.asked);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].title, 'How did it go?');
  assert.match(sent[0].body, /interview at the bank/);
  assert.equal(sent[0].priority, 'normal');
  clock.t += HOUR;
  await fu.tick();
  assert.equal(sent.length, 1);
  // Still open: the next digest can close it when the user answers.
  assert.equal(events(svc).length, 1);
});

test('one at a time, with a gap: it never fires a burst', async (t) => {
  const { svc, clock } = memory(t);
  for (const what of ['exam', 'dentist', 'parcel']) svc.followUp({ what, when: '+1h', event: true });
  const { fu, sent } = watcher(t, svc, clock);
  clock.t += 2 * HOUR;
  await fu.tick();
  await fu.tick();
  assert.equal(sent.length, 1);
  clock.t += 10 * MIN;
  await fu.tick();
  assert.equal(sent.length, 2);
});

test('waits while locked, quiet or silenced, then asks', async (t) => {
  const { svc, clock } = memory(t);
  svc.followUp({ what: 'exam', when: '+1h', event: true });
  const { fu, sent, gates } = watcher(t, svc, clock);
  clock.t += 2 * HOUR;
  for (const g of ['locked', 'quiet', 'silenced']) {
    gates[g] = true;
    assert.equal((await fu.tick()).held, g === 'silenced' ? 'silenced' : g);
    gates[g] = false;
  }
  assert.equal(sent.length, 0);
  await fu.tick();
  assert.equal(sent.length, 1);
});

test('a failed notification is not counted as asked', async (t) => {
  const { svc, clock } = memory(t);
  svc.followUp({ what: 'exam', when: '+1h', event: true });
  const { fu, sent, gates } = watcher(t, svc, clock);
  clock.t += 2 * HOUR;
  gates.ok = false;
  await fu.tick();
  gates.ok = true;
  await fu.tick();
  assert.equal(sent.length, 1);
});

test('dropped silently 7 days after it was due', async (t) => {
  const { svc, clock } = memory(t);
  svc.followUp({ what: 'trip', when: '+1h', event: true });
  const { fu, sent, gates } = watcher(t, svc, clock);
  gates.locked = true; // never had a chance to ask
  clock.t += 8 * DAY;
  await fu.tick();
  gates.locked = false;
  await fu.tick();
  assert.equal(sent.length, 0);
  assert.equal(svc.listIntentions({ status: 'expired' }).items.length, 1);
});

test('the switch: off = nothing asked and the digest picks nothing up; it is kept on disk', async (t) => {
  const { svc, clock } = memory(t);
  svc.followUp({ what: 'exam', when: '+1h', event: true });
  const dir = tmpDir(t);
  const sent = [];
  const make = () => createFollowUps({ userDataDir: dir, memory: svc, notify: async (n) => { sent.push(n); return { ok: true }; }, now: () => clock.t, log: { log() {}, warn() {} } });
  const fu = make();
  assert.equal(fu.getSettings().enabled, true);
  assert.equal(fu.setSettings({ enabled: false }).ok, true);
  assert.equal(fu.setSettings({ enabled: 'no' }).code, 'bad_request');
  clock.t += 2 * HOUR;
  assert.equal((await fu.tick()).held, 'off');
  assert.equal(svc.digest.eventsEnabled(), false);
  assert.equal(make().getSettings().enabled, false);
});
