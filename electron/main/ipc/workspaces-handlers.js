'use strict';
/**
 * Workspaces (docs/JARVIS_WORKSPACE_PLAN.md Phase B): the window's commands to the Workspace
 * Controller (services/workspaces/controller.js), which is the only writer of workspace state.
 *
 *   workspaces:list         → { ok, revision, activeId, workspaces[], closed[] }
 *   workspaces:get          { id }                                  → { ok, workspace }
 *   workspaces:create       { title?, template?, pinned?, activate? } → { ok, workspace, activeId }
 *   workspaces:rename       { id, title }                           → { ok, workspace }
 *   workspaces:close        { id }                                  → { ok, activeId, pruned[] }
 *   workspaces:reopen       { id? }                                 → { ok, workspace, activeId }
 *   workspaces:duplicate    { id, title? }                          → { ok, workspace, activeId }
 *   workspaces:reorder      { ids[] }                               → { ok, order[] }
 *   workspaces:pin          { id, pinned }                          → { ok, order[] }
 *   workspaces:switch       { id }                                  → { ok, activeId }
 *   workspaces:open-panel   { workspaceId, type, title?, state?, position? } → { ok, panel }
 *   workspaces:close-panel  { panelId }                             → { ok, workspaceId }
 *   workspaces:move-panel   { panelId, workspaceId?, position? }    → { ok, panel }
 *   workspaces:save         { workspaceId, layout?, activePanelId?, panels? } → { ok, workspace }
 *   workspaces:restore      → { ok, activeId, recovered, healthy, problems[], workspaces[], closed[] }
 *   workspaces:tasks        { workspaceId? }                        → { ok, tasks[] }  (Phase G: engine tasks linked to
 *                                                                     a workspace, each with its last checkpoint)
 *
 * Every refusal is { ok: false, code, message?, field? }: bad_request (wrong type, shape or size,
 * checked here before the controller sees it, then again there), locked (Face Lock or signed
 * out: workspaces show what the user was working on), not_ready, and the controller's own codes.
 * Each committed change also reaches the window as one 'workspaces:event' (main.js forwards it).
 */
const { ipcMain: electronIpcMain } = require('electron');
const V = require('./validate');
const { jsonValue } = require('./channel-checks');

const bad = (err) => ({ ok: false, code: 'bad_request', field: err.field, message: `invalid input (${err.field}: ${err.code})` });
const WORKSPACE_ID = /^w_[0-9a-f]{16}$/;
const PANEL_ID = /^p_[0-9a-f]{16}$/;
const PANEL_TYPE = /^[a-z][a-z0-9-]{0,31}$/;
const TEMPLATES = ['general', 'research', 'coding', 'map', 'monitoring'];
const MAX_TITLE = 120;
const MAX_LIST = 50;
const MAX_PANELS = 24;

const wsId = (v, field = 'id') => V.stringArg(v, { field, max: 18, pattern: WORKSPACE_ID });
const optWsId = (v, field) => (v === undefined || v === null ? undefined : wsId(v, field));
const panelId = (v, field = 'panelId') => V.stringArg(v, { field, max: 18, pattern: PANEL_ID });
const title = (v, optional = false, field = 'title') => V.stringArg(v, { field, max: MAX_TITLE * 2, optional });
const position = (v) => V.numberArg(v, { field: 'position', min: 0, max: 1000, integer: true, optional: true });
const json = (v, field, maxChars) => (v === undefined ? undefined : jsonValue(v, { field, maxChars }));

/** Each channel's argument check: raw → the clean object the controller gets. */
const CHECKS = Object.freeze({
  'workspaces:list': () => ({}),
  'workspaces:restore': () => ({}),
  'workspaces:tasks': (a) => ({ workspaceId: optWsId(a.workspaceId, 'workspaceId') }),
  'workspaces:get': (a) => ({ id: wsId(a.id) }),
  'workspaces:create': (a) => ({
    title: title(a.title, true),
    template: V.enumArg(a.template, TEMPLATES, { field: 'template', optional: true }),
    pinned: V.boolArg(a.pinned, { field: 'pinned' }),
    activate: V.boolArg(a.activate, { field: 'activate' }),
  }),
  'workspaces:rename': (a) => ({ id: wsId(a.id), title: title(a.title) }),
  'workspaces:close': (a) => ({ id: wsId(a.id) }),
  'workspaces:reopen': (a) => ({ id: optWsId(a.id, 'id') }),
  'workspaces:duplicate': (a) => ({ id: wsId(a.id), title: title(a.title, true) }),
  'workspaces:reorder': (a) => ({ ids: V.arrayArg(a.ids, { field: 'ids', max: MAX_LIST }).map((id, i) => wsId(id, `ids[${i}]`)) }),
  'workspaces:pin': (a) => ({ id: wsId(a.id), pinned: V.boolArg(a.pinned, { field: 'pinned', optional: false }) }),
  'workspaces:switch': (a) => ({ id: wsId(a.id) }),
  'workspaces:open-panel': (a) => ({
    workspaceId: wsId(a.workspaceId, 'workspaceId'),
    type: V.stringArg(a.type, { field: 'type', max: 32, pattern: PANEL_TYPE }),
    title: title(a.title, true),
    state: json(a.state, 'state', 200_000),
    position: position(a.position),
  }),
  'workspaces:close-panel': (a) => ({ panelId: panelId(a.panelId) }),
  'workspaces:move-panel': (a) => ({ panelId: panelId(a.panelId), workspaceId: optWsId(a.workspaceId, 'workspaceId'), position: position(a.position) }),
  'workspaces:save': (a) => ({
    workspaceId: wsId(a.workspaceId, 'workspaceId'),
    layout: json(a.layout, 'layout', 100_000),
    activePanelId: a.activePanelId === null ? null : (a.activePanelId === undefined ? undefined : panelId(a.activePanelId, 'activePanelId')),
    panels: a.panels === undefined ? undefined : V.arrayArg(a.panels, { field: 'panels', max: MAX_PANELS }).map((p, i) => {
      const o = V.objectArg(p, { field: `panels[${i}]`, optional: false });
      return {
        id: panelId(o.id, `panels[${i}].id`),
        title: title(o.title, true, `panels[${i}].title`),
        state: json(o.state, `panels[${i}].state`, 200_000),
      };
    }),
  }),
});

/** Channel → controller method. */
const METHODS = Object.freeze({
  'workspaces:list': 'list',
  'workspaces:get': 'get',
  'workspaces:create': 'create',
  'workspaces:rename': 'rename',
  'workspaces:close': 'close',
  'workspaces:reopen': 'reopen',
  'workspaces:duplicate': 'duplicate',
  'workspaces:reorder': 'reorder',
  'workspaces:pin': 'pin',
  'workspaces:switch': 'switchTo',
  'workspaces:open-panel': 'openPanel',
  'workspaces:close-panel': 'closePanel',
  'workspaces:move-panel': 'movePanel',
  'workspaces:save': 'save',
  'workspaces:restore': 'restore',
  'workspaces:tasks': 'tasks',
});
const CHANNELS = Object.freeze(Object.keys(METHODS));

/** Drops keys whose value is undefined, so the controller sees only what was sent. */
const compact = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));

/**
 * @param {object} o
 * @param {() => any} o.getController   the Workspace Controller (null until main.js made it)
 * @param {() => boolean} [o.isLocked]  Face Lock or signed out
 * @param {() => boolean} [o.isSignedOut]  signed out (the refusal then says `signed_out`, not `locked`)
 * @param {() => any} [o.getWindow]     the main window: each committed change is sent to it
 */
function registerWorkspaces({ getController, isLocked = () => false, isSignedOut = () => false, getWindow = () => null, ipcMain = electronIpcMain, log = console } = {}) {
  const locked = () => { try { return Boolean(isLocked()); } catch { return true; } };
  // Which reason the window shows: signed out, or Face Lock (both refuse the same way).
  const lockCode = () => { try { return isSignedOut() ? 'signed_out' : 'locked'; } catch { return 'locked'; } };
  const failed = (err) => {
    log.warn?.(`[Workspaces] handler failed: ${err && err.message ? err.message : err}`);
    return { ok: false, code: 'failed', message: 'The workspaces could not be changed.' };
  };
  const controller = () => { try { return getController?.() || null; } catch { return null; } };

  const run = (channel) => V.guard((_e, raw) => {
    const args = compact(CHECKS[channel](V.objectArg(raw, { depth: 6 })));
    if (locked()) return { ok: false, code: lockCode() };
    const c = controller();
    if (!c) return { ok: false, code: 'not_ready' };
    return c[METHODS[channel]](args);
  }, bad, failed);

  // Written out one by one: tools/check-ipc.js finds handlers by their literal channel name.
  ipcMain.handle('workspaces:list', run('workspaces:list'));
  ipcMain.handle('workspaces:get', run('workspaces:get'));
  ipcMain.handle('workspaces:create', run('workspaces:create'));
  ipcMain.handle('workspaces:rename', run('workspaces:rename'));
  ipcMain.handle('workspaces:close', run('workspaces:close'));
  ipcMain.handle('workspaces:reopen', run('workspaces:reopen'));
  ipcMain.handle('workspaces:duplicate', run('workspaces:duplicate'));
  ipcMain.handle('workspaces:reorder', run('workspaces:reorder'));
  ipcMain.handle('workspaces:pin', run('workspaces:pin'));
  ipcMain.handle('workspaces:switch', run('workspaces:switch'));
  ipcMain.handle('workspaces:open-panel', run('workspaces:open-panel'));
  ipcMain.handle('workspaces:close-panel', run('workspaces:close-panel'));
  ipcMain.handle('workspaces:move-panel', run('workspaces:move-panel'));
  ipcMain.handle('workspaces:save', run('workspaces:save'));
  ipcMain.handle('workspaces:restore', run('workspaces:restore'));
  ipcMain.handle('workspaces:tasks', run('workspaces:tasks'));

  // One event per committed change, to the main window only.
  let unsubscribe = () => {};
  const attach = () => {
    const c = controller();
    if (!c || typeof c.on !== 'function') return false;
    unsubscribe();
    unsubscribe = c.on((event) => {
      try {
        const win = getWindow();
        if (win && !win.isDestroyed()) win.webContents.send('workspaces:event', event);
      } catch { /* the window is gone; it reads the whole state again when it comes back */ }
    });
    return true;
  };
  attach();

  return { channels: CHANNELS, attach, detach: () => { unsubscribe(); unsubscribe = () => {}; } };
}

module.exports = { registerWorkspaces, CHANNELS, CHECKS };
