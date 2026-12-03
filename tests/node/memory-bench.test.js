'use strict';

// Memory benchmark (roadmap phase 6 "Memory 2.0" acceptance).
//
// One fixture with known facts, misleading look-alikes, a contradiction, an
// expired fact, a guess and similar-but-unrelated content. The recall must:
//   - return the fact that is true NOW (not the replaced one, not a guess)
//   - never present a guess as a fact
//   - mark an expired / replaced fact as past ("was true until ...")
//   - rank memories linked to an entity named in the question first
//   - not claim FOUND for a detail that was never said
// Runs the real store, search and context on node:sqlite (_memory-sqlite-shim.js).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { ShimDatabase } = require('./_memory-sqlite-shim');
const { openMemoryDb, closeMemoryDb } = require('../../electron/services/memory/db');
const { MemoryStore } = require('../../electron/services/memory/store');
const { MemorySearch } = require('../../electron/services/memory/search');
const { MemoryContext } = require('../../electron/services/memory/context');

const DAY = 24 * 60 * 60 * 1000;
const T0 = Date.UTC(2026, 10, 1, 12);

/** Builds the fixture. Returns the store, search, context and the ids by name. */
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-mem-bench-'));
  const { db } = openMemoryDb(dir, { driver: ShimDatabase });
  t.after(() => closeMemoryDb(db));
  let clock = T0;
  const store = new MemoryStore(db, { now: () => clock });
  const at = (ms) => { clock = ms; };
  const search = new MemorySearch(store);
  const ctx = new MemoryContext(store, search);
  const said = (text, extra = {}) => store.addMemory({ text, type: 'other', origin: 'stated', ...extra }).id;
  const sara = { name: 'Sara', kind: 'person', aliases: ['my sister'], role: 'subject' };

  const ids = {};
  // Known facts, some about Sara (subject links).
  ids.saraJob = said('My sister Sara is a doctor in Karachi', { type: 'relationship', entities: [sara] });
  ids.saraMusic = said('Sara likes jazz music', { type: 'preference', entities: [sara] });
  ids.coffee = said('I drink black coffee every morning', { type: 'routine' });
  ids.project = said('Nemesis is my voice assistant project', { type: 'project', entities: [{ name: 'Nemesis', kind: 'project', role: 'subject' }] });

  // Contradiction: home city changes. Same subject key -> the old one is replaced.
  ids.lahore = said('I live in Lahore', { type: 'identity', subjectKey: 'home_city' });
  at(T0 + 3 * DAY);
  ids.berlin = said('I live in Berlin now', { type: 'identity', subjectKey: 'home_city', validFrom: T0 + 2 * DAY });

  // A guess on the same subject: may not replace the fact, stays a candidate.
  ids.guessCity = store.addMemory({ text: 'Probably lives in Munich', type: 'identity', origin: 'inferred', subjectKey: 'home_city' }).id;
  ids.guessTea = store.addMemory({ text: 'Seems to prefer green tea over coffee', type: 'preference', origin: 'inferred' }).id;

  // Expired: true only until T0 + 5 days.
  ids.hotel = said('I am staying at the Hilton hotel in Dubai', { type: 'event', validTo: T0 + 5 * DAY });

  // Misleading look-alikes and similar-but-unrelated content.
  ids.sarah = said('Sarah Connor is a character in the Terminator films', { type: 'other' });
  ids.festival = said('The jazz festival in Karachi was cancelled this year', { type: 'other' });
  ids.aliJazz = said('Ali likes jazz night at his restaurant on Fridays', { type: 'other' });
  ids.doctorAppt = said('I have a doctor appointment about my back pain', { type: 'event' });

  // Mention by exact alias on save: no `entities` passed, linked by name.
  ids.gift = said('Bought a birthday gift for Sara', { type: 'event' });

  at(T0 + 10 * DAY);
  return { store, search, ctx, ids, at };
}

const recall = (f, query, extra = {}) => f.search.recall({ query, mind: 'voice', k: 8, ...extra });
const idsOf = (res) => res.items.filter((i) => i.kind === 'memory').map((i) => i.id);
const text = (f, res) => f.ctx.formatRecall(res, { mind: 'voice', now: f.store.now() });

test('bench: the current fact wins over the replaced one and over a guess', (t) => {
  const f = fixture(t);
  const res = recall(f, 'where do I live');
  const ids = idsOf(res);
  assert.equal(ids[0], f.ids.berlin, `top was ${ids[0]}`);
  assert.ok(!ids.includes(f.ids.lahore), 'replaced fact not returned for a present-tense question');
  // The guess on the same subject stayed a candidate and never ranks above the fact.
  assert.equal(f.store.getMemory(f.ids.guessCity).status, 'candidate');
  assert.equal(f.store.getMemory(f.ids.berlin).status, 'active');
  const guessAt = ids.indexOf(f.ids.guessCity);
  assert.ok(guessAt === -1 || guessAt > 0);
});

test('bench: the replaced fact has valid_to = when the new one started', (t) => {
  const f = fixture(t);
  const old = f.store.getMemory(f.ids.lahore);
  assert.equal(old.status, 'superseded');
  assert.equal(old.valid_to, T0 + 2 * DAY);
  assert.equal(old.superseded_by, f.ids.berlin);
  assert.equal(f.store.getMemory(f.ids.berlin).valid_to, null);
});

test('bench: a history question returns the old fact, marked as no longer true', (t) => {
  const f = fixture(t);
  const res = recall(f, 'where did I live before');
  assert.equal(res.history, true);
  const ids = idsOf(res);
  assert.ok(ids.includes(f.ids.lahore), `ids ${ids}`);
  assert.ok(ids.includes(f.ids.berlin));
  const old = res.items.find((i) => i.id === f.ids.lahore);
  assert.equal(old.expired, true);
  assert.equal(old.validity, 'replaced');
  const out = text(f, res);
  assert.match(out, /NO LONGER TRUE \(was true until 3 Nov 2026\)\] I live in Lahore/);
  assert.doesNotMatch(out, /NO LONGER TRUE[^\]]*\] I live in Berlin/);
});

test('bench: an expired fact comes back marked "was true until", never as today\'s truth', (t) => {
  const f = fixture(t);
  const res = recall(f, 'which hotel am I staying at');
  assert.equal(idsOf(res)[0], f.ids.hotel);
  const hit = res.items[0];
  assert.equal(hit.validity, 'expired');
  assert.equal(hit.expired, true);
  assert.match(text(f, res), /NO LONGER TRUE \(was true until 6 Nov 2026\)\] I am staying at the Hilton/);
  // The always-loaded card does not list it as a current fact.
  const card = f.ctx.stateCard({ mind: 'hermes', now: f.store.now() }).text;
  assert.doesNotMatch(card, /Hilton/);
  // Before the end date it was a plain current fact.
  f.at(T0 + 4 * DAY);
  const before = recall(f, 'which hotel am I staying at', { now: T0 + 4 * DAY });
  assert.equal(before.items[0].expired, false);
  assert.doesNotMatch(text(f, before), /NO LONGER TRUE/);
});

test('bench: a guess is never stated as fact', (t) => {
  const f = fixture(t);
  const res = recall(f, 'does he prefer tea or coffee');
  const out = text(f, res);
  for (const it of res.items.filter((i) => i.kind === 'memory')) {
    const m = f.store.getMemory(it.id);
    if (m.source === 'inferred') {
      assert.equal(it.tentative, true);
      assert.match(out, new RegExp(`\\(maybe\\) ${m.text_original}`));
    }
  }
  // The guess is in the result (it is about tea), with the stated coffee fact.
  const ids = idsOf(res);
  assert.ok(ids.includes(f.ids.guessTea), `ids ${ids}`);
  assert.ok(ids.includes(f.ids.coffee), `ids ${ids}`);
  assert.match(out, /\(maybe\) Seems to prefer green tea/);
  assert.match(out, /\] I drink black coffee every morning/);
  // A plain question about the routine gets the fact first.
  assert.equal(idsOf(recall(f, 'what do I drink every morning'))[0], f.ids.coffee);
});

test('bench: entity-linked memories rank first, look-alikes do not link', (t) => {
  const f = fixture(t);
  const res = recall(f, 'what music does Sara like');
  const ids = idsOf(res);
  assert.equal(ids[0], f.ids.saraMusic, `ids ${ids}`);
  const linked = new Set([f.ids.saraJob, f.ids.saraMusic, f.ids.gift]);
  // Every Sara-linked memory that came back is above every unlinked one.
  const firstUnlinked = ids.findIndex((id) => !linked.has(id));
  const lastLinked = Math.max(...ids.map((id, i) => (linked.has(id) ? i : -1)));
  assert.ok(firstUnlinked === -1 || lastLinked < firstUnlinked, `ids ${ids}`);
  // "Sarah Connor" and Ali's jazz night are not linked to Sara.
  const sara = f.store.findEntity('Sara');
  const saraIds = f.store.entityMemories(sara.id).map((m) => m.id);
  assert.ok(!saraIds.includes(f.ids.sarah));
  assert.ok(!saraIds.includes(f.ids.aliJazz));
  assert.equal(res.items.find((i) => i.id === f.ids.saraMusic).entity, 'subject');
});

test('bench: an alias in the question finds the entity\'s memories', (t) => {
  const f = fixture(t);
  const res = recall(f, 'what does my sister do for work');
  assert.equal(idsOf(res)[0], f.ids.saraJob, `ids ${idsOf(res)}`);
});

test('bench: a name in a new memory links it to the entity (mention)', (t) => {
  const f = fixture(t);
  const sara = f.store.findEntity('sara');
  const links = f.store.entityMemories(sara.id);
  const gift = links.find((m) => m.id === f.ids.gift);
  assert.ok(gift);
  assert.equal(gift.link_role, 'mention');
  assert.equal(links.find((m) => m.id === f.ids.saraMusic).link_role, 'subject');
});

test('bench: a detail that was never said is not FOUND', (t) => {
  const f = fixture(t);
  const res = recall(f, 'what car does Sara drive');
  assert.notEqual(res.status, 'FOUND');
  assert.doesNotMatch(text(f, res), /MEMORY SEARCH: FOUND/);
});

test('bench: unrelated look-alike content does not beat the real fact', (t) => {
  const f = fixture(t);
  // "doctor" also appears in the appointment; the question is about Sara.
  const res = recall(f, 'is Sara a doctor');
  assert.equal(res.status, 'FOUND');
  assert.equal(idsOf(res)[0], f.ids.saraJob);
  const proj = recall(f, 'what is Nemesis');
  assert.equal(idsOf(proj)[0], f.ids.project);
});

test('bench: a proactive recall never brings up an expired or replaced fact', (t) => {
  const f = fixture(t);
  for (const q of ['hilton hotel dubai', 'live in lahore']) {
    const res = recall(f, q, { purpose: 'proactive' });
    for (const it of res.items) assert.equal(it.expired, false, q);
  }
});
