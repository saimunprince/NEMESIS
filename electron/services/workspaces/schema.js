'use strict';
/**
 * Workspaces database: its tables and migrations (docs/JARVIS_WORKSPACE_PLAN.md Phase B,
 * docs/DECISIONS.md 0007).
 *
 * The file is `<userData>/workspaces/workspaces.db`, beside the memory folder and NOT inside the
 * memory database, so the memory database's `user_version` sequence is never touched by this
 * feature and two branches adding memory steps cannot collide with a workspace step.
 *
 * Same rules as electron/services/memory/schema.js:
 *
 *   1. MIGRATIONS only grow. An entry that has shipped is never edited; a change is a new entry
 *      at the end.
 *   2. Additive only: new tables, new columns with a default, new indexes. Nothing is dropped or
 *      renamed, so no step can lose data.
 *   3. Each step runs in one transaction together with its `user_version` bump: it lands whole
 *      or not at all. store.js copies the file (`VACUUM INTO`) before an upgrade.
 *   4. A file from a newer build (user_version above what this code knows) is not opened at all
 *      (SchemaTooNewError): an older build must not half-fill columns it does not know.
 *
 * Shapes:
 *   ids          text, stable, made by the controller: w_ (workspace), p_ (panel), t_ (browser tab),
 *                b_ (bookmark), l_ (saved location), r_ (saved route), k_ (task). Never reused.
 *   *_at         milliseconds since the epoch.
 *   JSON columns hold text the controller serialised and size-checked; never parsed by SQL.
 *   workspace_id null on bookmarks / history / saved places means "not tied to one workspace".
 *
 * Tasks: `workspace_tasks.engine_task_id` links a row to the engine's own task record
 * (jarvis_voice/tasks/store.py, `t-xxxxxxxx`). The engine's JSON store stays the one task system;
 * these rows only say which workspace a task belongs to and keep its checkpoints for the panel
 * (docs/JARVIS_WORKSPACE_AUDIT.md, finding T5).
 */

const V1 = `
  -- Small settings and markers: the active workspace, the change counter, a clean-shutdown flag.
  create table meta (
    key text primary key,
    value text not null
  );

  -- One workspace (a tab in the Visual Hub's strip).
  create table workspaces (
    id text primary key,
    title text not null,
    -- Order in the strip among open workspaces; pinned ones come first.
    position integer not null default 0,
    pinned integer not null default 0,
    -- 'open' or 'closed' (closed ones can be reopened until pruned).
    state text not null default 'open',
    template text not null default 'general',
    -- The panel layout (split tree) as JSON, written by the renderer through save().
    layout text not null default '{}',
    active_panel_id text,
    created_at integer not null,
    updated_at integer not null,
    closed_at integer
  );
  create index workspaces_open on workspaces(state, position);
  create index workspaces_closed on workspaces(state, closed_at);

  -- One panel inside a workspace (visual, tasks, files, browser, map, ...).
  create table panels (
    id text primary key,
    workspace_id text not null references workspaces(id) on delete cascade,
    type text not null,
    title text not null default '',
    position integer not null default 0,
    -- The panel's own saved state as JSON (the registry's serialize()).
    state text not null default '{}',
    created_at integer not null,
    updated_at integer not null
  );
  create index panels_workspace on panels(workspace_id, position);

  -- Jarvis Browser tabs (Phase D). One row per tab; panel_id is the browser panel that shows it.
  create table browser_tabs (
    id text primary key,
    workspace_id text not null references workspaces(id) on delete cascade,
    panel_id text references panels(id) on delete set null,
    url text not null default '',
    title text not null default '',
    position integer not null default 0,
    active integer not null default 0,
    created_at integer not null,
    updated_at integer not null
  );
  create index browser_tabs_workspace on browser_tabs(workspace_id, position);

  create table bookmarks (
    id text primary key,
    workspace_id text references workspaces(id) on delete set null,
    url text not null,
    title text not null default '',
    folder text not null default '',
    created_at integer not null
  );
  create index bookmarks_url on bookmarks(url);

  create table browser_history (
    id integer primary key,
    workspace_id text references workspaces(id) on delete set null,
    url text not null,
    title text not null default '',
    visited_at integer not null
  );
  create index browser_history_time on browser_history(visited_at);

  -- The map's view per workspace (Phase E).
  create table map_state (
    workspace_id text primary key references workspaces(id) on delete cascade,
    provider text not null default '',
    style text not null default '',
    center_lat real,
    center_lng real,
    zoom real,
    bearing real not null default 0,
    pitch real not null default 0,
    -- Markers, drawn areas and shown routes as JSON.
    layers text not null default '{}',
    updated_at integer not null
  );

  create table saved_locations (
    id text primary key,
    workspace_id text references workspaces(id) on delete set null,
    name text not null,
    lat real not null,
    lng real not null,
    note text not null default '',
    created_at integer not null
  );

  create table saved_routes (
    id text primary key,
    workspace_id text references workspaces(id) on delete set null,
    name text not null,
    -- [[lat, lng], ...] as JSON.
    points text not null default '[]',
    mode text not null default '',
    distance_m real,
    created_at integer not null
  );

  -- Which workspace a task belongs to (Phase G). The task itself lives in the engine's store.
  create table workspace_tasks (
    id text primary key,
    workspace_id text not null references workspaces(id) on delete cascade,
    engine_task_id text,
    title text not null default '',
    role text not null default '',
    status text not null default 'queued',
    created_at integer not null,
    updated_at integer not null
  );
  create index workspace_tasks_workspace on workspace_tasks(workspace_id, status);
  create unique index workspace_tasks_engine on workspace_tasks(engine_task_id) where engine_task_id is not null;

  create table task_checkpoints (
    id integer primary key,
    task_id text not null references workspace_tasks(id) on delete cascade,
    step text not null default '',
    data text not null default '{}',
    created_at integer not null
  );
  create index task_checkpoints_task on task_checkpoints(task_id, id);
`;

/**
 * Ordered migrations: index 0 = version 1. Each entry is SQL text or `(db) => void`.
 * Never edit a shipped entry; add a new one at the end.
 */
const MIGRATIONS = Object.freeze([V1]);

const SCHEMA_VERSION = MIGRATIONS.length;

/** The file is from a newer build of the app: it is left exactly as it is. */
class SchemaTooNewError extends Error {
  constructor(found, known) {
    super(`Workspaces database is version ${found}, but this app only knows up to version ${known}. `
      + 'Update the app to use your workspaces; the file was not changed.');
    this.name = 'SchemaTooNewError';
    this.code = 'WORKSPACES_SCHEMA_TOO_NEW';
    this.found = found;
    this.known = known;
  }
}

const readVersion = (db) => Number(db.pragma('user_version', { simple: true })) || 0;

/**
 * Brings the database to the newest version this code knows.
 * @returns {{ from: number, to: number, applied: number }}
 * @throws {SchemaTooNewError}
 */
function migrate(db, migrations = MIGRATIONS) {
  const from = readVersion(db);
  if (from > migrations.length) throw new SchemaTooNewError(from, migrations.length);
  let applied = 0;
  for (let v = from; v < migrations.length; v += 1) {
    const step = migrations[v];
    db.transaction(() => {
      if (typeof step === 'function') step(db); else db.exec(step);
      db.pragma(`user_version = ${v + 1}`);
    })();
    applied += 1;
  }
  return { from, to: readVersion(db), applied };
}

/** The tables version 1 makes, for tests and the audit. */
const TABLES = Object.freeze([
  'meta', 'workspaces', 'panels', 'browser_tabs', 'bookmarks', 'browser_history',
  'map_state', 'saved_locations', 'saved_routes', 'workspace_tasks', 'task_checkpoints',
]);

module.exports = { MIGRATIONS, SCHEMA_VERSION, SchemaTooNewError, migrate, readVersion, TABLES };
