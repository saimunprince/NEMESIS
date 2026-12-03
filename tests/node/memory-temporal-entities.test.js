'use strict';

// Memory 2.0 (schema v4): temporal facts, entities and their links, the time
// words remember() reads, export/import of entities, and the two new IPC
// channels. Runs the real store on node:sqlite (_memory-sqlite-shim.js).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { ShimDatabase } = require('./_memory-sqlite-shim');
const { openMemoryDb, closeMemoryDb, dbPath } = require('../../electron/services/memory/db');
const { MIGRATIONS, SCHEMA_VERSION } = require('../../electron/services/memory/schema');
const { MemoryStore, entityKindOf, validity } = require('../../electron/services/memory/store');
const { MemorySearch, isHistoryQuestion } = require('../../electron/services/memory/search');
const { parseFactTime } = require('../../electron/services/memory/timefmt');

const DAY = 24 * 60 * 60 * 1000;
const T0 = new Date(2026, 10, 10, 12, 0, 0).getTime();
const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-mem-v4-'));

function freshStore(t, start = T0) {
  const { db } = openMemoryDb(tmpDir(), { driver: ShimDatabase });
  let clock = start;
  const store = new MemoryStore(db, { now: () => clock });
  store.setClock = (ms) => { clock = ms; };
  t.after(() => closeMemoryDb(db));
  return store;
}
const said = (store, text, extra = {}) => store.addMemory({ text, type: 'other', origin: 'stated', ...extra });

// ── schema v4 ───────────────────────────────────────────────────────────────

test('v4 is additive: no drop, rename or delete', () => {
  assert.equal(SCHEMA_VERSION, 4);
  const src = String(MIGRATIONS[3]);
  assert.doesNotMatch(src, /\b(drop|rename)\b|delete from/i);
});

test('v3 file upgrades to v4: backup made, role column added, superseded rows get valid_to', (t) => {
  const dir = tmpDir();
  const v3 = openMemoryDb(dir, { driver: ShimDatabase, migrations: MIGRATIONS.slice(0, 3) });
  const old = new MemoryStore(v3.db, { now: () => T0 });
  // v3 code wrote links without a role; write them the same way here.
  const a = old.addMemory({ text: 'Works at Acme', type: 'identity', origin: 'stated' }).id;
  v3.db.prepare("insert into entities(uid, canonical_name, type, created_at) values ('e_acme', 'Acme', 'org', 1)").run();
  v3.db.prepare("insert into entity_aliases(entity_id, alias_fold, alias_skel) values (1, 'acme', 'km')").run();
  v3.db.prepare('insert into memory_entities(memory_id, entity_id) values (?, 1)').run(a);
  v3.db.prepare("update memories set status = 'superseded', valid_to = null, updated_at = ? where id = ?").run(T0 + 5, a);
  closeMemoryDb(v3.db);

  const up = openMemoryDb(dir, { driver: ShimDatabase });
  t.after(() => closeMemoryDb(up.db));
  assert.deepEqual(up.migrated, { from: 3, to: 4, applied: 1 });
  assert.ok(up.preMigrationBackup && up.preMigrationBackup.startsWith(`${dbPath(dir)}.bak-v3`));
  assert.ok(fs.existsSync(up.preMigrationBackup));
  const cols = up.db.prepare('pragma table_info(memory_entities)').all().map((c) => c.name);
  assert.ok(cols.includes('role'));
  const row = up.db.prepare('select valid_to from memories where id = ?').get(a);
  assert.equal(row.valid_to, T0 + 5);
  // The old link survives with no role and reads as a mention.
  const store = new MemoryStore(up.db, { now: () => T0 });
  const acme = store.findEntity('acme');
  assert.equal(acme.kind, 'org');
  assert.deepEqual(store.entityHits([acme.id]), [{ id: a, role: 'mention' }]);
});

// ── time words ──────────────────────────────────────────────────────────────

test('parseFactTime reads a small set of forms and nothing else', () => {
  const now = T0;
  assert.equal(parseFactTime(T0 - DAY, now), T0 - DAY);
  assert.equal(parseFactTime('today', now), now);
  assert.equal(parseFactTime('3 days ago', now), now - 3 * DAY);
  assert.equal(parseFactTime('in 2 weeks', now), now + 14 * DAY);
  assert.equal(parseFactTime('+1w', now), now + 7 * DAY);
  assert.equal(parseFactTime('next month', now), now + 30 * DAY);
  assert.equal(parseFactTime('last year', now), now - 365 * DAY);
  assert.equal(parseFactTime('2026-12-01', now), new Date(2026, 11, 1).getTime());
  assert.equal(parseFactTime('2026-12-01 10:30', now), new Date(2026, 11, 1, 10, 30).getTime());
  assert.equal(parseFactTime('2026-12-01T10:30:00Z', now), Date.UTC(2026, 11, 1, 10, 30));
  assert.equal(parseFactTime('yesterday', now), new Date(2026, 10, 9).getTime());
  for (const bad of ['', 'soon', 'a while ago', 'next tuesday-ish', '2026-02-31', '2026-13-01', 5, 'kal']) {
    assert.equal(parseFactTime(bad, now), null, String(bad));
  }
});

test('history questions are spotted; present-tense ones are not', () => {
  for (const q of ['where did I use to live', 'where did I live before', 'pehle kahan rehta tha', 'what was true until May']) {
    assert.equal(isHistoryQuestion(q), true, q);
  }
  assert.equal(isHistoryQuestion('', 'where did he work previously'), true);
  assert.equal(isHistoryQuestion('where do I live'), false);
  assert.equal(isHistoryQuestion('what does Sara like'), false);
});

// ── temporal facts ──────────────────────────────────────────────────────────

test('validity: current, expired, upcoming, replaced', (t) => {
  const store = freshStore(t);
  const now = store.now();
  const cur = store.getMemory(said(store, 'Has a cat').id);
  const exp = store.getMemory(said(store, 'Visiting Rome', { validTo: now + DAY }).id);
  const up = store.getMemory(said(store, 'Starts the new job', { validFrom: now + 3 * DAY }).id);
  assert.equal(validity(cur, now), 'current');
  assert.equal(validity(exp, now), 'current');
  assert.equal(validity(exp, now + 2 * DAY), 'expired');
  assert.equal(validity(up, now), 'upcoming');
  assert.equal(validity({ ...cur, status: 'superseded' }, now), 'replaced');
});

test('a fact that is already over is history: it does not replace the current one', (t) => {
  const store = freshStore(t);
  const now = store.now();
  const cur = said(store, 'I live in Lahore', { type: 'identity', subjectKey: 'city' }).id;
  const old = said(store, 'I lived in Karachi', { type: 'identity', subjectKey: 'city', validTo: now - 365 * DAY });
  assert.equal(old.superseded, undefined);
  assert.equal(old.contradicts, undefined);
  assert.equal(store.getMemory(cur).status, 'active');
  const m = store.getMemory(old.id);
  assert.equal(m.status, 'active');
  assert.equal(m.valid_from, null); // the start is unknown, not "now"
  assert.equal(validity(m, now), 'expired');
});

test('supersede() ends the old fact at the new one\'s start, never later than its own end', (t) => {
  const store = freshStore(t);
  const now = store.now();
  const a = said(store, 'Works at Acme', { type: 'identity' }).id;
  const b = store.supersede(a, { text: 'Works at Globex', origin: 'stated', validFrom: now - 2 * DAY }).id;
  assert.equal(store.getMemory(a).valid_to, now - 2 * DAY);
  const trip = said(store, 'In Dubai for work', { validTo: now - DAY }).id;
  store.supersede(trip, { text: 'Back home from Dubai', origin: 'stated' });
  assert.equal(store.getMemory(trip).valid_to, now - DAY);
  assert.ok(b);
});

test('updateMemory sets and clears valid_to', (t) => {
  const store = freshStore(t);
  const id = said(store, 'Training for a marathon').id;
  store.updateMemory(id, { validTo: T0 + DAY });
  assert.equal(store.getMemory(id).valid_to, T0 + DAY);
  store.updateMemory(id, { validTo: null });
  assert.equal(store.getMemory(id).valid_to, null);
  store.updateMemory(id, { text: 'Training for a half marathon' });
  assert.equal(store.getMemory(id).valid_to, null);
});

// ── entities ────────────────────────────────────────────────────────────────

test('entity kinds are normalised; unknown kinds become thing', () => {
  assert.equal(entityKindOf('Person'), 'person');
  assert.equal(entityKindOf('company'), 'org');
  assert.equal(entityKindOf('city'), 'place');
  assert.equal(entityKindOf('other'), 'thing');
  assert.equal(entityKindOf('spaceship'), 'thing');
  assert.equal(entityKindOf('', 'person'), 'person');
});

test('subject link wins over mention; mentions need an exact name, 3+ letters', (t) => {
  const store = freshStore(t);
  const a = said(store, 'Ali runs a restaurant', { entities: [{ name: 'Ali', kind: 'person', role: 'subject' }] }).id;
  const b = said(store, 'Lunch with Ali on Friday').id;
  const c = said(store, 'Alina called about the invoice').id; // look-alike, not the same name
  const ali = store.findEntity('Ali');
  const links = store.entityMemories(ali.id);
  assert.deepEqual(links.map((m) => [m.id, m.link_role]).sort(), [[a, 'subject'], [b, 'mention']].sort());
  assert.ok(!links.some((m) => m.id === c));
  // Saying it again "about" Ali upgrades the mention to subject.
  store.addMemory({ text: 'Lunch with Ali on Friday', origin: 'stated', type: 'other', entities: [{ name: 'Ali', role: 'subject' }] });
  assert.equal(store.entityMemories(ali.id).find((m) => m.id === b).link_role, 'subject');
  // Two-letter names never link by mention.
  said(store, 'Jo is a friend', { entities: [{ name: 'Jo', role: 'subject' }] });
  const later = said(store, 'Jo and Ali went hiking').id;
  const jo = store.findEntity('jo');
  assert.ok(!store.entityMemories(jo.id).some((m) => m.id === later));
});

test('multi-word names and aliases link, and the entity name joins the search text', (t) => {
  const store = freshStore(t);
  said(store, 'Mother is a teacher', { entities: [{ name: 'Mother', aliases: ['Ammi', 'Sara Khan'], kind: 'person', role: 'subject' }] });
  const id = said(store, 'Sara Khan sent a parcel').id;
  const ent = store.findEntity('ammi');
  assert.ok(store.entityMemories(ent.id).some((m) => m.id === id));
  // Asking about "Mother" finds the parcel memory via the entity (linked by "Sara Khan").
  const res = new MemorySearch(store).recall({ query: 'parcel from mother', kinds: ['memory'] });
  assert.equal(res.items[0].id, id);
  assert.equal(res.items[0].entity, 'mention');
  // "Ammi" folds to a common word ("ami" = I), so it alone never links a memory.
  const plain = said(store, 'ami chai khai').id;
  assert.ok(!store.entityMemories(ent.id).some((m) => m.id === plain));
});

test('listEntities counts live memories; entityMemories hides expired unless asked', (t) => {
  const store = freshStore(t);
  const now = store.now();
  said(store, 'Nova is the voice project', { entities: [{ name: 'Nova', kind: 'project', role: 'subject' }] });
  said(store, 'Nova demo was on Monday', { validTo: now - DAY });
  const gone = said(store, 'Nova used the old engine').id;
  store.forgetMemory(gone);
  const list = store.listEntities();
  const nova = list.find((e) => e.name === 'Nova');
  assert.equal(nova.kind, 'project');
  assert.equal(nova.memoryCount, 2); // the forgotten one does not count
  assert.deepEqual(store.listEntities({ kind: 'person' }), []);
  assert.equal(store.entityMemories(nova.id).length, 1);
  assert.equal(store.entityMemories(nova.id, { includePast: true }).length, 2);
});

test('export carries entities and times; import restores links into a fresh store', (t) => {
  const a = freshStore(t);
  const now = a.now();
  said(a, 'Sara likes jazz', { entities: [{ name: 'Sara', kind: 'person', aliases: ['my sister'], role: 'subject' }] });
  said(a, 'Gift for Sara bought');
  said(a, 'Staying in Rome', { validTo: now - DAY });
  const data = JSON.parse(JSON.stringify(a.exportAll()));
  assert.equal(data.entities.length, 1);
  assert.equal(data.entities[0].kind, 'person');
  assert.deepEqual(data.entities[0].links.map((l) => l.role).sort(), ['mention', 'subject']);

  const b = freshStore(t);
  const res = b.importAll(data);
  assert.equal(res.ok, true);
  const sara = b.findEntity('my sister');
  assert.ok(sara);
  assert.deepEqual(b.entityMemories(sara.id).map((m) => m.link_role).sort(), ['mention', 'subject']);
  const rome = b.listMemories().find((m) => m.text_original === 'Staying in Rome');
  assert.equal(rome.valid_to, now - DAY);

  // An export without `entities` (older app) still imports.
  delete data.entities;
  const c = freshStore(t);
  assert.equal(c.importAll(data).ok, true);
  assert.equal(c.listEntities().length, 0);
});

// ── service.remember (about, time words) ────────────────────────────────────

let driverLoads = true;
try { require('better-sqlite3'); } catch { driverLoads = false; }
const needsDriver = { skip: !driverLoads && 'better-sqlite3 does not load in this Node' };

function service(t) {
  const { MemoryService } = require('../../electron/services/memory/service');
  const dir = tmpDir();
  const svc = new MemoryService({ baseDir: dir, now: () => T0 });
  assert.equal(svc.init().ok, true, svc.reason);
  t.after(() => svc.shutdown());
  return svc;
}

test('remember: about links a subject entity of the given kind; time words are read', needsDriver, (t) => {
  const svc = service(t);
  const r = svc.remember({ text: 'Nemesis ships the beta in December', about: 'Nemesis', aboutKind: 'project', source: 'user', validTo: '2026-12-31' });
  assert.equal(r.ok, true, r.message);
  const m = svc.store.getMemory(r.id);
  assert.equal(m.valid_to, new Date(2026, 11, 31).getTime());
  const ents = svc.listEntities();
  assert.equal(ents.items[0].name, 'Nemesis');
  assert.equal(ents.items[0].kind, 'project');
  const detail = svc.entityDetail({ name: 'nemesis' });
  assert.equal(detail.ok, true);
  assert.equal(detail.items[0].link_role, 'subject');
  assert.equal(svc.entityDetail({ id: 9999 }).reason, 'not_found');

  // Default kind stays person (as before v4).
  svc.remember({ text: 'Ali likes chess', about: 'Ali', source: 'user' });
  assert.equal(svc.listEntities({ kind: 'person' }).items[0].name, 'Ali');

  // Already over: saved, and the reply says so.
  const past = svc.remember({ text: 'Was in Rome for a week', source: 'user', validFrom: '2026-10-01', validTo: '2026-10-08' });
  assert.equal(past.ok, true);
  assert.equal(past.validity, 'expired');
});

test('remember: an unreadable or backwards time is refused with a clear message', needsDriver, (t) => {
  const svc = service(t);
  const bad = svc.remember({ text: 'Has a gym membership', source: 'user', validTo: 'sometime soon' });
  assert.equal(bad.ok, false);
  assert.equal(bad.reason, 'bad_time');
  assert.match(bad.message, /2026-12-01/);
  const back = svc.remember({ text: 'Has a gym membership', source: 'user', validFrom: '2026-12-10', validTo: '2026-12-01' });
  assert.equal(back.reason, 'bad_time');
  assert.equal(svc.store.listMemories().length, 0);
});

// ── IPC: memory:entities, memory:entity ─────────────────────────────────────

test('IPC: memory:entities and memory:entity pass clean arguments to the service', async () => {
  const { invoke } = require('./_ipc-electron-stub');
  const { registerMemoryHandlers } = require('../../electron/main/ipc/memory-handlers');
  const calls = [];
  const svc = {
    on() {},
    listEntities(f) { calls.push(['list', f]); return { ok: true, items: [] }; },
    entityDetail(f) { calls.push(['one', f]); return { ok: true, entity: { id: 1 }, items: [] }; },
  };
  registerMemoryHandlers({ getMemoryService: () => svc });
  assert.deepEqual(await invoke('memory:entities', { kind: 'person', limit: '5' }), { ok: true, items: [] });
  await invoke('memory:entity', { id: '7', includePast: 'yes', name: 42 });
  await invoke('memory:entity', { name: 'x'.repeat(200), includePast: true });
  await invoke('memory:entities', null);
  assert.deepEqual(calls[0], ['list', { kind: 'person', limit: 5 }]);
  assert.deepEqual(calls[1], ['one', { id: 7, name: undefined, includePast: false, limit: undefined }]);
  assert.equal(calls[2][1].name.length, 80);
  assert.equal(calls[2][1].includePast, true);
  assert.deepEqual(calls[3], ['list', { kind: undefined, limit: undefined }]);
});
