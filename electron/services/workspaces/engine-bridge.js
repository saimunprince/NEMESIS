'use strict';
/**
 * The engine's Phase F tools on the app side (docs/JARVIS_WORKSPACE_PLAN.md Phase F).
 *
 * Engine event {"event":"workspace","id","action":"<area>.<verb>","args"} (jarvis_voice/workspaces.py,
 * browser_ui.py, geomap.py) → voice-beta/bridges.js `_onWorkspace` → run(action, args) here → the
 * answer goes back with POST /workspace/result.
 *
 *   workspace.*  the Workspace Controller (controller.js): it checks ids, titles, limits itself; the
 *                engine is a second caller, never trusted more than the window.
 *   browser.*    the Jarvis Browser (services/browser/controller.js + automation.js): every page
 *                action through automation.run (guards, the approval banner before an action that
 *                commits the user, user takeover, emergency stop); tabs / history / bookmarks
 *                through the controller. Acts on the given tab, else the active tab of the active
 *                workspace. `approved` from the engine is never passed on.
 *   map.*        the active workspace's map_state row (the same shapes the map panel saves), saved
 *                places, and the geo service (provider and key in main). A save made here carries
 *                origin 'jarvis' so an open map panel loads it.
 *
 * Answers are plain objects { ok: true, ... } or { ok: false, code, message }. Never throws.
 * stopAll() (the emergency stop's 'workspaces' target) answers every call still in flight with
 * code 'stopped'.
 */
const crypto = require('crypto');
const { checkOutsideUrl } = require('../outside-url');

const WS_ID = /^w_[0-9a-f]{16}$/;
const PANEL_ID = /^p_[0-9a-f]{16}$/;
const TAB_ID = /^t_[0-9a-f]{16}$/;
const MARKER_ID = /^[A-Za-z0-9_-]{1,40}$/;
const PANEL_TYPES = ['visual', 'tasks', 'files', 'research', 'monitoring', 'browser', 'map'];
const MAP_TYPES = ['map'];
const KEYS = { enter: 'Enter', tab: 'Tab', escape: 'Escape' };
const DIRECTIONS = ['up', 'down', 'top', 'bottom'];
const ROUTE_MODES = ['driving', 'walking', 'cycling'];
const MAX_MARKERS = 200;
const MAX_AREAS = 50;
const MAX_POINTS = 500;
const DEFAULT_SEARCH = 'https://duckduckgo.com/?q=';

const refuse = (code, message) => ({ ok: false, code, message });
const bad = (message) => refuse('invalid_input', message);
const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const str = (v, max) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max) : '');
const isNum = (v, min, max) => typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;
const newId = (prefix) => `${prefix}${crypto.randomBytes(5).toString('hex')}`;

function point(p, field) {
  if (Array.isArray(p) && p.length === 2 && isNum(p[0], -90, 90) && isNum(p[1], -180, 180)) return { lat: p[0], lng: p[1] };
  const o = obj(p);
  if (isNum(o.lat, -90, 90) && isNum(o.lng, -180, 180)) return { lat: o.lat, lng: o.lng };
  throw Object.assign(new Error(`${field} is not a point on the map`), { invalid: true });
}

/**
 * @param {object} o
 * @param {() => any} o.getWorkspaces    the Workspace Controller
 * @param {() => any} [o.getBrowser]     the Jarvis Browser controller
 * @param {() => any} [o.getAutomation]  its automation (run(action, args))
 * @param {() => any} [o.getGeo]         the geo service
 * @param {() => string} [o.searchUrl]   the user's search engine's base URL (settings.js SEARCH_ENGINES)
 * @param {() => boolean} [o.isLocked]
 */
function createWorkspaceEngineBridge({ getWorkspaces, getBrowser = () => null, getAutomation = () => null, getGeo = () => null, searchUrl = () => DEFAULT_SEARCH, isLocked = () => false, log = console } = {}) {
  const locked = () => { try { return Boolean(isLocked()); } catch { return true; } };

  function ws() {
    const c = getWorkspaces && getWorkspaces();
    return c || null;
  }

  /** The workspace to act on: the given id, else the active one. */
  function workspaceOf(c, given) {
    if (given !== undefined && given !== null && given !== '') {
      if (typeof given !== 'string' || !WS_ID.test(given)) return [null, bad('workspace_id is not a workspace id')];
      return [given, null];
    }
    const l = c.list();
    if (!l.ok) return [null, l];
    if (!l.activeId) return [null, refuse('not_found', 'No workspace is open.')];
    return [l.activeId, null];
  }

  /** Makes sure the workspace has a panel of one of these types; true when one was opened now. */
  function ensurePanel(c, workspaceId, types) {
    const g = c.get({ id: workspaceId });
    if (!g.ok) return g;
    const panels = Array.isArray(g.workspace?.panels) ? g.workspace.panels : [];
    if (panels.some((p) => types.includes(p.type))) return { ok: true, opened: false };
    const r = c.openPanel({ workspaceId, type: types[0] });
    return r.ok ? { ok: true, opened: true, panelId: r.panel?.id } : r;
  }

  // ── workspace.* ─────────────────────────────────────────────────────────

  const panelRow = (p) => ({ id: p.id, type: p.type, title: p.title || '', position: p.position });
  const wsRow = (w) => (w ? {
    id: w.id, title: w.title, template: w.template, pinned: Boolean(w.pinned), state: w.state,
    ...(typeof w.panelCount === 'number' ? { panelCount: w.panelCount } : {}),
    ...(w.activePanelId !== undefined ? { activePanelId: w.activePanelId } : {}),
    ...(Array.isArray(w.panels) ? { panels: w.panels.map(panelRow) } : {}),
  } : w);

  function workspace(verb, a) {
    const c = ws();
    if (!c) return refuse('unavailable', 'The workspaces are not available.');
    switch (verb) {
      case 'list': {
        const r = c.list();
        return r.ok ? { ok: true, activeId: r.activeId, workspaces: r.workspaces.map(wsRow), closed: r.closed } : r;
      }
      case 'create': {
        const r = c.create({ title: a.title, template: a.template, activate: a.activate });
        return r.ok ? { ...r, workspace: wsRow(r.workspace) } : r;
      }
      case 'close': return c.close({ id: a.workspace_id });
      case 'switch': return c.switchTo({ id: a.workspace_id });
      case 'rename': {
        const r = c.rename({ id: a.workspace_id, title: a.title });
        return r.ok ? { ...r, workspace: wsRow(r.workspace) } : r;
      }
      case 'duplicate': {
        const r = c.duplicate({ id: a.workspace_id, title: a.title });
        return r.ok ? { ...r, workspace: wsRow(r.workspace) } : r;
      }
      case 'reorder': return c.reorder({ ids: a.ids });
      case 'restore': {
        const r = c.reopen(a.workspace_id ? { id: a.workspace_id } : {});
        return r.ok ? { ...r, workspace: wsRow(r.workspace) } : r;
      }
      case 'get_state': {
        const [id, err] = workspaceOf(c, a.workspace_id);
        if (err) return err;
        const r = c.get({ id });
        return r.ok ? { ok: true, workspace: wsRow(r.workspace) } : r;
      }
      case 'open_panel': {
        if (!PANEL_TYPES.includes(a.type)) return bad('type is not a panel type');
        const [id, err] = workspaceOf(c, a.workspace_id);
        if (err) return err;
        let state;
        if (a.type === 'browser' && a.url !== undefined) {
          const url = str(a.url, 2000);
          // R4-URL-13: the app's one reading of an address (outside-url.js), as for browser_open.
          if (!checkOutsideUrl(url, { http: true }).ok) return bad('url must be a plain http(s) address');
          state = { initialUrl: url };
        }
        return c.openPanel({ workspaceId: id, type: a.type, title: a.title, ...(state ? { state } : {}) });
      }
      case 'close_panel':
        if (typeof a.panel_id !== 'string' || !PANEL_ID.test(a.panel_id)) return bad('panel_id is not a panel id');
        return c.closePanel({ panelId: a.panel_id });
      case 'resolve_active': {
        // What "the active one" is right now: the engine's task coordinator (tasks/coordinator.py) locks the
        // real ids, so an explicit id and "active" naming the same thing never let two workflows through.
        // Read-only and cheap: the workspace list and the active workspace's tab list.
        const l = c.list();
        if (!l.ok) return l;
        const activeId = typeof l.activeId === 'string' && WS_ID.test(l.activeId) ? l.activeId : null;
        let activeTabId = null;
        const b = getBrowser && getBrowser();
        if (b && activeId) {
          try {
            const t = b.list({ workspaceId: activeId });
            if (t && t.ok !== false && typeof t.activeId === 'string' && TAB_ID.test(t.activeId)) activeTabId = t.activeId;
          } catch { /* no tab known: the engine locks the workspace as a whole */ }
        }
        return { ok: true, activeId, activeTabId };
      }
      default: return refuse('bad_action', 'Unknown workspace action.');
    }
  }

  // ── browser.* ───────────────────────────────────────────────────────────

  async function browser(verb, a) {
    const c = ws();
    const b = getBrowser && getBrowser();
    const auto = getAutomation && getAutomation();
    if (!c || !b || !auto) return refuse('unavailable', 'The Jarvis Browser is not available.');
    if (a.tab_id !== undefined && (typeof a.tab_id !== 'string' || !TAB_ID.test(a.tab_id))) return bad('tab_id is not a tab id');
    const [wsId, err] = workspaceOf(c, undefined);
    if (err) return err;
    const tabs = () => b.list({ workspaceId: wsId });
    const tabOf = () => a.tab_id || tabs().activeId || null;
    const page = (r, extra = {}) => {
      if (!r || !r.ok) return r || refuse('failed', 'The browser did not answer.');
      const t = r.tab || {};
      return { ok: true, url: r.url ?? t.url ?? '', title: r.title ?? t.title ?? '', tabId: r.tabId ?? t.id ?? null, ...extra };
    };
    const act = async (name, args = {}) => {
      const tabId = tabOf();
      if (!tabId) return refuse('no_tab', 'No browser tab is open. Use browser_open first.');
      return auto.run(name, { ...args, tabId });
    };
    async function openUrl(url, newTab) {
      const panel = ensurePanel(c, wsId, ['browser']);
      if (!panel.ok) return panel;
      const extra = panel.opened ? { panelOpened: true } : {};
      const tabId = a.tab_id || (newTab ? null : tabs().activeId);
      // A new tab goes through the automation queue too (one action at a time, stopped by the
      // emergency stop), never straight to the controller.
      if (!tabId) return page(await auto.run('new_tab', { url, workspaceId: wsId }), extra);
      return page(await auto.run('open', { url, tabId }), extra);
    }
    switch (verb) {
      case 'open': {
        const url = str(a.url, 2000);
        if (!url) return bad('url is required');
        return openUrl(url, a.new_tab === true);
      }
      case 'search': {
        const q = str(a.query, 500);
        if (!q) return bad('query is required');
        let base = DEFAULT_SEARCH;
        try { base = searchUrl() || DEFAULT_SEARCH; } catch { /* default */ }
        return openUrl(`${base}${encodeURIComponent(q)}`, a.new_tab === true);
      }
      case 'new_tab': {
        const url = a.url === undefined ? '' : str(a.url, 2000);
        const panel = ensurePanel(c, wsId, ['browser']);
        if (!panel.ok) return panel;
        const r = await auto.run('new_tab', { url, workspaceId: wsId });
        return r && r.ok ? { ok: true, tab: r.tab, tabId: r.tab?.id || null } : r;
      }
      case 'close_tab':
        if (!a.tab_id) return bad('tab_id is required');
        return auto.run('close_tab', { tabId: a.tab_id });
      case 'switch_tab':
        if (!a.tab_id) return bad('tab_id is required');
        return auto.run('switch_tab', { tabId: a.tab_id });
      case 'get_tabs': return tabs();
      case 'read_page': return act('read');
      case 'click': {
        if (!Number.isInteger(a.index) || a.index < 0) return bad('index must be a whole number');
        return page(await act('click', { index: a.index }));
      }
      case 'type': {
        if (!Number.isInteger(a.index) || a.index < 0) return bad('index must be a whole number');
        if (typeof a.text !== 'string' || a.text.length > 2000) return bad('text must be at most 2000 characters');
        return act('type', { index: a.index, text: a.text });
      }
      case 'press': {
        const key = KEYS[String(a.key || '').toLowerCase()];
        if (!key) return bad('key must be Enter, Tab or Escape');
        return page(await act('press', { key }));
      }
      case 'scroll':
        if (!DIRECTIONS.includes(a.direction)) return bad('direction must be up, down, top or bottom');
        return act('scroll', { direction: a.direction });
      case 'screenshot': return act('screenshot');
      case 'back': return page(await act('back'));
      case 'forward': return page(await act('forward'));
      case 'reload': {
        const tabId = tabOf();
        if (!tabId) return refuse('no_tab', 'No browser tab is open.');
        const r = await b.reload({ tabId });
        if (!r.ok) return r;
        const info = tabs().tabs.find((t) => t.id === tabId) || {};
        return { ok: true, tabId, url: info.url || '', title: info.title || '' };
      }
      case 'bookmark': {
        const tabId = tabOf();
        if (!tabId) return refuse('no_tab', 'No browser tab is open.');
        const all = b.list({ workspaceId: null });
        const info = [...tabs().tabs, ...(all.tabs || [])].find((t) => t.id === tabId);
        if (!info || !info.url) return refuse('not_loaded', 'That tab has no page to bookmark.');
        return b.bookmarks.add({ url: info.url, title: str(a.title, 300) || info.title || '', workspaceId: wsId });
      }
      case 'get_history': {
        const limit = Number.isInteger(a.limit) && a.limit >= 1 && a.limit <= 100 ? a.limit : 30;
        return b.history.list({ query: str(a.query, 200), limit });
      }
      default: return refuse('bad_action', 'Unknown browser action.');
    }
  }

  // ── map.* ───────────────────────────────────────────────────────────────

  function readMap(c, wsId) {
    const r = c.mapGet({ workspaceId: wsId });
    if (!r.ok) return [null, r];
    const m = r.map;
    const layers = obj(m && m.layers);
    return [{
      provider: m ? m.provider || '' : '',
      style: m ? m.style || '' : '',
      center: m && m.center ? m.center : null,
      zoom: m && typeof m.zoom === 'number' ? m.zoom : null,
      bearing: m && typeof m.bearing === 'number' ? m.bearing : 0,
      pitch: m && typeof m.pitch === 'number' ? m.pitch : 0,
      layers: {
        version: 1,
        markers: Array.isArray(layers.markers) ? layers.markers : [],
        areas: Array.isArray(layers.areas) ? layers.areas : [],
        routes: Array.isArray(layers.routes) ? layers.routes : [],
        history: Array.isArray(layers.history) ? layers.history : [],
      },
    }, null];
  }

  function saveMap(c, wsId, m) {
    return c.mapSave({
      workspaceId: wsId, provider: m.provider, style: m.style, center: m.center,
      zoom: m.zoom === null ? undefined : m.zoom, bearing: m.bearing, pitch: m.pitch, layers: m.layers, origin: 'jarvis',
    });
  }

  async function map(verb, a) {
    const c = ws();
    const geo = getGeo && getGeo();
    if (!c) return refuse('unavailable', 'The map is not available.');
    const needGeo = () => (geo ? null : refuse('unavailable', 'The map service is not running.'));
    const [wsId, err] = workspaceOf(c, undefined);
    if (err) return err;
    switch (verb) {
      case 'open': {
        const panel = ensurePanel(c, wsId, MAP_TYPES);
        if (!panel.ok) return panel;
        const st = geo ? geo.status() : { configured: false, reason: 'unavailable' };
        return { ok: true, configured: Boolean(st.configured && !st.locked), reason: st.reason || '', panelOpened: panel.opened };
      }
      case 'search_location': {
        const e = needGeo(); if (e) return e;
        const q = str(a.query, 200);
        if (!q) return bad('query is required');
        return geo.search({ query: q, limit: a.limit, ...(a.near ? { near: point(a.near, 'near') } : {}) });
      }
      case 'geocode': {
        const e = needGeo(); if (e) return e;
        const q = str(a.query, 200);
        if (!q) return bad('query is required');
        return geo.geocode({ query: q, limit: a.limit });
      }
      case 'reverse_geocode': {
        const e = needGeo(); if (e) return e;
        const p = point(a, 'the point');
        return geo.reverse(p);
      }
      case 'find_route': {
        const e = needGeo(); if (e) return e;
        if (!Array.isArray(a.points) || a.points.length < 2 || a.points.length > 25) return bad('points must be 2 to 25 [lat, lng] pairs');
        const pts = a.points.map((p, i) => { const q = point(p, `points[${i}]`); return [q.lat, q.lng]; });
        if (a.mode !== undefined && !ROUTE_MODES.includes(a.mode)) return bad('mode must be driving, walking or cycling');
        const r = await geo.route({ points: pts, mode: a.mode || 'driving' });
        return r.ok ? { ok: true, routes: Array.isArray(r.results) ? r.results : [] } : r;
      }
      case 'add_marker': {
        const p = point(a, 'the marker');
        const [m, e] = readMap(c, wsId); if (e) return e;
        if (m.layers.markers.length >= MAX_MARKERS) return refuse('limit', `At most ${MAX_MARKERS} markers.`);
        const marker = { id: newId('m'), lat: p.lat, lng: p.lng, label: str(a.label, 120) || `#${m.layers.markers.length + 1}` };
        const note = str(a.note, 240);
        if (note) marker.note = note;
        m.layers.markers.push(marker);
        if (!m.center) { m.center = p; m.zoom = 12; }
        const r = saveMap(c, wsId, m);
        return r.ok ? { ok: true, marker } : r;
      }
      case 'remove_marker': {
        if (typeof a.marker_id !== 'string' || !MARKER_ID.test(a.marker_id)) return bad('marker_id is not a marker id');
        const [m, e] = readMap(c, wsId); if (e) return e;
        const before = m.layers.markers.length;
        m.layers.markers = m.layers.markers.filter((x) => obj(x).id !== a.marker_id);
        if (m.layers.markers.length === before) return refuse('not_found', 'There is no marker with that id on this map.');
        const r = saveMap(c, wsId, m);
        return r.ok ? { ok: true, removed: a.marker_id } : r;
      }
      case 'set_view': {
        const p = point(a, 'the centre');
        if (a.zoom !== undefined && !isNum(a.zoom, 0, 22)) return bad('zoom must be 0 to 22');
        const [m, e] = readMap(c, wsId); if (e) return e;
        m.center = p;
        if (a.zoom !== undefined) m.zoom = a.zoom; else if (m.zoom === null) m.zoom = 10;
        const r = saveMap(c, wsId, m);
        return r.ok ? { ok: true, center: m.center, zoom: m.zoom } : r;
      }
      case 'draw_area': {
        if (!Array.isArray(a.points) || a.points.length < 3 || a.points.length > MAX_POINTS) return bad(`points must be 3 to ${MAX_POINTS} [lat, lng] pairs`);
        const pts = a.points.map((p, i) => point(p, `points[${i}]`));
        const [m, e] = readMap(c, wsId); if (e) return e;
        if (m.layers.areas.length >= MAX_AREAS) return refuse('limit', `At most ${MAX_AREAS} areas.`);
        const area = { id: newId('a'), label: str(a.label, 120), points: pts };
        m.layers.areas.push(area);
        if (!m.center) { m.center = pts[0]; m.zoom = 12; }
        const r = saveMap(c, wsId, m);
        return r.ok ? { ok: true, area } : r;
      }
      case 'save_location': {
        const p = point(a, 'the place');
        return c.locationSave({ workspaceId: wsId, name: a.name, lat: p.lat, lng: p.lng, ...(a.note ? { note: a.note } : {}) });
      }
      case 'get_state': {
        const g = c.mapGet({ workspaceId: wsId });
        if (!g.ok) return g;
        const l = c.locationsList({ workspaceId: wsId });
        return { ok: true, map: g.map, locations: l.ok ? l.locations : [] };
      }
      default: return refuse('bad_action', 'Unknown map action.');
    }
  }

  // Emergency stop (emergency-stop.js target 'workspaces'): every call in flight answers 'stopped'
  // at once; the page action itself is ended by the 'browser' target (automation.js stopAll).
  const inFlight = new Set();
  let stops = 0;

  /** Ends every engine call that is still running. Never throws. */
  function stopAll(reason = 'app') {
    const n = inFlight.size;
    stops += 1;
    for (const end of [...inFlight]) { try { end(); } catch { /* already answered */ } }
    inFlight.clear();
    return { ok: true, stopped: n, reason: String(reason).slice(0, 20) };
  }

  function status() { return { running: inFlight.size, stops }; }

  /** One engine action. Never throws. Ended early by stopAll(). */
  function run(action, args) {
    let end = null;
    const stopped = new Promise((resolve) => { end = () => resolve(refuse('stopped', 'Stopped by the user.')); });
    inFlight.add(end);
    return Promise.race([runOne(action, args), stopped]).finally(() => inFlight.delete(end));
  }

  async function runOne(action, args) {
    const name = String(action || '');
    const a = obj(args);
    if (Object.keys(a).some((k) => k === '__proto__' || k === 'constructor' || k === 'prototype')) return bad('refused field name');
    // Only the user's yes on the app's own banner may approve; the engine's word never does.
    delete a.approved;
    const [area, verb] = name.split('.');
    if (locked()) return refuse('locked', 'Jarvis is locked. Unlock it first.');
    try {
      if (area === 'workspace') return workspace(verb, a);
      if (area === 'browser') return await browser(verb, a);
      if (area === 'map') return await map(verb, a);
      return refuse('bad_action', 'Unknown action.');
    } catch (err) {
      if (err && err.invalid) return bad(err.message);
      try { log.warn?.(`[Workspaces] engine ${name} failed: ${err && err.message ? err.message : err}`); } catch { /* no log */ }
      return refuse('failed', 'The action did not work.');
    }
  }

  return { run, stopAll, status };
}

module.exports = { createWorkspaceEngineBridge, PANEL_TYPES, MAP_TYPES };
