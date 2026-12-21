'use strict';
/**
 * Jarvis Browser (docs/JARVIS_WORKSPACE_PLAN.md Phase D): the window's commands to the browser
 * controller (services/browser/controller.js). Pages in the browser have no preload and their own
 * session; they cannot reach these handlers (main.js serves IPC only to the app's own pages, and
 * these also answer only the main window).
 *
 *   browser:list           { workspaceId? }                         → { ok, workspaceId, activeId, tabs[] }
 *   browser:restore        { workspaceId }                          → same as list (saved tabs back)
 *   browser:new-tab        { workspaceId?, url?, activate? }        → { ok, tab, activeId }
 *   browser:close-tab      { tabId }                                → { ok, tabId, activeId }
 *   browser:switch-tab     { tabId }                                → { ok, activeId, tab }
 *   browser:reorder-tabs   { workspaceId?, ids[] }                  → { ok, order[] }
 *   browser:navigate       { tabId, input }                         → { ok, tab } (address or search text)
 *   browser:back | browser:forward | browser:reload | browser:stop   { tabId } → { ok, tabId }
 *   browser:find           { tabId, text, forward?, findNext? }     → { ok, requestId } (results: 'find' events)
 *   browser:find-stop      { tabId }                                → { ok }
 *   browser:zoom           { tabId, level? | delta? | reset? }      → { ok, zoom }
 *   browser:screenshot     { tabId }                                → { ok, url, image: { data (base64 PNG), mimeType } }
 *   browser:set-view       { workspaceId?, rect: {x,y,width,height} | null, visible? } → { ok, shown }
 *   browser:overlay        { open, id? }                            → { ok, hidden }
 *   browser:release        { tabId }                                → { ok, userControl: false }
 *   browser:bookmarks      { folder? }                              → { ok, bookmarks[] }
 *   browser:bookmark-add   { url, title?, folder?, workspaceId? }   → { ok, bookmark, existed }
 *   browser:bookmark-remove { id }                                  → { ok, id }
 *   browser:history        { query?, limit?, before?, workspaceId? } → { ok, entries[] }
 *   browser:history-clear  { since? }                               → { ok, removed }
 *   browser:downloads      → { ok, downloads[] }
 *   browser:download-cancel { id }                                  → { ok, id }
 *   browser:settings-get   → { ok, settings }
 *   browser:settings-set   { persistProfile?, recordHistory?, downloadsDir?, searchEngine? } → { ok, settings }
 *   browser:clear-data     { history? }                             → { ok, history }
 *   browser:automation-status → { ok, running, tabId, queued }
 *   browser:permission-answer { id, allow }                         → { ok, id, allow } (remembered for the site)
 *   browser:permission-pending { workspaceId? }                     → { ok, asks[] } (questions still open)
 *   browser:permissions    → { ok, permissions: [{ origin, permission, allow, at }] }
 *   browser:permission-revoke { origin, permission? }               → { ok, removed }
 *
 * Every refusal is { ok: false, code, message?, field? }: bad_request (checked here), locked (Face
 * Lock or signed out; the view is hidden too), forbidden (not the main window), not_ready, and the
 * controller's own codes. Each change also reaches the main window as one 'browser:event'.
 */
const { ipcMain: electronIpcMain } = require('electron');
const V = require('./validate');

const bad = (err) => ({ ok: false, code: 'bad_request', field: err.field, message: `invalid input (${err.field}: ${err.code})` });
const WORKSPACE_ID = /^w_[0-9a-f]{16}$/;
const TAB_ID = /^t_[0-9a-f]{16}$/;
const BOOKMARK_ID = /^b_[0-9a-f]{16}$/;
const DOWNLOAD_ID = /^d_[0-9a-f]{12}$/;
const OVERLAY_ID = /^[a-z0-9:_-]{1,40}$/i;
const ASK_ID = /^q_[0-9a-f]{12}$/;
const ORIGIN = /^https?:\/\/[a-z0-9.[\]:-]{1,260}$/i;
const PERMISSIONS = ['camera', 'microphone', 'geolocation', 'notifications', 'clipboard-read'];

const wsId = (v, optional = true) => V.stringArg(v, { field: 'workspaceId', max: 18, pattern: WORKSPACE_ID, optional });
const tabId = (v, field = 'tabId') => V.stringArg(v, { field, max: 18, pattern: TAB_ID });
const text = (v, field, max, optional = true) => V.stringArg(v, { field, max, optional });
const rectArg = (v) => {
  if (v === null || v === undefined) return null;
  const o = V.objectArg(v, { field: 'rect', depth: 1, optional: false });
  const n = (k) => V.numberArg(o[k], { field: `rect.${k}`, min: k === 'x' || k === 'y' ? -20000 : 0, max: 20000 });
  return { x: n('x'), y: n('y'), width: n('width'), height: n('height') };
};

/** Each channel's argument check: raw → the clean object the controller gets. */
const CHECKS = Object.freeze({
  'browser:list': (a) => ({ workspaceId: wsId(a.workspaceId) }),
  'browser:restore': (a) => ({ workspaceId: wsId(a.workspaceId, false) }),
  'browser:new-tab': (a) => ({ workspaceId: wsId(a.workspaceId), url: text(a.url, 'url', 4000), activate: V.boolArg(a.activate, { field: 'activate' }) }),
  'browser:close-tab': (a) => ({ tabId: tabId(a.tabId) }),
  'browser:switch-tab': (a) => ({ tabId: tabId(a.tabId) }),
  'browser:reorder-tabs': (a) => ({ workspaceId: wsId(a.workspaceId), ids: V.arrayArg(a.ids, { field: 'ids', max: 60 }).map((id, i) => tabId(id, `ids[${i}]`)) }),
  'browser:navigate': (a) => ({ tabId: tabId(a.tabId), input: text(a.input, 'input', 4000, false) }),
  'browser:back': (a) => ({ tabId: tabId(a.tabId) }),
  'browser:forward': (a) => ({ tabId: tabId(a.tabId) }),
  'browser:reload': (a) => ({ tabId: tabId(a.tabId) }),
  'browser:stop': (a) => ({ tabId: tabId(a.tabId) }),
  'browser:find': (a) => ({ tabId: tabId(a.tabId), text: text(a.text, 'text', 200, false), forward: V.boolArg(a.forward, { field: 'forward' }), findNext: V.boolArg(a.findNext, { field: 'findNext' }) }),
  'browser:find-stop': (a) => ({ tabId: tabId(a.tabId) }),
  'browser:zoom': (a) => ({
    tabId: tabId(a.tabId),
    level: V.numberArg(a.level, { field: 'level', min: 0.25, max: 5, optional: true }),
    delta: V.numberArg(a.delta, { field: 'delta', min: -2, max: 2, optional: true }),
    reset: V.boolArg(a.reset, { field: 'reset' }),
  }),
  'browser:screenshot': (a) => ({ tabId: tabId(a.tabId) }),
  'browser:set-view': (a) => ({ workspaceId: wsId(a.workspaceId), rect: rectArg(a.rect), visible: V.boolArg(a.visible, { field: 'visible' }) }),
  'browser:overlay': (a) => ({ open: V.boolArg(a.open, { field: 'open', optional: false }), id: V.stringArg(a.id, { field: 'id', max: 40, pattern: OVERLAY_ID, optional: true }) }),
  'browser:release': (a) => ({ tabId: tabId(a.tabId) }),
  'browser:bookmarks': (a) => ({ folder: text(a.folder, 'folder', 80) }),
  'browser:bookmark-add': (a) => ({ url: text(a.url, 'url', 4000, false), title: text(a.title, 'title', 300), folder: text(a.folder, 'folder', 80), workspaceId: wsId(a.workspaceId) }),
  'browser:bookmark-remove': (a) => ({ id: V.stringArg(a.id, { field: 'id', max: 18, pattern: BOOKMARK_ID }) }),
  'browser:history': (a) => ({
    query: text(a.query, 'query', 200),
    limit: V.numberArg(a.limit, { field: 'limit', min: 1, max: 500, integer: true, optional: true }),
    before: V.numberArg(a.before, { field: 'before', min: 0, max: 8.64e15, integer: true, optional: true }),
    workspaceId: wsId(a.workspaceId),
  }),
  'browser:history-clear': (a) => ({ since: V.numberArg(a.since, { field: 'since', min: 0, max: 8.64e15, integer: true, optional: true }) }),
  'browser:downloads': () => ({}),
  'browser:download-cancel': (a) => ({ id: V.stringArg(a.id, { field: 'id', max: 14, pattern: DOWNLOAD_ID }) }),
  'browser:settings-get': () => ({}),
  'browser:settings-set': (a) => ({
    persistProfile: V.boolArg(a.persistProfile, { field: 'persistProfile' }),
    recordHistory: V.boolArg(a.recordHistory, { field: 'recordHistory' }),
    downloadsDir: text(a.downloadsDir, 'downloadsDir', 1024),
    searchEngine: V.enumArg(a.searchEngine, ['duckduckgo', 'google', 'bing'], { field: 'searchEngine', optional: true }),
  }),
  'browser:clear-data': (a) => ({ history: V.boolArg(a.history, { field: 'history' }) }),
  'browser:automation-status': () => ({}),
  'browser:permission-answer': (a) => ({ id: V.stringArg(a.id, { field: 'id', max: 14, pattern: ASK_ID }), allow: V.boolArg(a.allow, { field: 'allow', optional: false }) }),
  'browser:permission-pending': (a) => ({ workspaceId: wsId(a.workspaceId) }),
  'browser:permissions': () => ({}),
  'browser:permission-revoke': (a) => ({ origin: V.stringArg(a.origin, { field: 'origin', max: 270, pattern: ORIGIN }), permission: V.enumArg(a.permission, PERMISSIONS, { field: 'permission', optional: true }) }),
});
const CHANNELS = Object.freeze(Object.keys(CHECKS));

/** Drops keys whose value is undefined, so the controller sees only what was sent. */
const compact = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));

/** Channel → what it does with the clean arguments. */
function act(channel, c, a, { settings, automation }) {
  switch (channel) {
    case 'browser:list': return c.list(a);
    case 'browser:restore': return c.restore(a);
    case 'browser:new-tab': return c.newTab(a);
    case 'browser:close-tab': return c.closeTab(a);
    case 'browser:switch-tab': return c.switchTab(a);
    case 'browser:reorder-tabs': return c.reorderTabs(a);
    case 'browser:navigate': return c.navigate(a);
    case 'browser:back': return c.back(a);
    case 'browser:forward': return c.forward(a);
    case 'browser:reload': return c.reload(a);
    case 'browser:stop': return c.stop(a);
    case 'browser:find': return c.find(a);
    case 'browser:find-stop': return c.stopFind(a);
    case 'browser:zoom': return c.zoom(a);
    case 'browser:screenshot': return c.screenshot(a);
    case 'browser:set-view': return c.setView(a);
    case 'browser:overlay': return c.setOverlay(a);
    case 'browser:release': return c.release(a);
    case 'browser:bookmarks': return c.bookmarks.list(a);
    case 'browser:bookmark-add': return c.bookmarks.add(a);
    case 'browser:bookmark-remove': return c.bookmarks.remove(a);
    case 'browser:history': return c.history.list(a);
    case 'browser:history-clear': return c.history.clear(a);
    case 'browser:downloads': return c.downloads.list();
    case 'browser:download-cancel': return c.downloads.cancel(a);
    case 'browser:settings-get': return settings ? { ok: true, settings: settings.get() } : { ok: false, code: 'not_ready' };
    case 'browser:settings-set': return settings ? settings.set(a) : { ok: false, code: 'not_ready' };
    case 'browser:clear-data': return c.clearData(a);
    case 'browser:permission-answer': return c.answerPermission(a);
    case 'browser:permission-pending': return c.permissions.pending(a);
    case 'browser:permissions': return c.permissions.list();
    case 'browser:permission-revoke': return c.permissions.revoke(a);
    case 'browser:automation-status': return { ok: true, ...(automation ? automation.status() : { running: false, tabId: null, queued: 0 }) };
    default: return { ok: false, code: 'bad_request' };
  }
}

/**
 * @param {object} o
 * @param {() => any} o.getController          the browser controller
 * @param {{ get: Function, set: Function }} [o.settings]   services/browser/settings.js
 * @param {() => any} [o.getAutomation]        services/browser/automation.js
 * @param {() => boolean} [o.isLocked]         Face Lock or signed out
 * @param {() => any} [o.getWindow]            the main window: the only sender served, and where events go
 */
function registerBrowser({ getController, settings = null, getAutomation = () => null, isLocked = () => false, getWindow = () => null, ipcMain = electronIpcMain, log = console } = {}) {
  const locked = () => { try { return Boolean(isLocked()); } catch { return true; } };
  const failed = (err) => {
    log.warn?.(`[Browser] handler failed: ${err && err.message ? err.message : err}`);
    return { ok: false, code: 'failed', message: 'The browser could not do that.' };
  };
  const controller = () => { try { return getController?.() || null; } catch { return null; } };
  const fromMainWindow = (event) => {
    try {
      const win = getWindow();
      return Boolean(win && !win.isDestroyed() && event && event.sender === win.webContents);
    } catch { return false; }
  };

  const run = (channel) => V.guard((event, raw) => {
    if (!fromMainWindow(event)) return { ok: false, code: 'forbidden' };
    const args = compact(CHECKS[channel](V.objectArg(raw, { depth: 3 })));
    const c = controller();
    if (!c) return { ok: false, code: 'not_ready' };
    if (locked()) {
      // Locked: nothing changes, and no page stays on screen.
      if (channel === 'browser:set-view' || channel === 'browser:overlay') c.setView({ workspaceId: null, rect: null, visible: false });
      return { ok: false, code: 'locked' };
    }
    let automation = null;
    try { automation = getAutomation(); } catch { automation = null; }
    return act(channel, c, args, { settings, automation });
  }, bad, failed);

  // Written out one by one: tools/check-ipc.js finds handlers by their literal channel name.
  ipcMain.handle('browser:list', run('browser:list'));
  ipcMain.handle('browser:restore', run('browser:restore'));
  ipcMain.handle('browser:new-tab', run('browser:new-tab'));
  ipcMain.handle('browser:close-tab', run('browser:close-tab'));
  ipcMain.handle('browser:switch-tab', run('browser:switch-tab'));
  ipcMain.handle('browser:reorder-tabs', run('browser:reorder-tabs'));
  ipcMain.handle('browser:navigate', run('browser:navigate'));
  ipcMain.handle('browser:back', run('browser:back'));
  ipcMain.handle('browser:forward', run('browser:forward'));
  ipcMain.handle('browser:reload', run('browser:reload'));
  ipcMain.handle('browser:stop', run('browser:stop'));
  ipcMain.handle('browser:find', run('browser:find'));
  ipcMain.handle('browser:find-stop', run('browser:find-stop'));
  ipcMain.handle('browser:zoom', run('browser:zoom'));
  ipcMain.handle('browser:screenshot', run('browser:screenshot'));
  ipcMain.handle('browser:set-view', run('browser:set-view'));
  ipcMain.handle('browser:overlay', run('browser:overlay'));
  ipcMain.handle('browser:release', run('browser:release'));
  ipcMain.handle('browser:bookmarks', run('browser:bookmarks'));
  ipcMain.handle('browser:bookmark-add', run('browser:bookmark-add'));
  ipcMain.handle('browser:bookmark-remove', run('browser:bookmark-remove'));
  ipcMain.handle('browser:history', run('browser:history'));
  ipcMain.handle('browser:history-clear', run('browser:history-clear'));
  ipcMain.handle('browser:downloads', run('browser:downloads'));
  ipcMain.handle('browser:download-cancel', run('browser:download-cancel'));
  ipcMain.handle('browser:settings-get', run('browser:settings-get'));
  ipcMain.handle('browser:settings-set', run('browser:settings-set'));
  ipcMain.handle('browser:clear-data', run('browser:clear-data'));
  ipcMain.handle('browser:automation-status', run('browser:automation-status'));
  ipcMain.handle('browser:permission-answer', run('browser:permission-answer'));
  ipcMain.handle('browser:permission-pending', run('browser:permission-pending'));
  ipcMain.handle('browser:permissions', run('browser:permissions'));
  ipcMain.handle('browser:permission-revoke', run('browser:permission-revoke'));

  // Every browser event, to the main window only.
  let unsubscribe = () => {};
  const attach = () => {
    const c = controller();
    if (!c || typeof c.on !== 'function') return false;
    unsubscribe();
    unsubscribe = c.on((event) => {
      try {
        const win = getWindow();
        if (win && !win.isDestroyed()) win.webContents.send('browser:event', event);
      } catch { /* the window is gone; it lists the tabs again when it comes back */ }
    });
    return true;
  };
  attach();

  return { channels: CHANNELS, attach, detach: () => { unsubscribe(); unsubscribe = () => {}; } };
}

module.exports = { registerBrowser, CHANNELS, CHECKS };
