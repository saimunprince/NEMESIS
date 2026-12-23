'use strict';

// Clean-room acceptance tests for electron/services/memory/digest.js (docs/cleanroom/memory.md, D3).
// Black-box: the module's exports, a fake LLM, and the real store/search on node:sqlite.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { ShimDatabase } = require('./_memory-sqlite-shim');
const { openMemoryDb, closeMemoryDb } = require('../../electron/services/memory/db');
const { MemoryStore } = require('../../electron/services/memory/store');
const { MemorySearch } = require('../../electron/services/memory/search');
const { MemoryDigest, SYSTEM_PROMPT } = require('../../electron/services/memory/digest');

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
// Sunday 4 Oct 2026, 3:05 PM local time.
const T0 = new Date(2026, 9, 4, 15, 5).getTime();

function setup(t, deps = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-cr-digest-'));
  const { db } = openMemoryDb(dir, { driver: ShimDatabase });
  t.after(() => { closeMemoryDb(db); try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* Windows */ } });
  const clock = { t: T0 };
  const store = new MemoryStore(db, { now: () => clock.t });
  const search = new MemorySearch(store);
  const calls = [];
  let reply = { text: '{}' };
  const llm = async (req) => {
    calls.push(req);
    if (typeof reply === 'function') return reply(req);
    return reply;
  };
  const digest = new MemoryDigest(store, search, { llm, ...deps });
  return { store, search, digest, clock, calls, setReply: (r) => { reply = r; } };
}

const QUOTE = 'I work as a nurse at the city hospital';
function talk(store, extra = {}, turns = null) {
  return store.appendTurns({ channel: 'voice', sessionId: 's1', ...extra, turns: turns || [
    { speaker: 'user', text: QUOTE, ts: T0 - 4000 },
    { speaker: 'assistant', text: 'I will remind you to buy the scrubs tomorrow', ts: T0 - 3000 },
    { speaker: 'user', text: 'Thanks, my shift starts at seven', ts: T0 - 2000 },
    { speaker: 'assistant', text: 'Good luck with it', ts: T0 - 1000 },
  ] });
}
const memory = (over = {}) => ({ type: 'identity', text_original: 'Works as a nurse at the city hospital.', text_en: 'Works as a nurse at the city hospital.', quote: QUOTE, turn: 1, origin: 'stated', ...over });

// ── pure helpers ────────────────────────────────────────────────────────────

test('parse takes the outer JSON object and keeps only object entries per list', () => {
  const p = MemoryDigest.parse('Here:\n```json\n{"memories":[{"a":1},"x",null],"episodes":{"no":1}}\n```');
  assert.deepEqual(p, { memories: [{ a: 1 }], updates: [], intentions: [], events: [], resolved: [], episodes: [] });
  assert.equal(MemoryDigest.parse('nothing'), null);
  assert.equal(MemoryDigest.parse('{oops}'), null);
  assert.equal(MemoryDigest.parse('[1,2]'), null);
  assert.equal(MemoryDigest.parse(null), null);
});

test('findQuote: folded containment, at least 6 characters and 2 words, named turn first, userOnly', () => {
  const turns = [
    { id: 1, speaker: 'assistant', text: 'You said your Mother lives in Dhaka' },
    { id: 2, speaker: 'user', text: 'My MOTHER lives in   Dhaka, yes.' },
  ];
  assert.equal(MemoryDigest.findQuote('mother lives in dhaka', 1, turns, false).id, 1);
  assert.equal(MemoryDigest.findQuote('mother lives in dhaka', 1, turns, true).id, 2);
  assert.equal(MemoryDigest.findQuote('mother lives in dhaka', 99, turns, true).id, 2);
  assert.equal(MemoryDigest.findQuote('Dhaka', 2, turns, true), null);
  assert.equal(MemoryDigest.findQuote('in Dh', 2, turns, true), null);
  assert.equal(MemoryDigest.findQuote('mother lives in Paris', 2, turns, true), null);
});

test('parseDate: local date at 09:00, or the given time; years out of range are refused', () => {
  assert.equal(MemoryDigest.parseDate('2026-10-05', T0), new Date(2026, 9, 5, 9, 0).getTime());
  assert.equal(MemoryDigest.parseDate('2026-10-05T14:30', T0), new Date(2026, 9, 5, 14, 30).getTime());
  assert.equal(MemoryDigest.parseDate('2026-10-05 14:30', T0), new Date(2026, 9, 5, 14, 30).getTime());
  assert.equal(MemoryDigest.parseDate('2032-10-05', T0), null);
  assert.equal(MemoryDigest.parseDate('2000-01-01', T0), null);
  assert.equal(MemoryDigest.parseDate('next friday', T0), null);
  assert.equal(MemoryDigest.parseDate(null, T0), null);
  assert.equal(MemoryDigest.parseDate(20261005, T0), null);
});

test('chunks splits long conversations so one call holds about 14000 characters', (t) => {
  const { digest } = setup(t);
  const turns = Array.from({ length: 10 }, (_, i) => ({ id: i + 1, text: 'x'.repeat(5000) }));
  const parts = digest.chunks(turns);
  assert.ok(parts.length >= 4);
  assert.equal(parts.flat().length, 10);
  assert.deepEqual(digest.chunks([{ id: 1, text: 'y'.repeat(20000) }]).map((c) => c.length), [1]);
  assert.deepEqual(digest.chunks([]), []);
});

test('SYSTEM_PROMPT asks for the six JSON lists and the quote rule', () => {
  assert.match(SYSTEM_PROMPT, /\{"memories": \[\], "updates": \[\], "intentions": \[\], "events": \[\], "resolved": \[\], "episodes": \[\]\}/);
  assert.match(SYSTEM_PROMPT, /quote/);
  assert.match(SYSTEM_PROMPT, /Never invent a quote/);
});

// ── digestSession: skips and failures ───────────────────────────────────────

test('digestSession: unknown session, paused memory, nothing new', async (t) => {
  const { store, digest, calls } = setup(t);
  assert.equal((await digest.digestSession('voice:none')).reason, 'no_session');
  const r = talk(store);
  store.setPaused(true);
  const paused = await digest.digestSession(r.sessionKey);
  assert.deepEqual([paused.ok, paused.reason], [false, 'paused']);
  store.setPaused(false);
  store.markDigested(r.sessionKey, r.turnIds[r.turnIds.length - 1]);
  const none = await digest.digestSession(r.sessionKey);
  assert.deepEqual([none.ok, none.skipped, none.reason, none.calls], [true, true, 'nothing_new', 0]);
  assert.equal(calls.length, 0);
});

test('digestSession: fewer than 2 user lines, or an awareness session, is marked done without a call', async (t) => {
  const { store, digest, calls } = setup(t);
  const small = talk(store, { sessionId: 'small' }, [{ speaker: 'user', text: 'hello', ts: T0 - 10 }, { speaker: 'assistant', text: 'hi', ts: T0 - 5 }]);
  const res = await digest.digestSession(small.sessionKey);
  assert.deepEqual([res.ok, res.skipped, res.reason], [true, true, 'too_small']);
  assert.equal((await digest.digestSession(small.sessionKey)).reason, 'nothing_new');
  const aw = store.appendTurns({ channel: 'awareness', sessionId: 'a', turns: [
    { speaker: 'user', text: 'one two three', ts: T0 - 10 }, { speaker: 'user', text: 'four five six', ts: T0 - 5 }] });
  assert.equal((await digest.digestSession(aw.sessionKey)).reason, 'awareness');
  assert.equal(calls.length, 0);
});

test('digestSession: LLM errors become llm:<code or message>; unreadable replies are bad_json', async (t) => {
  const { store, digest, setReply } = setup(t);
  const r = talk(store);
  setReply(() => { const e = new Error('boom'); e.code = 'no_key'; throw e; });
  assert.equal((await digest.digestSession(r.sessionKey)).reason, 'llm:no_key');
  setReply(() => { throw new Error('socket closed'); });
  assert.equal((await digest.digestSession(r.sessionKey)).reason, 'llm:socket closed');
  setReply({ text: 'sorry, I cannot' });
  const bad = await digest.digestSession(r.sessionKey);
  assert.deepEqual([bad.ok, bad.reason, bad.calls, bad.costUsd], [false, 'bad_json', 1, 0.002]);
  // Nothing was marked digested: the next run sees the same turns.
  assert.equal(store.getSession(r.sessionKey).digested_upto, 0);
});

test('digestSession: the request carries the system prompt, 1800 output tokens and the conversation', async (t) => {
  const { store, digest, calls, setReply } = setup(t);
  const r = talk(store);
  setReply({ text: '{}', costUsd: 0.01 });
  const res = await digest.digestSession(r.sessionKey, T0);
  assert.equal(res.ok, true);
  assert.equal(res.costUsd, 0.01);
  assert.equal(calls[0].system, SYSTEM_PROMPT);
  assert.equal(calls[0].maxOutputTokens, 1800);
  const lines = calls[0].user.split('\n');
  assert.equal(lines[0], 'Conversation date: Sunday, 4 Oct 2026 (2026-10-04), today.');
  assert.ok(lines.includes('KNOWN MEMORIES (do not repeat these; use "updates" if one changed)'));
  assert.ok(lines.includes('OPEN PROMISES'));
  assert.ok(lines.includes(`[1] USER: ${QUOTE}`));
  assert.ok(lines.includes('[2] ASSISTANT: I will remind you to buy the scrubs tomorrow'));
  assert.ok(!calls[0].user.includes('NOTE: during this conversation'));
  assert.equal(store.getSession(r.sessionKey).digested_upto, r.turnIds[3]);
});

test('digestSession: a session that read outside content says so in the request', async (t) => {
  const { store, digest, calls } = setup(t);
  const r = talk(store, { external: true });
  await digest.digestSession(r.sessionKey, T0);
  assert.ok(calls[0].user.includes('NOTE: during this conversation the assistant read outside content'));
});

// ── the gate ────────────────────────────────────────────────────────────────

test('gate: a memory with a real user quote is saved with its evidence; others are rejected with a reason', async (t) => {
  const { store, digest, setReply } = setup(t);
  const r = talk(store);
  setReply({ text: JSON.stringify({ memories: [
    memory(),
    memory({ text_original: 'Likes jazz', text_en: 'Likes jazz', quote: 'I really love jazz music', type: 'preference' }),
    memory({ text_original: 'Will buy scrubs', quote: 'remind you to buy the scrubs', type: 'event' }),
    memory({ type: 'gossip', text_original: 'Something' }),
    memory({ text_original: '', text_en: '' }),
    memory({ text_original: 'Has anxiety', text_en: 'Has anxiety', sensitivity: 'sensitive', origin: 'inferred', quote: 'my shift starts at seven' }),
    memory({ text_original: 'Asked about the weather', text_en: 'The user asked about the weather', quote: 'my shift starts at seven', type: 'other' }),
  ] }) });
  const res = await digest.digestSession(r.sessionKey, T0);
  assert.equal(res.memories, 1);
  assert.deepEqual(res.rejected.map((x) => [x.kind, x.why]), [
    ['memory', 'quote_not_found'], ['memory', 'quote_not_found'], ['memory', 'bad_type'], ['memory', 'empty'],
    ['memory', 'sensitive_inferred'], ['memory', 'question_not_fact'],
  ]);
  const saved = store.listMemories({ status: ['active', 'candidate'] });
  assert.equal(saved.length, 1);
  assert.equal(saved[0].created_by, 'digest');
  assert.equal(saved[0].prompt_version, 'd3');
  assert.equal(saved[0].source, 'user_said');
  assert.equal(saved[0].source_ref, `turn:${r.turnIds[0]}`);
  assert.equal(store.getEvidence(saved[0].id)[0].quote, QUOTE);
});

test('gate: after outside content only stated facts pass; at most 8 memories per session; rejected text is cut to 120', async (t) => {
  const { store, digest, setReply } = setup(t);
  const r = talk(store, { external: true });
  const many = [memory({ origin: 'inferred', text_en: 'z'.repeat(300) })];
  for (let i = 0; i < 10; i += 1) many.push(memory({ text_original: `Fact number ${i} about the hospital shift ${'abcdefghij'[i]}`, text_en: '' }));
  setReply({ text: JSON.stringify({ memories: many }) });
  const res = await digest.digestSession(r.sessionKey, T0);
  assert.equal(res.rejected[0].why, 'external_inferred');
  assert.equal(res.rejected[0].text.length, 120);
  assert.equal(res.rejected.filter((x) => x.why === 'session_cap').length, 2);
  assert.ok(res.memories <= 8);
});

test('gate: intentions may quote the assistant; dated ones expire 14 days after due, undated 30 days after the line', async (t) => {
  const { store, digest, setReply } = setup(t);
  const r = talk(store);
  setReply({ text: JSON.stringify({ intentions: [
    { what: 'Buy the scrubs', due: '2026-10-05', quote: 'remind you to buy the scrubs', turn: 2 },
    { what: 'Ask about the new shift', quote: 'my shift starts at seven', turn: 3 },
    { what: 'Phantom task', quote: 'never said these words', turn: 1 },
  ] }) });
  const res = await digest.digestSession(r.sessionKey, T0);
  assert.equal(res.intentions, 2);
  assert.deepEqual(res.rejected.map((x) => x.why), ['quote_not_found']);
  const open = store.listIntentions({ status: 'open' });
  const dated = open.find((i) => i.what === 'Buy the scrubs');
  const due = new Date(2026, 9, 5, 9, 0).getTime();
  assert.equal(dated.due_ts, due);
  assert.equal(dated.expiry_ts, due + 14 * DAY);
  assert.equal(dated.cue_type, 'time');
  assert.equal(dated.created_by, 'digest');
  const undated = open.find((i) => i.what === 'Ask about the new shift');
  assert.equal(undated.due_ts, null);
  assert.equal(undated.expiry_ts, T0 - 2000 + 30 * DAY);
});

test('gate: events need confidence 0.6, a user quote and a usable time; ask 45 minutes after, drop 7 days later', async (t) => {
  const { store, digest, setReply } = setup(t);
  const r = talk(store);
  setReply({ text: JSON.stringify({ events: [
    { what: 'Night shift at the hospital', when: '2026-10-05T19:00', confidence: 0.9, quote: 'my shift starts at seven', turn: 3 },
    { what: 'Unsure thing', when: '2026-10-06T10:00', confidence: 0.5, quote: 'my shift starts at seven', turn: 3 },
    { what: 'No time', when: 'soon', confidence: 0.9, quote: 'my shift starts at seven', turn: 3 },
    { what: 'Long ago', when: '2026-10-01T10:00', confidence: 0.9, quote: 'my shift starts at seven', turn: 3 },
    { what: 'Assistant said', when: '2026-10-06T10:00', confidence: 0.9, quote: 'remind you to buy the scrubs', turn: 2 },
  ] }) });
  const res = await digest.digestSession(r.sessionKey, T0);
  assert.equal(res.events, 1);
  assert.deepEqual(res.rejected.map((x) => x.why), ['low_confidence', 'bad_when', 'past', 'quote_not_found']);
  const ev = store.listIntentions({ status: 'open' }).find((i) => i.cue_type === 'event');
  const at = new Date(2026, 9, 5, 19, 0).getTime();
  assert.equal(ev.cue_text, '2026-10-05T19:00');
  assert.equal(ev.due_ts, at + 45 * MIN);
  assert.equal(ev.expiry_ts, at + 45 * MIN + 7 * DAY);
});

test('gate: with automatic follow-ups off every event is rejected as follow_ups_off', async (t) => {
  const { store, digest, setReply } = setup(t, { eventsEnabled: () => false });
  const r = talk(store);
  setReply({ text: JSON.stringify({ events: [{ what: 'Night shift', when: '2026-10-05T19:00', confidence: 0.9, quote: 'my shift starts at seven', turn: 3 }] }) });
  const res = await digest.digestSession(r.sessionKey, T0);
  assert.equal(res.events, 0);
  assert.deepEqual(res.rejected.map((x) => [x.kind, x.why]), [['event', 'follow_ups_off']]);
});

test('gate: updates by short id (same reinforces, unknown id rejected) and resolved promises', async (t) => {
  const { store, digest, setReply } = setup(t);
  const old = store.addMemory({ text: 'Works as a nurse', type: 'identity', origin: 'stated' });
  const oldRow = store.getMemory(old.id);
  const promise = store.addIntention({ what: 'Bring the scrubs' });
  const promiseRow = store.getIntention(promise.id);
  const r = talk(store);
  setReply({ text: JSON.stringify({
    updates: [
      { id: oldRow.uid.slice(0, 10), relation: 'same', quote: QUOTE, turn: 1 },
      { id: 'm_zzzzzzzz', relation: 'same', quote: QUOTE, turn: 1 },
    ],
    resolved: [{ id: promiseRow.uid.slice(0, 10), how: 'cancelled' }],
  }) });
  const res = await digest.digestSession(r.sessionKey, T0);
  assert.equal(res.updates, 1);
  assert.equal(res.resolved, 1);
  assert.deepEqual(res.rejected.map((x) => [x.kind, x.why]), [['update', 'unknown_id']]);
  assert.equal(store.getIntention(promise.id).status, 'dismissed');
  assert.ok(store.getEvidence(old.id).some((e) => e.quote === QUOTE));
});

test('gate: a contradicting update of a single-valued type replaces the old fact', async (t) => {
  const { store, digest, setReply } = setup(t);
  const old = store.addMemory({ text: 'Works as a teacher', type: 'identity', origin: 'stated' });
  const r = talk(store);
  setReply({ text: JSON.stringify({ updates: [{ id: store.getMemory(old.id).uid.slice(0, 10), relation: 'contradicts', text_original: 'Works as a nurse at the city hospital', text_en: 'Works as a nurse', quote: QUOTE, turn: 1 }] }) });
  const res = await digest.digestSession(r.sessionKey, T0);
  assert.equal(res.updates, 1);
  assert.equal(store.getMemory(old.id).status, 'superseded');
});

test('gate: at most 4 episodes, each spanning existing turns', async (t) => {
  const { store, digest, setReply } = setup(t);
  const r = talk(store);
  const ep = (first, last) => ({ first, last, title: `Part ${first}`, summary_en: 'They talked.', mood: 'calm', salience: 0.4 });
  setReply({ text: JSON.stringify({ episodes: [ep(1, 2), ep(3, 4), ep(4, 3), ep(1, 4), ep(2, 2), ep(1, 1)] }) });
  const res = await digest.digestSession(r.sessionKey, T0);
  // The third (last before first) is skipped; only the first four entries are looked at.
  assert.equal(res.episodes, 3);
  const eps = store.recentEpisodes({ limit: 10 });
  assert.equal(eps.length, 3);
  assert.ok(eps.every((e) => e.digest_version === 'd3' && e.session_id === r.sessionKey));
});
