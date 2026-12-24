'use strict';
// Written from docs/cleanroom/memory.md (clean-room, 24 Dec 2026).
//
// The layout of memory.db and the steps that bring an older file up to date. The layout is a
// data contract with every earlier release: steps only add (never drop, rename or delete),
// each new column has a default, each step runs in one transaction with its version bump, and
// a file newer than this code is never touched.
//
// Tables are written in a short notation and turned into SQL below, one column per string:
//   "<name> <type>[flags] [=default] [-> table [cascade|setnull]]"
//   type: t text, i integer, r real, b blob;  flags: ! not null, u unique, k primary key.
// A string starting with "key:" is a composite primary key.

const TYPES = { t: 'text', i: 'integer', r: 'real', b: 'blob' };

function columnSql(def) {
  if (def.startsWith('key:')) return `primary key (${def.slice(4).trim().split(/\s+/).join(', ')})`;
  const [name, kind, ...rest] = def.split(/\s+/);
  const out = [name, TYPES[kind[0]]];
  if (kind.includes('k')) out.push('primary key');
  if (kind.includes('!')) out.push('not null');
  if (kind.includes('u')) out.push('unique');
  for (let i = 0; i < rest.length; i++) {
    const part = rest[i];
    if (part.startsWith('=')) out.push(`default ${part.slice(1)}`);
    else if (part === '->') {
      out.push(`references ${rest[++i]}(id)`);
      if (rest[i + 1] === 'cascade') { out.push('on delete cascade'); i++; }
      else if (rest[i + 1] === 'setnull') { out.push('on delete set null'); i++; }
    }
  }
  return out.join(' ');
}

function tableSql(name, columns, ifMissing = false) {
  const body = columns.map((c) => `  ${columnSql(c)}`).join(',\n');
  return `create table ${ifMissing ? 'if not exists ' : ''}${name} (\n${body}\n);`;
}

// [index name, table, columns, partial-index condition?, unique?]
function indexSql([name, table, cols, where, unique], ifMissing = false) {
  const head = `create ${unique ? 'unique ' : ''}index ${ifMissing ? 'if not exists ' : ''}${name}`;
  return `${head} on ${table}(${cols})${where ? ` where ${where}` : ''};`;
}

// Full-text indexes of one base table, kept in step by triggers (external-content FTS5).
const FTS_KINDS = {
  uni: { col: 'fold', tokenizer: 'unicode61 remove_diacritics 2' },
  skel: { col: 'skel', tokenizer: 'unicode61' },
  tri: { col: 'fold', tokenizer: 'trigram' },
};

function ftsSql(base, kinds) {
  const sql = [];
  const put = [];
  const take = [];
  for (const k of kinds) {
    const { col, tokenizer } = FTS_KINDS[k];
    const idx = `${base}_${k}`;
    sql.push(`create virtual table ${idx} using fts5(${col}, content='${base}', content_rowid='id', tokenize='${tokenizer}');`);
    put.push(`  insert into ${idx}(rowid, ${col}) values (new.id, new.${col});`);
    take.push(`  insert into ${idx}(${idx}, rowid, ${col}) values ('delete', old.id, old.${col});`);
  }
  const trigger = (suffix, when, lines) => `create trigger ${base}_fts_${suffix} ${when} on ${base} begin\n${lines.join('\n')}\nend;`;
  sql.push(trigger('ai', 'after insert', put));
  sql.push(trigger('ad', 'after delete', take));
  sql.push(trigger('au', 'after update of fold, skel', [...take, ...put]));
  return sql.join('\n');
}

// ── version 1: the whole first layout ───────────────────────────────────────────────────────

const V1_TABLES = {
  meta: ['key tk', 'value t!'],
  sessions: [
    'id tk', 'channel t!', 'character_id t', 'title t',
    'started_at i!', 'last_turn_at i!', 'turn_count i! =0',
    'digested_upto i! =0', 'digest_attempts i! =0', 'external_content i! =0', 'ended_at i',
  ],
  turns: [
    'id ik', 'session_id t! -> sessions', 'ts i!', 'speaker t!', 'channel t!', 'character_id t',
    'text t!', 'fold t!', 'skel t!', 'script t', 'source_ref t', 'flags i! =0', 'created_at i!',
  ],
  episodes: [
    'id ik', 'uid t!u', 'session_id t! -> sessions', 'channel t!', 'character_id t',
    'first_turn i!', 'last_turn i!', 'start_ts i!', 'end_ts i!', 'title t!', "summary_en t! =''",
    'fold t!', 'skel t!', 'mood t', 'salience r! =0', 'digest_version t', 'created_at i!',
  ],
  memories: [
    'id ik', 'uid t!u', 'type t!', 'text_original t!', "text_en t! =''", 'fold t!', 'skel t!',
    'origin t!', 'trust_tier i! =1', 'confidence r! =1.0', 'evidence_count i! =1', 'session_count i! =1',
    "scope t! ='user'", "sensitivity t! ='normal'", "status t! ='active'", 'pinned i! =0', "triggers t! ='[]'",
    'event_start i', 'event_end i', 'mentioned_at i!', 'recorded_at i!', 'valid_from i', 'valid_to i',
    'superseded_by i -> memories',
    'sal_explicit r! =0', 'sal_future r! =0', 'sal_emotion r! =0', 'sal_surprise r! =0',
    'useful_count i! =0', 'last_used_at i', 'content_hash t!', 'source_session t', 'created_by t',
    'prompt_version t', 'updated_at i!', 'deleted i! =0',
  ],
  memory_evidence: [
    'id ik', 'memory_id i! -> memories cascade', 'turn_id i -> turns setnull', 'session_id t',
    "quote t! =''", 'created_at i!',
  ],
  entities: ['id ik', 'uid t!u', 'canonical_name t!', "type t! ='other'", 'created_at i!'],
  entity_aliases: ['entity_id i! -> entities cascade', 'alias_fold t!', "alias_skel t! =''", 'key: entity_id alias_fold'],
  memory_entities: ['memory_id i! -> memories cascade', 'entity_id i! -> entities cascade', 'key: memory_id entity_id'],
  intentions: [
    'id ik', 'uid t!u', 'what t!', "what_en t! =''", 'who_for t', "cue_type t! ='time'", 'cue_text t',
    'due_ts i', 'expiry_ts i', 'source_turn i -> turns setnull', 'source_session t', "quote t! =''",
    'confidence r! =1.0', "status t! ='open'", 'created_by t', 'character_id t', "scope t! ='user'",
    'created_at i!', 'resolved_at i', 'last_surfaced_at i', 'surfaced_count i! =0', "content_hash t! =''",
  ],
  character_events: [
    'id ik', 'ts i!', 'character_id t!', 'kind t!', "text t! =''", "meta t! ='{}'",
    'screen_derived i! =0', 'session_id t', 'source_ref t',
  ],
  memory_events: [
    'id ik', 'ts i!', 'actor t!', 'op t!', 'target_kind t!', 'target_id t', 'before t', 'after t', 'cause t',
  ],
  access_log: ['id ik', 'memory_id i! -> memories cascade', 'ts i!', 'mind t!', 'useful i! =0'],
  tombstones: ['content_hash tk', 'created_at i!', 'note t'],
  jobs: [
    'id ik', 'kind t!', "payload t! ='{}'", 'idempotency_key t!u', "state t! ='queued'",
    'attempts i! =0', 'run_after i! =0', 'leased_until i! =0', 'cost_usd r! =0', 'error t',
    'created_at i!', 'finished_at i',
  ],
};

const V1_INDEXES = [
  ['sessions_last', 'sessions', 'last_turn_at'],
  ['turns_source', 'turns', 'channel, source_ref', 'source_ref is not null', true],
  ['turns_session', 'turns', 'session_id, id'],
  ['turns_ts', 'turns', 'ts'],
  ['episodes_session', 'episodes', 'session_id'],
  ['episodes_time', 'episodes', 'start_ts'],
  ['memories_status', 'memories', 'status, scope'],
  ['memories_pinned', 'memories', 'pinned', 'pinned = 1'],
  ['memories_hash', 'memories', 'content_hash'],
  ['memories_type', 'memories', 'type, status'],
  ['evidence_memory', 'memory_evidence', 'memory_id'],
  ['evidence_turn', 'memory_evidence', 'turn_id'],
  ['alias_fold', 'entity_aliases', 'alias_fold'],
  ['alias_skel', 'entity_aliases', 'alias_skel'],
  ['memory_entities_entity', 'memory_entities', 'entity_id'],
  ['intentions_open', 'intentions', 'status, due_ts'],
  ['character_events_char', 'character_events', 'character_id, ts'],
  ['character_events_source', 'character_events', 'character_id, source_ref', 'source_ref is not null', true],
  ['memory_events_target', 'memory_events', 'target_kind, target_id'],
  ['access_memory', 'access_log', 'memory_id, ts'],
  ['jobs_ready', 'jobs', 'state, run_after'],
];

const STEP_1 = [
  ...Object.entries(V1_TABLES).map(([name, cols]) => tableSql(name, cols)),
  ...V1_INDEXES.map((ix) => indexSql(ix)),
  ftsSql('turns', ['uni', 'skel', 'tri']),
  ftsSql('episodes', ['uni', 'skel']),
  ftsSql('memories', ['uni', 'skel', 'tri']),
].join('\n');

// ── later versions ──────────────────────────────────────────────────────────────────────────

function columnsOf(db, table) {
  return new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name));
}

// Adds a column unless an earlier half-finished run already did.
function addColumn(db, table, def) {
  const name = def.split(/\s+/)[0];
  if (!columnsOf(db, table).has(name)) db.exec(`alter table ${table} add column ${columnSql(def)}`);
}

// v2: where a memory came from, and a key that groups facts about the same subject.
function step2(db) {
  for (const def of ["source t! ='legacy'", 'source_ref t', 'subject_key t']) addColumn(db, 'memories', def);
  db.exec(indexSql(['memories_subject', 'memories', 'subject_key, scope', 'subject_key is not null'], true));
}

// v3: meaning-search vectors, one per memory and model.
const STEP_3 = [
  tableSql('memory_vectors', [
    'memory_id i! -> memories cascade', 'model t!', 'dim i!', 'vec b!', "src_hash t! =''", 'updated_at i!',
    'key: memory_id model',
  ], true),
  indexSql(['memory_vectors_model', 'memory_vectors', 'model'], true),
].join('\n');

// v4: subject/mention role of entity links, and an end time for every replaced fact.
function step4(db) {
  addColumn(db, 'memory_entities', 'role t');
  db.exec(indexSql(['memories_valid_to', 'memories', 'valid_to', 'valid_to is not null'], true));
  // Facts replaced before v4 get their last change as the end of their validity.
  db.prepare("UPDATE memories SET valid_to = updated_at WHERE valid_to IS NULL AND status = 'superseded'").run();
}

const MIGRATIONS = [STEP_1, step2, STEP_3, step4];
const SCHEMA_VERSION = MIGRATIONS.length;

class SchemaTooNewError extends Error {
  constructor(found, known) {
    super(`Memory database is version ${found}, but this app only knows up to version ${known}. Update the app to use this memory; the file was not changed.`);
    this.name = 'SchemaTooNewError';
    this.code = 'MEMORY_SCHEMA_TOO_NEW';
    this.found = found;
    this.known = known;
  }
}

function readVersion(db) {
  const n = Number(db.pragma('user_version', { simple: true }));
  return Number.isFinite(n) ? n : 0;
}

function migrate(db, migrations = MIGRATIONS) {
  const from = readVersion(db);
  const target = migrations.length;
  if (from > target) throw new SchemaTooNewError(from, target);
  for (let v = from + 1; v <= target; v++) {
    const step = migrations[v - 1];
    const run = db.transaction(() => {
      if (typeof step === 'function') step(db); else db.exec(step);
      db.pragma(`user_version = ${v}`);
    });
    run();
  }
  const to = readVersion(db);
  return { from, to, applied: Math.max(0, to - from) };
}

module.exports = { MIGRATIONS, SCHEMA_VERSION, SchemaTooNewError, migrate, readVersion };
