'use strict';

// Memory provenance (D1), duplicate/contradiction handling (D2) and
// export/import (D4). Runs the real store on node:sqlite (_memory-sqlite-shim.js).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { ShimDatabase } = require('./_memory-sqlite-shim');
const { openMemoryDb, closeMemoryDb } = require('../../electron/services/memory/db');
const { MemoryStore, isTentative, EXPORT_FORMAT, EXPORT_VERSION } = require('../../electron/services/memory/store');
const { MemoryContext } = require('../../electron/services/memory/context');
const { INFERRED_MAX_CONFIDENCE } = require('../../electron/services/memory/config');

function freshStore(t, start = Date.UTC(2026, 10, 1)) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-mem-prov-'));
  const { db } = openMemoryDb(dir, { driver: ShimDatabase });
  let clock = start;
  const store = new MemoryStore(db, { now: () => clock });
  store.tick = (ms = 1000) => { clock += ms; return clock; };
  t.after(() => closeMemoryDb(db));
  return store;
}

const said = (text, extra = {}) => ({ text, type: 'preference', origin: 'stated', ...extra });
const guess = (text, extra = {}) => ({ text, type: 'preference', origin: 'inferred', ...extra });
const count = (store) => store.q('select count(*) as n from memories').get().n;

// ── D1: provenance ──────────────────────────────────────────────────────────

test('what the user said is stored as user_said with full confidence', (t) => {
  const store = freshStore(t);
  const made = store.addMemory(said('I live in Lahore', { type: 'identity' }));
  const m = store.getMemory(made.id);
  assert.equal(m.source, 'user_said');
  assert.equal(m.confidence, 1);
  assert.equal(m.status, 'active');
  assert.equal(isTentative(m), false);
});

test('a model guess is stored as inferred, below 1, as a candidate', (t) => {
  const store = freshStore(t);
  const made = store.addMemory(guess('Probably enjoys hiking', { confidence: 1 }));
  const m = store.getMemory(made.id);
  assert.equal(m.source, 'inferred');
  assert.ok(m.confidence <= INFERRED_MAX_CONFIDENCE && m.confidence < 1);
  assert.equal(m.status, 'candidate');
  assert.equal(isTentative(m), true);
});

test('origin maps to source; tool notes are "tool"; source_ref is kept', (t) => {
  const store = freshStore(t);
  const a = store.getMemory(store.addMemory({ text: 'Wants weekly summaries', origin: 'assistant_tool', sourceRef: 'remember:voice' }).id);
  assert.equal(a.source, 'tool');
  assert.equal(a.source_ref, 'remember:voice');
  const b = store.getMemory(store.addMemory({ text: 'Likes jazz records', origin: 'manual' }).id);
  assert.equal(b.source, 'user_said');
  // A caller cannot claim "legacy" for a new write.
  const c = store.getMemory(store.addMemory({ text: 'Has a cat named Miso', origin: 'stated', source: 'legacy' }).id);
  assert.equal(c.source, 'user_said');
});

test('reinforcing a guess never makes it a certain fact', (t) => {
  const store = freshStore(t);
  const { id } = store.addMemory(guess('Seems to prefer mornings'));
  for (let i = 0; i < 6; i += 1) {
    store.tick();
    store.reinforce(id, { sourceSession: `voice:s${i}` });
  }
  const m = store.getMemory(id);
  assert.equal(m.source, 'inferred');
  assert.ok(m.confidence < 1, `confidence ${m.confidence}`);
});

test('a user edit turns a guess into user_said', (t) => {
  const store = freshStore(t);
  const { id } = store.addMemory(guess('Seems to like tea'));
  store.updateMemory(id, { text: 'Likes tea, no sugar' }, { actor: 'user' });
  const m = store.getMemory(id);
  assert.equal(m.source, 'user_said');
  assert.equal(m.confidence, 1);
});

test('context and recall output mark guesses with (maybe), facts without', (t) => {
  const store = freshStore(t);
  const ctx = new MemoryContext(store, null);
  const now = store.now();
  const fact = store.getMemory(store.addMemory(said('Likes green tea')).id);
  const maybe = store.getMemory(store.addMemory(guess('Might be vegetarian')).id);
  assert.equal(ctx._memoryLine(fact, now, { mind: 'voice' }), '- Likes green tea');
  assert.match(ctx._memoryLine(maybe, now, { mind: 'voice' }), /^- \(maybe\) Might be vegetarian/);

  const item = (m) => ({ kind: 'memory', text: m.text_original, origin: m.origin, source: m.source, status: m.status, tentative: isTentative(m), whenText: 'today' });
  const text = ctx.formatRecall({ status: 'FOUND', items: [item(fact), item(maybe)] }, { mind: 'voice' });
  assert.match(text, /\] Likes green tea/);
  assert.match(text, /\] \(maybe\) Might be vegetarian/);
});

test('when the user later says what was a guess, it becomes a fact', (t) => {
  const store = freshStore(t);
  const g = store.addMemory(guess('Likes spicy food'));
  const again = store.addMemory(said('Likes spicy food', { status: 'active' }));
  assert.equal(again.duplicateOf, g.id);
  const m = store.getMemory(g.id);
  assert.equal(m.source, 'user_said');
  assert.equal(m.confidence, 1);
  assert.equal(m.status, 'active');
  assert.equal(isTentative(m), false);
});

// ── D2: duplicates and contradictions ───────────────────────────────────────

test('exact duplicate updates the old row instead of inserting', (t) => {
  const store = freshStore(t);
  const first = store.addMemory(said('I like green tea'));
  const before = store.getMemory(first.id).mentioned_at;
  store.tick(60000);
  const again = store.addMemory(said('i like  GREEN tea.'));
  assert.equal(again.duplicateOf, first.id);
  assert.equal(count(store), 1);
  assert.ok(store.getMemory(first.id).mentioned_at > before);
});

test('near duplicate (only filler words differ) is not inserted', (t) => {
  const store = freshStore(t);
  const first = store.addMemory(said('I like green tea'));
  const again = store.addMemory(said('I really like green tea'));
  assert.equal(again.duplicateOf, first.id);
  assert.equal(again.near, true);
  assert.equal(count(store), 1);
});

test('negation and word order are never treated as duplicates', (t) => {
  const store = freshStore(t);
  store.addMemory(said('I like green tea'));
  const neg = store.addMemory(said('I do not like green tea'));
  assert.equal(neg.duplicateOf, undefined);
  store.addMemory(said('Ali helped Sara move', { type: 'relationship' }));
  const flipped = store.addMemory(said('Sara helped Ali move', { type: 'relationship' }));
  assert.equal(flipped.duplicateOf, undefined);
  assert.equal(count(store), 4);
});

test('a new fact on the same subject supersedes the old one; nothing is deleted', (t) => {
  const store = freshStore(t);
  const blue = store.addMemory(said('My favourite colour is blue', { subjectKey: 'Favourite colour', pinned: true }));
  store.tick();
  const green = store.addMemory(said('My favourite colour is green', { subjectKey: 'favourite  colour' }));
  assert.deepEqual(green.superseded, [blue.id]);
  const old = store.getMemory(blue.id);
  assert.equal(old.status, 'superseded');
  assert.equal(old.superseded_by, green.id);
  assert.equal(old.pinned, 0);
  const now = store.getMemory(green.id);
  assert.equal(now.subject_key, 'favourite_colour');
  assert.equal(now.pinned, 1, 'pin moves to the new fact');
  assert.equal(count(store), 2);
});

test('a guess never overrides a fact on the same subject; it is flagged instead', (t) => {
  const store = freshStore(t);
  const fact = store.addMemory(said('Works at Acme', { type: 'identity', subjectKey: 'employer' }));
  const g = store.addMemory(guess('Probably works at Globex', { type: 'identity', subjectKey: 'employer' }));
  assert.deepEqual(g.contradicts, [fact.id]);
  assert.equal(store.getMemory(fact.id).status, 'active');
  assert.equal(store.getMemory(fact.id).superseded_by, null);
  assert.equal(store.getMemory(g.id).status, 'candidate');
  const audit = store.q("select count(*) as n from memory_events where op = 'contradiction'").get().n;
  assert.equal(audit, 1);
});

test('without a subject key nothing is superseded', (t) => {
  const store = freshStore(t);
  const a = store.addMemory(said('Has a meeting with Bilal'));
  store.addMemory(said('Has a meeting with Sana'));
  assert.equal(store.getMemory(a.id).status, 'active');
});

// ── D4: export / import ─────────────────────────────────────────────────────

function seed(store) {
  store.addMemory(said('I live in Lahore', { type: 'identity', pinned: true }));
  store.addMemory(guess('Might be a night owl'));
  store.addMemory({ text: 'Prefers short answers', origin: 'assistant_tool', type: 'instruction', sourceRef: 'remember:voice' });
  store.addMemory(said('My favourite colour is blue', { subjectKey: 'favourite colour' }));
  store.tick();
  store.addMemory(said('My favourite colour is green', { subjectKey: 'favourite colour' }));
  const gone = store.addMemory(said('Old phone model is X1'));
  store.forgetMemory(gone.id, { actor: 'user' });
  store.addIntention({ what: 'Call the dentist', dueTs: store.now() + 86400000 });
}

const comparable = (exp) => exp.memories
  .filter((m) => m.status !== 'retracted')
  .map((m) => ({
    uid: m.uid, text: m.text_original, type: m.type, source: m.source, source_ref: m.source_ref,
    subject_key: m.subject_key, status: m.status, confidence: m.confidence, pinned: m.pinned,
    scope: m.scope, superseded_by_uid: m.superseded_by_uid, mentioned_at: m.mentioned_at,
  }))
  .sort((a, b) => a.uid.localeCompare(b.uid));

test('export is versioned JSON', (t) => {
  const store = freshStore(t);
  seed(store);
  const exp = store.exportAll();
  assert.equal(exp.format, EXPORT_FORMAT);
  assert.equal(exp.version, EXPORT_VERSION);
  assert.ok(exp.schema_version >= 2);
  assert.ok(exp.memories.every((m) => 'source' in m && 'confidence' in m));
});

test('restore round-trip: export -> import into an empty store gives the same memories', (t) => {
  const a = freshStore(t);
  seed(a);
  const json = JSON.stringify(a.exportAll());
  const b = freshStore(t);
  const res = b.importAll(JSON.parse(json));
  assert.equal(res.ok, true);
  assert.equal(res.added, 5);
  assert.equal(res.skipped, 1, 'the forgotten (retracted) memory is skipped');
  assert.equal(res.intentionsAdded, 1);
  assert.deepEqual(comparable(b.exportAll()), comparable(JSON.parse(json)));
  const guessRow = b.exportAll().memories.find((m) => m.text_original === 'Might be a night owl');
  assert.equal(guessRow.source, 'inferred');
  assert.ok(guessRow.confidence < 1);
});

test('importing the same file twice adds nothing (merge, skip duplicates)', (t) => {
  const a = freshStore(t);
  seed(a);
  const data = JSON.parse(JSON.stringify(a.exportAll()));
  const b = freshStore(t);
  b.importAll(data);
  const before = count(b);
  const second = b.importAll(data);
  assert.equal(second.added, 0);
  assert.equal(second.intentionsAdded, 0);
  assert.equal(count(b), before);
});

test('import merges into existing memories and never supersedes a local fact', (t) => {
  const b = freshStore(t);
  const local = b.addMemory(said('My favourite colour is red', { subjectKey: 'favourite colour' }));
  b.addMemory(said('I live in Lahore', { type: 'identity' }));
  const a = freshStore(t);
  seed(a);
  const res = b.importAll(JSON.parse(JSON.stringify(a.exportAll())));
  assert.equal(res.ok, true);
  assert.equal(res.skipped >= 1, true, 'same text already present is skipped');
  assert.equal(b.getMemory(local.id).status, 'active');
  assert.equal(b.q("select count(*) as n from memories where text_original = 'I live in Lahore'").get().n, 1);
});

test('import respects "forget": tombstoned text does not come back', (t) => {
  const a = freshStore(t);
  a.addMemory(said('Secret hobby is karaoke'));
  const data = JSON.parse(JSON.stringify(a.exportAll()));
  const b = freshStore(t);
  const m = b.addMemory(said('Secret hobby is karaoke'));
  b.forgetMemory(m.id, { hard: true });
  const res = b.importAll(data);
  assert.equal(res.added, 0);
  assert.equal(b.q("select count(*) as n from memories where text_original like 'Secret hobby%'").get().n, 0);
});

test('old unversioned exports import with source=imported; bad or newer files are refused', (t) => {
  const b = freshStore(t);
  const v1 = { exported_at: '2026-01-01T00:00:00Z', memories: [{ uid: 'm_0123456789abcdef', type: 'preference', text_original: 'Enjoys chess', origin: 'stated', status: 'active', scope: 'user', pinned: 0, triggers: '[]', confidence: 1 }], intentions: [] };
  const res = b.importAll(v1);
  assert.equal(res.added, 1);
  assert.equal(b.getMemoryByUid('m_0123456789abcdef').source, 'imported');
  assert.deepEqual(b.importAll({ nope: true }), { ok: false, reason: 'bad_format' });
  assert.deepEqual(b.importAll({ format: 'something-else', memories: [] }), { ok: false, reason: 'bad_format' });
  assert.deepEqual(b.importAll({ format: EXPORT_FORMAT, version: EXPORT_VERSION + 1, memories: [] }), { ok: false, reason: 'too_new' });
});
