'use strict';

// Clean-room acceptance tests for electron/services/memory/store.js (docs/cleanroom/memory.md, B3).
// Black-box: the MemoryStore public methods and exported helpers, a temp database opened through
// db.js on node:sqlite (_memory-sqlite-shim.js), and plain SQL reads of the contract tables.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { ShimDatabase } = require('./_memory-sqlite-shim');
const { openMemoryDb, closeMemoryDb } = require('../../electron/services/memory/db');
const {
  MemoryStore, sessionKey, scopesFor, parseJson, wordOverlap, isTentative, isUnconfirmed, sourceFor, subjectKeyOf,
  EXPORT_FORMAT, EXPORT_VERSION, ENTITY_KINDS, ENTITY_ROLES, entityKindOf, validity,
} = require('../../electron/services/memory/store');
const { contentHash, foldText } = require('../../electron/services/memory/normalize');

const MIN = 60 * 1000;
const made = [];
process.on('exit', () => { for (const d of made) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* leftover */ } } });

function freshStore(t, start = Date.UTC(2026, 5, 1)) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-cr-store-'));
  made.push(dir);
  const { db } = openMemoryDb(dir, { driver: ShimDatabase });
  let clock = start;
  const store = new MemoryStore(db, { now: () => clock });
  store.tick = (ms = 1000) => { clock += ms; return clock; };
  store.clock = () => clock;
  t.after(() => closeMemoryDb(db));
  return store;
}
const one = (store, sql, ...args) => store.db.prepare(sql).get(...args);
const all = (store, sql, ...args) => store.db.prepare(sql).all(...args);
const said = (text, extra = {}) => ({ text, type: 'preference', origin: 'stated', ...extra });

// ── exported helpers ────────────────────────────────────────────────────────

test('helpers: sessionKey, scopesFor, parseJson, subjectKeyOf, sourceFor', () => {
  assert.equal(sessionKey('voice', 'abc'), 'voice:abc');
  assert.deepEqual(scopesFor(null), ['user']);
  assert.deepEqual(scopesFor('ada'), ['user', 'character:ada']);
  assert.deepEqual(parseJson('[1,2]', []), [1, 2]);
  assert.deepEqual(parseJson('not json', ['x']), ['x']);
  assert.deepEqual(parseJson('null', {}), {});
  assert.equal(subjectKeyOf('  Favourite   Colour '), 'favourite_colour');
  assert.equal(subjectKeyOf(''), null);
  const long = 'the quick brown fox jumps over the lazy dog '.repeat(5);
  assert.equal(subjectKeyOf(long), foldText(long.trim()).replace(/\s+/g, '_').slice(0, 80));
  assert.equal(subjectKeyOf(long).length, 80);
  assert.equal(sourceFor({}, 'stated'), 'user_said');
  assert.equal(sourceFor({}, 'manual'), 'user_said');
  assert.equal(sourceFor({}, 'inferred'), 'inferred');
  assert.equal(sourceFor({}, 'assistant_tool'), 'tool');
  assert.equal(sourceFor({}, 'agent_action'), 'tool');
  assert.equal(sourceFor({}, 'imported'), 'imported');
  assert.equal(sourceFor({}, 'something'), 'inferred');
  assert.equal(sourceFor({ source: 'imported' }, 'stated'), 'imported');
  assert.equal(sourceFor({ source: 'legacy' }, 'stated'), 'user_said');
  assert.equal(sourceFor({ source: 'legacy', _import: true }, 'stated'), 'legacy');
  assert.equal(EXPORT_FORMAT, 'jarvis-memory-export');
  assert.equal(EXPORT_VERSION, 2);
  assert.deepEqual(ENTITY_KINDS, ['person', 'project', 'org', 'place', 'thing']);
  assert.deepEqual(ENTITY_ROLES, ['subject', 'mention']);
});

test('helpers: entityKindOf aliases, validity, isTentative, isUnconfirmed, wordOverlap', () => {
  assert.equal(entityKindOf('Company'), 'org');
  assert.equal(entityKindOf('city'), 'place');
  assert.equal(entityKindOf('object'), 'thing');
  assert.equal(entityKindOf('dragon'), 'thing');
  assert.equal(entityKindOf('', 'person'), 'person');
  assert.equal(entityKindOf(''), 'thing');
  assert.equal(validity(null, 5), 'current');
  assert.equal(validity({ status: 'superseded' }, 5), 'replaced');
  assert.equal(validity({ status: 'active', valid_to: 5 }, 5), 'expired');
  assert.equal(validity({ status: 'active', valid_from: 6 }, 5), 'upcoming');
  assert.equal(validity({ status: 'active', valid_from: 5, valid_to: 9 }, 5), 'current');
  assert.equal(isTentative({ status: 'candidate' }), true);
  assert.equal(isTentative({ status: 'active', source: 'inferred' }), true);
  assert.equal(isTentative({ status: 'active', origin: 'inferred' }), true);
  assert.equal(isTentative({ status: 'active', source: 'user_said', origin: 'stated' }), false);
  assert.equal(isTentative(null), false);
  assert.equal(isUnconfirmed({ origin: 'assistant_tool', status: 'active', confidence: 0.8 }), true);
  assert.equal(isUnconfirmed({ origin: 'assistant_tool', status: 'active', confidence: 1 }), false);
  assert.equal(isUnconfirmed({ origin: 'stated', status: 'active', confidence: 0.5 }), false);
  assert.equal(wordOverlap('call', 'call'), 1);
  assert.equal(wordOverlap('call', 'call mom'), 0);
  assert.equal(wordOverlap('check payouts', 'remind me to check payouts today'), 1);
  assert.equal(wordOverlap('', 'x y'), 0);
});

// ── meta, pause, audit ──────────────────────────────────────────────────────

test('meta values are stored as strings; pause and resume write audit rows', (t) => {
  const store = freshStore(t);
  assert.equal(store.getMeta('k', 'fb'), 'fb');
  store.setMeta('k', 42);
  assert.equal(store.getMeta('k'), '42');
  assert.equal(store.isPaused(), false);
  store.setPaused(true);
  assert.equal(store.isPaused(), true);
  assert.equal(store.getMeta('paused'), '1');
  store.setPaused(false, 'owner');
  const ops = store.listAudit().map((r) => [r.op, r.target_kind, r.actor]);
  assert.deepEqual(ops, [['resume', 'store', 'owner'], ['pause', 'store', 'user']]);
});

test('audit clips before/after to 2000 chars and cause to 500; listAudit filters by target', (t) => {
  const store = freshStore(t);
  store.audit(null, 'x', 'memory', 7, 'b'.repeat(3000), { a: 'z'.repeat(3000) }, 'c'.repeat(900));
  store.audit('me', 'y', 'memory', 8, null, null, null);
  const [row] = store.listAudit({ targetKind: 'memory', targetId: 7 });
  assert.equal(row.actor, 'system');
  assert.equal(row.target_id, '7');
  assert.equal(row.before.length, 2000);
  assert.equal(row.after.length, 2000);
  assert.ok(row.after.startsWith('{"a":'));
  assert.equal(row.cause.length, 500);
  assert.equal(store.listAudit({ limit: 1 })[0].op, 'y');
});

// ── turns and sessions ──────────────────────────────────────────────────────

test('appendTurns: unknown channel or empty session id is refused; paused writes nothing', (t) => {
  const store = freshStore(t);
  const bad = store.appendTurns({ channel: 'fax', sessionId: 'a', turns: [{ speaker: 'user', text: 'hi' }] });
  assert.deepEqual(bad, { ok: false, sessionKey: '', added: 0, updated: 0, skipped: 0, redacted: 0, turnIds: [] });
  assert.equal(store.appendTurns({ channel: 'voice', sessionId: '  ', turns: [] }).ok, false);
  store.setPaused(true);
  const p = store.appendTurns({ channel: 'voice', sessionId: 's', turns: [{ speaker: 'user', text: 'hi' }] });
  assert.equal(p.ok, true);
  assert.equal(p.paused, true);
  assert.equal(p.sessionKey, 'voice:s');
  assert.equal(one(store, 'select count(*) as n from turns').n, 0);
});

test('appendTurns: skips bad speakers and empty text, sets flags, redacts secrets, truncates at 8000', (t) => {
  const store = freshStore(t);
  const out = store.appendTurns({
    channel: 'voice', sessionId: 's1', characterId: 'ada', title: `  ${'T'.repeat(300)} `, external: true,
    turns: [
      { speaker: 'robot', text: 'x' },
      { speaker: 'user', text: '   ' },
      { speaker: 'user', text: 'my card is 4111 1111 1111 1111', ts: 100 },
      { speaker: 'assistant', text: 'y'.repeat(9000), ts: 200 },
      { speaker: 'user', text: '[Automated record] something', ts: 150 },
    ],
  });
  assert.equal(out.ok, true);
  assert.equal(out.added, 3);
  assert.equal(out.skipped, 2);
  assert.equal(out.redacted, 1);
  assert.equal(out.turnIds.length, 3);
  const rows = all(store, 'select * from turns order by id');
  assert.equal(rows[0].text, 'my card is [redacted card]');
  assert.equal(rows[0].flags, 4 | 2);
  assert.equal(rows[1].text.length, 8000);
  assert.equal(rows[1].flags, 16 | 2);
  assert.equal(rows[2].flags, 8 | 2);
  assert.equal(rows[0].character_id, 'ada');
  assert.equal(rows[0].session_id, 'voice:s1');
  const s = store.getSession('voice:s1');
  assert.equal(s.turn_count, 3);
  assert.equal(s.external_content, 1);
  assert.equal(s.started_at, 100);
  assert.equal(s.last_turn_at, 200);
  assert.equal(s.title.length, 200);
  assert.equal(s.character_id, 'ada');
});

test('appendTurns: the same sourceRef is skipped, a longer text for it updates the turn in place', (t) => {
  const store = freshStore(t);
  const add = (text) => store.appendTurns({ channel: 'voice', sessionId: 's', turns: [{ speaker: 'user', text, sourceRef: 'm1' }] });
  const a = add('hello wor');
  const b = add('hello wor');
  assert.deepEqual([b.added, b.skipped, b.updated], [0, 1, 0]);
  const c = add('hello world, how are you');
  assert.deepEqual([c.added, c.updated], [0, 1]);
  assert.deepEqual(c.turnIds, a.turnIds);
  const d = add('hello');
  assert.deepEqual([d.updated, d.skipped], [0, 1]);
  assert.equal(store.getTurn(a.turnIds[0]).text, 'hello world, how are you');
  assert.equal(store.getSession('voice:s').turn_count, 1);
  // A turn without ts gets the store clock.
  assert.equal(store.getTurn(a.turnIds[0]).ts, store.clock());
});

test('endSession sets ended_at; a new turn clears it; listSessions newest first and by channel', (t) => {
  const store = freshStore(t);
  store.appendTurns({ channel: 'voice', sessionId: 'a', turns: [{ speaker: 'user', text: 'one', ts: 10 }] });
  store.appendTurns({ channel: 'remote', sessionId: 'b', turns: [{ speaker: 'user', text: 'two', ts: 20 }] });
  assert.equal(store.endSession('voice', 'a'), 'voice:a');
  assert.equal(store.getSession('voice:a').ended_at, store.clock());
  store.appendTurns({ channel: 'voice', sessionId: 'a', turns: [{ speaker: 'user', text: 'three', ts: 30 }] });
  assert.equal(store.getSession('voice:a').ended_at, null);
  assert.deepEqual(store.listSessions().map((s) => s.id), ['voice:a', 'remote:b']);
  assert.deepEqual(store.listSessions({ channel: 'remote' }).map((s) => s.id), ['remote:b']);
  assert.equal(store.getSession('nope'), null);
});

test('getTurns / getTurnWindow stay inside one conversation', (t) => {
  const store = freshStore(t);
  const ids = store.appendTurns({ channel: 'voice', sessionId: 'a', turns: ['1', '2', '3', '4', '5'].map((x) => ({ speaker: 'user', text: x })) }).turnIds;
  store.appendTurns({ channel: 'voice', sessionId: 'b', turns: [{ speaker: 'user', text: 'other' }] });
  assert.deepEqual(store.getTurns('voice:a', { afterId: ids[2] }).map((r) => r.text), ['4', '5']);
  assert.deepEqual(store.getTurnWindow(ids[2], 1).map((r) => r.text), ['2', '3', '4']);
  assert.deepEqual(store.getTurnWindow(ids[4], 2).map((r) => r.text), ['3', '4', '5']);
  assert.deepEqual(store.getTurnWindow(99999), []);
});

test('sessionsNeedingDigest: quiet for 15 minutes, raw turns left, fewer than 3 attempts', (t) => {
  const store = freshStore(t);
  const now = store.clock();
  const r = store.appendTurns({ channel: 'voice', sessionId: 'a', turns: [{ speaker: 'user', text: 'x', ts: now - 20 * MIN }] });
  store.appendTurns({ channel: 'voice', sessionId: 'b', turns: [{ speaker: 'user', text: 'y', ts: now - 5 * MIN }] });
  assert.deepEqual(store.sessionsNeedingDigest(now).map((s) => s.id), ['voice:a']);
  store.bumpDigestAttempt('voice:a');
  store.bumpDigestAttempt('voice:a');
  assert.equal(store.sessionsNeedingDigest(now).length, 1);
  store.bumpDigestAttempt('voice:a');
  assert.equal(store.sessionsNeedingDigest(now).length, 0);
  store.markDigested('voice:a', r.turnIds[0]);
  assert.equal(store.getSession('voice:a').digest_attempts, 0);
  assert.equal(store.getSession('voice:a').digested_upto, r.turnIds[0]);
  assert.equal(store.sessionsNeedingDigest(now).length, 0);
  store.markDigested('voice:a', 0);
  assert.equal(store.getSession('voice:a').digested_upto, r.turnIds[0], 'never moves back');
});

// ── memories ────────────────────────────────────────────────────────────────

test('addMemory refusals: empty, too_long (over 2000), secret_only', (t) => {
  const store = freshStore(t);
  assert.deepEqual(store.addMemory(said('   ')), { ok: false, reason: 'empty' });
  assert.deepEqual(store.addMemory(said('a'.repeat(2001))), { ok: false, reason: 'too_long' });
  assert.equal(store.addMemory(said('a'.repeat(2000))).ok, true);
  assert.deepEqual(store.addMemory(said('4111 1111 1111 1111')), { ok: false, reason: 'secret_only' });
  const r = store.addMemory(said('my backup card is 4111 1111 1111 1111'));
  assert.equal(store.getMemory(r.id).text_original, 'my backup card is [redacted card]');
});

test('addMemory defaults: uid m_<16 hex>, type other, origin inferred, triggers folded and capped at 8', (t) => {
  const store = freshStore(t);
  const r = store.addMemory({ text: 'Plays chess on Sundays', triggers: ['Chess', 'chess', 'x', 'a1', 'b2', 'c3', 'd4', 'e5', 'f6', 'g7', 'h8'] });
  assert.match(r.uid, /^m_[0-9a-f]{16}$/);
  const m = store.getMemory(r.id);
  assert.equal(m.type, 'other');
  assert.equal(m.origin, 'inferred');
  assert.equal(m.status, 'candidate');
  assert.equal(m.trust_tier, 2);
  assert.equal(m.confidence, 0.6);
  assert.equal(m.scope, 'user');
  assert.equal(m.sensitivity, 'normal');
  const trig = JSON.parse(m.triggers);
  assert.equal(trig.length, 8);
  assert.equal(trig[0], foldText('Chess'));
  assert.ok(!trig.includes('x'));
  assert.equal(m.content_hash, contentHash('Plays chess on Sundays'));
  assert.equal(store.getMemoryByUid(r.uid).id, r.id);
  assert.equal(m.created_by, 'system');
  const add = store.listAudit({ targetKind: 'memory', targetId: r.id })[0];
  assert.equal(add.op, 'add');
});

test('pinning: at most 20 pinned and 1400 pinned characters; refusals name the limit', (t) => {
  const store = freshStore(t);
  for (let i = 0; i < 20; i += 1) assert.equal(store.addMemory(said(`pinned fact number ${i} item`, { pinned: true })).ok, true);
  assert.deepEqual(store.addMemory(said('one more pinned fact', { pinned: true })), { ok: false, reason: 'pin_limit_count:20' });
  const usage = store.pinnedUsage();
  assert.equal(usage.count, 20);
  assert.equal(usage.max, 20);
  assert.equal(usage.maxChars, 1400);

  const s2 = freshStore(t);
  assert.equal(s2.addMemory(said('p'.repeat(1000), { pinned: true })).ok, true);
  assert.deepEqual(s2.addMemory(said('q'.repeat(401), { pinned: true })), { ok: false, reason: 'pin_limit_chars:1400' });
  const loose = s2.addMemory(said('r'.repeat(401)));
  assert.deepEqual(s2.setPinned(loose.id, true), { ok: false, reason: 'pin_limit_chars:1400' });
});

test('setPinned: not_found, not_active for a guess, no-op when unchanged, audit pin/unpin', (t) => {
  const store = freshStore(t);
  assert.deepEqual(store.setPinned(999, true), { ok: false, reason: 'not_found' });
  const g = store.addMemory({ text: 'Maybe likes tea', origin: 'inferred' });
  assert.deepEqual(store.setPinned(g.id, true), { ok: false, reason: 'not_active' });
  const f = store.addMemory(said('Likes green tea'));
  assert.deepEqual(store.setPinned(f.id, false), { ok: true });
  assert.deepEqual(store.setPinned(f.id, true), { ok: true });
  assert.equal(store.getMemory(f.id).pinned, 1);
  store.setPinned(f.id, false);
  const ops = store.listAudit({ targetKind: 'memory', targetId: f.id }).map((r) => r.op);
  assert.deepEqual(ops.slice(0, 2), ['unpin', 'pin']);
});

test('forgotten text comes back only when the user explicitly says it again', (t) => {
  const store = freshStore(t);
  const r = store.addMemory(said('Hates olives'));
  assert.deepEqual(store.forgetMemory(r.id), { ok: true, hard: false });
  assert.deepEqual(store.addMemory(said('Hates olives')), { ok: false, reason: 'forgotten' });
  assert.deepEqual(store.addMemory({ text: 'Hates olives', origin: 'inferred', userRequested: true }), { ok: false, reason: 'forgotten' });
  const back = store.addMemory(said('Hates olives', { userRequested: true }));
  assert.equal(back.ok, true);
  assert.notEqual(back.id, r.id);
  assert.equal(one(store, 'select count(*) as n from tombstones').n, 0);
});

test('soft forget: retracted, unpinned, valid_to now, its source turns hidden (flag 32), tombstone "soft"', (t) => {
  const store = freshStore(t);
  const turn = store.appendTurns({ channel: 'voice', sessionId: 's', turns: [{ speaker: 'user', text: 'I hate olives' }] }).turnIds[0];
  const r = store.addMemory(said('Hates olives', { pinned: true, evidence: [{ turnId: turn, quote: 'I hate olives' }] }));
  assert.deepEqual(store.forgetMemory(9999), { ok: false, reason: 'not_found' });
  store.tick(5000);
  store.forgetMemory(r.id);
  const m = store.getMemory(r.id);
  assert.equal(m.status, 'retracted');
  assert.equal(m.pinned, 0);
  assert.equal(m.valid_to, store.clock());
  assert.equal(store.getTurn(turn).flags & 32, 32);
  assert.equal(store.getTurn(turn).text, 'I hate olives');
  assert.equal(one(store, 'select note from tombstones where content_hash = ?', m.content_hash).note, 'soft');
  assert.equal(store.isTombstoned(m.content_hash), true);
});

test('hard forget: row gone, quote cut from the turn, audit words removed, a hard_forget row kept', (t) => {
  const store = freshStore(t);
  const ids = store.appendTurns({ channel: 'voice', sessionId: 's', turns: [
    { speaker: 'user', text: 'Note this: my sister is Sara, okay' },
    { speaker: 'user', text: 'something unrelated' },
  ] }).turnIds;
  const r = store.addMemory(said('Sister is Sara', { type: 'relationship', evidence: [
    { turnId: ids[0], quote: 'MY SISTER IS SARA' },
    { turnId: ids[1], quote: 'not in that line' },
  ] }));
  const hash = store.getMemory(r.id).content_hash;
  assert.deepEqual(store.forgetMemory(r.id, { hard: true }), { ok: true, hard: true });
  assert.equal(store.getMemory(r.id), null);
  assert.equal(one(store, 'select count(*) as n from memories where id = ?', r.id).n, 0);
  assert.equal(one(store, 'select count(*) as n from memory_evidence where memory_id = ?', r.id).n, 0);
  assert.equal(store.getTurn(ids[0]).text, 'Note this: [removed by user], okay');
  assert.equal(store.getTurn(ids[1]).text, '[removed by user]');
  assert.equal(store.getTurn(ids[0]).flags & 4, 4);
  const rows = store.listAudit({ targetKind: 'memory', targetId: r.id });
  assert.equal(rows[0].op, 'hard_forget');
  for (const row of rows) { assert.equal(row.before, null); assert.equal(row.after, null); }
  assert.equal(one(store, 'select note from tombstones where content_hash = ?', hash).note, 'hard');
});

test('scrubForgottenAudit clears words only of rows older than a hard_forget of the same id', (t) => {
  const store = freshStore(t);
  store.audit('x', 'add', 'memory', 5, null, { text: 'secret words' }, null);
  store.audit('x', 'add', 'memory', 6, null, { text: 'kept words' }, null);
  store.audit('x', 'hard_forget', 'memory', 5, null, null, null);
  store.audit('x', 'add', 'memory', 5, null, { text: 'newer memory same id' }, null);
  assert.equal(store.scrubForgottenAudit(), 1);
  const rows = store.listAudit({ limit: 10 }).reverse();
  assert.equal(rows[0].after, null);
  assert.match(rows[1].after, /kept words/);
  assert.match(rows[3].after, /newer memory/);
  assert.equal(store.scrubForgottenAudit(), 0);
});

test('reinforce: evidence from a second session promotes a guess to active, confidence capped at 0.9', (t) => {
  const store = freshStore(t);
  const a = store.appendTurns({ channel: 'voice', sessionId: 'one', turns: [{ speaker: 'user', text: 'I run daily' }] }).turnIds[0];
  const b = store.appendTurns({ channel: 'voice', sessionId: 'two', turns: [{ speaker: 'user', text: 'ran again today' }] }).turnIds[0];
  const r = store.addMemory({ text: 'Runs every day', origin: 'inferred', evidence: [{ turnId: a, quote: 'I run daily' }] });
  assert.equal(store.getMemory(r.id).status, 'candidate');
  assert.equal(store.reinforce(9999), false);
  store.reinforce(r.id, { evidence: [{ turnId: b, quote: 'ran again' }] });
  const m = store.getMemory(r.id);
  assert.equal(m.status, 'active');
  assert.equal(m.session_count, 2);
  assert.equal(m.evidence_count, 2);
  assert.ok(m.confidence <= 0.9 && m.confidence >= 0.6);
  assert.equal(store.listAudit({ targetKind: 'memory', targetId: r.id })[0].op, 'promote');
  assert.equal(store.getEvidence(r.id).length, 2);
  assert.equal(store.getEvidence(r.id)[0].turn_text, 'I run daily');
});

test('weaken lowers confidence but never below 0.1', (t) => {
  const store = freshStore(t);
  const r = store.addMemory(said('Works at a bank'));
  assert.equal(store.weaken(r.id), true);
  assert.ok(Math.abs(store.getMemory(r.id).confidence - 0.8) < 1e-9);
  store.weaken(r.id, 5);
  assert.equal(store.getMemory(r.id).confidence, 0.1);
  assert.equal(store.weaken(9999), false);
});

test('findMemoryByShortId: needs 6+ characters and exactly one match, with or without m_', (t) => {
  const store = freshStore(t);
  const r = store.addMemory(said('Owns a red bicycle'));
  const hex = r.uid.slice(2);
  assert.equal(store.findMemoryByShortId(hex.slice(0, 6)).id, r.id);
  assert.equal(store.findMemoryByShortId(`m_${hex.slice(0, 6)}`).id, r.id);
  assert.equal(store.findMemoryByShortId(hex.slice(0, 3)), null);
  assert.equal(store.findMemoryByShortId('zzzzzzzz'), null);
});

test('listMemories: default live statuses, filters, pinned first then newest, limit capped', (t) => {
  const store = freshStore(t);
  const a = store.addMemory(said('Fact alpha one', { type: 'identity' }));
  store.tick();
  const b = store.addMemory(said('Fact beta two', { pinned: true }));
  store.tick();
  const c = store.addMemory({ text: 'Guess gamma three', origin: 'inferred', scope: 'character:ada' });
  store.tick();
  const d = store.addMemory(said('Fact delta four'));
  store.forgetMemory(d.id);
  assert.deepEqual(store.listMemories().map((m) => m.id), [b.id, c.id, a.id]);
  assert.deepEqual(store.listMemories({ status: 'retracted' }).map((m) => m.id), [d.id]);
  assert.deepEqual(store.listMemories({ type: 'identity' }).map((m) => m.id), [a.id]);
  assert.deepEqual(store.listMemories({ scopes: ['user'] }).map((m) => m.id), [b.id, a.id]);
  assert.deepEqual(store.listMemories({ pinned: false }).map((m) => m.id), [c.id, a.id]);
  assert.deepEqual(store.listMemories({ order: 'type' }).map((m) => m.type), ['identity', 'other', 'preference']);
  assert.equal(store.listMemories({ limit: 1, offset: 1 })[0].id, c.id);
});

test('updateMemory by the user: text re-hashed, guess becomes a manual active fact; refusals', (t) => {
  const store = freshStore(t);
  assert.deepEqual(store.updateMemory(1, { text: 'x' }), { ok: false, reason: 'not_found' });
  const r = store.addMemory({ text: 'Maybe from Multan', origin: 'inferred' });
  assert.deepEqual(store.updateMemory(r.id, { text: '   ' }), { ok: false, reason: 'empty' });
  assert.deepEqual(store.updateMemory(r.id, { text: 'z'.repeat(2001) }), { ok: false, reason: 'too_long' });
  assert.deepEqual(store.updateMemory(r.id, { text: 'From Multan', type: 'identity', sensitivity: 'sensitive' }), { ok: true, id: r.id });
  const m = store.getMemory(r.id);
  assert.equal(m.text_original, 'From Multan');
  assert.equal(m.content_hash, contentHash('From Multan'));
  assert.deepEqual([m.origin, m.source, m.status, m.confidence, m.type, m.sensitivity], ['manual', 'user_said', 'active', 1, 'identity', 'sensitive']);
  const g = store.addMemory({ text: 'Maybe likes cricket', origin: 'inferred' });
  store.updateMemory(g.id, { textEn: 'Maybe likes cricket.' }, { actor: 'system' });
  const g2 = store.getMemory(g.id);
  assert.deepEqual([g2.origin, g2.status], ['inferred', 'candidate']);
});

test('markUsed logs every access; only useful ones count and give activation times', (t) => {
  const store = freshStore(t);
  const r = store.addMemory(said('Likes mangoes'));
  store.markUsed([r.id], 'voice', false);
  store.tick(10);
  store.markUsed([r.id], 'hermes', true);
  assert.equal(one(store, 'select count(*) as n from access_log where memory_id = ?', r.id).n, 2);
  const m = store.getMemory(r.id);
  assert.equal(m.useful_count, 1);
  assert.equal(m.last_used_at, store.clock());
  assert.deepEqual(store.activationTimes(r.id), [store.clock()]);
});

// ── intentions ──────────────────────────────────────────────────────────────

test('addIntention: empty refused, open duplicates merged, defaults, digest blocked by i:<hash> tombstone', (t) => {
  const store = freshStore(t);
  assert.deepEqual(store.addIntention({ what: ' ' }), { ok: false, reason: 'empty' });
  const a = store.addIntention({ what: 'Call the bank', cueType: 'weird' });
  assert.equal(a.ok, true);
  assert.deepEqual(store.addIntention({ what: 'Call the bank' }), { ok: true, id: a.id, duplicateOf: a.id });
  const row = store.getIntention(a.id);
  assert.match(row.uid, /^i_[0-9a-f]{16}$/);
  assert.deepEqual([row.cue_type, row.status, row.scope, row.created_by, row.confidence], ['time', 'open', 'user', 'system', 1]);
  assert.equal(store.addIntention({ what: 'x'.repeat(500) }).ok, true);
  assert.equal(store.getIntention(store.addIntention({ what: 'y'.repeat(500) }).id).what.length, 300);
  store.db.prepare('insert into tombstones(content_hash, created_at) values (?, 1)').run(`i:${contentHash('Pay rent')}`);
  assert.deepEqual(store.addIntention({ what: 'Pay rent', createdBy: 'digest' }), { ok: false, reason: 'forgotten' });
  assert.equal(store.addIntention({ what: 'Pay rent', createdBy: 'assistant' }).ok, true);
});

test('dueIntentions, resolveIntention, expireIntentions, markIntentionSurfaced', (t) => {
  const store = freshStore(t);
  const now = store.clock();
  const due = store.addIntention({ what: 'Due now', dueTs: now - 1 });
  const soon = store.addIntention({ what: 'Due soon', dueTs: now + 5 * MIN });
  store.addIntention({ what: 'No time' });
  const gone = store.addIntention({ what: 'Expired one', dueTs: now - 10, expiryTs: now });
  const ada = store.addIntention({ what: 'For ada', dueTs: now - 2, scope: 'character:ada' });
  assert.deepEqual(store.dueIntentions().map((i) => i.id), [due.id]);
  assert.deepEqual(store.dueIntentions({ aheadMs: 10 * MIN }).map((i) => i.id), [due.id, soon.id]);
  assert.deepEqual(store.dueIntentions({ scopes: scopesFor('ada') }).map((i) => i.id), [ada.id, due.id]);
  assert.deepEqual(store.resolveIntention(due.id, 'nope'), { ok: false, reason: 'bad_status' });
  assert.deepEqual(store.resolveIntention(9999), { ok: false, reason: 'not_found' });
  assert.deepEqual(store.resolveIntention(due.id), { ok: true });
  assert.equal(store.getIntention(due.id).status, 'done');
  assert.equal(store.getIntention(due.id).resolved_at, now);
  store.resolveIntention(due.id, 'open');
  assert.equal(store.getIntention(due.id).resolved_at, null);
  assert.equal(store.expireIntentions(now), 1);
  assert.equal(store.getIntention(gone.id).status, 'expired');
  store.markIntentionSurfaced(soon.id);
  store.markIntentionSurfaced(soon.id);
  assert.equal(store.getIntention(soon.id).surfaced_count, 2);
  assert.equal(store.getIntention(soon.id).last_surfaced_at, now);
  assert.deepEqual(store.listIntentions({ status: 'expired' }).map((i) => i.id), [gone.id]);
  const short = store.getIntention(soon.id).uid.slice(2, 10);
  assert.equal(store.findIntentionByShortId(short).id, soon.id);
  assert.equal(store.findIntentionByShortId('abc'), null);
  assert.equal(store.intentionsFromSession('voice:none', 'digest').length, 0);
});

// ── character events, episodes, stats ───────────────────────────────────────

test('addCharacterEvent: needs character and kind, refused while paused, deduped by sourceRef, redacted', (t) => {
  const store = freshStore(t);
  assert.deepEqual(store.addCharacterEvent({ characterId: '', kind: 'said' }), { ok: false });
  assert.deepEqual(store.addCharacterEvent({ characterId: 'ada', kind: 'said', text: 'otp is 123456', sourceRef: 'r1', ts: 50 }), { ok: true, added: true });
  assert.deepEqual(store.addCharacterEvent({ characterId: 'ada', kind: 'said', text: 'again', sourceRef: 'r1' }), { ok: true, added: false });
  store.addCharacterEvent({ characterId: 'ada', kind: 'thought', text: 't', ts: 60 });
  const ev = store.listCharacterEvents({ characterId: 'ada' });
  assert.deepEqual(ev.map((e) => e.kind), ['thought', 'said']);
  assert.equal(ev[1].text, 'otp is [redacted otp]');
  assert.deepEqual(store.listCharacterEvents({ characterId: 'ada', kinds: ['said'] }).length, 1);
  store.setPaused(true);
  assert.deepEqual(store.addCharacterEvent({ characterId: 'ada', kind: 'said', text: 'x' }), { ok: false });
});

test('addEpisode: default title, clipped summary, clamped salience; recentEpisodes newest end first', (t) => {
  const store = freshStore(t);
  store.appendTurns({ channel: 'voice', sessionId: 's', turns: [{ speaker: 'user', text: 'hi' }] });
  const base = { sessionKey: 'voice:s', channel: 'voice', firstTurn: 1, lastTurn: 1 };
  const a = store.addEpisode({ ...base, title: '', summaryEn: 's'.repeat(2000), startTs: 1, endTs: 10, salience: 5 });
  const b = store.addEpisode({ ...base, title: 'Trip plans', startTs: 2, endTs: 20, characterId: 'ada' });
  const ea = store.getEpisode(a);
  assert.equal(ea.title, 'Conversation');
  assert.equal(ea.summary_en.length, 1200);
  assert.equal(ea.salience, 1);
  assert.match(ea.uid, /^ep_[0-9a-f]{16}$/);
  assert.deepEqual(store.recentEpisodes().map((e) => e.id), [b, a]);
  assert.deepEqual(store.recentEpisodes({ characterId: 'ada' }).map((e) => e.id), [b]);
});

test('stats has the documented keys and counts', (t) => {
  const store = freshStore(t);
  store.appendTurns({ channel: 'voice', sessionId: 's', turns: [{ speaker: 'user', text: 'hi', ts: 5 }, { speaker: 'assistant', text: 'yo', ts: 9 }] });
  store.addMemory(said('Fact one here', { pinned: true }));
  store.addMemory({ text: 'Guess one here', origin: 'inferred' });
  store.addIntention({ what: 'Do a thing' });
  assert.deepEqual(store.stats(), {
    turns: 2, sessions: 1, memories: 1, candidates: 1, pinned: 1, episodes: 0, openIntentions: 1,
    characterEvents: 0, firstTurnAt: 5, lastTurnAt: 9, paused: false,
  });
  const empty = freshStore(t).stats();
  assert.equal(empty.firstTurnAt, null);
  assert.equal(empty.lastTurnAt, null);
});

test('exportAll shape: format, versions, ISO time, and the listed sections', (t) => {
  const store = freshStore(t, Date.UTC(2026, 0, 2, 3, 4, 5));
  store.addMemory(said('Lives in Karachi', { type: 'identity' }));
  const out = store.exportAll();
  assert.equal(out.format, 'jarvis-memory-export');
  assert.equal(out.version, 2);
  assert.equal(out.schema_version, 4);
  assert.equal(out.exported_at, '2026-01-02T03:04:05.000Z');
  for (const k of ['stats', 'memories', 'intentions', 'episodes', 'sessions', 'turns', 'entities']) assert.ok(k in out, k);
  assert.deepEqual(Object.keys(out.memories[0]), ['uid', 'type', 'text_original', 'text_en', 'origin', 'source', 'source_ref',
    'subject_key', 'status', 'scope', 'sensitivity', 'pinned', 'triggers', 'confidence', 'evidence_count', 'event_start',
    'event_end', 'mentioned_at', 'valid_from', 'valid_to', 'superseded_by_uid']);
  assert.deepEqual(store.importAll(null), { ok: false, reason: 'bad_format' });
  assert.deepEqual(store.importAll({ format: 'other', memories: [] }), { ok: false, reason: 'bad_format' });
  assert.deepEqual(store.importAll({ version: 3, memories: [] }), { ok: false, reason: 'too_new' });
});

test('upsertEntity: same entity by any alias, empty name refused, kind normalised', (t) => {
  const store = freshStore(t);
  assert.equal(store.upsertEntity({ name: '  ' }), null);
  const id = store.upsertEntity({ name: 'Ammi', kind: 'person', aliases: ['Mother', 'Mom'] });
  assert.equal(store.upsertEntity({ name: 'mother' }), id);
  const e = store.getEntity(id);
  assert.deepEqual([e.name, e.kind], ['Ammi', 'person']);
  assert.deepEqual(e.aliases, ['Ammi', 'Mother', 'Mom'].map((n) => foldText(n)).sort());
  assert.equal(store.findEntity('MOM').id, id);
  assert.equal(store.findEntity('nobody'), null);
  assert.equal(store.getEntity(9999), null);
  const org = store.upsertEntity({ name: 'Acme', type: 'company' });
  assert.equal(store.getEntity(org).kind, 'org');
});
