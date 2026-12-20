'use strict';
/**
 * Self-awareness records (docs/SELF_AWARENESS_PLAN.md, SW-01): the six `self_*` tables.
 *
 * They live in the memory database (plan section 7, decision 1), but they are NOT a step of the
 * memory migrations (../memory/schema.js), on purpose:
 *
 *   - OFF MEANS NOTHING CHANGES. A migration runs on every start, whatever the switch says: it
 *     would raise the memory database's version and write a backup on an install that never turns
 *     self-awareness on, and an older build would then refuse that database
 *     (MEMORY_SCHEMA_TOO_NEW). Here the tables are created by store.js, the first time it is used
 *     while `self.enabled` is on. Until then the database is not touched at all.
 *   - NO PLACE IN A NUMBERED LIST. A migration step is known by its position only. Two branches
 *     that each add "step 5" would skip each other's step on a database the other one opened
 *     first. These tables are made by name (`create ... if not exists`), so the order in which
 *     branches are merged does not matter, and `user_version` is never changed here.
 *
 * An older build that opens the database afterwards sees six tables it does not know and leaves
 * them alone. Deleting memory does not touch them; they have their own clear (store.js).
 *
 * Only additive SQL is allowed in this file: `create table if not exists` and
 * `create index if not exists` (tests/node/self-schema.test.js checks it). A later change of
 * shape must be a new statement added at the end that is safe to run again, never an edit of a
 * table that may already hold rows.
 *
 *   ts          when the thing happened (ms). created_at / updated_at: when the row was written.
 *   profile_id  the People profile the row belongs to; '' = the device, no person (People off).
 *               Not null, so the unique indexes below work ('' compares equal, null would not).
 *   JSON columns hold text that store.js validated and passed through log-redact.js.
 */

const TABLES = Object.freeze(['self_snapshots', 'self_decisions', 'self_reflections', 'self_metrics', 'self_proposals', 'self_events']);

const TABLES_SQL = `
  -- One self-state snapshot as JSON. schema_version is the snapshot's own shape version.
  create table if not exists self_snapshots (
    id integer primary key,
    ts integer not null,
    profile_id text not null default '',
    schema_version integer not null,
    cause text not null default '',
    data text not null,
    created_at integer not null
  );
  create index if not exists self_snapshots_ts on self_snapshots(ts);
  create index if not exists self_snapshots_profile on self_snapshots(profile_id, ts);

  -- Decision records (SW-06). result* is filled in later, after the action was checked.
  create table if not exists self_decisions (
    id integer primary key,
    uid text not null unique,
    ts integer not null,
    profile_id text not null default '',
    task_id text,
    kind text not null,
    objective text not null,
    facts text not null default '[]',
    assumptions text not null default '[]',
    unknowns text not null default '[]',
    options text not null default '[]',
    choice text not null default '',
    confidence text not null,
    confidence_reason text not null default '',
    rules_checked text not null default '[]',
    result text,
    result_detail text,
    result_at integer,
    created_at integer not null,
    updated_at integer not null
  );
  create index if not exists self_decisions_ts on self_decisions(ts);
  create index if not exists self_decisions_profile on self_decisions(profile_id, ts);
  create index if not exists self_decisions_task on self_decisions(task_id) where task_id is not null;

  -- Reflection records (SW-07): one per task.
  create table if not exists self_reflections (
    id integer primary key,
    ts integer not null,
    profile_id text not null default '',
    task_id text not null,
    decision_id integer,
    objective text not null default '',
    actions text not null default '[]',
    outcome text not null default '',
    achieved text not null,
    mistakes text not null default '[]',
    remember text not null default '[]',
    summary text,
    summary_source text,
    created_at integer not null
  );
  create unique index if not exists self_reflections_task on self_reflections(task_id);
  create index if not exists self_reflections_ts on self_reflections(ts);
  create index if not exists self_reflections_profile on self_reflections(profile_id, ts);

  -- Daily roll-up (SW-08): one row per day, profile and measure. value is null when the measure
  -- was not read that day, and reason then says why; a 0 here always means a measured zero.
  create table if not exists self_metrics (
    id integer primary key,
    day text not null,
    ts integer not null,
    profile_id text not null default '',
    measure text not null,
    value real,
    reason text,
    sample integer,
    detail text,
    created_at integer not null,
    updated_at integer not null
  );
  create unique index if not exists self_metrics_day on self_metrics(day, profile_id, measure);
  create index if not exists self_metrics_measure on self_metrics(measure, day);

  -- Improvement proposals and their history (SW-10). Kept until the user deletes them.
  create table if not exists self_proposals (
    id integer primary key,
    uid text not null unique,
    ts integer not null,
    profile_id text not null default '',
    kind text not null,
    title text not null,
    seen text not null default '',
    evidence text not null default '{}',
    suggestion text not null default '',
    change text,
    state text not null default 'proposed',
    old_value text,
    measure text,
    before_value real,
    after_value real,
    helped text,
    history text not null default '[]',
    created_at integer not null,
    updated_at integer not null
  );
  create index if not exists self_proposals_state on self_proposals(state, ts);
  create index if not exists self_proposals_profile on self_proposals(profile_id, ts);

  -- Small audit trail of what the self-awareness system itself did (a clear, a prune, ...).
  create table if not exists self_events (
    id integer primary key,
    ts integer not null,
    profile_id text not null default '',
    kind text not null,
    actor text not null default 'system',
    detail text not null default '{}',
    created_at integer not null
  );
  create index if not exists self_events_ts on self_events(ts);
  create index if not exists self_events_kind on self_events(kind, ts);
`;

/** The self tables this database holds now (a subset of TABLES, in that order). Reads only. */
function presentTables(db) {
  const found = new Set(db.prepare("select name from sqlite_master where type = 'table' and name like 'self!_%' escape '!'").all().map((r) => String(r.name)));
  return TABLES.filter((t) => found.has(t));
}

/** True when all six are there. */
const tablesPresent = (db) => presentTables(db).length === TABLES.length;

/**
 * Creates whatever is missing. Safe to run again; changes no other table and not `user_version`.
 * Only store.js calls it, and only while the switch is on.
 */
function ensureTables(db) {
  db.exec(TABLES_SQL);
}

module.exports = { TABLES, TABLES_SQL, presentTables, tablesPresent, ensureTables };
