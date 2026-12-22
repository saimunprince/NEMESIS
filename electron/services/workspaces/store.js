'use strict';
/**
 * Workspaces database file: open, migrate, close, and the plain row reads and writes.
 *
 * No Electron here: the folder comes from the caller, and tests pass a node:sqlite stand-in as
 * `driver` (tests/node/_memory-sqlite-shim.js). Nothing in this file decides anything or sends an
 * event; the controller (controller.js) is the only caller, wraps every change in one
 * transaction and tells the listeners afterwards.
 *
 *   <userData>/workspaces/workspaces.db  (+ -wal, -shm)
 *   <userData>/workspaces/workspaces.db.bak-v<N>  copy made before an upgrade from version N
 *
 * update-guard.js copies the whole `workspaces` folder before a new app version first opens it.
 */

const fs = require('fs');
const path = require('path');
const { migrate, MIGRATIONS, SchemaTooNewError } = require('./schema');
const { ownerOnlyDir } = require('../../platform/paths');

const DB_NAME = 'workspaces.db';

let cachedDriver = null;
let driverError = null;

/** better-sqlite3, loaded on first use. null when the native module cannot load. */
function loadDriver() {
  if (cachedDriver || driverError) return cachedDriver;
  try {
    // eslint-disable-next-line global-require
    cachedDriver = require('better-sqlite3');
  } catch (err) {
    driverError = err;
  }
  return cachedDriver;
}

const pad = (n) => String(n).padStart(2, '0');
const stamp = (t) => {
  const d = new Date(t);
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
};

/**
 * Opens (and creates) the database and brings it to the current version.
 * @param {string} dir  the workspaces folder
 * @param {{ driver?: Function, migrations?: Array, now?: number }} [opts]
 * @returns {{ db: object, file: string, migrated: object, preMigrationBackup: string|null, healthy: boolean }}
 * @throws when the driver is missing, the file cannot be opened, or it is from a newer build
 */
function openWorkspacesDb(dir, opts = {}) {
  const Database = opts.driver || loadDriver();
  if (!Database) throw new Error(`Workspaces database driver did not load: ${driverError ? driverError.message : 'unknown'}`);
  const migrations = opts.migrations || MIGRATIONS;
  // Owner only: the file holds browsing history and places (Phase H security review). The mode
  // applies when the folder is made; Windows ignores it (the profile folder's ACL protects it).
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  // A folder made before Phase H kept the default mode: tighten it on every start.
  (opts.ownerOnlyDir || ownerOnlyDir)(dir);
  const file = path.join(dir, DB_NAME);
  const existed = fs.existsSync(file);
  const db = new Database(file);
  // A newer build's file: stop before anything (even the WAL pragma) writes to it.
  const current = Number(db.pragma('user_version', { simple: true })) || 0;
  if (current > migrations.length) {
    try { db.close(); } catch { /* already closed */ }
    throw new SchemaTooNewError(current, migrations.length);
  }
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = NORMAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');

  let healthy = true;
  try { healthy = db.pragma('quick_check', { simple: true }) === 'ok'; } catch { healthy = false; }

  let preMigrationBackup = null;
  if (existed && current > 0 && current < migrations.length) {
    preMigrationBackup = `${file}.bak-v${current}`;
    if (fs.existsSync(preMigrationBackup)) preMigrationBackup = `${file}.bak-v${current}-${stamp(opts.now || Date.now())}`;
    try {
      db.exec(`vacuum into '${preMigrationBackup.replace(/'/g, "''")}'`);
    } catch (err) {
      try { db.close(); } catch { /* already closed */ }
      throw new Error(`Workspaces backup before upgrade failed, upgrade skipped: ${err.message}`);
    }
  }
  const migrated = migrate(db, migrations);
  return { db, file, migrated, preMigrationBackup, healthy };
}

function closeWorkspacesDb(db) {
  if (!db || !db.open) return;
  try { db.pragma('wal_checkpoint(TRUNCATE)'); } catch { /* closing anyway */ }
  try { db.close(); } catch { /* already closed */ }
}

// ── rows ─────────────────────────────────────────────────────────────────────

const parseJson = (text, fallback) => {
  try { const v = JSON.parse(text); return v === null || v === undefined ? fallback : v; } catch { return fallback; }
};

function workspaceRow(r) {
  if (!r) return null;
  return {
    id: r.id,
    title: r.title,
    position: Number(r.position),
    pinned: Boolean(r.pinned),
    state: r.state,
    template: r.template,
    layout: parseJson(r.layout, {}),
    activePanelId: r.active_panel_id || null,
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
    closedAt: r.closed_at == null ? null : Number(r.closed_at),
  };
}

function panelRow(r) {
  if (!r) return null;
  return {
    id: r.id,
    workspaceId: r.workspace_id,
    type: r.type,
    title: r.title,
    position: Number(r.position),
    state: parseJson(r.state, {}),
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
  };
}

/** Plain reads and writes. Every function takes the open db first. */
const rows = {
  getMeta(db, key) {
    const r = db.prepare('select value from meta where key = ?').get(key);
    return r ? r.value : null;
  },
  setMeta(db, key, value) {
    db.prepare('insert into meta(key, value) values (?, ?) on conflict(key) do update set value = excluded.value').run(key, String(value));
  },
  deleteMeta(db, key) {
    db.prepare('delete from meta where key = ?').run(key);
  },

  getWorkspace(db, id) {
    return workspaceRow(db.prepare('select * from workspaces where id = ?').get(id));
  },
  /** Open workspaces in strip order: pinned first, then by position. */
  openWorkspaces(db) {
    return db.prepare("select * from workspaces where state = 'open' order by pinned desc, position asc, created_at asc").all().map(workspaceRow);
  },
  closedWorkspaces(db, limit = 20) {
    return db.prepare("select * from workspaces where state = 'closed' order by closed_at desc limit ?").all(limit).map(workspaceRow);
  },
  countOpen(db) {
    return Number(db.prepare("select count(*) as n from workspaces where state = 'open'").get().n);
  },
  insertWorkspace(db, w) {
    db.prepare(`insert into workspaces(id, title, position, pinned, state, template, layout, active_panel_id, created_at, updated_at, closed_at)
      values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      w.id, w.title, w.position, w.pinned ? 1 : 0, w.state || 'open', w.template || 'general',
      JSON.stringify(w.layout || {}), w.activePanelId || null, w.createdAt, w.updatedAt, w.closedAt ?? null,
    );
  },
  updateWorkspace(db, id, fields, now) {
    const map = { title: 'title', position: 'position', pinned: 'pinned', state: 'state', template: 'template', layout: 'layout', activePanelId: 'active_panel_id', closedAt: 'closed_at' };
    const sets = [];
    const vals = [];
    for (const [k, col] of Object.entries(map)) {
      if (!(k in fields)) continue;
      let v = fields[k];
      if (k === 'pinned') v = v ? 1 : 0;
      if (k === 'layout') v = JSON.stringify(v || {});
      sets.push(`${col} = ?`);
      vals.push(v === undefined ? null : v);
    }
    sets.push('updated_at = ?');
    vals.push(now);
    db.prepare(`update workspaces set ${sets.join(', ')} where id = ?`).run(...vals, id);
  },
  setPosition(db, id, position) {
    db.prepare('update workspaces set position = ? where id = ?').run(position, id);
  },
  deleteWorkspace(db, id) {
    db.prepare('delete from workspaces where id = ?').run(id);
  },

  getPanel(db, id) {
    return panelRow(db.prepare('select * from panels where id = ?').get(id));
  },
  panelsOf(db, workspaceId) {
    return db.prepare('select * from panels where workspace_id = ? order by position asc, created_at asc').all(workspaceId).map(panelRow);
  },
  countPanels(db, workspaceId) {
    return Number(db.prepare('select count(*) as n from panels where workspace_id = ?').get(workspaceId).n);
  },
  insertPanel(db, p) {
    db.prepare(`insert into panels(id, workspace_id, type, title, position, state, created_at, updated_at)
      values (?, ?, ?, ?, ?, ?, ?, ?)`).run(p.id, p.workspaceId, p.type, p.title || '', p.position, JSON.stringify(p.state || {}), p.createdAt, p.updatedAt);
  },
  updatePanel(db, id, fields, now) {
    const sets = [];
    const vals = [];
    if ('title' in fields) { sets.push('title = ?'); vals.push(fields.title); }
    if ('state' in fields) { sets.push('state = ?'); vals.push(JSON.stringify(fields.state || {})); }
    if ('position' in fields) { sets.push('position = ?'); vals.push(fields.position); }
    if ('workspaceId' in fields) { sets.push('workspace_id = ?'); vals.push(fields.workspaceId); }
    sets.push('updated_at = ?');
    vals.push(now);
    db.prepare(`update panels set ${sets.join(', ')} where id = ?`).run(...vals, id);
  },
  setPanelPosition(db, id, position) {
    db.prepare('update panels set position = ? where id = ?').run(position, id);
  },
  deletePanel(db, id) {
    db.prepare('delete from panels where id = ?').run(id);
  },

  browserTabsOf(db, workspaceId) {
    return db.prepare('select * from browser_tabs where workspace_id = ? order by position asc').all(workspaceId);
  },
  insertBrowserTab(db, t) {
    db.prepare(`insert into browser_tabs(id, workspace_id, panel_id, url, title, position, active, created_at, updated_at)
      values (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(t.id, t.workspace_id, t.panel_id, t.url, t.title, t.position, t.active, t.created_at, t.updated_at);
  },
  mapStateOf(db, workspaceId) {
    return db.prepare('select * from map_state where workspace_id = ?').get(workspaceId) || null;
  },
  insertMapState(db, m) {
    db.prepare(`insert into map_state(workspace_id, provider, style, center_lat, center_lng, zoom, bearing, pitch, layers, updated_at)
      values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(m.workspace_id, m.provider, m.style, m.center_lat, m.center_lng, m.zoom, m.bearing, m.pitch, m.layers, m.updated_at);
  },
  /** Phase E: the map view of one workspace, written whole (insert or replace). */
  upsertMapState(db, m) {
    db.prepare('delete from map_state where workspace_id = ?').run(m.workspace_id);
    rows.insertMapState(db, m);
  },
  savedLocationsOf(db, workspaceId) {
    if (workspaceId === undefined) return db.prepare('select * from saved_locations order by created_at desc').all();
    return db.prepare('select * from saved_locations where workspace_id = ? or workspace_id is null order by created_at desc').all(workspaceId);
  },
  getSavedLocation(db, id) {
    return db.prepare('select * from saved_locations where id = ?').get(id) || null;
  },
  insertSavedLocation(db, l) {
    db.prepare('insert into saved_locations(id, workspace_id, name, lat, lng, note, created_at) values (?, ?, ?, ?, ?, ?, ?)')
      .run(l.id, l.workspace_id, l.name, l.lat, l.lng, l.note, l.created_at);
  },
  deleteSavedLocation(db, id) {
    db.prepare('delete from saved_locations where id = ?').run(id);
  },
  countSavedLocations(db) {
    return db.prepare('select count(*) as n from saved_locations').get().n;
  },
  savedRoutesOf(db, workspaceId) {
    if (workspaceId === undefined) return db.prepare('select * from saved_routes order by created_at desc').all();
    return db.prepare('select * from saved_routes where workspace_id = ? or workspace_id is null order by created_at desc').all(workspaceId);
  },
  getSavedRoute(db, id) {
    return db.prepare('select * from saved_routes where id = ?').get(id) || null;
  },
  insertSavedRoute(db, r) {
    db.prepare('insert into saved_routes(id, workspace_id, name, points, mode, distance_m, created_at) values (?, ?, ?, ?, ?, ?, ?)')
      .run(r.id, r.workspace_id, r.name, r.points, r.mode, r.distance_m, r.created_at);
  },
  deleteSavedRoute(db, id) {
    db.prepare('delete from saved_routes where id = ?').run(id);
  },
  countSavedRoutes(db) {
    return db.prepare('select count(*) as n from saved_routes').get().n;
  },
};

module.exports = { DB_NAME, openWorkspacesDb, closeWorkspacesDb, loadDriver, rows, workspaceRow, panelRow };
