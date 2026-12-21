'use strict';
/**
 * Workspace Controller (docs/JARVIS_WORKSPACE_PLAN.md Phase B, docs/DECISIONS.md 0007).
 *
 * The ONLY writer of workspace state. The renderer (IPC, workspaces-handlers.js) and later the
 * engine's tools send commands here and hear events back; neither keeps its own copy as truth.
 *
 * Rules every operation follows:
 *   - Stable ids made here (w_/p_/t_ + 16 hex characters), never reused, never taken from a caller
 *     for something new.
 *   - Each change is ONE transaction (the rows and the change counter together) and, once it has
 *     committed, ONE event (events.js). A refused or failed change writes nothing and sends nothing.
 *   - Input is checked here as well as in the IPC handlers, because more callers than the window
 *     will come (engine tools, Phase F).
 *   - Answers are plain objects: { ok: true, revision, ... } or { ok: false, code, message? }.
 *     codes: bad_request, not_found, not_open, limit, unavailable, too_new, failed.
 *
 * The database is opened on first use, not at app start. A run that ended without close() (a
 * crash, a killed process) is noticed on the next open (meta 'clean' still '0') and reported by
 * restore() as `recovered: true`; everything committed before the crash is there, and a change
 * that was in the middle of its transaction is simply absent (SQLite rolls it back).
 *
 * Synchronous on purpose (better-sqlite3): in the one main process no two changes interleave.
 */

const crypto = require('crypto');
const path = require('path');
const { openWorkspacesDb, closeWorkspacesDb, rows } = require('./store');
const { createWorkspaceEvents } = require('./events');

const MAX_OPEN = 50;
const MAX_PANELS = 24;
const KEEP_CLOSED = 20;
const MAX_TITLE = 120;
const MAX_PANEL_STATE_CHARS = 200_000;
const MAX_LAYOUT_CHARS = 100_000;
const TEMPLATES = Object.freeze(['general', 'research', 'coding', 'map', 'monitoring']);
/** Panel types are registered in the renderer (decision 6); main only checks the name's shape. */
const PANEL_TYPE = /^[a-z][a-z0-9-]{0,31}$/;
/**
 * Panel types a workspace holds at most one of (Phase H). The Jarvis Browser keeps ONE page position
 * per window (browser/controller.js setView): two browser panels in one workspace would fight over
 * it, and the one that unmounts would hide the other's page. Opening a second one answers the one
 * that exists (`existed: true`); moving one into a workspace that has one is refused.
 */
const SINGLE_PANEL_TYPES = Object.freeze(['browser']);
const ID = { workspace: /^w_[0-9a-f]{16}$/, panel: /^p_[0-9a-f]{16}$/, location: /^l_[0-9a-f]{16}$/, route: /^r_[0-9a-f]{16}$/, task: /^k_[0-9a-f]{16}$/ };
const CONTROL = /[\u0000-\u001f\u007f\u2028\u2029]/;
const DEFAULT_TITLE = 'General';
// Phase E (map): sizes of what a workspace keeps of its map.
const MAX_MAP_LAYERS_CHARS = 200_000;
const MAX_SAVED = 1000;
const MAX_ROUTE_POINTS = 1000;
const MAP_NAME = /^[a-z0-9-]{0,40}$/;
const ROUTE_MODES = Object.freeze(['', 'straight', 'driving', 'walking', 'cycling']);
// Phase G: workspace_tasks / task_checkpoints (one row per engine task linked to a workspace).
const ENGINE_TASK_ID = /^[A-Za-z0-9_-]{4,64}$/;
const TASK_STATUS = /^[a-z_]{1,20}$/;
const MAX_TASK_CHECKPOINTS = 50;
const MAX_TASKS_LISTED = 100;
// A finished task's link is kept this long, then dropped with its checkpoints (taskPrune).
const TASK_KEEP_MS = 30 * 24 * 60 * 60 * 1000;
const FINAL_TASK_STATUSES = Object.freeze(['done', 'failed', 'cancelled', 'stopped']);

class Refusal extends Error {
  constructor(code, message, field) {
    super(message || code);
    this.code = code;
    this.field = field || '';
  }
}
const refuse = (code, message, field) => { throw new Refusal(code, message, field); };
/** A map save that started from an older row: refused with the current map (mapSave). */
class MapConflict extends Refusal {
  constructor(map) {
    super('conflict', 'the map changed since this edit started', 'baseUpdatedAt');
    this.map = map;
  }
}

const defaultId = (prefix) => `${prefix}_${crypto.randomBytes(8).toString('hex')}`;

// ── input checks (the controller's own; the IPC layer checks types before this) ──

function cleanTitle(value, { field = 'title', optional = false } = {}) {
  if (value === undefined || value === null) {
    if (optional) return undefined;
    refuse('bad_request', 'a title is required', field);
  }
  if (typeof value !== 'string') refuse('bad_request', 'title must be text', field);
  const t = value.replace(/\s+/g, ' ').trim();
  if (!t || t.length > MAX_TITLE || CONTROL.test(t)) refuse('bad_request', `title must be 1 to ${MAX_TITLE} characters`, field);
  return t;
}
function checkId(kind, value, field) {
  if (typeof value !== 'string' || !ID[kind].test(value)) refuse('bad_request', `${field} is not a ${kind} id`, field);
  return value;
}
function jsonText(value, max, field) {
  let text;
  try { text = JSON.stringify(value === undefined ? {} : value); } catch { refuse('bad_request', `${field} is not JSON`, field); }
  if (text === undefined || text.length > max) refuse('bad_request', `${field} is too large`, field);
  if (/"(__proto__|constructor|prototype)"\s*:/.test(text)) refuse('bad_request', `${field} has a forbidden key`, field);
  return JSON.parse(text);
}
const arg = (raw) => (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {});

/**
 * @param {object} o
 * @param {string} o.dir                   the workspaces folder (<userData>/workspaces)
 * @param {Function} [o.driver]            better-sqlite3 or a stand-in (tests)
 * @param {Array} [o.migrations]           tests only
 * @param {() => number} [o.now]
 * @param {(prefix: string) => string} [o.idGen]   tests only; must give `<prefix>_<16 hex>`
 * @param {ReturnType<createWorkspaceEvents>} [o.events]
 * @param {Pick<Console, 'log' | 'warn'>} [o.log]
 */
function createWorkspaceController({ dir, driver, migrations, now = () => Date.now(), idGen = defaultId, events, log = console } = {}) {
  if (!dir || typeof dir !== 'string') throw new Error('createWorkspaceController: dir is required');
  const bus = events || createWorkspaceEvents({ now, log });
  let db = null;
  let opened = null;      // { migrated, preMigrationBackup, healthy, recovered }
  let failure = null;     // { code, message } when the file could not be opened
  let closed = false;

  // ── the file ─────────────────────────────────────────────────────────────

  function ensure() {
    if (db) return db;
    if (closed) { failure = { code: 'unavailable', message: 'The workspaces store is closed.' }; return null; }
    try {
      const o = openWorkspacesDb(dir, { driver, migrations, now: now() });
      const recovered = rows.getMeta(o.db, 'clean') === '0';
      o.db.transaction(() => {
        rows.setMeta(o.db, 'clean', '0');
        if (rows.getMeta(o.db, 'revision') === null) rows.setMeta(o.db, 'revision', '0');
      })();
      db = o.db;
      opened = { migrated: o.migrated, preMigrationBackup: o.preMigrationBackup, healthy: o.healthy, recovered };
      failure = null;
      if (o.migrated.applied) log.log?.(`[Workspaces] database at version ${o.migrated.to} (from ${o.migrated.from})`);
      if (recovered) log.warn?.('[Workspaces] the last run did not close the workspaces store cleanly; restoring what was saved');
      if (!o.healthy) log.warn?.('[Workspaces] the workspaces database failed its quick check');
      return db;
    } catch (err) {
      failure = { code: err && err.code === 'WORKSPACES_SCHEMA_TOO_NEW' ? 'too_new' : 'unavailable', message: String(err && err.message ? err.message : err).slice(0, 300) };
      log.warn?.(`[Workspaces] could not open: ${failure.message}`);
      return null;
    }
  }

  const unavailable = () => ({ ok: false, code: failure ? failure.code : 'unavailable', message: failure ? failure.message : 'The workspaces store is not available.' });
  const revisionOf = (d) => Number(rows.getMeta(d, 'revision')) || 0;
  const activeIdOf = (d) => rows.getMeta(d, 'active') || null;

  /**
   * One change: `fn(db)` runs inside a transaction and returns { value, event, type? }. The change
   * counter goes up in the same transaction; the event goes out after the commit.
   */
  function change(type, fn) {
    const d = ensure();
    if (!d) return unavailable();
    let out;
    let revision;
    try {
      d.transaction(() => {
        out = fn(d);
        if (out && out.unchanged) return;
        revision = revisionOf(d) + 1;
        rows.setMeta(d, 'revision', String(revision));
      })();
    } catch (err) {
      if (err instanceof Refusal) return { ok: false, code: err.code, message: err.message, ...(err.field ? { field: err.field } : {}), ...(err instanceof MapConflict ? { map: err.map } : {}) };
      log.warn?.(`[Workspaces] ${type} failed: ${err && err.message ? err.message : err}`);
      return { ok: false, code: 'failed', message: 'The change could not be saved.' };
    }
    if (out.unchanged) return { ok: true, unchanged: true, revision: revisionOf(d), ...(out.value || {}) };
    bus.emit(out.type || type, { revision, ...(out.event || {}) });
    return { ok: true, revision, ...(out.value || {}) };
  }

  /** A read: no transaction needed, never an event. */
  function read(fn) {
    const d = ensure();
    if (!d) return unavailable();
    try {
      return { ok: true, revision: revisionOf(d), ...fn(d) };
    } catch (err) {
      if (err instanceof Refusal) return { ok: false, code: err.code, message: err.message, ...(err.field ? { field: err.field } : {}) };
      log.warn?.(`[Workspaces] read failed: ${err && err.message ? err.message : err}`);
      return { ok: false, code: 'failed', message: 'The workspaces could not be read.' };
    }
  }

  // ── helpers inside a transaction ─────────────────────────────────────────

  function openWorkspace(d, id, field = 'id') {
    checkId('workspace', id, field);
    const w = rows.getWorkspace(d, id);
    if (!w) refuse('not_found', 'no such workspace', field);
    if (w.state !== 'open') refuse('not_open', 'that workspace is closed', field);
    return w;
  }

  /** Positions 0..n-1 in strip order (pinned first, order otherwise kept). */
  function normalize(d) {
    const list = rows.openWorkspaces(d);
    list.forEach((w, i) => { if (w.position !== i) rows.setPosition(d, w.id, i); });
    return list.map((w) => w.id);
  }

  function renumberPanels(d, workspaceId) {
    rows.panelsOf(d, workspaceId).forEach((p, i) => { if (p.position !== i) rows.setPanelPosition(d, p.id, i); });
  }

  function newWorkspace(d, { title, template = 'general', pinned = false, layout = {}, position }) {
    const at = now();
    const id = idGen('w');
    checkId('workspace', id, 'id');
    // Default: the end of its group (normalize() puts pinned ones first).
    rows.insertWorkspace(d, { id, title, template, pinned, layout, position: position ?? MAX_OPEN + 1, createdAt: at, updatedAt: at });
    return id;
  }

  function withPanels(d, w) {
    return { ...w, panels: rows.panelsOf(d, w.id) };
  }

  // ── operations ───────────────────────────────────────────────────────────

  /** The strip: open workspaces in order, the recently closed ones, and which is active. */
  function list() {
    return read((d) => ({
      activeId: activeIdOf(d),
      workspaces: rows.openWorkspaces(d).map((w) => ({ ...w, panelCount: rows.countPanels(d, w.id) })),
      closed: rows.closedWorkspaces(d, KEEP_CLOSED).map((w) => ({ id: w.id, title: w.title, closedAt: w.closedAt })),
    }));
  }

  /** One workspace with its panels (open or closed). */
  function get(raw) {
    const a = arg(raw);
    return read((d) => {
      checkId('workspace', a.id, 'id');
      const w = rows.getWorkspace(d, a.id);
      if (!w) refuse('not_found', 'no such workspace', 'id');
      return { workspace: withPanels(d, w) };
    });
  }

  function create(raw) {
    const a = arg(raw);
    return change('created', (d) => {
      const title = cleanTitle(a.title, { optional: true }) || 'New workspace';
      const template = a.template === undefined ? 'general' : a.template;
      if (!TEMPLATES.includes(template)) refuse('bad_request', 'unknown template', 'template');
      if (a.pinned !== undefined && typeof a.pinned !== 'boolean') refuse('bad_request', 'pinned must be true or false', 'pinned');
      if (rows.countOpen(d) >= MAX_OPEN) refuse('limit', `at most ${MAX_OPEN} workspaces can be open`);
      const id = newWorkspace(d, { title, template, pinned: Boolean(a.pinned) });
      normalize(d);
      const activate = a.activate !== false || !activeIdOf(d);
      if (activate) rows.setMeta(d, 'active', id);
      return { value: { workspace: rows.getWorkspace(d, id), activeId: activeIdOf(d) }, event: { workspaceId: id, activeId: activeIdOf(d) } };
    });
  }

  function rename(raw) {
    const a = arg(raw);
    return change('renamed', (d) => {
      checkId('workspace', a.id, 'id');
      const title = cleanTitle(a.title);
      const w = rows.getWorkspace(d, a.id);
      if (!w) refuse('not_found', 'no such workspace', 'id');
      if (w.title === title) return { unchanged: true, value: { workspace: w } };
      rows.updateWorkspace(d, w.id, { title }, now());
      return { value: { workspace: rows.getWorkspace(d, w.id) }, event: { workspaceId: w.id, title } };
    });
  }

  function close(raw) {
    const a = arg(raw);
    return change('closed', (d) => {
      const w = openWorkspace(d, a.id);
      const order = rows.openWorkspaces(d).map((x) => x.id);
      const at = now();
      rows.updateWorkspace(d, w.id, { state: 'closed', closedAt: at }, at);
      let activeId = activeIdOf(d);
      if (activeId === w.id) {
        const i = order.indexOf(w.id);
        const rest = order.filter((id) => id !== w.id);
        activeId = rest.length ? rest[Math.min(i, rest.length - 1)] : null;
        if (activeId) rows.setMeta(d, 'active', activeId); else rows.deleteMeta(d, 'active');
      }
      normalize(d);
      // Only the newest KEEP_CLOSED closed workspaces are kept for reopening.
      const pruned = d.prepare("select id from workspaces where state = 'closed' order by closed_at desc limit -1 offset ?").all(KEEP_CLOSED).map((r) => r.id);
      for (const id of pruned) rows.deleteWorkspace(d, id);
      return { value: { activeId, pruned }, event: { workspaceId: w.id, activeId, pruned } };
    });
  }

  /** Reopens the given closed workspace, or the one closed last. */
  function reopen(raw) {
    const a = arg(raw);
    return change('reopened', (d) => {
      let w;
      if (a.id !== undefined && a.id !== null) {
        checkId('workspace', a.id, 'id');
        w = rows.getWorkspace(d, a.id);
        if (!w) refuse('not_found', 'no such workspace', 'id');
        if (w.state !== 'closed') refuse('bad_request', 'that workspace is already open', 'id');
      } else {
        w = rows.closedWorkspaces(d, 1)[0];
        if (!w) refuse('not_found', 'no closed workspace to reopen');
      }
      if (rows.countOpen(d) >= MAX_OPEN) refuse('limit', `at most ${MAX_OPEN} workspaces can be open`);
      const at = now();
      rows.updateWorkspace(d, w.id, { state: 'open', closedAt: null, position: MAX_OPEN + 1 }, at);
      normalize(d);
      rows.setMeta(d, 'active', w.id);
      return { value: { workspace: withPanels(d, rows.getWorkspace(d, w.id)), activeId: w.id }, event: { workspaceId: w.id, activeId: w.id } };
    });
  }

  /** A copy right after the source: panels (new ids), layout, browser tabs and map view. Not tasks or history. */
  function duplicate(raw) {
    const a = arg(raw);
    return change('duplicated', (d) => {
      const src = openWorkspace(d, a.id);
      const title = cleanTitle(a.title, { optional: true }) || `${src.title} (copy)`.slice(0, MAX_TITLE);
      if (rows.countOpen(d) >= MAX_OPEN) refuse('limit', `at most ${MAX_OPEN} workspaces can be open`);
      const at = now();
      // Make room right after the source.
      for (const w of rows.openWorkspaces(d)) if (w.position > src.position) rows.setPosition(d, w.id, w.position + 1);
      const panels = rows.panelsOf(d, src.id);
      const idMap = new Map();
      for (const p of panels) idMap.set(p.id, checkId('panel', idGen('p'), 'id'));
      // The layout names panels by id: the copy's layout names the copies.
      let layoutText = JSON.stringify(src.layout || {});
      for (const [from, to] of idMap) layoutText = layoutText.split(from).join(to);
      const id = newWorkspace(d, { title, template: src.template, pinned: src.pinned, layout: JSON.parse(layoutText), position: src.position + 1 });
      for (const p of panels) {
        rows.insertPanel(d, { id: idMap.get(p.id), workspaceId: id, type: p.type, title: p.title, position: p.position, state: p.state, createdAt: at, updatedAt: at });
      }
      if (src.activePanelId && idMap.has(src.activePanelId)) rows.updateWorkspace(d, id, { activePanelId: idMap.get(src.activePanelId) }, at);
      for (const t of rows.browserTabsOf(d, src.id)) {
        rows.insertBrowserTab(d, { ...t, id: idGen('t'), workspace_id: id, panel_id: t.panel_id ? idMap.get(t.panel_id) || null : null, created_at: at, updated_at: at });
      }
      const map = rows.mapStateOf(d, src.id);
      if (map) rows.insertMapState(d, { ...map, workspace_id: id, updated_at: at });
      normalize(d);
      rows.setMeta(d, 'active', id);
      return { value: { workspace: withPanels(d, rows.getWorkspace(d, id)), activeId: id }, event: { workspaceId: id, sourceId: src.id, activeId: id } };
    });
  }

  /** `ids`: every open workspace once, in the new order. Pinned ones stay ahead of the rest. */
  function reorder(raw) {
    const a = arg(raw);
    return change('reordered', (d) => {
      if (!Array.isArray(a.ids) || a.ids.length > MAX_OPEN) refuse('bad_request', 'ids must be a list', 'ids');
      a.ids.forEach((id, i) => checkId('workspace', id, `ids[${i}]`));
      const open = rows.openWorkspaces(d).map((w) => w.id);
      const given = new Set(a.ids);
      if (given.size !== a.ids.length || a.ids.length !== open.length || open.some((id) => !given.has(id))) {
        refuse('bad_request', 'ids must name every open workspace exactly once', 'ids');
      }
      if (open.every((id, i) => id === a.ids[i])) return { unchanged: true, value: { order: open } };
      a.ids.forEach((id, i) => rows.setPosition(d, id, i));
      const order = normalize(d);
      return { value: { order }, event: { order } };
    });
  }

  function pin(raw) {
    const a = arg(raw);
    return change('pinned', (d) => {
      const w = openWorkspace(d, a.id);
      if (typeof a.pinned !== 'boolean') refuse('bad_request', 'pinned must be true or false', 'pinned');
      if (w.pinned === a.pinned) return { unchanged: true, value: { order: rows.openWorkspaces(d).map((x) => x.id) } };
      // Pinned: last of the pinned group. Unpinned: first of the rest.
      rows.updateWorkspace(d, w.id, { pinned: a.pinned, position: a.pinned ? MAX_OPEN + 1 : -1 }, now());
      const order = normalize(d);
      return { value: { order }, event: { workspaceId: w.id, pinned: a.pinned, order } };
    });
  }

  function switchTo(raw) {
    const a = arg(raw);
    return change('switched', (d) => {
      const w = openWorkspace(d, a.id);
      if (activeIdOf(d) === w.id) return { unchanged: true, value: { activeId: w.id } };
      rows.setMeta(d, 'active', w.id);
      return { value: { activeId: w.id }, event: { activeId: w.id } };
    });
  }

  function openPanel(raw) {
    const a = arg(raw);
    return change('panel-opened', (d) => {
      const w = openWorkspace(d, a.workspaceId, 'workspaceId');
      if (typeof a.type !== 'string' || !PANEL_TYPE.test(a.type)) refuse('bad_request', 'unknown panel type', 'type');
      const title = cleanTitle(a.title, { optional: true }) || '';
      const state = jsonText(a.state, MAX_PANEL_STATE_CHARS, 'state');
      if (SINGLE_PANEL_TYPES.includes(a.type)) {
        const existing = rows.panelsOf(d, w.id).find((p) => p.type === a.type);
        if (existing) return { unchanged: true, value: { panel: existing, existed: true } };
      }
      const count = rows.countPanels(d, w.id);
      if (count >= MAX_PANELS) refuse('limit', `at most ${MAX_PANELS} panels in one workspace`);
      let position = count;
      if (a.position !== undefined) {
        if (!Number.isInteger(a.position) || a.position < 0) refuse('bad_request', 'position must be a whole number from 0', 'position');
        position = Math.min(a.position, count);
        for (const p of rows.panelsOf(d, w.id)) if (p.position >= position) rows.setPanelPosition(d, p.id, p.position + 1);
      }
      const at = now();
      const id = checkId('panel', idGen('p'), 'id');
      rows.insertPanel(d, { id, workspaceId: w.id, type: a.type, title, position, state, createdAt: at, updatedAt: at });
      renumberPanels(d, w.id);
      rows.updateWorkspace(d, w.id, { activePanelId: id }, at);
      return { value: { panel: rows.getPanel(d, id) }, event: { workspaceId: w.id, panelId: id, panelType: a.type } };
    });
  }

  function closePanel(raw) {
    const a = arg(raw);
    return change('panel-closed', (d) => {
      checkId('panel', a.panelId, 'panelId');
      const p = rows.getPanel(d, a.panelId);
      if (!p) refuse('not_found', 'no such panel', 'panelId');
      const w = rows.getWorkspace(d, p.workspaceId);
      const order = rows.panelsOf(d, w.id).map((x) => x.id);
      rows.deletePanel(d, p.id);
      renumberPanels(d, w.id);
      if (w.activePanelId === p.id) {
        const rest = order.filter((id) => id !== p.id);
        const i = order.indexOf(p.id);
        rows.updateWorkspace(d, w.id, { activePanelId: rest.length ? rest[Math.min(i, rest.length - 1)] : null }, now());
      }
      return { value: { workspaceId: w.id }, event: { workspaceId: w.id, panelId: p.id } };
    });
  }

  /** Within a workspace (new position) or to another open workspace (at `position`, default the end). */
  function movePanel(raw) {
    const a = arg(raw);
    return change('panel-moved', (d) => {
      checkId('panel', a.panelId, 'panelId');
      const p = rows.getPanel(d, a.panelId);
      if (!p) refuse('not_found', 'no such panel', 'panelId');
      const from = openWorkspace(d, p.workspaceId, 'panelId');
      const to = a.workspaceId === undefined || a.workspaceId === null ? from : openWorkspace(d, a.workspaceId, 'workspaceId');
      if (a.position !== undefined && (!Number.isInteger(a.position) || a.position < 0)) refuse('bad_request', 'position must be a whole number from 0', 'position');
      const same = to.id === from.id;
      if (!same && SINGLE_PANEL_TYPES.includes(p.type) && rows.panelsOf(d, to.id).some((x) => x.type === p.type)) {
        refuse('limit', `that workspace already has a ${p.type} panel`, 'workspaceId');
      }
      if (!same && rows.countPanels(d, to.id) >= MAX_PANELS) refuse('limit', `at most ${MAX_PANELS} panels in one workspace`);
      const target = rows.panelsOf(d, to.id).map((x) => x.id).filter((id) => id !== p.id);
      const position = Math.min(a.position === undefined ? target.length : a.position, target.length);
      if (same && rows.panelsOf(d, to.id).findIndex((x) => x.id === p.id) === position) return { unchanged: true, value: { panel: p } };
      target.splice(position, 0, p.id);
      const at = now();
      if (!same) {
        rows.updatePanel(d, p.id, { workspaceId: to.id }, at);
        // A browser panel's tabs go with it.
        d.prepare('update browser_tabs set workspace_id = ?, updated_at = ? where panel_id = ?').run(to.id, at, p.id);
        if (from.activePanelId === p.id) rows.updateWorkspace(d, from.id, { activePanelId: null }, at);
        renumberPanels(d, from.id);
      }
      target.forEach((id, i) => rows.setPanelPosition(d, id, i));
      return { value: { panel: rows.getPanel(d, p.id) }, event: { panelId: p.id, panelType: p.type, from: from.id, to: to.id, position } };
    });
  }

  /** The renderer's save of one workspace: layout, active panel, and panels' titles and state. */
  function save(raw) {
    const a = arg(raw);
    return change('saved', (d) => {
      const w = openWorkspace(d, a.workspaceId, 'workspaceId');
      const fields = {};
      if (a.layout !== undefined) fields.layout = jsonText(a.layout, MAX_LAYOUT_CHARS, 'layout');
      if (a.activePanelId !== undefined) {
        if (a.activePanelId === null) fields.activePanelId = null;
        else {
          checkId('panel', a.activePanelId, 'activePanelId');
          const ap = rows.getPanel(d, a.activePanelId);
          if (!ap || ap.workspaceId !== w.id) refuse('not_found', 'that panel is not in this workspace', 'activePanelId');
          fields.activePanelId = ap.id;
        }
      }
      const panels = a.panels === undefined ? [] : a.panels;
      if (!Array.isArray(panels) || panels.length > MAX_PANELS) refuse('bad_request', 'panels must be a list', 'panels');
      const at = now();
      const updates = panels.map((item, i) => {
        const it = arg(item);
        checkId('panel', it.id, `panels[${i}].id`);
        const p = rows.getPanel(d, it.id);
        if (!p || p.workspaceId !== w.id) refuse('not_found', 'that panel is not in this workspace', `panels[${i}].id`);
        const f = {};
        if (it.title !== undefined) f.title = it.title === '' ? '' : cleanTitle(it.title, { field: `panels[${i}].title` });
        if (it.state !== undefined) f.state = jsonText(it.state, MAX_PANEL_STATE_CHARS, `panels[${i}].state`);
        return [p.id, f];
      });
      rows.updateWorkspace(d, w.id, fields, at);
      for (const [id, f] of updates) rows.updatePanel(d, id, f, at);
      return { value: { workspace: withPanels(d, rows.getWorkspace(d, w.id)) }, event: { workspaceId: w.id, panels: updates.map(([id]) => id) } };
    });
  }

  /**
   * Everything the window needs after a start or a reload: open workspaces with their panels, the
   * active one, and whether the last run ended without closing (a crash). Repairs a dangling
   * active id and makes one "General" workspace when none is open. A store that cannot be opened
   * is reported (code + message, and a 'restore-failed' event), never hidden.
   */
  function restore() {
    const d = ensure();
    if (!d) {
      const fail = unavailable();
      try { bus.emit('restore-failed', { code: fail.code, message: fail.message }); } catch { /* a listener never hides the failure */ }
      return fail;
    }
    const problems = [];
    if (opened && !opened.healthy) problems.push('quick_check_failed');
    const res = change('restored', (db2) => {
      let created = null;
      if (rows.countOpen(db2) === 0) {
        created = newWorkspace(db2, { title: DEFAULT_TITLE });
        normalize(db2);
      }
      const open = rows.openWorkspaces(db2);
      const before = activeIdOf(db2);
      let activeId = before;
      if (!activeId || !open.some((w) => w.id === activeId)) {
        activeId = open[0].id;
        rows.setMeta(db2, 'active', activeId);
        if (before) problems.push('active_repaired');
      }
      return {
        value: {
          activeId,
          recovered: Boolean(opened && opened.recovered),
          healthy: Boolean(opened && opened.healthy),
          migrated: opened ? opened.migrated : null,
          problems,
          workspaces: open.map((w) => withPanels(db2, w)),
          closed: rows.closedWorkspaces(db2, KEEP_CLOSED).map((w) => ({ id: w.id, title: w.title, closedAt: w.closedAt })),
        },
        event: { activeId, recovered: Boolean(opened && opened.recovered), created, problems: [...problems] },
      };
    });
    if (!res.ok) {
      try { bus.emit('restore-failed', { code: res.code, message: res.message }); } catch { /* reported in the answer */ }
    }
    return res;
  }

  /**
   * The Jarvis Browser's own rows (browser_tabs, bookmarks, browser_history; Phase D,
   * services/browser/*). `fn(db)` runs inside one transaction when `write` is set. These rows are
   * not workspace layout: no workspace event and no change-counter bump (the browser sends its
   * own 'browser:event'). Returns { ok: true, value } or the usual refusal.
   */
  function browserData(fn, { write = false } = {}) {
    const d = ensure();
    if (!d) return unavailable();
    try {
      const value = write ? d.transaction(() => fn(d))() : fn(d);
      return { ok: true, value };
    } catch (err) {
      if (err instanceof Refusal) return { ok: false, code: err.code, message: err.message, ...(err.field ? { field: err.field } : {}) };
      log.warn?.(`[Workspaces] browser data failed: ${err && err.message ? err.message : err}`);
      return { ok: false, code: 'failed', message: 'The browser data could not be saved.' };
    }
  }

  // ── the map (Phase E): one view per workspace, saved places and routes ──────

  const num = (v, field, min, max) => {
    if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) refuse('bad_request', `${field} must be a number from ${min} to ${max}`, field);
    return v;
  };
  const mapRow = (m) => (m ? {
    workspaceId: m.workspace_id,
    provider: m.provider,
    style: m.style,
    center: m.center_lat === null || m.center_lng === null ? null : { lat: m.center_lat, lng: m.center_lng },
    zoom: m.zoom,
    bearing: m.bearing,
    pitch: m.pitch,
    layers: (() => { try { return JSON.parse(m.layers || '{}'); } catch { return {}; } })(),
    updatedAt: m.updated_at,
  } : null);
  const locationRow = (l) => ({ id: l.id, workspaceId: l.workspace_id, name: l.name, lat: l.lat, lng: l.lng, note: l.note, createdAt: l.created_at });
  const routeRow = (r) => ({
    id: r.id, workspaceId: r.workspace_id, name: r.name, mode: r.mode, distanceM: r.distance_m, createdAt: r.created_at,
    points: (() => { try { return JSON.parse(r.points || '[]'); } catch { return []; } })(),
  });
  const optWorkspace = (d, v) => (v === undefined || v === null ? null : openWorkspace(d, v, 'workspaceId').id);

  /** The saved map view of one workspace, or `map: null` when it has none yet. */
  function mapGet(raw) {
    const a = arg(raw);
    return read((d) => {
      checkId('workspace', a.workspaceId, 'workspaceId');
      if (!rows.getWorkspace(d, a.workspaceId)) refuse('not_found', 'no such workspace', 'workspaceId');
      return { map: mapRow(rows.mapStateOf(d, a.workspaceId)) };
    });
  }

  /**
   * Writes the map view of a workspace whole: center, zoom, style, and markers / areas / routes /
   * history as `layers`.
   *
   * `baseUpdatedAt` (optional, the map panel sends it): the `updatedAt` of the row the caller's
   * edit started from. When the row changed since (Jarvis's map_* tools wrote it), the save is
   * refused with code 'conflict' and the current map, so the panel merges and saves again instead
   * of overwriting Jarvis's change; Jarvis's own saves never carry it, and the panel merges any
   * unsaved user edit into them (GeoMapPanel, state.ts mergeGeoMap). Neither side is lost silently.
   * `updatedAt` only ever goes up, so two saves in the same millisecond still differ.
   */
  function mapSave(raw) {
    const a = arg(raw);
    return change('map-saved', (d) => {
      const w = openWorkspace(d, a.workspaceId, 'workspaceId');
      const prev = rows.mapStateOf(d, w.id);
      if (a.baseUpdatedAt !== undefined && a.baseUpdatedAt !== null) {
        if (typeof a.baseUpdatedAt !== 'number' || !Number.isFinite(a.baseUpdatedAt) || a.baseUpdatedAt < 0) refuse('bad_request', 'baseUpdatedAt must be a time', 'baseUpdatedAt');
        const current = prev ? Number(prev.updated_at) : 0;
        if (current !== a.baseUpdatedAt) throw new MapConflict(mapRow(prev));
      }
      const provider = a.provider === undefined ? '' : a.provider;
      const style = a.style === undefined ? '' : a.style;
      if (typeof provider !== 'string' || !MAP_NAME.test(provider)) refuse('bad_request', 'provider is not a provider name', 'provider');
      if (typeof style !== 'string' || !MAP_NAME.test(style)) refuse('bad_request', 'style is not a style name', 'style');
      let lat = null;
      let lng = null;
      if (a.center !== undefined && a.center !== null) {
        const c = arg(a.center);
        lat = num(c.lat, 'center.lat', -90, 90);
        lng = num(c.lng, 'center.lng', -180, 180);
      }
      const zoom = a.zoom === undefined || a.zoom === null ? null : num(a.zoom, 'zoom', 0, 24);
      const bearing = a.bearing === undefined ? 0 : num(a.bearing, 'bearing', -360, 360);
      const pitch = a.pitch === undefined ? 0 : num(a.pitch, 'pitch', 0, 85);
      const layers = jsonText(a.layers, MAX_MAP_LAYERS_CHARS, 'layers');
      const at = Math.max(now(), prev ? Number(prev.updated_at) + 1 : 0);
      rows.upsertMapState(d, { workspace_id: w.id, provider, style, center_lat: lat, center_lng: lng, zoom, bearing, pitch, layers: JSON.stringify(layers), updated_at: at });
      // origin 'jarvis': the engine's map_* tools changed it (engine-bridge.js), so an open map panel loads it again.
      return { value: { map: mapRow(rows.mapStateOf(d, w.id)) }, event: { workspaceId: w.id, ...(a.origin === 'jarvis' ? { origin: 'jarvis' } : {}) } };
    });
  }

  /** Saved places: a workspace's own and the ones kept for every workspace (no workspace). */
  function locationsList(raw) {
    const a = arg(raw);
    return read((d) => {
      if (a.workspaceId !== undefined) checkId('workspace', a.workspaceId, 'workspaceId');
      return { locations: rows.savedLocationsOf(d, a.workspaceId).map(locationRow) };
    });
  }

  function locationSave(raw) {
    const a = arg(raw);
    return change('location-saved', (d) => {
      const workspaceId = optWorkspace(d, a.workspaceId);
      const name = cleanTitle(a.name, { field: 'name' });
      const lat = num(a.lat, 'lat', -90, 90);
      const lng = num(a.lng, 'lng', -180, 180);
      const note = a.note === undefined || a.note === '' ? '' : cleanTitle(a.note, { field: 'note' });
      if (rows.countSavedLocations(d) >= MAX_SAVED) refuse('limit', `at most ${MAX_SAVED} saved places`);
      const id = checkId('location', idGen('l'), 'id');
      rows.insertSavedLocation(d, { id, workspace_id: workspaceId, name, lat, lng, note, created_at: now() });
      return { value: { location: locationRow(rows.getSavedLocation(d, id)) }, event: { workspaceId, locationId: id } };
    });
  }

  function locationDelete(raw) {
    const a = arg(raw);
    return change('location-deleted', (d) => {
      checkId('location', a.id, 'id');
      const l = rows.getSavedLocation(d, a.id);
      if (!l) refuse('not_found', 'no such saved place', 'id');
      rows.deleteSavedLocation(d, l.id);
      return { value: { id: l.id }, event: { workspaceId: l.workspace_id, locationId: l.id } };
    });
  }

  function routesList(raw) {
    const a = arg(raw);
    return read((d) => {
      if (a.workspaceId !== undefined) checkId('workspace', a.workspaceId, 'workspaceId');
      return { routes: rows.savedRoutesOf(d, a.workspaceId).map(routeRow) };
    });
  }

  function routeSave(raw) {
    const a = arg(raw);
    return change('route-saved', (d) => {
      const workspaceId = optWorkspace(d, a.workspaceId);
      const name = cleanTitle(a.name, { field: 'name' });
      if (!Array.isArray(a.points) || a.points.length < 2 || a.points.length > MAX_ROUTE_POINTS) refuse('bad_request', `points must be 2 to ${MAX_ROUTE_POINTS} [lat, lng] pairs`, 'points');
      const points = a.points.map((p, i) => {
        if (!Array.isArray(p) || p.length !== 2) refuse('bad_request', 'each point is [lat, lng]', `points[${i}]`);
        return [num(p[0], `points[${i}][0]`, -90, 90), num(p[1], `points[${i}][1]`, -180, 180)];
      });
      const mode = a.mode === undefined ? '' : a.mode;
      if (!ROUTE_MODES.includes(mode)) refuse('bad_request', 'unknown route mode', 'mode');
      const distance = a.distanceM === undefined || a.distanceM === null ? null : num(a.distanceM, 'distanceM', 0, 1e8);
      if (rows.countSavedRoutes(d) >= MAX_SAVED) refuse('limit', `at most ${MAX_SAVED} saved routes`);
      const id = checkId('route', idGen('r'), 'id');
      rows.insertSavedRoute(d, { id, workspace_id: workspaceId, name, points: JSON.stringify(points), mode, distance_m: distance, created_at: now() });
      return { value: { route: routeRow(rows.getSavedRoute(d, id)) }, event: { workspaceId, routeId: id } };
    });
  }

  function routeDelete(raw) {
    const a = arg(raw);
    return change('route-deleted', (d) => {
      checkId('route', a.id, 'id');
      const r = rows.getSavedRoute(d, a.id);
      if (!r) refuse('not_found', 'no such saved route', 'id');
      rows.deleteSavedRoute(d, r.id);
      return { value: { id: r.id }, event: { workspaceId: r.workspace_id, routeId: r.id } };
    });
  }

  // ── tasks (Phase G): which workspace an engine task belongs to, and its checkpoints ──
  //
  // The engine's own store stays the one task system (audit T5): these rows only link a task to a
  // workspace (`engine_task_id`) and keep a checkpoint each time its steps move, so the tasks panel can
  // say where an interrupted task stopped. Not workspace layout: no change-counter bump and no event
  // (the task's own 'voice-beta:task' event already reaches the window).

  const stepCheckpoint = (steps) => {
    const list = Array.isArray(steps) ? steps.slice(0, 30) : [];
    const done = list.filter((st) => st && (st.status === 'done' || st.status === 'skipped')).length;
    const open = list.find((st) => st && (st.status === 'started' || st.status === 'needs_verify'))
      || list.find((st) => st && st.status === 'pending');
    const index = open ? list.indexOf(open) + 1 : 0;
    return { done, total: list.length, step: index, text: open ? String(open.text || '').slice(0, 160) : '', stepStatus: open ? String(open.status || '').slice(0, 20) : '' };
  };

  /**
   * One engine task summary (voice-beta shared.js taskSummary) → its workspace_tasks row and, when its
   * steps moved, one task_checkpoints row. A task without a workspace, or with one that does not
   * exist, is skipped ({ ok: true, skipped: true }).
   */
  function taskSync(raw) {
    const a = arg(raw);
    const d = ensure();
    if (!d) return unavailable();
    if (!ENGINE_TASK_ID.test(String(a.id || '')) || !ID.workspace.test(String(a.workspaceId || ''))) return { ok: true, skipped: true };
    try {
      return d.transaction(() => {
        if (!rows.getWorkspace(d, a.workspaceId)) return { ok: true, skipped: true };
        const status = TASK_STATUS.test(String(a.status || '')) ? a.status : 'queued';
        const title = String(a.goal || '').replace(CONTROL, ' ').slice(0, MAX_TITLE * 2);
        const role = String(a.role || a.agent || '').replace(CONTROL, '').slice(0, 40);
        const at = now();
        let row = d.prepare('select id from workspace_tasks where engine_task_id = ?').get(a.id);
        if (row) {
          d.prepare('update workspace_tasks set workspace_id = ?, title = ?, role = ?, status = ?, updated_at = ? where id = ?').run(a.workspaceId, title, role, status, at, row.id);
        } else {
          row = { id: checkId('task', idGen('k'), 'id') };
          d.prepare('insert into workspace_tasks (id, workspace_id, engine_task_id, title, role, status, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?)').run(row.id, a.workspaceId, a.id, title, role, status, at, at);
        }
        const point = { ...stepCheckpoint(a.steps), status };
        const data = JSON.stringify(point);
        const last = d.prepare('select data from task_checkpoints where task_id = ? order by id desc limit 1').get(row.id);
        let checkpoint = false;
        if (!last || last.data !== data) {
          d.prepare('insert into task_checkpoints (task_id, step, data, created_at) values (?, ?, ?, ?)').run(row.id, point.text, data, at);
          d.prepare('delete from task_checkpoints where task_id = ? and id not in (select id from task_checkpoints where task_id = ? order by id desc limit ?)').run(row.id, row.id, MAX_TASK_CHECKPOINTS);
          checkpoint = true;
        }
        return { ok: true, id: row.id, checkpoint };
      })();
    } catch (err) {
      if (err instanceof Refusal) return { ok: false, code: err.code, message: err.message };
      log.warn?.(`[Workspaces] task link failed: ${err && err.message ? err.message : err}`);
      return { ok: false, code: 'failed', message: 'The task link could not be saved.' };
    }
  }

  /** The tasks linked to one workspace (or every workspace), newest first, each with its last checkpoint. */
  function tasks(raw) {
    const a = arg(raw);
    return read((d) => {
      if (a.workspaceId !== undefined) checkId('workspace', a.workspaceId, 'workspaceId');
      const list = a.workspaceId === undefined
        ? d.prepare('select * from workspace_tasks order by updated_at desc limit ?').all(MAX_TASKS_LISTED)
        : d.prepare('select * from workspace_tasks where workspace_id = ? order by updated_at desc limit ?').all(a.workspaceId, MAX_TASKS_LISTED);
      const lastOf = d.prepare('select data, created_at from task_checkpoints where task_id = ? order by id desc limit 1');
      return {
        tasks: list.map((t) => {
          const cp = lastOf.get(t.id);
          let checkpoint = null;
          if (cp) { try { checkpoint = { ...JSON.parse(cp.data), at: cp.created_at }; } catch { checkpoint = null; } }
          return { id: t.id, engineTaskId: t.engine_task_id, workspaceId: t.workspace_id, title: t.title, role: t.role, status: t.status, createdAt: t.created_at, updatedAt: t.updated_at, checkpoint };
        }),
      };
    });
  }

  /**
   * Drops task links that are no longer useful, with their checkpoints: a finished task (done,
   * failed, cancelled, stopped) last changed more than `maxAgeMs` ago (30 days), and, when the
   * engine's full task list is given, a row whose engine task no longer exists. A row changed at or
   * after `listedAt` (the moment the list was read) is never dropped for being missing from it.
   * No event and no change-counter bump (task links are not layout).
   * @param {{ engineTaskIds?: string[]|null, listedAt?: number, maxAgeMs?: number }} [raw]
   */
  function taskPrune(raw) {
    const a = arg(raw);
    const d = ensure();
    if (!d) return unavailable();
    const at = now();
    const maxAge = Number.isFinite(a.maxAgeMs) && a.maxAgeMs >= 0 ? a.maxAgeMs : TASK_KEEP_MS;
    const known = Array.isArray(a.engineTaskIds) ? new Set(a.engineTaskIds.map(String)) : null;
    const listedAt = Number.isFinite(a.listedAt) ? a.listedAt : at;
    try {
      return d.transaction(() => {
        const marks = FINAL_TASK_STATUSES.map(() => '?').join(', ');
        const drop = new Set(d.prepare(`select id from workspace_tasks where status in (${marks}) and updated_at < ?`).all(...FINAL_TASK_STATUSES, at - maxAge).map((r) => r.id));
        if (known) {
          for (const r of d.prepare('select id, engine_task_id, updated_at from workspace_tasks where updated_at < ?').all(listedAt)) {
            if (!r.engine_task_id || !known.has(r.engine_task_id)) drop.add(r.id);
          }
        }
        const delCheckpoints = d.prepare('delete from task_checkpoints where task_id = ?');
        const delTask = d.prepare('delete from workspace_tasks where id = ?');
        for (const id of drop) { delCheckpoints.run(id); delTask.run(id); }
        return { ok: true, removed: drop.size };
      })();
    } catch (err) {
      log.warn?.(`[Workspaces] task clean-up failed: ${err && err.message ? err.message : err}`);
      return { ok: false, code: 'failed', message: 'The task links could not be cleaned.' };
    }
  }

  /** For diagnostics: facts only, never titles or panel contents. */
  function status() {
    if (!db) return { open: false, failure, file: path.join(dir, 'workspaces.db') };
    try {
      return { open: true, revision: revisionOf(db), openCount: rows.countOpen(db), version: Number(db.pragma('user_version', { simple: true })), recovered: Boolean(opened?.recovered), healthy: Boolean(opened?.healthy) };
    } catch (err) {
      return { open: true, error: String(err && err.message ? err.message : err).slice(0, 200) };
    }
  }

  /** App quit: marks a clean end and closes the file. Nothing is written after this. */
  function shutdown() {
    if (db) {
      try { rows.setMeta(db, 'clean', '1'); } catch (err) { log.warn?.(`[Workspaces] clean mark: ${err && err.message ? err.message : err}`); }
      closeWorkspacesDb(db);
    }
    db = null;
    closed = true;
  }

  return {
    list, get, create, rename, close, reopen, duplicate, reorder, pin, switchTo,
    openPanel, closePanel, movePanel, save, restore, status, shutdown,
    browserData,
    mapGet, mapSave, locationsList, locationSave, locationDelete, routesList, routeSave, routeDelete,
    taskSync, tasks, taskPrune,
    on: bus.on,
  };
}

module.exports = {
  createWorkspaceController, SINGLE_PANEL_TYPES, MAX_OPEN, MAX_PANELS, KEEP_CLOSED, MAX_TITLE, TEMPLATES, PANEL_TYPE, ID,
  MAX_PANEL_STATE_CHARS, MAX_LAYOUT_CHARS, MAX_MAP_LAYERS_CHARS, ROUTE_MODES, TASK_KEEP_MS,
};
