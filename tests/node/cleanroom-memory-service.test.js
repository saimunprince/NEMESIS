'use strict';
// Clean-room acceptance tests for electron/services/memory/service.js (docs/cleanroom/memory.md, C1).
// Black box: only the MemoryService public API, in temp folders, with a fake model and a fake clock.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { MemoryService } = require('../../electron/services/memory/service');

const MIN = 60 * 1000;
const HOUR = 60 * MIN;

function tmp(t, tag = 'svc') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `cr-mem-${tag}-`));
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* Windows */ } });
  return dir;
}

function setup(t, extra = {}) {
  const clock = { t: new Date(2026, 5, 10, 12, 0).getTime() };
  const dir = tmp(t);
  const svc = new MemoryService({ baseDir: dir, now: () => clock.t, log: () => {}, ...extra });
  assert.equal(svc.init().ok, true, svc.reason);
  t.after(() => svc.shutdown());
  return { clock, svc, dir };
}

const fourTurns = (now) => [
  { speaker: 'user', text: 'I always drink green tea in the morning', ts: now - 4000 },
  { speaker: 'assistant', text: 'Noted.', ts: now - 3000 },
  { speaker: 'user', text: 'And I take it without sugar', ts: now - 2000 },
  { speaker: 'assistant', text: 'Got it.', ts: now - 1000 },
];

// ── life cycle ──────────────────────────────────────────────────────────────

test('enabled:false: init and every call answer "off" with reason disabled, never throwing', (t) => {
  const dir = tmp(t);
  const svc = new MemoryService({ baseDir: dir, enabled: false });
  assert.deepEqual(svc.init(), { ok: false, enabled: false, reason: 'disabled' });
  assert.deepEqual(svc.status(), { ok: true, enabled: false, ready: false, reason: 'disabled' });
  assert.deepEqual(svc.remember({ text: 'x' }), { ok: false, enabled: false, reason: 'disabled', message: 'Memory is off.' });
  assert.deepEqual(svc.recall({ query: 'x' }), { ok: false, enabled: false, status: 'NONE', items: [], text: '' });
  assert.deepEqual(svc.listMemories(), { ok: false, enabled: false, reason: 'disabled', items: [] });
  assert.equal(svc.sweep(), 0);
  assert.equal(svc.dueEventFollowUp(), null);
  assert.deepEqual(svc.dueTimedFollowUps(), []);
});

test('init({ enabled:false }) is the kill switch too', (t) => {
  const dir = tmp(t);
  const svc = new MemoryService({ baseDir: dir });
  assert.deepEqual(svc.init({ enabled: false }), { ok: false, enabled: false, reason: 'disabled' });
});

test('a DISABLED file in the folder turns memory off', (t) => {
  const dir = tmp(t);
  fs.writeFileSync(path.join(dir, 'DISABLED'), '');
  const svc = new MemoryService({ baseDir: dir });
  assert.equal(svc.init().reason, 'disabled');
  assert.equal(svc.status().enabled, false);
});

test('init twice is fine; status carries the documented sections', (t) => {
  const { svc } = setup(t);
  assert.deepEqual(svc.init(), { ok: true });
  const st = svc.status();
  assert.equal(st.ok, true);
  assert.equal(st.enabled, true);
  assert.equal(st.ready, true);
  assert.equal(st.paused, false);
  for (const k of ['memories', 'candidates', 'pinned', 'sessions', 'turns', 'openIntentions']) assert.equal(typeof st.stats[k], 'number', k);
  for (const k of ['count', 'chars', 'max', 'maxChars']) assert.equal(typeof st.pinned[k], 'number', k);
  assert.equal(st.digest.enabled, true);
  assert.equal(st.digest.hasModel, false);
  assert.equal(st.digest.spentThisMonthUsd, 0);
  assert.equal(st.digest.monthlyCapUsd, 1);
  assert.deepEqual(st.digest.queue, { queued: 0, running: 0, done: 0, dead: 0 });
  assert.equal(st.digest.lastError, '');
  assert.deepEqual(st.review, { enabled: false, drafts: 0 });
  assert.deepEqual(st.stateCard, { enabled: false });
  assert.deepEqual(st.corrections, { enabled: false });
  assert.equal(st.backup.count, 0);
  assert.equal(st.backup.lastAt, null);
  assert.equal(st.backup.mirrorDir, null);
  assert.equal(st.embeddings.enabled, false);
  assert.equal(typeof st.folder, 'string');
  assert.equal('recovery' in st, false);
  svc.setLlm(async () => ({ text: '{}' }));
  assert.equal(svc.status().digest.hasModel, true);
});

test('shutdown is safe twice; afterwards memory is off with reason stopped', (t) => {
  const { svc } = setup(t);
  svc.shutdown();
  svc.shutdown();
  assert.equal(svc.status().reason, 'stopped');
  assert.equal(svc.remember({ text: 'hello there' }).ok, false);
});

test('ownerProvider: signed out = off; each account has its own file; switching back finds the old memories', (t) => {
  const root = tmp(t, 'root');
  let who = '';
  const svc = new MemoryService({ rootDir: root, ownerProvider: () => who, log: () => {} });
  t.after(() => svc.shutdown());
  assert.equal(svc.status().reason, 'signed_out');
  assert.equal(svc.remember({ text: 'x', source: 'user' }).message, 'Memory is off.');
  who = 'acct1';
  assert.equal(svc.remember({ text: 'My cat is called Mishti.', source: 'user' }).ok, true);
  assert.ok(fs.existsSync(path.join(root, 'acct1')), 'file lives under <rootDir>/<ownerKey>');
  who = 'acct2';
  assert.equal(svc.listMemories().items.length, 0);
  who = 'acct1';
  assert.equal(svc.listMemories().items.length, 1);
});

// ── remember ────────────────────────────────────────────────────────────────

test('remember: empty, saved, duplicate, paused; a change event for memories', (t) => {
  const { svc } = setup(t);
  const events = [];
  svc.on('changed', (e) => events.push(e));
  assert.deepEqual(svc.remember({ text: '   ' }), { ok: false, reason: 'empty', message: 'Nothing to remember.' });
  const a = svc.remember({ text: 'My  sister lives in   Sylhet.', source: 'user' });
  assert.equal(a.ok, true);
  assert.equal(a.message, 'Saved to memory.');
  assert.equal(a.duplicate, false);
  assert.equal(a.pinned, false);
  assert.equal(typeof a.id, 'number');
  assert.equal(svc.memoryDetail(a.id).memory.text_original, 'My sister lives in Sylhet.', 'whitespace is collapsed');
  assert.ok(events.some((e) => e.kind === 'memories' && typeof e.at === 'number'));
  const b = svc.remember({ text: 'My sister lives in Sylhet.', source: 'user' });
  assert.equal(b.ok, true);
  assert.equal(b.duplicate, true);
  assert.equal(b.message, 'Already remembered; noted again.');
  svc.setPaused(true);
  assert.deepEqual(svc.remember({ text: 'new fact' }), { ok: false, reason: 'paused', message: 'Memory is paused, so this was not saved.' });
});

test('remember: a memory over 2000 characters is refused with its length in the message', (t) => {
  const { svc } = setup(t);
  const text = 'word '.repeat(450).trim();
  const r = svc.remember({ text, source: 'user' });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'too_long');
  assert.equal(r.message, `Not saved: that is ${text.length} characters and one memory holds at most 2000. Save it as two or more memories, one topic each.`);
});

test('remember: pin, and a pin flag on the result', (t) => {
  const { svc } = setup(t);
  const r = svc.remember({ text: 'Always answer in Bangla.', source: 'user', pin: true });
  assert.equal(r.ok, true);
  assert.equal(r.pinned, true);
});

test('remember: the assistant may save at most 30 per conversation; the user is not limited', (t) => {
  const { svc } = setup(t);
  for (let i = 0; i < 30; i++) {
    assert.equal(svc.remember({ text: `Fact number ${i} about the garden plants`, channel: 'voice', sessionId: 's1' }).ok, true, `save ${i}`);
  }
  assert.deepEqual(svc.remember({ text: 'One more fact about the roses', channel: 'voice', sessionId: 's1' }), {
    ok: false, reason: 'session_limit', message: 'Too many things saved in this conversation already; this one was not saved.',
  });
  assert.equal(svc.remember({ text: 'Another chat fact about tulips', channel: 'voice', sessionId: 's2' }).ok, true);
  assert.equal(svc.remember({ text: 'User typed fact about lilies', source: 'user', channel: 'voice', sessionId: 's1' }).ok, true);
  svc.sessionEnded({ channel: 'voice', sessionId: 's1' });
  assert.equal(svc.remember({ text: 'After the end, a fact about daisies', channel: 'voice', sessionId: 's1' }).ok, true, 'the count resets when the session ends');
});

test('remember: corrects while corrections are off changes nothing', (t) => {
  const { svc } = setup(t);
  assert.deepEqual(svc.remember({ text: 'Favourite colour is blue.', corrects: 'teal' }), {
    ok: false, reason: 'off', message: 'Correcting a memory is switched off, so nothing was changed. They can turn it on in the Memory page settings.',
  });
});

test('remember: validTo before validFrom is refused', (t) => {
  const { svc } = setup(t);
  assert.deepEqual(svc.remember({ text: 'Works at the bank.', source: 'user', validFrom: '2026-12-01', validTo: '2026-01-01' }), {
    ok: false, reason: 'bad_time', message: 'Not saved: the end date is before the start date.',
  });
});

// ── follow-ups ──────────────────────────────────────────────────────────────

test('followUp: empty, paused, unreadable time, timed and undated saves', (t) => {
  const { svc, clock } = setup(t);
  assert.deepEqual(svc.followUp({ what: '' }), { ok: false, reason: 'empty', message: 'Nothing to follow up on.' });
  const bad = svc.followUp({ what: 'call mum', when: 'blorp' });
  assert.equal(bad.ok, false);
  assert.equal(bad.reason, 'bad_when');
  assert.equal(bad.message, 'Not saved: "blorp" is not a time you can use (unreadable, or already past). Write it as "+10m", "+2h", "today 17:00", "tomorrow 09:00", "fri 15:00" or "2026-10-12 10:00".');
  assert.deepEqual(svc.followUp({ what: 'interview', event: true }), {
    ok: false, reason: 'bad_when', message: 'Not saved: an event to ask about later needs its time ("tomorrow 15:00").',
  });
  const timed = svc.followUp({ what: 'call mum', when: '+10m' });
  assert.equal(timed.ok, true);
  assert.equal(timed.dueTs, clock.t + 10 * MIN);
  assert.match(timed.message, /^Saved\. It is due /);
  const undated = svc.followUp({ what: 'read the contract' });
  assert.deepEqual(undated, { ok: true, id: undated.id, dueTs: null, message: 'Saved to follow-ups, with no time set.' });
  const dup = svc.followUp({ what: 'read the contract', source: 'user' });
  assert.equal(dup.duplicate, true);
  assert.equal(dup.message, 'Already on the follow-up list; nothing new was added.');
  svc.setPaused(true);
  assert.deepEqual(svc.followUp({ what: 'x' }), { ok: false, reason: 'paused', message: 'Memory is paused, so nothing was saved or changed.' });
});

test('followUp event: due 45 minutes after the event time', (t) => {
  const { svc, clock } = setup(t);
  const r = svc.followUp({ what: 'job interview', when: '+2h', event: true });
  assert.equal(r.ok, true);
  assert.equal(r.dueTs, clock.t + 2 * HOUR + 45 * MIN);
  assert.match(r.message, /^Saved\. You will ask how it went once, about 45 minutes after it \(/);
});

test('followUp done: closes only a clear match', (t) => {
  const { svc } = setup(t);
  svc.followUp({ what: 'renew the car insurance' });
  const miss = svc.followUp({ what: 'walk the dog', done: true });
  assert.equal(miss.ok, false);
  assert.equal(miss.reason, 'not_found');
  assert.equal(miss.message, 'No clear match among the open follow-ups, so nothing was closed. Ask them which one they mean, or tell them they can close it on the Memory page.');
  const hit = svc.followUp({ what: 'renew the car insurance', done: true });
  assert.equal(hit.ok, true);
  assert.equal(hit.closed, 'renew the car insurance');
  assert.equal(hit.message, 'Closed: "renew the car insurance". You will not bring it up again.');
  assert.equal(svc.listIntentions({ status: 'open' }).items.length, 0);
});

test('followUp: at most 8 per conversation', (t) => {
  const { svc } = setup(t);
  for (let i = 0; i < 8; i++) assert.equal(svc.followUp({ what: `task ${i} distinct words ${i * 7}`, channel: 'voice', sessionId: 'c' }).ok, true);
  assert.deepEqual(svc.followUp({ what: 'ninth one here', channel: 'voice', sessionId: 'c' }), {
    ok: false, reason: 'session_limit', message: 'Too many follow-ups were saved in this conversation already; this one was not saved.',
  });
});

test('dueTimedFollowUps: due, not yet raised, after since; markFollowUpAsked takes it off', (t) => {
  const { svc, clock } = setup(t);
  const start = clock.t;
  const r = svc.followUp({ what: 'take the medicine', when: '+10m' });
  assert.deepEqual(svc.dueTimedFollowUps(), []);
  clock.t += 11 * MIN;
  assert.deepEqual(svc.dueTimedFollowUps(), [{ id: r.id, what: 'take the medicine', dueTs: start + 10 * MIN }]);
  assert.deepEqual(svc.dueTimedFollowUps({ since: start + 10 * MIN }), [], 'since is exclusive');
  assert.equal(svc.markFollowUpAsked(r.id), true);
  assert.deepEqual(svc.dueTimedFollowUps(), []);
});

// ── settings ────────────────────────────────────────────────────────────────

test('setDigestCap: 0..50 dollars, rounded to cents; anything else is refused', (t) => {
  const { svc } = setup(t);
  for (const bad of [-1, 51, 'abc', NaN]) {
    assert.deepEqual(svc.setDigestCap(bad), { ok: false, error: 'The monthly limit must be between $0 and $50.' });
  }
  assert.deepEqual(svc.setDigestCap(3.5), { ok: true, monthlyCapUsd: 3.5 });
  assert.deepEqual(svc.setDigestCap('2.226'), { ok: true, monthlyCapUsd: 2.23 });
  assert.equal(svc.status().digest.monthlyCapUsd, 2.23);
});

test('switches: digest, paused, state card, corrections, review; each emits a settings change', (t) => {
  const { svc } = setup(t);
  const kinds = [];
  svc.on('changed', (e) => kinds.push(e.kind));
  assert.deepEqual(svc.setDigestEnabled(false), { ok: true });
  assert.deepEqual(svc.setPaused(true), { ok: true, paused: true });
  assert.deepEqual(svc.setStateCardEnabled(true), { ok: true, enabled: true });
  assert.deepEqual(svc.setCorrectionsEnabled(true), { ok: true, enabled: true });
  assert.deepEqual(svc.setReviewEnabled(true), { ok: true, enabled: true });
  const st = svc.status();
  assert.equal(st.digest.enabled, false);
  assert.equal(st.paused, true);
  assert.deepEqual(st.stateCard, { enabled: true });
  assert.deepEqual(st.corrections, { enabled: true });
  assert.equal(st.review.enabled, true);
  assert.deepEqual(kinds, ['settings', 'settings', 'settings', 'settings', 'settings']);
});

// ── reading ────────────────────────────────────────────────────────────────

test('recall answers with status, items, text and tookMs; an unknown mind is read as voice', (t) => {
  const { svc } = setup(t);
  svc.remember({ text: 'My blood group is O positive.', source: 'user' });
  const r = svc.recall({ query: 'blood group', mind: 'nonsense' });
  assert.equal(r.ok, true);
  assert.ok(['FOUND', 'PARTIAL', 'UNSURE', 'NONE'].includes(r.status));
  assert.ok(r.items.some((i) => i.kind === 'memory'));
  assert.equal(typeof r.text, 'string');
  assert.equal(typeof r.tookMs, 'number');
});

test('recallHybrid without meaning search is recall plus semantic:false', async (t) => {
  const { svc } = setup(t);
  svc.remember({ text: 'My blood group is O positive.', source: 'user' });
  const r = await svc.recallHybrid({ query: 'blood group', queryVec: [1, 2, 3] });
  assert.equal(r.ok, true);
  assert.equal(r.semantic, false);
});

test('memoryDetail of an unknown id is not_found', (t) => {
  const { svc } = setup(t);
  assert.deepEqual(svc.memoryDetail(424242), { ok: false, reason: 'not_found' });
});

test('recallPack / recallFinish: empty question, empty memory, paused, then a real pack', (t) => {
  const { svc } = setup(t);
  assert.deepEqual(svc.recallPack({ question: ' ' }), { ok: false, reason: 'empty' });
  const empty = svc.recallPack({ question: 'what is my blood group?' });
  assert.equal(empty.ok, true);
  assert.equal(empty.agent, false);
  assert.equal(empty.reason, 'empty_memory');
  svc.remember({ text: 'My blood group is O positive.', source: 'user' });
  const pack = svc.recallPack({ question: 'what is my blood group?' });
  assert.equal(pack.ok, true);
  assert.equal(pack.agent, true);
  assert.equal(typeof pack.id, 'string');
  assert.equal(typeof pack.system, 'string');
  assert.equal(typeof pack.user, 'string');
  assert.equal(pack.timeoutMs, 8000);
  assert.equal(svc.recallFinish({ id: pack.id, failed: true }).ok, true);
  svc.setPaused(true);
  assert.deepEqual(svc.recallPack({ question: 'anything' }), { ok: true, agent: false, reason: 'paused' });
});

test('brainCard: off by default; on with nothing to show is empty', (t) => {
  const { svc } = setup(t);
  assert.deepEqual(svc.brainCard(), { ok: false, reason: 'off', text: '' });
  svc.setStateCardEnabled(true);
  assert.deepEqual(svc.brainCard(), { ok: false, reason: 'empty', text: '' });
  svc.remember({ text: 'Always answer in Bangla.', source: 'user', pin: true });
  const card = svc.brainCard();
  assert.equal(card.ok, true);
  assert.ok(card.text.includes('Always answer in Bangla.'));
  assert.equal(card.chars, card.text.length);
  assert.ok(card.chars <= 2400);
});

test('drafts: empty list; unknown ids are not_found', (t) => {
  const { svc } = setup(t);
  assert.deepEqual(svc.listDrafts(), { ok: true, enabled: false, items: [] });
  assert.deepEqual(svc.approveDraft('nope'), { ok: false, reason: 'not_found' });
  assert.deepEqual(svc.dismissDraft('nope'), { ok: false, reason: 'not_found' });
});

test('noteRun refusals, in order', (t) => {
  const { svc } = setup(t);
  assert.deepEqual(svc.noteRun(null), { queued: false, why: 'bad_run' });
  assert.deepEqual(svc.noteRun({ status: 'completed', toolCalls: 5 }), { queued: false, why: 'off' });
  svc.setReviewEnabled(true);
  assert.deepEqual(svc.noteRun({ status: 'failed', toolCalls: 5 }), { queued: false, why: 'not_completed' });
  assert.deepEqual(svc.noteRun({ status: 'completed', trigger: 'awareness', toolCalls: 5 }), { queued: false, why: 'not_user' });
  assert.deepEqual(svc.noteRun({ status: 'completed', toolCalls: 2 }), { queued: false, why: 'few_tools' });
  svc.setPaused(true);
  assert.deepEqual(svc.noteRun({ status: 'completed', toolCalls: 5 }), { queued: false, why: 'paused' });
});

test('conversations and sessionTurns answer lists', (t) => {
  const { svc, clock } = setup(t);
  svc.appendTurns({ channel: 'voice', sessionId: 'chat1', turns: fourTurns(clock.t) });
  const c = svc.conversations({});
  assert.equal(c.ok, true);
  assert.ok(Array.isArray(c.items));
  const sessions = svc.listSessions({});
  assert.equal(sessions.items.length, 1);
  const st = svc.sessionTurns(sessions.items[0].id);
  assert.equal(st.ok, true);
  assert.equal(st.items.length, 4);
  assert.ok(Array.isArray(st.episodes));
});

// ── export / import ─────────────────────────────────────────────────────────

test('exportTo writes JSON that importFrom merges into another memory; a second import skips', (t) => {
  const { svc } = setup(t);
  svc.remember({ text: 'My cat is called Mishti.', source: 'user' });
  const file = path.join(tmp(t, 'exp'), 'out.json');
  assert.deepEqual(svc.exportTo(file), { ok: true, file });
  assert.doesNotThrow(() => JSON.parse(fs.readFileSync(file, 'utf8')));
  const other = new MemoryService({ baseDir: tmp(t, 'other'), log: () => {} });
  t.after(() => other.shutdown());
  const first = other.importFrom(file);
  assert.equal(first.ok, true);
  assert.equal(first.added, 1);
  assert.equal(first.file, file);
  const again = other.importFrom(file);
  assert.equal(again.added, 0);
  assert.ok(again.skipped >= 1);
});

test('importFrom a missing file is bad_file', (t) => {
  const { svc, dir } = setup(t);
  const r = svc.importFrom(path.join(dir, 'nope.json'));
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'bad_file');
});

test('exportTo into a folder that does not exist reports the error', (t) => {
  const { svc, dir } = setup(t);
  const r = svc.exportTo(path.join(dir, 'no', 'such', 'dir', 'x.json'));
  assert.equal(r.ok, false);
  assert.equal(typeof r.reason, 'string');
});

test('backup makes a file and status counts it', async (t) => {
  const { svc } = setup(t);
  const b = await svc.backup();
  assert.equal(b.ok, true);
  assert.ok(fs.existsSync(b.file));
  assert.equal(svc.status().backup.count, 1);
});

// ── background: the digest queue ────────────────────────────────────────────

test('tick: no model or paused or busy = nothing runs; turns are queued for the digest after 15 quiet minutes', async (t) => {
  const { svc, clock } = setup(t);
  svc.appendTurns({ channel: 'voice', sessionId: 's1', turns: fourTurns(clock.t) });
  assert.equal(svc.status().digest.queue.queued, 1);
  assert.deepEqual(await svc.tick(), { ran: null }, 'no model');
  let calls = 0;
  svc.setLlm(async () => { calls += 1; return { text: JSON.stringify({ memories: [] }), costUsd: 0.01 }; });
  clock.t += 14 * MIN;
  assert.deepEqual(await svc.tick(), { ran: null }, 'still inside the quiet wait');
  clock.t += 2 * MIN;
  svc.setBusy(true);
  assert.deepEqual(await svc.tick(), { ran: null }, 'busy');
  svc.setBusy(false);
  const r = await svc.tick();
  assert.equal(r.ran, 'digest');
  assert.equal(calls, 1);
  assert.equal(svc.status().digest.queue.done, 1);
});

test('tick: the monthly cap stops the digest before a job is claimed', async (t) => {
  const { svc, clock } = setup(t);
  svc.appendTurns({ channel: 'voice', sessionId: 's1', turns: fourTurns(clock.t) });
  svc.setLlm(async () => ({ text: '{}' }));
  svc.setDigestCap(0);
  clock.t += 16 * MIN;
  assert.deepEqual(await svc.tick(), { ran: null, result: { capped: 'month' } });
  assert.equal(svc.status().digest.queue.queued, 1);
});

test('tick: a network failure of the model defers the job 10 minutes without counting it', async (t) => {
  const { svc, clock } = setup(t);
  svc.appendTurns({ channel: 'voice', sessionId: 's1', turns: fourTurns(clock.t) });
  svc.setLlm(async () => { const e = new Error('offline'); e.code = 'network'; throw e; });
  clock.t += 16 * MIN;
  const r = await svc.tick();
  assert.equal(r.ran, 'digest');
  assert.equal(r.result.reason, 'llm:network');
  const st = svc.status();
  assert.equal(st.digest.lastError, 'llm:network');
  assert.equal(st.digest.queue.queued, 1);
  clock.t += 9 * MIN;
  assert.deepEqual(await svc.tick(), { ran: null });
  clock.t += 1 * MIN;
  assert.equal((await svc.tick()).ran, 'digest');
});

test('tick: an unusable model answer fails the job; after 3 attempts it is dead', async (t) => {
  const { svc, clock } = setup(t);
  svc.appendTurns({ channel: 'voice', sessionId: 's1', turns: fourTurns(clock.t) });
  svc.setLlm(async () => ({ text: 'not json at all' }));
  clock.t += 16 * MIN;
  for (let i = 0; i < 3; i++) {
    const r = await svc.tick();
    assert.equal(r.ran, 'digest', `attempt ${i + 1}`);
    assert.equal(r.result.ok, false);
    clock.t += HOUR;
  }
  const st = svc.status();
  assert.equal(st.digest.queue.dead, 1);
  assert.notEqual(st.digest.lastError, '');
});

test('tick: digest switched off claims nothing', async (t) => {
  const { svc, clock } = setup(t);
  svc.appendTurns({ channel: 'voice', sessionId: 's1', turns: fourTurns(clock.t) });
  svc.setLlm(async () => ({ text: '{}' }));
  svc.setDigestEnabled(false);
  clock.t += 16 * MIN;
  assert.deepEqual(await svc.tick(), { ran: null });
});

test('sweep queues nothing twice for a conversation already queued', (t) => {
  const { svc, clock } = setup(t);
  svc.appendTurns({ channel: 'voice', sessionId: 's1', turns: fourTurns(clock.t) });
  assert.equal(svc.sweep(), 0);
  assert.equal(svc.status().digest.queue.queued, 1);
});

test('appendTurns emits a turns change; awareness turns are never queued for the digest', (t) => {
  const { svc, clock } = setup(t);
  const kinds = [];
  svc.on('changed', (e) => kinds.push(e.kind));
  svc.appendTurns({ channel: 'awareness', sessionId: 'a1', turns: fourTurns(clock.t) });
  assert.ok(kinds.includes('turns'));
  assert.equal(svc.status().digest.queue.queued, 0);
});
