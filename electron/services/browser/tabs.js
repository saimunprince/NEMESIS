'use strict';
/**
 * Jarvis Browser tabs: one WebContentsView per tab (docs/DECISIONS.md 0006), owned by the main
 * process. A tab can exist without its view (restored from the workspace, or suspended to keep
 * the number of live pages down); the view is made when the tab is shown or driven.
 *
 * Each view: its own session partition ('jarvis-browser', in memory; 'persist:jarvis-browser'
 * only when the persistProfile setting is on), no preload, sandboxed, context-isolated, no Node,
 * dialogs off, audio only after a user gesture, and the shared guards (guards.js guardContents).
 *
 * User takeover: a key press, a mouse press or a wheel in the page that automation did not send
 * marks the tab `userControl`; automation then leaves it alone until released.
 */
const crypto = require('crypto');
const guards = require('./guards');

const PARTITION = 'jarvis-browser';
const PERSIST_PARTITION = 'persist:jarvis-browser';
const MAX_TABS = 40;
// Live pages (WebContentsView + renderer process) at once, across every workspace; past it the least
// recently used page is suspended (docs/JARVIS_WORKSPACE_PLAN.md Phase H limits). First value.
const MAX_LIVE = 6;
const TAKEOVER_MOUSE = new Set(['mouseDown', 'mouseWheel']);

const clip = (s, n) => String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, n);

/** What the window and the store see of a tab: plain data only. */
function tabInfo(tab) {
  return {
    id: tab.id,
    workspaceId: tab.workspaceId,
    url: tab.url,
    title: tab.title,
    favicon: tab.favicon,
    loading: tab.loading,
    canGoBack: tab.canGoBack,
    canGoForward: tab.canGoForward,
    zoom: tab.zoom,
    live: Boolean(tab.view),
    crashed: tab.crashed,
    userControl: tab.userControl,
    automating: tab.automating > 0,
    position: tab.position,
    error: tab.error,
  };
}

class TabSet {
  /**
   * @param {object} o
   * @param {object} [o.electron]                 { WebContentsView, session } (tests pass fakes)
   * @param {(persist:boolean) => object} o.getSession   the prepared session for a partition
   * @param {() => boolean} [o.persistProfile]
   * @param {object} [o.hooks]   onChange(tab, what), onBlocked(tab, url, r), onPopup(tab, details),
   *                             onUserInput(tab), onGone(tab, reason), onNavigated(tab), onFound(tab, result)
   */
  constructor({ electron, getSession, persistProfile = () => false, hooks = {}, idGen, now = () => Date.now(), maxTabs = MAX_TABS, maxLive = MAX_LIVE } = {}) {
    this._electron = electron || null;
    this._getSession = getSession;
    this._persist = persistProfile;
    this._hooks = hooks;
    this._idGen = idGen || (() => `t_${crypto.randomBytes(8).toString('hex')}`);
    this._now = now;
    this.maxTabs = maxTabs;
    this.maxLive = maxLive;
    this._tabs = new Map();
    this._byWc = new Map();     // webContents id -> tab
  }

  _e() {
    if (!this._electron) this._electron = require('electron');
    return this._electron;
  }

  _hook(name, ...args) {
    try { this._hooks[name]?.(...args); } catch { /* a hook never breaks a tab */ }
  }

  get size() { return this._tabs.size; }
  get(id) { return this._tabs.get(id) || null; }
  all() { return [...this._tabs.values()]; }
  /** Tabs of one workspace (null = tabs not tied to one), in strip order. */
  of(workspaceId) {
    return this.all().filter((t) => t.workspaceId === (workspaceId || null)).sort((a, b) => a.position - b.position);
  }
  byWebContentsId(id) { return this._byWc.get(id) || null; }

  /** A new tab record (no page yet). Returns null at the limit. */
  create({ workspaceId = null, url = '', title = '', position = null, id = null } = {}) {
    if (this._tabs.size >= this.maxTabs) return null;
    const siblings = this.of(workspaceId);
    const tab = {
      id: id || this._idGen(),
      workspaceId: workspaceId || null,
      url: clip(url, 4000),
      title: clip(title, 300),
      favicon: '',
      loading: false,
      canGoBack: false,
      canGoForward: false,
      zoom: 1,
      crashed: false,
      error: '',
      userControl: false,
      automating: 0,
      syntheticUntil: 0,
      position: Number.isInteger(position) ? position : (siblings.length ? siblings[siblings.length - 1].position + 1 : 0),
      createdAt: this._now(),
      lastUsed: this._now(),
      view: null,
      wc: null,
      persistent: false,
    };
    this._tabs.set(tab.id, tab);
    return tab;
  }

  /** The tab's page, made on first need. */
  ensureView(tab) {
    if (tab.view && tab.wc && !tab.wc.isDestroyed()) return tab.view;
    const { WebContentsView } = this._e();
    const persist = Boolean(this._persist());
    const ses = this._getSession(persist);
    const view = new WebContentsView({
      webPreferences: guards.pagePreferences(ses, {
        disableDialogs: true,
        autoplayPolicy: 'document-user-activation-required',
        backgroundThrottling: true,
      }),
    });
    const wc = view.webContents;
    tab.view = view;
    tab.wc = wc;
    tab.persistent = persist;
    tab.crashed = false;
    this._byWc.set(wc.id, tab);
    guards.guardContents(wc, {
      onBlocked: (url, r) => this._hook('onBlocked', tab, url, r),
      onWindowOpen: (details) => this._hook('onPopup', tab, details),
    });
    const changed = (what) => this._hook('onChange', tab, what);
    const nav = () => {
      try {
        const h = wc.navigationHistory;
        tab.canGoBack = Boolean(h && typeof h.canGoBack === 'function' ? h.canGoBack() : wc.canGoBack?.());
        tab.canGoForward = Boolean(h && typeof h.canGoForward === 'function' ? h.canGoForward() : wc.canGoForward?.());
      } catch { /* keep the last answer */ }
    };
    wc.on('did-start-loading', () => { tab.loading = true; tab.error = ''; changed('loading'); });
    wc.on('did-stop-loading', () => { tab.loading = false; nav(); changed('loading'); this._hook('onNavigated', tab); });
    wc.on('did-navigate', (_e, url) => { tab.url = clip(url, 4000); tab.favicon = ''; nav(); changed('url'); });
    wc.on('did-navigate-in-page', (_e, url, isMainFrame) => { if (isMainFrame !== false) { tab.url = clip(url, 4000); nav(); changed('url'); } });
    wc.on('page-title-updated', (_e, title) => { tab.title = clip(title, 300); changed('title'); });
    wc.on('page-favicon-updated', (_e, favicons) => {
      const icon = Array.isArray(favicons) ? favicons.find((f) => /^https?:\/\//i.test(String(f)) && String(f).length < 2000) : '';
      tab.favicon = icon || '';
      changed('favicon');
    });
    wc.on('did-fail-load', (_e, code, description, _url, isMainFrame) => {
      if (isMainFrame === false || code === -3) return; // -3 = aborted (a new navigation replaced it)
      tab.error = clip(description || `error ${code}`, 120);
      changed('error');
    });
    wc.on('found-in-page', (_e, result) => this._hook('onFound', tab, result));
    wc.on('render-process-gone', (_e, details) => {
      tab.crashed = true;
      tab.loading = false;
      changed('crashed');
      this._hook('onGone', tab, details?.reason || 'crashed');
    });
    // User takeover: real input, i.e. not inside the short window in which automation sends its
    // own synthetic click or key (tab.syntheticUntil, set by automation.js).
    const synthetic = () => tab.syntheticUntil > this._now();
    wc.on('before-input-event', (_e, input) => {
      if (synthetic() || !input || input.type !== 'keyDown') return;
      this._takeover(tab);
    });
    wc.on('before-mouse-event', (_e, mouse) => {
      if (synthetic() || !mouse || !TAKEOVER_MOUSE.has(mouse.type)) return;
      this._takeover(tab);
    });
    try { wc.setAudioMuted(false); } catch { /* ignore */ }
    return view;
  }

  _takeover(tab) {
    if (tab.userControl) return;
    tab.userControl = true;
    this._hook('onUserInput', tab);
    this._hook('onChange', tab, 'control');
  }

  /** Hands a tab back to automation. */
  release(tab) {
    if (!tab.userControl) return false;
    tab.userControl = false;
    this._hook('onChange', tab, 'control');
    return true;
  }

  /** Drops the page but keeps the tab (address, title). */
  suspend(tab) {
    if (!tab.view) return false;
    this._destroyView(tab);
    this._hook('onChange', tab, 'suspended');
    return true;
  }

  _destroyView(tab) {
    const { view, wc } = tab;
    tab.view = null;
    tab.wc = null;
    tab.loading = false;
    tab.loadedOnce = false;   // a new view loads the tab's address again when shown
    if (wc) {
      this._byWc.delete(wc.id);
      try { if (!wc.isDestroyed()) (typeof wc.close === 'function' ? wc.close() : wc.destroy?.()); } catch { /* already gone */ }
    }
    return view;
  }

  /** Removes the tab and its page. Returns the view (the caller takes it off the window first). */
  close(id) {
    const tab = this._tabs.get(id);
    if (!tab) return null;
    this._tabs.delete(id);
    const view = this._destroyView(tab);
    return { tab, view };
  }

  /** Suspends the least recently used live tabs past the limit, never the ones in `keep`. */
  enforceLiveLimit(keep = new Set()) {
    const live = this.all().filter((t) => t.view && !keep.has(t.id) && t.automating === 0).sort((a, b) => a.lastUsed - b.lastUsed);
    const extra = this.all().filter((t) => t.view).length - this.maxLive;
    const out = [];
    for (let i = 0; i < extra && i < live.length; i += 1) out.push(live[i]);
    return out;
  }

  /**
   * Live tabs not shown for `idleMs` (lastUsed older than now - idleMs), never the ones in `keep`,
   * one that automation is driving, or one that plays sound. The caller suspends them.
   */
  idle(idleMs, keep = new Set()) {
    const limit = this._now() - idleMs;
    return this.all().filter((t) => {
      if (!t.view || keep.has(t.id) || t.automating > 0 || t.lastUsed > limit) return false;
      try { if (t.wc && typeof t.wc.isCurrentlyAudible === 'function' && t.wc.isCurrentlyAudible()) return false; } catch { /* treat as quiet */ }
      return true;
    });
  }

  /** Puts the tabs of a workspace in this order (ids not listed keep their relative order after). */
  reorder(workspaceId, ids) {
    const tabs = this.of(workspaceId);
    const listed = ids.map((id) => tabs.find((t) => t.id === id)).filter(Boolean);
    const rest = tabs.filter((t) => !listed.includes(t));
    [...listed, ...rest].forEach((t, i) => { t.position = i; });
    return this.of(workspaceId);
  }
}

module.exports = { TabSet, tabInfo, PARTITION, PERSIST_PARTITION, MAX_TABS, MAX_LIVE };
