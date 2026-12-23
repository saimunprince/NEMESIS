'use strict';

// Clean-room acceptance tests for electron/services/memory/search.js (docs/cleanroom/memory.md, D1).
// Black-box: the module's exports and the real store on node:sqlite (_memory-sqlite-shim.js).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { ShimDatabase } = require('./_memory-sqlite-shim');
const { openMemoryDb, closeMemoryDb } = require('../../electron/services/memory/db');
const { MemoryStore } = require('../../electron/services/memory/store');
const { TURN_FLAGS } = require('../../electron/services/memory/config');
const { MemorySearch, stemOf, semanticCoverage, isHistoryQuestion, TEMPORAL } = require('../../electron/services/memory/search');

const DAY = 24 * 60 * 60 * 1000;
const T0 = new Date(2026, 9, 4, 10, 0).getTime();

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-cr-search-'));
  const { db } = openMemoryDb(dir, { driver: ShimDatabase });
  t.after(() => { closeMemoryDb(db); try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* Windows */ } });
  const clock = { t: T0 };
  const store = new MemoryStore(db, { now: () => clock.t });
  const search = new MemorySearch(store);
  return { store, search, clock };
}
const said = (store, text, extra = {}) => store.addMemory({ text, type: 'other', origin: 'stated', ...extra }).id;

// ── pure helpers ────────────────────────────────────────────────────────────

test('isHistoryQuestion: past-tense words and phrases, in any of the texts', () => {
  assert.equal(isHistoryQuestion('where did I use to live'), true);
  assert.equal(isHistoryQuestion('where did I live before'), true);
  assert.equal(isHistoryQuestion('pehle kahan kaam karta tha'), true);
  assert.equal(isHistoryQuestion('what is my job', 'what job did I have previously'), true);
  assert.equal(isHistoryQuestion('I no longer eat meat?'), true);
  assert.equal(isHistoryQuestion('where do I live'), false);
  assert.equal(isHistoryQuestion('', null, undefined), false);
  // A history word inside another word does not count.
  assert.equal(isHistoryQuestion('what is my pastry recipe'), false);
});

test('stemOf drops trailing vowels of Roman words of 5+ letters', () => {
  assert.equal(stemOf('karna'), 'karn');
  assert.equal(stemOf('karni'), 'karn');
  assert.equal(stemOf('kaam'), null);
  assert.equal(stemOf('meeting'), null);
  assert.equal(stemOf('khana1'), null);
  assert.equal(stemOf('aeiou'), null);
});

test('semanticCoverage maps similarity to the word-coverage scale, capped at 0.7', () => {
  assert.equal(semanticCoverage(null), 0);
  assert.equal(semanticCoverage(undefined), 0);
  assert.equal(semanticCoverage(0.59), 0);
  assert.equal(semanticCoverage(0.6), 0.34);
  assert.ok(Math.abs(semanticCoverage(0.82) - 0.6) < 1e-9);
  assert.ok(Math.abs(semanticCoverage(0.71) - 0.47) < 1e-9);
  assert.equal(semanticCoverage(0.99), 0.7);
});

test('TEMPORAL factors', () => {
  assert.deepEqual(TEMPORAL, { past: 0.55, pastOnHistory: 0.95, upcoming: 0.85, entitySubject: 1.35, entityMention: 1.15 });
});

// ── recall ──────────────────────────────────────────────────────────────────

test('recall: paused memory, empty question, and a question nothing matches', (t) => {
  const { store, search } = setup(t);
  said(store, 'My sister Nadia lives in Dhaka');
  const none = search.recall({ query: 'quantum chromodynamics lecture' });
  assert.equal(none.status, 'NONE');
  assert.deepEqual(none.items, []);
  assert.ok(Array.isArray(none.tokens) && none.tokens.length > 0);
  assert.equal(typeof none.tookMs, 'number');
  const blank = search.recall({ query: '   ' });
  assert.deepEqual([blank.status, blank.items, blank.tokens], ['NONE', [], []]);
  store.setPaused(true);
  const paused = search.recall({ query: 'sister Nadia' });
  assert.deepEqual([paused.status, paused.items, paused.tokens], ['NONE', [], []]);
});

test('recall: a direct hit is FOUND; the item exposes only public fields', (t) => {
  const { store, search } = setup(t);
  const id = said(store, 'My sister Nadia lives in Dhaka', { type: 'relationship' });
  said(store, 'I like mango ice cream');
  const res = search.recall({ query: 'sister Nadia', k: 3 });
  assert.equal(res.status, 'FOUND');
  assert.equal(res.history, false);
  const it = res.items[0];
  assert.equal(it.kind, 'memory');
  assert.equal(it.id, id);
  assert.equal(it.text, 'My sister Nadia lives in Dhaka');
  assert.equal(it.type, 'relationship');
  assert.equal(it.source, 'user_said');
  assert.equal(it.validity, 'current');
  assert.equal(it.expired, false);
  assert.equal(typeof it.score, 'number');
  assert.equal(typeof it.coverage, 'number');
  assert.ok(Array.isArray(it.channels));
  for (const key of Object.keys(it)) assert.ok(!key.startsWith('_'), `no internal field ${key}`);
  assert.ok(res.tokens.includes('sister'));
});

test('recall: k is clamped to 1..20 and kinds limit what is searched', (t) => {
  const { store, search } = setup(t);
  for (let i = 0; i < 30; i += 1) said(store, `Garden plant number ${i} is a tomato variety ${String.fromCharCode(97 + (i % 26))}${i}`);
  store.appendTurns({ channel: 'voice', sessionId: 's', turns: [{ speaker: 'user', text: 'my garden tomato plants are growing', ts: T0 - 1000 }] });
  assert.equal(search.recall({ query: 'garden tomato', k: 100 }).items.length, 20);
  assert.equal(search.recall({ query: 'garden tomato', k: 0 }).items.length, 6);
  assert.equal(search.recall({ query: 'garden tomato', k: 1 }).items.length, 1);
  const turnsOnly = search.recall({ query: 'garden tomato', kinds: ['turn'] });
  assert.ok(turnsOnly.items.length >= 1);
  assert.ok(turnsOnly.items.every((i) => i.kind === 'turn'));
});

test('recall: turns carry speaker, session and a one-turn context window; automated and forgotten turns are never found', (t) => {
  const { store, search } = setup(t);
  const r = store.appendTurns({ channel: 'voice', sessionId: 's', turns: [
    { speaker: 'assistant', text: 'What did you do today?', ts: T0 - 3000 },
    { speaker: 'user', text: 'I repaired the motorbike carburetor', ts: T0 - 2000 },
    { speaker: 'assistant', text: 'Nice work', ts: T0 - 1000 },
  ] });
  store.appendTurns({ channel: 'voice', sessionId: 'auto', turns: [{ speaker: 'user', text: '[Automated record] motorbike carburetor log', ts: T0 - 500 }] });
  const res = search.recall({ query: 'motorbike carburetor', kinds: ['turn'] });
  assert.equal(res.items.length, 1);
  const it = res.items[0];
  assert.equal(it.id, r.turnIds[1]);
  assert.equal(it.speaker, 'user');
  assert.equal(it.sessionKey, 'voice:s');
  assert.deepEqual(it.context.map((c) => c.id), r.turnIds);
  store.hideTurns([r.turnIds[1]]);
  assert.equal(search.recall({ query: 'motorbike carburetor', kinds: ['turn'] }).items.length, 0);
  assert.ok(TURN_FLAGS.forgotten > 0);
});

test('recall: a memory and the turn it was taken from are not both returned', (t) => {
  const { store, search } = setup(t);
  const r = store.appendTurns({ channel: 'voice', sessionId: 's', turns: [{ speaker: 'user', text: 'My dentist is Doctor Karim in Gulshan', ts: T0 - 1000 }] });
  const id = said(store, 'Dentist is Doctor Karim in Gulshan', { evidence: [{ turnId: r.turnIds[0], quote: 'My dentist is Doctor Karim' }] });
  const res = search.recall({ query: 'dentist Karim', k: 10 });
  assert.equal(res.items[0].id, id);
  assert.equal(res.items[0].turnId, r.turnIds[0]);
  assert.equal(res.items[0].quote, 'My dentist is Doctor Karim');
  assert.ok(!res.items.some((i) => i.kind === 'turn' && i.id === r.turnIds[0]));
});

test('recall: proactive purpose is strict — no guesses, no sensitive facts, no raw turns', (t) => {
  const { store, search } = setup(t);
  store.addMemory({ text: 'Probably supports the Abahani football club', type: 'preference', origin: 'inferred' });
  said(store, 'Has a Abahani football club membership card for medical reasons', { sensitivity: 'sensitive' });
  store.appendTurns({ channel: 'voice', sessionId: 's', turns: [{ speaker: 'user', text: 'Abahani football club won', ts: T0 - 1000 }] });
  const answer = search.recall({ query: 'Abahani football club', k: 10 });
  assert.ok(answer.items.some((i) => i.status === 'candidate'), 'a guess is found when asked directly');
  const pro = search.recall({ query: 'Abahani football club', purpose: 'proactive', k: 10 });
  assert.equal(pro.status, 'NONE');
  assert.deepEqual(pro.items, []);
  const clean = said(store, 'Abahani football club is their favourite team');
  const pro2 = search.recall({ query: 'Abahani football club', purpose: 'proactive', k: 10 });
  assert.equal(pro2.status, 'FOUND');
  assert.deepEqual(pro2.items.map((i) => i.id), [clean]);
});

test('recall: since/until filter by the time a fact is about or a turn was said', (t) => {
  const { store, search, clock } = setup(t);
  clock.t = T0 - 10 * DAY;
  const old = said(store, 'Visited the Sundarbans forest trip');
  clock.t = T0;
  const recent = said(store, 'Planning another Sundarbans forest trip');
  const ids = (input) => search.recall({ query: 'Sundarbans forest trip', k: 10, ...input }).items.map((i) => i.id);
  assert.deepEqual(ids({ since: T0 - DAY }), [recent]);
  assert.deepEqual(ids({ until: T0 - DAY }), [old]);
});

test('recall: replaced facts only with includePast or a history question, and then marked past', (t) => {
  const { store, search, clock } = setup(t);
  const lahore = said(store, 'I live in Lahore city', { type: 'identity', subjectKey: 'home_city' });
  clock.t = T0 + DAY;
  said(store, 'I live in Berlin city', { type: 'identity', subjectKey: 'home_city' });
  const now = search.recall({ query: 'live city', k: 10 });
  assert.ok(!now.items.some((i) => i.id === lahore));
  const hist = search.recall({ query: 'where did I live before, which city', k: 10 });
  assert.equal(hist.history, true);
  const past = hist.items.find((i) => i.id === lahore);
  assert.ok(past);
  assert.equal(past.past, true);
  assert.equal(past.expired, true);
  assert.equal(past.validity, 'replaced');
  assert.ok(search.recall({ query: 'live city', includePast: true, k: 10 }).items.some((i) => i.id === lahore));
});

test('recall: the inner view (hermes) reads only shared memories; a character sees its own too', (t) => {
  const { store, search } = setup(t);
  const own = said(store, 'Secret handshake with the pirate captain', { scope: 'character:male_bro' });
  assert.ok(search.recall({ query: 'pirate captain handshake', characterId: 'male_bro' }).items.some((i) => i.id === own));
  assert.ok(!search.recall({ query: 'pirate captain handshake', characterId: 'male_bro', mind: 'hermes' }).items.some((i) => i.id === own));
  assert.ok(!search.recall({ query: 'pirate captain handshake' }).items.some((i) => i.id === own));
});

test('recall: search writes nothing', (t) => {
  const { store, search } = setup(t);
  const id = said(store, 'Favourite colour is teal');
  const before = store.getMemory(id);
  search.recall({ query: 'favourite colour teal' });
  assert.deepEqual(store.getMemory(id), before);
});

test('recall: an attached vector index adds a meaning channel; a close match counts as found', (t) => {
  const { store, search } = setup(t);
  const id = said(store, 'Their manager at work is called Tanaka');
  const calls = [];
  search.vectors = { nearest: (vec, opts) => { calls.push(opts); return [{ id, sim: 0.9 }]; } };
  const res = search.recall({ query: 'who is my Japanese boss', queryVec: [0.1, 0.2], vecModel: 'm' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].model, 'm');
  assert.deepEqual(calls[0].scopes, ['user']);
  assert.equal(calls[0].limit, 30);
  const it = res.items.find((i) => i.id === id);
  assert.ok(it);
  assert.equal(it.semantic, 0.9);
  assert.ok(it.channels.includes('vec'));
  // A failing vector index is ignored.
  search.vectors = { nearest: () => { throw new Error('down'); } };
  assert.doesNotThrow(() => search.recall({ query: 'who is my Japanese boss', queryVec: [0.1], vecModel: 'm' }));
  // Without queryVec the index is not asked.
  calls.length = 0;
  search.vectors = { nearest: (v, o) => { calls.push(o); return []; } };
  search.recall({ query: 'manager Tanaka' });
  assert.equal(calls.length, 0);
});
