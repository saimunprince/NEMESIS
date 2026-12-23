'use strict';

// Clean-room acceptance tests for electron/services/memory/schema.js (docs/cleanroom/memory.md, B1).
// Black-box: only the public exports and the resulting database are used. Runs on node:sqlite
// through the test shim (_memory-sqlite-shim.js).

const test = require('node:test');
const assert = require('node:assert/strict');

const { ShimDatabase } = require('./_memory-sqlite-shim');
const { MIGRATIONS, SCHEMA_VERSION, SchemaTooNewError, migrate, readVersion } = require('../../electron/services/memory/schema');

const fresh = (t) => {
  const db = new ShimDatabase(':memory:');
  t.after(() => db.close());
  return db;
};
const cols = (db, table) => db.prepare(`pragma table_info(${table})`).all();
const colNames = (db, table) => cols(db, table).map((c) => c.name);
const objects = (db, type) => db.prepare("select name from sqlite_master where type = ? and name not like 'sqlite_%' order by name").all(type).map((r) => r.name);

const TABLE_COLUMNS = {
  meta: ['key', 'value'],
  sessions: ['id', 'channel', 'character_id', 'title', 'started_at', 'last_turn_at', 'turn_count', 'digested_upto',
    'digest_attempts', 'external_content', 'ended_at'],
  turns: ['id', 'session_id', 'ts', 'speaker', 'channel', 'character_id', 'text', 'fold', 'skel', 'script', 'source_ref',
    'flags', 'created_at'],
  episodes: ['id', 'uid', 'session_id', 'channel', 'character_id', 'first_turn', 'last_turn', 'start_ts', 'end_ts', 'title',
    'summary_en', 'fold', 'skel', 'mood', 'salience', 'digest_version', 'created_at'],
  memories: ['id', 'uid', 'type', 'text_original', 'text_en', 'fold', 'skel', 'origin', 'trust_tier', 'confidence',
    'evidence_count', 'session_count', 'scope', 'sensitivity', 'status', 'pinned', 'triggers', 'event_start', 'event_end',
    'mentioned_at', 'recorded_at', 'valid_from', 'valid_to', 'superseded_by', 'sal_explicit', 'sal_future', 'sal_emotion',
    'sal_surprise', 'useful_count', 'last_used_at', 'content_hash', 'source_session', 'created_by', 'prompt_version',
    'updated_at', 'deleted', 'source', 'source_ref', 'subject_key'],
  memory_evidence: ['id', 'memory_id', 'turn_id', 'session_id', 'quote', 'created_at'],
  entities: ['id', 'uid', 'canonical_name', 'type', 'created_at'],
  entity_aliases: ['entity_id', 'alias_fold', 'alias_skel'],
  memory_entities: ['memory_id', 'entity_id', 'role'],
  intentions: ['id', 'uid', 'what', 'what_en', 'who_for', 'cue_type', 'cue_text', 'due_ts', 'expiry_ts', 'source_turn',
    'source_session', 'quote', 'confidence', 'status', 'created_by', 'character_id', 'scope', 'created_at', 'resolved_at',
    'last_surfaced_at', 'surfaced_count', 'content_hash'],
  character_events: ['id', 'ts', 'character_id', 'kind', 'text', 'meta', 'screen_derived', 'session_id', 'source_ref'],
  memory_events: ['id', 'ts', 'actor', 'op', 'target_kind', 'target_id', 'before', 'after', 'cause'],
  access_log: ['id', 'memory_id', 'ts', 'mind', 'useful'],
  tombstones: ['content_hash', 'created_at', 'note'],
  jobs: ['id', 'kind', 'payload', 'idempotency_key', 'state', 'attempts', 'run_after', 'leased_until', 'cost_usd', 'error',
    'created_at', 'finished_at'],
  memory_vectors: ['memory_id', 'model', 'dim', 'vec', 'src_hash', 'updated_at'],
};

const INDEXES = ['access_memory', 'alias_fold', 'alias_skel', 'character_events_char', 'character_events_source',
  'episodes_session', 'episodes_time', 'evidence_memory', 'evidence_turn', 'intentions_open', 'jobs_ready', 'memories_hash',
  'memories_pinned', 'memories_status', 'memories_subject', 'memories_type', 'memories_valid_to', 'memory_entities_entity',
  'memory_events_target', 'memory_vectors_model', 'sessions_last', 'turns_session', 'turns_source', 'turns_ts'];

const TRIGGERS = ['episodes_fts_ad', 'episodes_fts_ai', 'episodes_fts_au', 'memories_fts_ad', 'memories_fts_ai',
  'memories_fts_au', 'turns_fts_ad', 'turns_fts_ai', 'turns_fts_au'];

const FTS = ['episodes_skel', 'episodes_uni', 'memories_skel', 'memories_tri', 'memories_uni', 'turns_skel', 'turns_tri', 'turns_uni'];

test('the current schema version is 4 and equals the number of migration steps', () => {
  assert.equal(SCHEMA_VERSION, 4);
  assert.equal(MIGRATIONS.length, SCHEMA_VERSION);
});

test('a fresh database: migrate reports {from:0,to:4,applied:4} and readVersion gives 4', (t) => {
  const db = fresh(t);
  assert.equal(readVersion(db), 0);
  assert.deepEqual(migrate(db), { from: 0, to: 4, applied: 4 });
  assert.equal(readVersion(db), 4);
  assert.equal(Number(db.pragma('user_version', { simple: true })), 4);
});

test('running migrate again on a current database applies nothing', (t) => {
  const db = fresh(t);
  migrate(db);
  assert.deepEqual(migrate(db), { from: 4, to: 4, applied: 0 });
});

test('every table has exactly the contract columns, in order', (t) => {
  const db = fresh(t);
  migrate(db);
  for (const [table, list] of Object.entries(TABLE_COLUMNS)) {
    assert.deepEqual(colNames(db, table), list, table);
  }
});

test('the contract indexes, FTS5 tables and sync triggers exist with their names', (t) => {
  const db = fresh(t);
  migrate(db);
  const idx = objects(db, 'index');
  for (const name of INDEXES) assert.ok(idx.includes(name), `index ${name}`);
  assert.deepEqual(objects(db, 'trigger'), TRIGGERS);
  const tables = objects(db, 'table');
  for (const name of FTS) assert.ok(tables.includes(name), `fts ${name}`);
  assert.ok(!tables.includes('episodes_tri'), 'episodes have no trigram index');
});

test('column defaults that old rows rely on', (t) => {
  const db = fresh(t);
  migrate(db);
  const def = (table, col) => cols(db, table).find((c) => c.name === col).dflt_value;
  assert.equal(def('memories', 'source'), "'legacy'");
  assert.equal(def('memories', 'scope'), "'user'");
  assert.equal(def('memories', 'status'), "'active'");
  assert.equal(def('memories', 'sensitivity'), "'normal'");
  assert.equal(def('memories', 'triggers'), "'[]'");
  assert.equal(def('memories', 'trust_tier'), '1');
  assert.equal(def('memories', 'confidence'), '1.0');
  assert.equal(def('intentions', 'status'), "'open'");
  assert.equal(def('intentions', 'cue_type'), "'time'");
  assert.equal(def('jobs', 'state'), "'queued'");
  assert.equal(def('jobs', 'payload'), "'{}'");
  assert.equal(def('character_events', 'meta'), "'{}'");
  assert.equal(def('memory_vectors', 'src_hash'), "''");
});

test('FTS indexes follow inserts, updates of fold/skel and deletes of their table', (t) => {
  const db = fresh(t);
  migrate(db);
  db.prepare("insert into sessions(id, channel, started_at, last_turn_at) values ('voice:a', 'voice', 1, 1)").run();
  db.prepare(`insert into turns(session_id, ts, speaker, channel, text, fold, skel, created_at)
    values ('voice:a', 1, 'user', 'voice', 'x', 'lahore city', 'lhr', 1)`).run();
  const hits = (q) => db.prepare('select rowid from turns_uni where turns_uni match ?').all(q).length;
  assert.equal(hits('lahore'), 1);
  assert.equal(db.prepare("select rowid from turns_tri where turns_tri match 'hor'").all().length, 1);
  db.prepare("update turns set fold = 'karachi city' where id = 1").run();
  assert.equal(hits('lahore'), 0);
  assert.equal(hits('karachi'), 1);
  db.prepare('delete from turns where id = 1').run();
  assert.equal(hits('karachi'), 0);
});

test('a turn source_ref is unique per channel; character event source_ref unique per character', (t) => {
  const db = fresh(t);
  migrate(db);
  db.prepare("insert into sessions(id, channel, started_at, last_turn_at) values ('voice:a', 'voice', 1, 1)").run();
  const add = (ch, ref) => db.prepare(`insert into turns(session_id, ts, speaker, channel, text, fold, skel, source_ref, created_at)
    values ('voice:a', 1, 'user', ?, 'x', 'x', 'x', ?, 1)`).run(ch, ref);
  add('voice', 'r1');
  assert.throws(() => add('voice', 'r1'));
  add('remote', 'r1');
  add('voice', null);
  add('voice', null);
  const ev = (c, ref) => db.prepare("insert into character_events(ts, character_id, kind, source_ref) values (1, ?, 'said', ?)").run(c, ref);
  ev('a', 's1');
  assert.throws(() => ev('a', 's1'));
  ev('b', 's1');
});

test('migrate refuses a newer database with SchemaTooNewError and changes nothing', (t) => {
  const db = fresh(t);
  db.pragma('user_version = 9');
  let err;
  try { migrate(db); } catch (e) { err = e; }
  assert.ok(err instanceof SchemaTooNewError);
  assert.ok(err instanceof Error);
  assert.equal(err.name, 'SchemaTooNewError');
  assert.equal(err.code, 'MEMORY_SCHEMA_TOO_NEW');
  assert.equal(err.found, 9);
  assert.equal(err.known, 4);
  assert.match(err.message, /version 9/);
  assert.match(err.message, /up to version 4/);
  assert.match(err.message, /the file was not changed/);
  assert.equal(readVersion(db), 9);
  assert.equal(objects(db, 'table').length, 0);
});

test('migrate accepts a custom step list of SQL strings and functions (used by other stores)', (t) => {
  const db = fresh(t);
  const seen = [];
  const steps = ['create table a (x integer);', (d) => { seen.push(readVersion(d)); d.exec('create table b (y integer);'); }];
  assert.deepEqual(migrate(db, steps), { from: 0, to: 2, applied: 2 });
  assert.deepEqual(seen, [1]);
  assert.deepEqual(objects(db, 'table'), ['a', 'b']);
});

test('v1 -> v4: old memories become source legacy, superseded rows without valid_to get updated_at', (t) => {
  const db = fresh(t);
  migrate(db, MIGRATIONS.slice(0, 1));
  db.prepare(`insert into memories(uid, type, text_original, fold, skel, origin, mentioned_at, recorded_at, content_hash, updated_at, status)
    values ('m_old', 'other', 'old', 'old', 'ld', 'stated', 1, 1, 'h1', 777, 'superseded')`).run();
  db.prepare(`insert into memories(uid, type, text_original, fold, skel, origin, mentioned_at, recorded_at, content_hash, updated_at, status, valid_to)
    values ('m_old2', 'other', 'old2', 'old2', 'ld', 'stated', 1, 1, 'h2', 888, 'superseded', 5)`).run();
  assert.deepEqual(migrate(db), { from: 1, to: 4, applied: 3 });
  const rows = db.prepare('select uid, source, source_ref, subject_key, valid_to from memories order by id').all();
  assert.deepEqual(rows, [
    { uid: 'm_old', source: 'legacy', source_ref: null, subject_key: null, valid_to: 777 },
    { uid: 'm_old2', source: 'legacy', source_ref: null, subject_key: null, valid_to: 5 },
  ]);
  assert.ok(colNames(db, 'memory_entities').includes('role'));
});
