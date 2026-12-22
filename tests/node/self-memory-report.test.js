'use strict';

// SW-03 (docs/SELF_AWARENESS_PLAN.md): the memory report. Runs the real memory store on
// node:sqlite (_memory-sqlite-shim.js) with a clock the test moves; the switches, the access
// check and the memory hand-in are fakes.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { ShimDatabase } = require('./_memory-sqlite-shim');
const { openMemoryDb, closeMemoryDb } = require('../../electron/services/memory/db');
const { MemoryStore } = require('../../electron/services/memory/store');
const { MEMORY_TYPES, MEMORY_SOURCES } = require('../../electron/services/memory/config');
const { createMemoryReport, SWITCHES, THRESHOLDS } = require('../../electron/services/self/memory-report');

const DAY = 24 * 60 * 60 * 1000;
const START = Date.UTC(2026, 0, 1);
const ON = { 'self.enabled': true, 'self.memoryReport': true };

function fresh(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-self-mem-'));
  const { db } = openMemoryDb(dir, { driver: ShimDatabase });
  const clock = { at: START };
  const store = new MemoryStore(db, { now: () => clock.at });
  t.after(() => { closeMemoryDb(db); fs.rmSync(dir, { recursive: true, force: true }); });
  return { store, clock, days: (n) => { clock.at += n * DAY; return clock.at; } };
}

/** A report over `store`, everything on and allowed unless the test says otherwise. */
function reportOver(ctx, over = {}) {
  const warnings = [];
  const made = createMemoryReport({
    getConfig: (key) => ON[key],
    access: () => true,
    getMemory: () => ctx.store,
    now: () => ctx.clock.at,
    log: { warn: (line) => warnings.push(line) },
    ...over,
  });
  made.warnings = warnings;
  return made;
}

const said = (text, extra = {}) => ({ text, type: 'preference', origin: 'stated', ...extra });
const guess = (text, extra = {}) => ({ text, type: 'preference', origin: 'inferred', ...extra });
const add = (store, input) => {
  const made = store.addMemory(input);
  assert.equal(made.ok, true, `setup: ${made.reason}`);
  return made.id;
};

/** Everything in the database that a report could have changed. */
function fingerprint(store) {
  const tables = ['memories', 'memory_events', 'meta', 'access_log', 'memory_evidence', 'tombstones', 'intentions', 'jobs'];
  return JSON.stringify(tables.map((name) => store.db.prepare(`select * from ${name} order by 1`).all()));
}

// ── the switches ────────────────────────────────────────────────────────────

test('the switch names are the plan\'s', () => {
  assert.deepEqual({ ...SWITCHES }, { master: 'self.enabled', own: 'self.memoryReport' });
});

test('off unless both switches are exactly true, and then nothing is read at all', (t) => {
  const ctx = fresh(t);
  add(ctx.store, said('I like tea'));
  const cases = [
    {},
    { 'self.enabled': true },
    { 'self.memoryReport': true },
    { 'self.enabled': 'true', 'self.memoryReport': true },
    { 'self.enabled': true, 'self.memoryReport': 1 },
    { 'self.enabled': false, 'self.memoryReport': true },
  ];
  for (const cfg of cases) {
    let touched = 0;
    const r = reportOver(ctx, {
      getConfig: (key) => cfg[key],
      access: () => { touched += 1; return true; },
      getMemory: () => { touched += 1; return ctx.store; },
      getConversation: () => { touched += 1; return { turns: 3 }; },
    });
    const out = r.report();
    assert.equal(out.ok, false, JSON.stringify(cfg));
    assert.equal(out.reason, 'off');
    for (const name of ['memory', 'counts', 'pinned', 'lowConfidence', 'stale', 'conflicts', 'terms']) {
      assert.deepEqual(out[name], { at: START, ok: false, reason: 'off' }, name);
    }
    for (const call of [r.state, r.counts, r.pinned, r.lowConfidence, r.staleCandidates, r.conflictCandidates, r.describeTerms]) {
      assert.deepEqual(call(), { at: START, ok: false, reason: 'off' });
    }
    assert.equal(touched, 0, 'no dependency is called while off');
  }
});

test('no config getter means off; a getter that throws means off', (t) => {
  const ctx = fresh(t);
  assert.equal(reportOver(ctx, { getConfig: null }).report().reason, 'off');
  const r = reportOver(ctx, { getConfig: () => { throw new Error('config gone'); } });
  assert.equal(r.report().reason, 'off');
  assert.equal(createMemoryReport().report().reason, 'off');
});

// ── People and whose memory ─────────────────────────────────────────────────

test('without an access check or a memory hand-in the answer is not_wired, never somebody\'s memory', (t) => {
  const ctx = fresh(t);
  assert.equal(reportOver(ctx, { access: null }).report().reason, 'not_wired');
  assert.equal(reportOver(ctx, { getMemory: null }).report().reason, 'not_wired');
});

test('a person who is not Owner or Admin gets not_allowed and the memory is not opened', (t) => {
  const ctx = fresh(t);
  for (const answer of [false, null, undefined, { ok: false, reason: 'member' }, 'yes', 1]) {
    let opened = 0;
    const out = reportOver(ctx, { access: () => answer, getMemory: () => { opened += 1; return ctx.store; } }).report();
    assert.equal(out.ok, false);
    assert.equal(out.reason, 'not_allowed', String(answer));
    assert.equal(out.counts.reason, 'not_allowed');
    assert.equal(out.terms.reason, 'not_allowed');
    assert.equal(opened, 0);
  }
  const thrown = reportOver(ctx, { access: () => { throw new Error('identity closed'); } });
  assert.equal(thrown.report().reason, 'not_allowed');
  assert.equal(reportOver(ctx, { access: () => ({ ok: true }) }).report().ok, true);
});

test('the memory scope\'s refusal is passed on with its own reason', (t) => {
  const ctx = fresh(t);
  for (const code of ['unknown_person', 'no_consent', 'not_private', 'unavailable']) {
    const out = reportOver(ctx, { getMemory: () => ({ ok: false, code, message: 'a sentence' }) }).report();
    assert.equal(out.ok, false);
    assert.equal(out.reason, code);
    assert.equal(out.stale.reason, code);
    assert.equal(JSON.stringify(out).includes('a sentence'), false);
  }
});

test('only the memory that was handed in is read: one person\'s report has nothing of another\'s', (t) => {
  const owner = fresh(t);
  const guest = fresh(t);
  add(owner.store, said('The owner lives in Dhaka', { type: 'identity' }));
  add(owner.store, said('The owner likes black coffee'));
  add(guest.store, said('The guest likes green tea'));
  const out = reportOver(guest, { getMemory: () => ({ ok: true, store: { ensure: () => true, store: guest.store } }) }).report({ limit: 100 });
  assert.equal(out.ok, true);
  assert.equal(out.counts.totals.live, 1);
  assert.equal(JSON.stringify(out).includes('owner'), false);
});

// ── memory off and paused ───────────────────────────────────────────────────

test('memory off: every part says memory_off with the service\'s reason, and no number is given', (t) => {
  const ctx = fresh(t);
  const forms = [
    [() => ({ ensure: () => false, reason: 'disabled', store: ctx.store }), 'disabled'],
    [() => ({ ensure: () => false, reason: 'signed_out' }), 'signed_out'],
    [() => null, 'unavailable'],
    [() => ({ ensure: () => true, store: null }), 'unavailable'],
    [() => ({ ok: false, reason: 'corrupt' }), 'corrupt'],
  ];
  for (const [getMemory, detail] of forms) {
    const out = reportOver(ctx, { getMemory }).report();
    assert.equal(out.ok, false);
    assert.equal(out.reason, 'memory_off');
    assert.equal(out.detail, detail);
    assert.deepEqual(out.counts, { at: START, ok: false, reason: 'memory_off', detail });
    assert.equal('totals' in out.counts, false);
    assert.equal(out.terms.ok, true);
    assert.equal(out.terms.longTerm.state, 'off');
    assert.equal(out.terms.longTerm.stored, null);
    assert.equal(out.terms.longTerm.storedReason, 'memory_off');
  }
});

test('a hand-in that throws is an error, logged without the secret in it', (t) => {
  const ctx = fresh(t);
  const r = reportOver(ctx, { getMemory: () => { throw new Error('open failed token=abcd1234efgh5678'); } });
  const out = r.report();
  assert.equal(out.reason, 'error');
  assert.equal(r.warnings.length, 1);
  assert.equal(r.warnings[0].includes('abcd1234efgh5678'), false);
});

test('paused: counts are given, the words of a memory are not', (t) => {
  const ctx = fresh(t);
  add(ctx.store, guess('Maybe prefers dark mode', { confidence: 0.4 }));
  ctx.store.setPaused(true);
  const out = reportOver(ctx).report();
  assert.equal(out.ok, true);
  assert.deepEqual(out.memory, { at: START, ok: true, state: 'paused', paused: true });
  assert.equal(out.counts.totals.candidate, 1);
  assert.equal(out.lowConfidence.count, 1);
  assert.equal(out.lowConfidence.items[0].text, null);
  assert.equal(out.lowConfidence.items[0].textReason, 'paused');
  assert.equal(JSON.stringify(out).includes('dark mode'), false);
  assert.equal(out.terms.longTerm.state, 'paused');
  assert.match(out.terms.longTerm.note, /paused/);
});

// ── counts ──────────────────────────────────────────────────────────────────

test('an empty memory reports measured zeros and null dates', (t) => {
  const ctx = fresh(t);
  const out = reportOver(ctx).report();
  assert.equal(out.ok, true);
  assert.deepEqual(out.counts.totals, { live: 0, active: 0, candidate: 0, superseded: 0, retracted: 0 });
  assert.deepEqual(Object.keys(out.counts.byKind), MEMORY_TYPES);
  assert.deepEqual(Object.keys(out.counts.bySource), MEMORY_SOURCES);
  assert.equal(out.counts.byAge.oldestAt, null);
  assert.equal(out.counts.byAge.newestAt, null);
  assert.equal(out.pinned.count, 0);
  assert.deepEqual(out.stale.items, []);
  assert.deepEqual(out.conflicts.groups, []);
  assert.equal(out.terms.longTerm.stored, 0);
});

test('counts by kind, by source, by status and by age', (t) => {
  const ctx = fresh(t);
  const { store } = ctx;
  add(store, said('Lives in Dhaka', { type: 'identity' }));                 // day 0
  ctx.days(300);
  add(store, said('Works on the shop ERP', { type: 'project' }));           // day 300
  ctx.days(40);
  add(store, guess('Maybe likes cricket'));                                 // day 340
  add(store, { text: 'Imported: birthday is in March', type: 'event', origin: 'imported' });
  ctx.days(40);
  add(store, { text: 'Saved by a tool: uses a standing desk', type: 'other', origin: 'assistant_tool' });  // day 380
  ctx.days(15);
  const pinnedId = add(store, said('Always answer in Banglish', { type: 'instruction', pinned: true }));   // day 395
  const gone = add(store, said('Likes rain'));
  store.forgetMemory(gone);
  ctx.days(5);                                                              // now: day 400
  add(store, said('Favourite colour is blue', { subjectKey: 'favourite colour' }));
  add(store, said('Favourite colour is green', { subjectKey: 'favourite colour' }));  // supersedes blue

  const out = reportOver(ctx).report();
  assert.equal(out.ok, true);
  assert.deepEqual(out.counts.totals, { live: 7, active: 6, candidate: 1, superseded: 1, retracted: 1 });
  assert.deepEqual(out.counts.byKind, {
    identity: 1, preference: 2, relationship: 0, project: 1, routine: 0, event: 1, opinion: 0, instruction: 1, other: 1,
  });
  assert.deepEqual(out.counts.bySource, { user_said: 4, inferred: 1, imported: 1, tool: 1, legacy: 0 });
  assert.deepEqual(out.counts.byAge, {
    last7Days: 2,       // pinned (5 days), green (today)
    days8to30: 1,       // tool (20 days)
    days31to90: 2,      // guess, imported (60 days)
    days91to365: 1,     // project (100 days)
    olderThanYear: 1,   // identity (400 days)
    oldestAt: START,
    newestAt: ctx.clock.at,
  });
  const inGroups = ['last7Days', 'days8to30', 'days31to90', 'days91to365', 'olderThanYear'].reduce((n, k) => n + out.counts.byAge[k], 0);
  assert.equal(inGroups, out.counts.totals.live);
  assert.equal(out.pinned.count, 1);
  assert.equal(out.pinned.chars, 'Always answer in Banglish'.length);
  assert.deepEqual(out.pinned, { at: ctx.clock.at, ok: true, ...store.pinnedUsage() });
  assert.equal(store.getMemory(pinnedId).pinned, 1);
  assert.equal(out.terms.longTerm.stored, 7);
  assert.equal(out.terms.longTerm.state, 'on');
});

test('the single-part calls answer the same as the report\'s parts', (t) => {
  const ctx = fresh(t);
  add(ctx.store, said('I like tea', { subjectKey: 'drink' }));
  add(ctx.store, guess('Maybe likes coffee', { subjectKey: 'drink', confidence: 0.3 }));
  const r = reportOver(ctx);
  const out = r.report();
  assert.deepEqual(r.state(), out.memory);
  assert.deepEqual(r.counts(), out.counts);
  assert.deepEqual(r.pinned(), out.pinned);
  assert.deepEqual(r.lowConfidence(), out.lowConfidence);
  assert.deepEqual(r.staleCandidates(), out.stale);
  assert.deepEqual(r.conflictCandidates(), out.conflicts);
});

// ── low confidence ──────────────────────────────────────────────────────────

test('low confidence: at or below the threshold, weakest first, limit respected', (t) => {
  const ctx = fresh(t);
  const { store } = ctx;
  add(store, said('I like tea'));
  const a = add(store, guess('Maybe likes hiking', { confidence: 0.6 }));
  const b = add(store, guess('Maybe has a cat', { confidence: 0.3 }));
  add(store, guess('Probably works late', { confidence: 0.8 }));
  const r = reportOver(ctx);
  const out = r.lowConfidence();
  assert.equal(out.threshold, THRESHOLDS.lowConfidence);
  assert.equal(out.count, 2);
  assert.deepEqual(out.items.map((m) => m.id), [b, a]);
  assert.equal(out.items[0].confidence, 0.3);
  assert.equal(out.items[0].source, 'inferred');
  assert.equal(out.items[0].text, 'Maybe has a cat');
  const one = r.lowConfidence({ limit: 1 });
  assert.equal(one.count, 2);
  assert.equal(one.items.length, 1);
  assert.deepEqual(r.lowConfidence({ limit: 0 }).items, []);
  assert.equal(r.lowConfidence({ limit: 100000 }).items.length, 2);
});

// ── stale candidates ────────────────────────────────────────────────────────

test('stale: an unconfirmed guess idle for 90 days is listed; nothing else is', (t) => {
  const ctx = fresh(t);
  const { store } = ctx;
  const old = add(store, guess('Maybe likes jazz'));
  const firm = add(store, said('I like tea'));
  const confirmedLater = add(store, guess('Maybe likes cycling'));
  const usedLater = add(store, guess('Maybe wakes up early'));
  const repeatedLater = add(store, guess('Maybe reads at night'));
  const pinnedOld = add(store, guess('Maybe allergic to nuts', { status: 'active', pinned: true }));
  const ended = add(store, guess('Maybe in Dubai for the month', { validTo: START + 10 * DAY }));
  const forgotten = add(store, guess('Maybe plays chess'));

  ctx.days(60);
  store.markUsed([usedLater], 'voice', true);
  store.reinforce(repeatedLater, {});
  store.addMemory(said('Maybe likes cycling'));        // the user said it: confirmed
  store.forgetMemory(forgotten);
  ctx.days(31);                                        // day 91
  const recent = add(store, guess('Maybe likes tennis'));

  assert.equal(store.getMemory(confirmedLater).source, 'user_said');
  const r = reportOver(ctx);
  const out = r.staleCandidates();
  assert.equal(out.ok, true);
  assert.equal(out.rule, 'unconfirmed_guess_idle');
  assert.equal(out.days, 90);
  assert.equal(out.days, THRESHOLDS.staleDays);
  assert.equal(out.count, 1);
  assert.deepEqual(out.items.map((m) => m.id), [old]);
  assert.equal(out.items[0].idleDays, 91);
  assert.equal(out.items[0].lastUsedAt, null);
  assert.equal(out.items[0].text, 'Maybe likes jazz');
  for (const id of [firm, confirmedLater, usedLater, repeatedLater, pinnedOld, ended, forgotten, recent]) {
    assert.equal(out.items.some((m) => m.id === id), false, `memory ${id}`);
  }

  // 31 more days: the ones touched on day 60 are now idle for 62 days, still not stale.
  ctx.days(29);
  assert.deepEqual(r.staleCandidates().items.map((m) => m.id), [old]);
  ctx.days(2);                                         // day 122: 62 days after day 60... not yet 90
  assert.equal(r.staleCandidates().count, 1);
  ctx.days(30);                                        // day 152: 92 days after day 60
  assert.deepEqual(r.staleCandidates().items.map((m) => m.id).sort((x, y) => x - y), [old, usedLater, repeatedLater].sort((x, y) => x - y));
});

test('stale: exactly 90 days idle is not yet stale; the threshold can be set', (t) => {
  const ctx = fresh(t);
  const id = add(ctx.store, guess('Maybe likes jazz'));
  ctx.days(90);
  assert.equal(reportOver(ctx).staleCandidates().count, 0);
  ctx.clock.at += 1;
  assert.deepEqual(reportOver(ctx).staleCandidates().items.map((m) => m.id), [id]);
  const short = reportOver(ctx, { thresholds: { staleDays: 200 } });
  assert.equal(short.staleCandidates().count, 0);
  assert.equal(short.staleCandidates().days, 200);
  assert.equal(short.thresholds.staleDays, 200);
});

test('stale candidates are listed, never changed', (t) => {
  const ctx = fresh(t);
  add(ctx.store, guess('Maybe likes jazz'));
  ctx.days(200);
  const before = fingerprint(ctx.store);
  const r = reportOver(ctx);
  assert.equal(r.staleCandidates().count, 1);
  assert.equal(r.report().stale.count, 1);
  assert.equal(fingerprint(ctx.store), before);
});

// ── conflict candidates ─────────────────────────────────────────────────────

test('conflict: a guess beside a firm fact on the same subject', (t) => {
  const ctx = fresh(t);
  const { store } = ctx;
  const fact = add(store, said('Favourite colour is blue', { subjectKey: 'favourite colour' }));
  ctx.days(1);
  const made = store.addMemory(guess('Favourite colour may be red', { subjectKey: 'favourite colour' }));
  assert.deepEqual(made.contradicts, [fact]);
  add(store, said('I like tea', { subjectKey: 'drink' }));

  const out = reportOver(ctx).conflictCandidates();
  assert.equal(out.ok, true);
  assert.equal(out.count, 1);
  assert.equal(out.memories, 2);
  assert.equal(out.truncated, false);
  const [group] = out.groups;
  assert.equal(group.rule, 'same_subject_different_value');
  assert.equal(group.subjectKey, 'favourite_colour');
  assert.equal(group.scope, 'user');
  assert.equal(group.newestId, made.id);
  assert.deepEqual(group.items.map((m) => m.id), [fact, made.id]);
  assert.deepEqual(group.items.map((m) => m.text), ['Favourite colour is blue', 'Favourite colour may be red']);
  assert.deepEqual(group.items.map((m) => m.source), ['user_said', 'inferred']);
});

test('conflict: a newer firm fact that did not supersede the older one', (t) => {
  const ctx = fresh(t);
  const { store } = ctx;
  const older = add(store, said('Lives in Dhaka', { type: 'identity', subjectKey: 'home city' }));
  ctx.days(5);
  // An import never supersedes what is already there (store.js): it is kept beside it as a candidate.
  const newer = add(store, { text: 'Lives in Chattogram', type: 'identity', origin: 'stated', subjectKey: 'home city', _import: true });
  assert.equal(store.getMemory(older).status, 'active');
  assert.equal(store.getMemory(newer).status, 'candidate');
  assert.equal(reportOver(ctx).conflictCandidates().groups[0].rule, 'same_subject_different_value');

  // Upkeep later makes the candidate firm (consolidate.js, enough sessions) and the old one stays.
  store.db.prepare(`update memories set status = 'active' where id = ?`).run(newer);
  const out = reportOver(ctx).conflictCandidates();
  assert.equal(out.count, 1);
  assert.equal(out.groups[0].rule, 'newer_should_supersede');
  assert.equal(out.groups[0].newestId, newer);
  assert.deepEqual(out.groups[0].items.map((m) => m.id), [older, newer]);
});

test('no conflict: settled, ended, forgotten, other scope, other subject, no subject key', (t) => {
  const ctx = fresh(t);
  const { store } = ctx;
  // Settled by the store: the old one is superseded.
  add(store, said('Favourite colour is blue', { subjectKey: 'colour' }));
  add(store, said('Favourite colour is green', { subjectKey: 'colour' }));
  // History: a fact whose end has passed beside the present one.
  add(store, said('Lives in Dhaka', { type: 'identity', subjectKey: 'city' }));
  add(store, said('Lived in Sylhet', { type: 'identity', subjectKey: 'city', validTo: START - DAY, _import: true }));
  // Not yet true.
  add(store, said('Works at Acme', { type: 'identity', subjectKey: 'job' }));
  add(store, said('Works at Globex', { type: 'identity', subjectKey: 'job', validFrom: START + 30 * DAY, _import: true }));
  // Forgotten rival.
  add(store, said('Drinks tea', { subjectKey: 'drink' }));
  const rival = add(store, guess('Maybe drinks coffee', { subjectKey: 'drink' }));
  store.forgetMemory(rival);
  // Same key in another character's scope.
  add(store, said('Call me boss', { type: 'instruction', subjectKey: 'address', scope: 'user' }));
  add(store, said('Call me captain', { type: 'instruction', subjectKey: 'address', scope: 'character:nova', _import: true }));
  // No subject key: not checked.
  add(store, said('Likes mango'));
  add(store, said('Hates mango juice'));

  const out = reportOver(ctx).conflictCandidates();
  assert.equal(out.ok, true);
  assert.equal(out.count, 0);
  assert.equal(out.memories, 0);
  assert.deepEqual(out.groups, []);
  assert.deepEqual(out.rules, ['same_subject_different_value', 'newer_should_supersede']);
});

test('conflict: the count covers every group even when the list is cut short', (t) => {
  const ctx = fresh(t);
  for (const key of ['a subject', 'b subject', 'c subject']) {
    add(ctx.store, said(`The ${key} is one`, { subjectKey: key }));
    add(ctx.store, guess(`The ${key} may be two`, { subjectKey: key }));
  }
  const r = reportOver(ctx);
  const cut = r.conflictCandidates({ limit: 2 });
  assert.equal(cut.count, 3);
  assert.equal(cut.memories, 6);
  assert.equal(cut.groups.length, 2);
  assert.equal(r.conflictCandidates({ limit: 0 }).count, 3);
  assert.deepEqual(r.conflictCandidates({ limit: 0 }).groups, []);
});

// ── what a memory's words may show ──────────────────────────────────────────

test('a sensitive memory is counted and listed without its words', (t) => {
  const ctx = fresh(t);
  add(ctx.store, guess('Maybe has a health condition', { sensitivity: 'sensitive', confidence: 0.4 }));
  const out = reportOver(ctx).report();
  assert.equal(out.lowConfidence.count, 1);
  assert.equal(out.lowConfidence.items[0].text, null);
  assert.equal(out.lowConfidence.items[0].textReason, 'sensitive');
  assert.equal(JSON.stringify(out).includes('health'), false);
});

test('texts:false leaves every word out (for a stored snapshot)', (t) => {
  const ctx = fresh(t);
  add(ctx.store, said('Favourite colour is blue', { subjectKey: 'colour' }));
  add(ctx.store, guess('Favourite colour may be red', { subjectKey: 'colour', confidence: 0.4 }));
  ctx.days(120);
  const out = reportOver(ctx).report({ texts: false });
  assert.equal(out.ok, true);
  assert.equal(out.stale.count, 1);
  assert.equal(out.conflicts.count, 1);
  const items = [...out.lowConfidence.items, ...out.stale.items, ...out.conflicts.groups.flatMap((g) => g.items)];
  assert.ok(items.length >= 4);
  for (const m of items) {
    assert.equal(m.text, null);
    assert.equal(m.textReason, 'not_requested');
  }
  assert.equal(/Favourite|blue/.test(JSON.stringify(out)), false);
});

test('key-shaped strings never leave the report, and long text is cut', (t) => {
  const ctx = fresh(t);
  const { store } = ctx;
  const a = add(store, guess('Maybe uses a work account', { confidence: 0.2, subjectKey: 'account' }));
  const b = add(store, said('Uses a personal account', { subjectKey: 'account', _import: true }));
  const c = add(store, guess('Maybe writes long notes', { confidence: 0.1 }));
  // Put there by hand: the store's own secret filter would have removed these on save.
  const secrets = [
    'sk-ant-api03-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789',
    'ghp_AbCdEfGhIjKlMnOpQrStUvWxYz0123',
    'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcDEF123',
    'AIzaSyAbCdEfGhIjKlMnOpQrStUvWxYz01234',
  ];
  store.db.prepare('update memories set text_original = ? where id = ?').run(`key ${secrets[0]} and ${secrets[1]}`, a);
  store.db.prepare('update memories set text_original = ?, subject_key = subject_key where id = ?').run(`Bearer ${secrets[2]} password=hunter2secret ${secrets[3]}`, b);
  store.db.prepare('update memories set text_original = ? where id = ?').run('x'.repeat(5000), c);
  ctx.days(120);

  const out = reportOver(ctx).report({ limit: 100 });
  assert.equal(out.ok, true);
  const json = JSON.stringify(out);
  for (const secret of [...secrets, 'hunter2secret']) assert.equal(json.includes(secret), false, secret);
  assert.match(json, /<anthropic-key>/);
  assert.match(json, /<github-token>/);
  const long = out.lowConfidence.items.find((m) => m.id === c);
  assert.equal(long.text.length, 200);
  assert.equal(out.conflicts.groups.length, 1);
});

// ── read only ───────────────────────────────────────────────────────────────

test('every statement the report prepares is a select, and the database is unchanged', (t) => {
  const ctx = fresh(t);
  const { store } = ctx;
  add(store, said('Favourite colour is blue', { subjectKey: 'colour' }));
  add(store, guess('Favourite colour may be red', { subjectKey: 'colour', confidence: 0.3 }));
  add(store, said('Always answer in Banglish', { type: 'instruction', pinned: true }));
  ctx.days(200);

  const seen = [];
  const watched = {
    db: { prepare: (sql) => { seen.push(sql); return store.db.prepare(sql); } },
    isPaused: () => store.isPaused(),
    pinnedUsage: () => store.pinnedUsage(),
  };
  const before = fingerprint(store);
  const r = reportOver(ctx, { getMemory: () => watched, getConversation: () => ({ turns: 4 }) });
  const out = r.report({ limit: 100 });
  r.state(); r.counts(); r.pinned(); r.lowConfidence(); r.staleCandidates(); r.conflictCandidates(); r.describeTerms();
  assert.equal(out.ok, true);
  assert.equal(out.stale.count, 1);
  assert.equal(out.conflicts.count, 1);
  assert.ok(seen.length >= 8);
  for (const sql of seen) assert.match(sql, /^\s*select\b/i, sql);
  assert.equal(fingerprint(store), before);
});

test('the file has no statement that writes and calls no writing method of the store', () => {
  const file = path.join(__dirname, '..', '..', 'electron', 'services', 'self', 'memory-report.js');
  const code = fs.readFileSync(file, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
  assert.equal(/\b(insert\s+into|update\s+\w+\s+set|delete\s+from|drop\s+table|alter\s+table|create\s+table|replace\s+into|pragma)\b/i.test(code), false);
  assert.equal(/\.(run|exec|transaction|addMemory|updateMemory|setPinned|supersede|weaken|forgetMemory|reinforce|markUsed|setMeta|setPaused|audit|importAll)\s*\(/.test(code), false);
  assert.equal(/require\(['"](fs|child_process|electron|https?|net)['"]\)/.test(code), false);
});

test('a read that fails marks only its own part, and the report is not ok', (t) => {
  const ctx = fresh(t);
  add(ctx.store, guess('Maybe likes jazz', { confidence: 0.2 }));
  const broken = {
    db: ctx.store.db,
    isPaused: () => false,
    pinnedUsage: () => { throw new Error('pinned read failed'); },
  };
  const r = reportOver(ctx, { getMemory: () => broken });
  const out = r.report();
  assert.equal(out.ok, false);
  assert.equal(out.reason, 'error');
  assert.deepEqual(out.pinned, { at: START, ok: false, reason: 'error' });
  assert.equal(out.counts.ok, true);
  assert.equal(out.counts.totals.candidate, 1);
  assert.equal(out.lowConfidence.count, 1);
  assert.equal(r.warnings.length, 1);
});

// ── short-term and long-term ────────────────────────────────────────────────

test('the plain description: short-term, long-term, and "say there is no record"', (t) => {
  const ctx = fresh(t);
  add(ctx.store, said('I like tea'));
  const none = reportOver(ctx).report().terms;
  assert.equal(none.ok, true);
  assert.equal(none.shortTerm.turns, null);
  assert.equal(none.shortTerm.turnsReason, 'not_measured');
  assert.match(none.shortTerm.description, /this conversation/);
  assert.match(none.longTerm.description, /memory database/);
  assert.equal(none.longTerm.stored, 1);
  assert.ok(none.guidance.some((line) => /no record/.test(line) && /Do not guess/.test(line)));

  const counted = reportOver(ctx, { getConversation: () => ({ turns: 12 }) }).describeTerms();
  assert.equal(counted.shortTerm.turns, 12);
  assert.equal('turnsReason' in counted.shortTerm, false);
  // Asked alone, it has read no memory: the stored count is not known and says so.
  assert.equal(counted.longTerm.stored, null);
  assert.equal(counted.longTerm.storedReason, 'not_measured');
  assert.equal(counted.longTerm.state, 'unknown');

  for (const bad of [null, {}, { turns: -1 }, { turns: 2.5 }, { turns: '7' }]) {
    const out = reportOver(ctx, { getConversation: () => bad }).describeTerms();
    assert.equal(out.shortTerm.turns, null, JSON.stringify(bad));
    assert.equal(out.shortTerm.turnsReason, 'not_measured');
  }
  const thrown = reportOver(ctx, { getConversation: () => { throw new Error('no chat'); } }).describeTerms();
  assert.equal(thrown.shortTerm.turns, null);
  assert.equal(thrown.shortTerm.turnsReason, 'error');
});

test('nothing in the report claims feelings or consciousness', (t) => {
  const ctx = fresh(t);
  add(ctx.store, said('I like tea'));
  const text = JSON.stringify(reportOver(ctx).report().terms).toLowerCase();
  for (const word of ['feel', 'conscious', 'sentient', 'aware of myself', 'emotion']) assert.equal(text.includes(word), false, word);
});

test('the report is plain JSON and every part carries its time', (t) => {
  const ctx = fresh(t);
  add(ctx.store, said('Favourite colour is blue', { subjectKey: 'colour' }));
  add(ctx.store, guess('Favourite colour may be red', { subjectKey: 'colour', confidence: 0.3 }));
  ctx.days(100);
  const out = reportOver(ctx).report();
  assert.deepEqual(JSON.parse(JSON.stringify(out)), out);
  assert.equal(out.at, ctx.clock.at);
  for (const name of ['memory', 'counts', 'pinned', 'lowConfidence', 'stale', 'conflicts', 'terms']) {
    assert.equal(out[name].at, ctx.clock.at, name);
    assert.equal(out[name].ok, true, name);
  }
});

// ── review fixes (20 Dec 2026) ───────────────────────────────────────────────

test('a key that straddles the 200-character cut is redacted first: no part of it reaches the report', (t) => {
  const ctx = fresh(t);
  const { store } = ctx;
  // Built at run time. The cut at 200 falls inside each key.
  const google = `AIza${'SyA1234567890abcdef'}${'ghijklmnopqrstu'}`;
  const anthropic = `sk-ant-api03-${'ABCDEFGHIJKLMNOPQRSTUVWX'}${'0123456789'}`;
  const a = add(store, guess('Maybe keeps a key in a note', { confidence: 0.2 }));
  const b = add(store, guess('Maybe keeps another key', { confidence: 0.1 }));
  store.db.prepare('update memories set text_original = ? where id = ?').run(`${'n'.repeat(176)} ${google}`, a);
  store.db.prepare('update memories set text_original = ? where id = ?').run(`${'n'.repeat(184)} ${anthropic}`, b);

  const out = reportOver(ctx).lowConfidence({ limit: 5 });
  assert.equal(out.ok, true);
  const texts = Object.fromEntries(out.items.map((m) => [m.id, m.text]));
  // The old order (cut, then redact) left 'AIzaSyA1234567890abcdef' and 'sk-ant-api03-' in the text.
  for (const piece of [google.slice(0, 12), google.slice(0, 23), anthropic.slice(0, 13), 'AIza', 'sk-ant']) {
    assert.equal(JSON.stringify(out).includes(piece), false, piece);
  }
  assert.ok(texts[a].endsWith('<google-key>'), texts[a].slice(-30));
  assert.ok(texts[b].endsWith('<anthropic-key>'), texts[b].slice(-30));
  assert.ok(texts[a].length <= 200 && texts[b].length <= 200);
});

test('the shapes the log redaction does not know are taken out of a memory\'s words too', (t) => {
  const ctx = fresh(t);
  const { store } = ctx;
  const aws = `AKIA${'IOSFODNN7'}${'EXAMPLE'}`;
  const hex = `${'a3f91c0d7e5b4a2f'}${'8c6d1e0b9a7f5c3d'}`;
  const id = add(store, guess('Maybe has cloud keys', { confidence: 0.2 }));
  store.db.prepare('update memories set text_original = ? where id = ?').run(`aws ${aws} token ${hex} https://bob:S3cretPassWord@example.com/x my bank password is Hunter2!xyz`, id);
  const json = JSON.stringify(reportOver(ctx).lowConfidence({ limit: 5 }));
  for (const secret of [aws, hex, 'S3cretPassWord', 'Hunter2!xyz']) assert.equal(json.includes(secret), false, secret);
  assert.match(json, /<aws-key-id>/);
});

test('a number the row or the service does not have is null with a reason, never 0', (t) => {
  const ctx = fresh(t);
  add(ctx.store, guess('Maybe likes jazz', { confidence: 0.2 }));
  // A memory service that says nothing about its pinned limits.
  const partial = { db: ctx.store.db, isPaused: () => false, pinnedUsage: () => ({ count: 2 }) };
  const pinned = reportOver(ctx, { getMemory: () => partial }).report().pinned;
  assert.equal(pinned.ok, true);
  assert.equal(pinned.count, 2);
  assert.equal(pinned.max, null);
  assert.equal(pinned.maxChars, null);
  assert.equal(pinned.chars, null);
  assert.deepEqual(pinned.unread, { chars: 'not_measured', max: 'not_measured', maxChars: 'not_measured' });

  // A count that is not a number is an error of that part, not a count of zero.
  const odd = {
    db: { prepare: (sql) => ({ all: (...args) => (/count\(\*\) as n from memories where deleted = 0 and status in/.test(sql) && /confidence <= \?/.test(sql) && !/select id/.test(sql) ? [{ n: 'many' }] : ctx.store.db.prepare(sql).all(...args)) }) },
    isPaused: () => false,
    pinnedUsage: () => ({ count: 0, chars: 0, max: 5, maxChars: 100 }),
  };
  const r = reportOver(ctx, { getMemory: () => odd });
  const low = r.lowConfidence();
  assert.deepEqual({ ok: low.ok, reason: low.reason }, { ok: false, reason: 'error' });
  assert.equal('count' in low, false);
});
