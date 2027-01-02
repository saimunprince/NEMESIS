'use strict';
/**
 * Jarvis Browser controller (the workspace plan Phase D, the decisions record 0006).
 *
 * The visible browser inside the Visual Hub: tabs (tabs.js, one WebContentsView each), placed by
 * the main process over the rectangle the renderer's browser panel reports, hidden while an app
 * overlay is open. Every page follows the shared guards (guards.js): public http(s) only with DNS
 * checked on every request, permissions denied except the askable ones (camera, microphone,
 * geolocation, notifications, clipboard-read), which are asked per site in the panel and
 * remembered per origin (settings.js sitePermissions); never asked while automation drives the
 * tab (denied then), no <webview>, no HTTP auth. A response that
 * still came from a private address (DNS rebinding) closes that one tab.
 *
 * Pop-ups open as a new tab after the same URL checks (at most POPUPS_PER_WINDOW per tab in
 * POPUP_WINDOW_MS), or are refused. Downloads always ask (downloads.js). History and bookmarks
 * live in workspaces.db (history.js, bookmarks.js); a workspace's open tabs are saved to its
 * `browser_tabs` rows and come back with restore().
 *
 * Answers are plain objects: { ok: true, ... } or { ok: false, code, message? }. Codes:
 * bad_request, not_found, limit, address_refused / protocol_refused / dns_failed / invalid_url /
 * credentials_refused (URL checks), no_window, unavailable, failed.
 * Each change reaches listeners (on) as one event; main.js forwards them as 'browser:event'.
 */
const crypto = require('crypto');
const dns = require('dns');
const guards = require('./guards');
const { TabSet, tabInfo, PARTITION, PERSIST_PARTITION } = require('./tabs');
const { createDownloads } = require('./downloads');
const { createHistory } = require('./history');
const { createBookmarks } = require('./bookmarks');
const { SEARCH_ENGINES } = require('./settings');

const POPUPS_PER_WINDOW = 3;
const POPUP_WINDOW_MS = 10 * 1000;
const SAVE_DELAY_MS = 600;
// Background tabs (live but not shown) give their page back after this long; the tab keeps its
// address and loads it again when shown (Phase H limits). First values, not measured.
const SUSPEND_AFTER_MS = 10 * 60 * 1000;
const SWEEP_MS = 60 * 1000;
// How long a page may take to say whether it is busy before it is suspended anyway.
const SUSPEND_CHECK_MS = 1500;
const ZOOM_MIN = 0.25;
const ZOOM_MAX = 5;
const MAX_FIND = 200;
const TAB_ID = /^t_[0-9a-f]{16}$/;
// A permission question waits this long for the person, then counts as a "no" (not remembered).
const PERMISSION_WAIT_MS = 60 * 1000;
const MAX_ASKS_PER_TAB = 3;
const ASK_ID = /^q_[0-9a-f]{12}$/;
const WS_ID = /^w_[0-9a-f]{16}$/;

const NOT_A_SEARCH = /^(javascript|vbscript|data|file|blob|about|view-source|chrome|devtools|mailto|tel):/i;

const refuse = (code, message) => ({ ok: false, code, message });

/**
 * What the address bar's text means: an address (https:// added when missing) or a search.
 * Returns the URL text to check; the guards decide if it may be opened.
 */
function toUrl(input, engine = 'duckduckgo') {
  const text = String(input ?? '').trim();
  if (!text) return '';
  // "site:example.com news" or "python: sort a list" is a search. An address with a space in it is
  // not: a file path or a script must never be sent to the search engine.
  const wordsWithColon = /\s/.test(text) && !/^[^:]*:[/\\]/.test(text) && !NOT_A_SEARCH.test(text);
  if (/^[a-z][a-z0-9+.-]*:/i.test(text) && !wordsWithColon && !/^[^\s/]+:\d+(\/|$)/.test(text)) return text; // has a scheme (not host:port)
  const looksLikeHost = !/\s/.test(text) && /^[^\s/?#]+\.[^\s/?#]{2,}([/?#].*)?$/.test(text);
  if (looksLikeHost || /^[^\s/]+:\d+(\/|$)/.test(text)) return `https://${text}`;
  const base = SEARCH_ENGINES[engine] || SEARCH_ENGINES.duckduckgo;
  return `${base}${encodeURIComponent(text)}`;
}

/** A rectangle from the renderer: finite, non-negative, not absurd. */
function cleanRect(rect) {
  if (!rect || typeof rect !== 'object') return null;
  const n = (v) => (Number.isFinite(Number(v)) ? Math.round(Number(v)) : NaN);
  const r = { x: n(rect.x), y: n(rect.y), width: n(rect.width), height: n(rect.height) };
  if (Object.values(r).some((v) => !Number.isFinite(v))) return null;
  if (r.width < 0 || r.height < 0 || r.width > 20000 || r.height > 20000 || Math.abs(r.x) > 20000 || Math.abs(r.y) > 20000) return null;
  return r;
}

/**
 * @param {object} o
 * @param {object} [o.electron]                       { WebContentsView, session } (tests pass fakes)
 * @param {() => any} [o.getWindow]                   the main BrowserWindow (views go in its contentView)
 * @param {(fn, opts) => any} [o.data]                 workspaces browserData (history, bookmarks, tabs)
 * @param {{ get: () => object }} [o.settings]         settings.js
 * @param {Function} [o.lookup]                       dns.lookup (tests)
 * @param {(kind:string, fields:object) => void} [o.onSecurity]
 * @param {Pick<Console,'log'|'warn'>} [o.log]
 */
function createBrowserController({ electron, getWindow = () => null, data = null, settings = null, lookup = dns.lookup, onSecurity = () => {}, log = console, now = () => Date.now(), idGen, maxTabs, maxLive, saveDelayMs = SAVE_DELAY_MS, suspendAfterMs = SUSPEND_AFTER_MS, sweepMs = SWEEP_MS } = {}) {
  const listeners = new Set();
  const dnsCache = new Map();
  const prepared = new Map();          // partition -> session
  const active = new Map();            // workspaceId|'' -> tab id
  const popups = new Map();            // tab id -> [times]
  const saveTimers = new Map();        // workspaceId -> timer
  const lastRecorded = new Map();      // tab id -> url last written to history
  const overlays = new Set();
  const shown = { workspaceId: null, rect: null, visible: false };
  const attached = new Set();          // tab ids whose view is in the window
  let closed = false;

  const getSettings = () => { try { return settings?.get?.() || {}; } catch { return {}; } };
  const e = () => electron || require('electron');
  const security = (kind, fields) => { try { onSecurity(kind, { source: 'jarvis-browser', ...fields }); } catch { /* never break the browser */ } };

  function emit(type, payload = {}) {
    // Automation took a tab: its open permission questions are answered "no" first.
    if (type === 'automation' && payload.active && payload.tabId) dropAsks(payload.tabId, 'automation');
    const event = Object.freeze({ type, at: now(), ...payload });
    for (const fn of [...listeners]) {
      try { fn(event); } catch (err) { log.warn?.(`[Browser] listener failed: ${err?.message || err}`); }
    }
    return event;
  }
  function on(fn) {
    if (typeof fn !== 'function') return () => {};
    listeners.add(fn);
    return () => listeners.delete(fn);
  }

  const downloads = createDownloads({
    getFolder: () => getSettings().downloadsDir || (() => { try { return e().app?.getPath?.('downloads') || ''; } catch { return ''; } })(),
    onEvent: (ev) => emit(ev.type, ev),
    onSecurity: security,
    now,
  });
  const history = createHistory({ data, getSettings, now });
  const bookmarks = createBookmarks({ data, now });

  /** The session for a partition, prepared once with the shared guards. */
  function sessionFor(persist) {
    const partition = persist ? PERSIST_PARTITION : PARTITION;
    if (prepared.has(partition)) return prepared.get(partition);
    const ses = e().session.fromPartition(partition);
    guards.prepareSession(ses, {
      lookup,
      cache: dnsCache,
      onBlocked: (url, r, details) => {
        security('browser_blocked', { reason: r.code, host: guards.safeHost(url) });
        const tab = details && tabs.byWebContentsId(details.webContentsId);
        if (tab && details.resourceType === 'mainFrame') emit('blocked', { tabId: tab.id, url: String(url).slice(0, 300), code: r.code, message: r.message });
      },
      onPrivateResponse: (details) => {
        const tab = tabs.byWebContentsId(details.webContentsId ?? details.webContents?.id);
        security('browser_blocked', { reason: 'private_address_after_check', host: guards.safeHost(details.url), closed: tab ? 'tab' : 'none' });
        if (tab) setImmediate(() => { closeTab({ tabId: tab.id }, 'private_address'); });
      },
      onDownload: (event, item, wc) => {
        const tab = wc ? tabs.byWebContentsId(wc.id) : null;
        downloads.handle(event, item, { tabId: tab ? tab.id : null });
      },
      onPermission: (wc, names, origin, answer) => askPermission(wc, names, origin, answer),
      checkPermission: (wc, names, origin) => Boolean(wc && tabs.byWebContentsId(wc.id)) && names.every((n) => permissionOf(origin, n) === 'allow'),
    });
    prepared.set(partition, ses);
    return ses;
  }

  // ── per-site permissions ─────────────────────────────────────────────────

  const asks = new Map();               // ask id -> { tabId, workspaceId, origin, names, answer, timer }
  const permissionOf = (origin, name) => { try { return settings?.permissionOf?.(origin, name) ?? null; } catch { return null; } };

  /** A page asked for camera / microphone / location / notifications / clipboard reading. */
  function askPermission(wc, names, origin, answer) {
    const tab = wc ? tabs.byWebContentsId(wc.id) : null;
    if (!tab || closed) return answer(false);
    if (tab.automating > 0) {
      // Never asked while Jarvis drives the page: the person could not tell who wanted it.
      security('browser_permission', { permission: names.join('+'), host: guards.safeHost(origin), answer: 'denied_automation' });
      return answer(false);
    }
    const known = names.map((n) => permissionOf(origin, n));
    if (known.includes('deny')) return answer(false);
    if (known.every((k) => k === 'allow')) return answer(true);
    if ([...asks.values()].filter((q) => q.tabId === tab.id).length >= MAX_ASKS_PER_TAB) return answer(false);
    const id = `q_${crypto.randomBytes(6).toString('hex')}`;
    const timer = setTimeout(() => settlePermission(id, false, { remember: false, reason: 'timeout' }), PERMISSION_WAIT_MS);
    timer.unref?.();
    asks.set(id, { tabId: tab.id, workspaceId: tab.workspaceId, origin, names, answer, timer });
    emit('permission', { tabId: tab.id, workspaceId: tab.workspaceId, ask: { id, origin, permissions: [...names] } });
  }

  function settlePermission(id, allow, { remember = true, reason = 'answered' } = {}) {
    const q = asks.get(id);
    if (!q) return false;
    asks.delete(id);
    clearTimeout(q.timer);
    if (remember) for (const n of q.names) { try { settings?.rememberPermission?.(q.origin, n, allow, now()); } catch { /* answered anyway */ } }
    security('browser_permission', { permission: q.names.join('+'), host: guards.safeHost(q.origin), answer: allow ? 'allowed' : reason === 'answered' ? 'denied' : `denied_${reason}` });
    try { q.answer(Boolean(allow)); } catch { /* the page is gone */ }
    emit('permission-done', { tabId: q.tabId, workspaceId: q.workspaceId, id, allow: Boolean(allow), reason });
    return true;
  }

  /** Every open question of a tab is answered "no" (tab closed, left the site, automation took it). */
  function dropAsks(tabId, reason, keepOrigin = null) {
    for (const [id, q] of [...asks]) if (q.tabId === tabId && q.origin !== keepOrigin) settlePermission(id, false, { remember: false, reason });
  }

  /** The person's answer from the panel's banner; remembered for the site. */
  function answerPermission({ id, allow } = {}) {
    if (!ASK_ID.test(String(id || '')) || typeof allow !== 'boolean') return refuse('bad_request', 'Unknown question.');
    const q = asks.get(id);
    if (!q) return refuse('not_found', 'That question was already answered or has expired.');
    const tab = tabs.get(q.tabId);
    if (tab && tab.automating > 0 && allow) {
      settlePermission(id, false, { remember: false, reason: 'automation' });
      return refuse('automation', 'Jarvis is using this page; asked again later.');
    }
    settlePermission(id, allow);
    return { ok: true, id, allow };
  }

  const permissions = {
    list: () => ({ ok: true, permissions: settings?.listPermissions ? settings.listPermissions() : [] }),
    revoke: ({ origin, permission } = {}) => (settings?.revokePermission ? settings.revokePermission(origin, permission) : refuse('unavailable', 'No settings.')),
    pending: ({ workspaceId = null } = {}) => ({ ok: true, asks: [...asks.entries()].filter(([, q]) => (q.workspaceId || null) === (workspaceId || null)).map(([id, q]) => ({ id, tabId: q.tabId, origin: q.origin, permissions: [...q.names] })) }),
  };

  const tabs = new TabSet({
    electron,
    getSession: sessionFor,
    persistProfile: () => getSettings().persistProfile === true,
    idGen,
    now,
    ...(maxTabs ? { maxTabs } : {}),
    ...(maxLive ? { maxLive } : {}),
    hooks: {
      onChange: (tab, what) => {
        emit('tab-updated', { tab: tabInfo(tab), what });
        if (what === 'url' || what === 'title') scheduleSave(tab.workspaceId);
        if (what === 'title' && lastRecorded.get(tab.id) === tab.url) history.retitle({ url: tab.url, title: tab.title });
      },
      onNavigated: (tab) => {
        dropAsks(tab.id, 'navigated', guards.permissionOrigin(tab.url) || null);
        if (tab.url && lastRecorded.get(tab.id) !== tab.url) {
          lastRecorded.set(tab.id, tab.url);
          history.record({ url: tab.url, title: tab.title, workspaceId: tab.workspaceId });
        }
      },
      onBlocked: (tab, url, r) => {
        security('browser_blocked', { reason: r.code, host: guards.safeHost(url) });
        emit('blocked', { tabId: tab.id, url: String(url).slice(0, 300), code: r.code, message: r.message });
      },
      onPopup: (tab, details) => { void popup(tab, details); },
      onUserInput: (tab) => emit('takeover', { tabId: tab.id, userControl: true }),
      onGone: (tab, reason) => { detach(tab); emit('tab-crashed', { tabId: tab.id, reason }); },
      onFound: (tab, result) => emit('find', {
        tabId: tab.id, activeMatch: Number(result?.activeMatchOrdinal || 0), matches: Number(result?.matches || 0), final: Boolean(result?.finalUpdate),
      }),
    },
  });

  // ── helpers ──────────────────────────────────────────────────────────────

  const wsKey = (workspaceId) => workspaceId || '';
  function tabOr(tabId) {
    if (!TAB_ID.test(String(tabId || ''))) return [null, refuse('bad_request', 'Unknown tab.')];
    const tab = tabs.get(tabId);
    return tab ? [tab, null] : [null, refuse('not_found', 'That tab is closed.')];
  }
  const activeTabOf = (workspaceId) => tabs.get(active.get(wsKey(workspaceId))) || null;

  function win() {
    try {
      const w = getWindow();
      return w && !w.isDestroyed?.() ? w : null;
    } catch { return null; }
  }

  function detach(tab) {
    const w = win();
    if (tab.view && attached.has(tab.id) && w) {
      try { w.contentView.removeChildView(tab.view); } catch { /* the window is gone */ }
    }
    attached.delete(tab.id);
  }

  /** Puts the shown workspace's active tab over the panel's rectangle; hides every other view. */
  function layout() {
    const w = win();
    const target = shown.visible && overlays.size === 0 && shown.rect ? activeTabOf(shown.workspaceId) : null;
    for (const tab of tabs.all()) {
      if (tab !== target && tab.view && attached.has(tab.id)) {
        try { tab.view.setVisible(false); } catch { /* ignore */ }
      }
    }
    if (!target || !w) return;
    tabs.ensureView(target);
    if (!attached.has(target.id)) {
      try { w.contentView.addChildView(target.view); attached.add(target.id); } catch (err) { log.warn?.(`[Browser] could not show the tab: ${err?.message || err}`); return; }
      if (!target.loadedOnce && target.url) void load(target, target.url);
    }
    let zoom = 1;
    try { zoom = Number(w.webContents?.getZoomFactor?.()) || 1; } catch { zoom = 1; }
    const r = shown.rect;
    try {
      target.view.setBounds({ x: Math.round(r.x * zoom), y: Math.round(r.y * zoom), width: Math.round(r.width * zoom), height: Math.round(r.height * zoom) });
      target.view.setVisible(true);
    } catch { /* the view is gone */ }
    target.lastUsed = now();
    for (const t of tabs.enforceLiveLimit(new Set([target.id]))) void suspendSafely(t, () => t !== activeTabOf(shown.workspaceId) || !shown.visible);
  }

  /** Loads a checked URL into a tab (DNS checked here; every request again in the session). */
  async function load(tab, raw) {
    const checked = await guards.checkUrl(raw, { lookup, cache: dnsCache });
    if (!checked.ok) {
      security('browser_blocked', { reason: checked.code, host: guards.safeHost(raw) });
      emit('blocked', { tabId: tab.id, url: String(raw).slice(0, 300), code: checked.code, message: checked.message });
      return refuse(checked.code, checked.message);
    }
    if (!tabs.get(tab.id)) return refuse('not_found', 'That tab is closed.');
    tabs.ensureView(tab);
    tab.loadedOnce = true;
    tab.url = checked.url.href;
    tab.error = '';
    // A tab that was suspended comes back to where it was scrolled (only on the same address).
    const scroll = tab.restoreScroll && tab.restoreScroll.url === checked.url.href ? tab.restoreScroll : null;
    tab.restoreScroll = null;
    try {
      await tab.wc.loadURL(checked.url.href);
      if (scroll && tab.wc && (scroll.x || scroll.y)) {
        try { await guards.withTimeout(Promise.resolve(guards.isolated(tab.wc, guards.pageScrollRestore, { x: scroll.x, y: scroll.y })), SUSPEND_CHECK_MS); } catch { /* the page is still usable */ }
      }
    } catch (err) {
      // ERR_ABORTED: a redirect or a new navigation replaced this one; the page events tell the rest.
      if (!/ERR_ABORTED/.test(String(err?.message))) {
        tab.error = String(err?.code || err?.message || 'error').slice(0, 120);
        emit('tab-updated', { tab: tabInfo(tab), what: 'error' });
        return refuse('load_failed', `The page did not load (${tab.error.slice(0, 80)}).`);
      }
    }
    scheduleSave(tab.workspaceId);
    return { ok: true, tab: tabInfo(tab) };
  }

  async function popup(tab, details) {
    const url = String(details?.url || '');
    const t = now();
    const recent = (popups.get(tab.id) || []).filter((x) => t - x < POPUP_WINDOW_MS);
    const pre = guards.precheckUrl(url);
    if (!pre.ok || recent.length >= POPUPS_PER_WINDOW || tabs.size >= tabs.maxTabs) {
      const reason = !pre.ok ? pre.code : recent.length >= POPUPS_PER_WINDOW ? 'too_many_popups' : 'limit';
      security('browser_popup_refused', { reason, host: guards.safeHost(url) });
      emit('popup-refused', { tabId: tab.id, url: url.slice(0, 300), reason });
      return refuse(reason, 'The pop-up was refused.');
    }
    recent.push(t);
    popups.set(tab.id, recent);
    const background = details?.disposition === 'background-tab';
    return newTab({ workspaceId: tab.workspaceId, url, activate: !background }, { opener: tab.id });
  }

  // ── persistence (workspaces.db browser_tabs) ─────────────────────────────

  function scheduleSave(workspaceId) {
    if (!workspaceId || typeof data !== 'function' || closed) return;
    clearTimeout(saveTimers.get(workspaceId));
    const timer = setTimeout(() => { saveTimers.delete(workspaceId); saveTabs(workspaceId); }, saveDelayMs);
    timer.unref?.();
    saveTimers.set(workspaceId, timer);
  }

  /** Writes one workspace's tabs (one transaction). */
  function saveTabs(workspaceId) {
    if (!workspaceId || typeof data !== 'function') return { ok: false, code: 'unavailable' };
    const list = tabs.of(workspaceId);
    const activeId = active.get(wsKey(workspaceId)) || null;
    const r = data((db) => {
      if (!db.prepare('select 1 from workspaces where id = ?').get(workspaceId)) return false;
      db.prepare('delete from browser_tabs where workspace_id = ?').run(workspaceId);
      const insert = db.prepare(`insert into browser_tabs(id, workspace_id, panel_id, url, title, position, active, created_at, updated_at)
        values (?, ?, null, ?, ?, ?, ?, ?, ?)`);
      list.forEach((tab, i) => {
        // Only public http(s) addresses are kept; a blank or refused tab comes back blank.
        const url = guards.precheckUrl(tab.url).ok ? tab.url : '';
        insert.run(tab.id, workspaceId, url, tab.title, i, tab.id === activeId ? 1 : 0, tab.createdAt, now());
      });
      return true;
    }, { write: true });
    if (!r.ok) log.warn?.(`[Browser] tabs not saved: ${r.message || r.code}`);
    return r;
  }

  /**
   * A browser panel moved to another workspace (workspaces 'panel-moved'): its tabs go with it, in
   * memory and in browser_tabs. The page of a tab is kept (no reload); the old workspace is left
   * with none. Answers { ok, moved }.
   */
  function moveWorkspace({ from, to } = {}) {
    if (!WS_ID.test(String(from || '')) || !WS_ID.test(String(to || ''))) return refuse('bad_request', 'Unknown workspace.');
    if (from === to) return { ok: true, moved: 0 };
    clearTimeout(saveTimers.get(from));
    saveTimers.delete(from);
    const moving = tabs.of(from);
    let next = tabs.of(to).reduce((n, t) => Math.max(n, t.position + 1), 0);
    for (const tab of moving) { tab.workspaceId = to; tab.position = next; next += 1; }
    const was = active.get(wsKey(from));
    active.delete(wsKey(from));
    if (was && !active.get(wsKey(to))) active.set(wsKey(to), was);
    layout();
    saveTabs(from);
    saveTabs(to);
    emit('restored', { workspaceId: to, tabs: tabs.of(to).map(tabInfo), activeId: active.get(wsKey(to)) || null });
    emit('restored', { workspaceId: from, tabs: [], activeId: null });
    return { ok: true, moved: moving.length };
  }

  /** Brings a workspace's saved tabs back (pages load when shown). */
  function restore({ workspaceId } = {}) {
    if (!WS_ID.test(String(workspaceId || ''))) return refuse('bad_request', 'Unknown workspace.');
    if (tabs.of(workspaceId).length) return list({ workspaceId });
    if (typeof data !== 'function') return list({ workspaceId });
    const r = data((db) => db.prepare('select * from browser_tabs where workspace_id = ? order by position asc').all(workspaceId));
    if (!r.ok) return r;
    let activeId = null;
    for (const row of r.value) {
      if (!TAB_ID.test(row.id) || tabs.get(row.id)) continue;
      const tab = tabs.create({ workspaceId, url: guards.precheckUrl(row.url).ok ? row.url : '', title: row.title, position: row.position, id: row.id });
      if (!tab) break;
      if (row.active) activeId = tab.id;
    }
    const first = tabs.of(workspaceId)[0];
    if (activeId || first) active.set(wsKey(workspaceId), activeId || first.id);
    emit('restored', { workspaceId, tabs: tabs.of(workspaceId).map(tabInfo), activeId: active.get(wsKey(workspaceId)) || null });
    layout();
    return list({ workspaceId });
  }

  // ── tab commands ─────────────────────────────────────────────────────────

  function list({ workspaceId = null } = {}) {
    return { ok: true, workspaceId: workspaceId || null, activeId: active.get(wsKey(workspaceId)) || null, tabs: tabs.of(workspaceId).map(tabInfo) };
  }

  async function newTab({ workspaceId = null, url = '', activate = true } = {}, { opener = null } = {}) {
    if (closed) return refuse('unavailable', 'The browser is shut down.');
    const tab = tabs.create({ workspaceId });
    if (!tab) return refuse('limit', `At most ${tabs.maxTabs} tabs.`);
    if (opener) tab.opener = opener;
    if (activate || !active.get(wsKey(workspaceId))) active.set(wsKey(workspaceId), tab.id);
    emit('tab-created', { tab: tabInfo(tab), activeId: active.get(wsKey(workspaceId)) });
    scheduleSave(workspaceId);
    if (url) {
      const r = await load(tab, toUrl(url, getSettings().searchEngine));
      layout();
      if (!r.ok) return { ...r, tab: tabInfo(tab) };
    } else {
      layout();
    }
    return { ok: true, tab: tabInfo(tab), activeId: active.get(wsKey(workspaceId)) || null };
  }

  function closeTab({ tabId } = {}, reason = 'asked') {
    const [tab, err] = tabOr(tabId);
    if (err) return err;
    detach(tab);
    dropAsks(tab.id, 'closed');
    tabs.close(tab.id);
    popups.delete(tab.id);
    lastRecorded.delete(tab.id);
    const key = wsKey(tab.workspaceId);
    if (active.get(key) === tab.id) {
      const rest = tabs.of(tab.workspaceId);
      const next = rest.find((t) => t.position > tab.position) || rest[rest.length - 1] || null;
      if (next) active.set(key, next.id); else active.delete(key);
    }
    emit('tab-closed', { tabId: tab.id, workspaceId: tab.workspaceId, reason, activeId: active.get(key) || null });
    scheduleSave(tab.workspaceId);
    layout();
    return { ok: true, tabId: tab.id, activeId: active.get(key) || null };
  }

  function switchTab({ tabId } = {}) {
    const [tab, err] = tabOr(tabId);
    if (err) return err;
    active.set(wsKey(tab.workspaceId), tab.id);
    tab.lastUsed = now();
    emit('active-changed', { workspaceId: tab.workspaceId, activeId: tab.id });
    scheduleSave(tab.workspaceId);
    layout();
    return { ok: true, activeId: tab.id, tab: tabInfo(tab) };
  }

  async function navigate({ tabId, input } = {}) {
    const [tab, err] = tabOr(tabId);
    if (err) return err;
    const url = toUrl(input, getSettings().searchEngine);
    if (!url) return refuse('bad_request', 'Type an address or something to search for.');
    const r = await load(tab, url);
    layout();
    return r;
  }

  function withPage(tabId, fn) {
    const [tab, err] = tabOr(tabId);
    if (err) return err;
    if (!tab.wc || tab.wc.isDestroyed()) return refuse('not_loaded', 'That tab has no page yet.');
    try { return fn(tab, tab.wc); } catch (e2) { return refuse('failed', String(e2?.message || e2).slice(0, 200)); }
  }

  const back = ({ tabId } = {}) => withPage(tabId, (tab, wc) => {
    const h = wc.navigationHistory;
    if (!(h?.canGoBack?.() ?? wc.canGoBack?.())) return refuse('no_history', 'There is no earlier page.');
    if (h?.goBack) h.goBack(); else wc.goBack();
    return { ok: true, tabId: tab.id };
  });
  const forward = ({ tabId } = {}) => withPage(tabId, (tab, wc) => {
    const h = wc.navigationHistory;
    if (!(h?.canGoForward?.() ?? wc.canGoForward?.())) return refuse('no_history', 'There is no later page.');
    if (h?.goForward) h.goForward(); else wc.goForward();
    return { ok: true, tabId: tab.id };
  });
  function reload({ tabId } = {}) {
    const [tab, err] = tabOr(tabId);
    if (err) return err;
    if (!tab.wc || tab.wc.isDestroyed() || tab.crashed) {
      // A suspended or crashed tab loads its address again, through the checks.
      if (tab.crashed) { detach(tab); tabs.suspend(tab); }
      if (!tab.url) return refuse('not_loaded', 'That tab has no page yet.');
      tab.loadedOnce = false;
      return load(tab, tab.url).then((r) => { layout(); return r; });
    }
    tab.wc.reload();
    return { ok: true, tabId: tab.id };
  }
  const stop = ({ tabId } = {}) => withPage(tabId, (tab, wc) => { wc.stop(); return { ok: true, tabId: tab.id }; });

  const find = ({ tabId, text, forward: fwd = true, findNext = false } = {}) => withPage(tabId, (tab, wc) => {
    const q = String(text || '').slice(0, MAX_FIND);
    if (!q) { wc.stopFindInPage('clearSelection'); return { ok: true, tabId: tab.id, requestId: 0 }; }
    const requestId = wc.findInPage(q, { forward: fwd !== false, findNext: Boolean(findNext) });
    return { ok: true, tabId: tab.id, requestId };
  });
  const stopFind = ({ tabId } = {}) => withPage(tabId, (tab, wc) => { wc.stopFindInPage('clearSelection'); return { ok: true, tabId: tab.id }; });

  const zoom = ({ tabId, level, delta, reset } = {}) => withPage(tabId, (tab, wc) => {
    let next = tab.zoom || 1;
    if (reset) next = 1;
    else if (Number.isFinite(Number(level))) next = Number(level);
    else if (Number.isFinite(Number(delta))) next = Math.round((next + Number(delta)) * 100) / 100;
    next = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, next));
    wc.setZoomFactor(next);
    tab.zoom = next;
    emit('tab-updated', { tab: tabInfo(tab), what: 'zoom' });
    return { ok: true, tabId: tab.id, zoom: next };
  });

  // ── placement ────────────────────────────────────────────────────────────

  /** The browser panel's rectangle (CSS pixels of the main window) and whether it shows. */
  function setView({ workspaceId = null, rect = null, visible = true } = {}) {
    const r = rect === null ? null : cleanRect(rect);
    if (rect !== null && !r) return refuse('bad_request', 'The rectangle is not valid.');
    shown.workspaceId = workspaceId || null;
    shown.rect = r;
    shown.visible = Boolean(visible) && Boolean(r) && r.width > 0 && r.height > 0;
    if (!win()) { layout(); return refuse('no_window', 'The app window is not open.'); }
    layout();
    return { ok: true, shown: Boolean(shown.visible && overlays.size === 0 && activeTabOf(shown.workspaceId)) };
  }

  /** An app overlay (menu, dialog, approval banner) opened or closed over the browser. */
  function setOverlay({ open, id = 'default' } = {}) {
    if (open) overlays.add(String(id).slice(0, 40)); else overlays.delete(String(id).slice(0, 40));
    layout();
    return { ok: true, hidden: overlays.size > 0 };
  }

  /**
   * The main window's page was reloaded or its renderer is gone (main.js: did-navigate,
   * render-process-gone). The overlay ids and the panel rectangle came from the old page, which can
   * no longer close them, so they are dropped and the page is taken off screen until the new page's
   * browser panel reports its rectangle again. Without this an overlay id left open by the old page
   * would keep the browser hidden for good (audit section 13).
   */
  function resetWindow(reason = 'reload') {
    const had = overlays.size;
    overlays.clear();
    shown.workspaceId = null;
    shown.rect = null;
    shown.visible = false;
    layout();
    if (had) log.log?.(`[Browser] window ${String(reason).slice(0, 20)}: ${had} overlay(s) cleared`);
    return { ok: true, cleared: had };
  }

  /**
   * Gives one tab's page back, unless the person is busy in it. The page is asked first (isolated
   * world, guards.pageSuspendState): a focused editable field or a typed but unsent value keeps it
   * live (the in-page text would be lost; only a warning is logged); otherwise its scroll position
   * is kept and restored when it loads again. A page that does not answer in time is suspended.
   * `stillOk()` is asked again after the wait (the tab may have been shown meanwhile).
   * Answers 'suspended' | 'kept' | 'skipped'.
   */
  async function suspendSafely(tab, stillOk = () => true) {
    if (!tab.view || tab.suspending) return 'skipped';
    tab.suspending = true;
    try {
      let state = null;
      try { state = await guards.withTimeout(Promise.resolve(guards.isolated(tab.wc, guards.pageSuspendState)), SUSPEND_CHECK_MS); } catch { state = null; }
      if (!tabs.get(tab.id) || !tab.view || tab.automating > 0 || !stillOk()) return 'skipped';
      if (state && state.busy) {
        log.warn?.(`[Browser] tab kept live: ${state.reason === 'focused' ? 'a field has the focus' : 'typed text not sent yet'} (${guards.safeHost(tab.url)})`);
        emit('tab-updated', { tab: tabInfo(tab), what: 'kept' });
        return 'kept';
      }
      const x = Number(state?.x) || 0;
      const y = Number(state?.y) || 0;
      tab.restoreScroll = x || y ? { url: tab.url, x, y } : null;
      detach(tab);
      return tabs.suspend(tab) ? 'suspended' : 'skipped';
    } finally {
      tab.suspending = false;
    }
  }

  /** Suspends live tabs that were not shown for `suspendAfterMs` (never the shown one, nor a busy one). */
  async function sweepIdle() {
    if (closed) return { ok: true, suspended: [], kept: [] };
    const shownNow = () => (shown.visible && overlays.size === 0 ? activeTabOf(shown.workspaceId) : null);
    const target = shownNow();
    const keep = new Set(target ? [target.id] : []);
    const out = [];
    const kept = [];
    for (const tab of tabs.idle(suspendAfterMs, keep)) {
      const r = await suspendSafely(tab, () => shownNow() !== tab);
      if (r === 'suspended') out.push(tab.id);
      else if (r === 'kept') kept.push(tab.id);
    }
    return { ok: true, suspended: out, kept };
  }
  const sweepTimer = sweepMs > 0 ? setInterval(() => { sweepIdle().catch((err) => log.warn?.(`[Browser] idle sweep: ${err?.message || err}`)); }, sweepMs) : null;
  sweepTimer?.unref?.();

  // ── takeover, data, settings ─────────────────────────────────────────────

  function release({ tabId } = {}) {
    const [tab, err] = tabOr(tabId);
    if (err) return err;
    tabs.release(tab);
    emit('takeover', { tabId: tab.id, userControl: false });
    return { ok: true, tabId: tab.id, userControl: false };
  }

  /** Cookies, storage and cache of both partitions; history too when asked. */
  async function clearData({ history: alsoHistory = false } = {}) {
    const { session } = e();
    let failed = false;
    for (const partition of [PARTITION, PERSIST_PARTITION]) {
      try {
        const ses = prepared.get(partition) || session.fromPartition(partition);
        await ses.clearStorageData();
        await ses.clearCache();
        if (typeof ses.clearAuthCache === 'function') await ses.clearAuthCache();
      } catch (err) { failed = true; log.warn?.(`[Browser] clear ${partition}: ${err?.message || err}`); }
    }
    // A partition that could not be cleared is not "cleared": the page must not say it was.
    if (failed) return { ok: false, code: 'failed', history: false };
    const out = { ok: true, history: false };
    if (alsoHistory) out.history = history.clear({}).ok;
    emit('data-cleared', { history: out.history });
    return out;
  }

  function status() {
    return { tabs: tabs.size, live: tabs.all().filter((t) => t.view).length, maxLive: tabs.maxLive, shown: shown.visible, overlays: overlays.size };
  }

  /** App quit: every page goes, pending saves are written first. */
  function shutdown() {
    if (closed) return;
    if (sweepTimer) clearInterval(sweepTimer);
    for (const [ws, timer] of saveTimers) { clearTimeout(timer); saveTabs(ws); }
    saveTimers.clear();
    for (const id of [...asks.keys()]) settlePermission(id, false, { remember: false, reason: 'closed' });
    closed = true;
    downloads.cancelAll();
    for (const tab of tabs.all()) { detach(tab); tabs.close(tab.id); }
    listeners.clear();
  }

  return {
    on, list, newTab, closeTab, switchTab, navigate, back, forward, reload, stop,
    find, stopFind, zoom, setView, setOverlay, resetWindow, sweepIdle, release, restore, moveWorkspace, saveTabs, clearData, answerPermission, permissions, status, shutdown,
    history, bookmarks, downloads,
    // For automation.js (same process only): the tab records and the one shown now.
    _tabs: tabs,
    _shownTab: () => activeTabOf(shown.workspaceId),
    _shownWorkspace: () => shown.workspaceId,
    _load: load,
    _layout: layout,
    _emit: emit,
  };
}

module.exports = { createBrowserController, toUrl, cleanRect, POPUPS_PER_WINDOW, SUSPEND_AFTER_MS, PERMISSION_WAIT_MS };
