'use strict';
/**
 * Web agent (Wave E2): a controlled browser the voice engine's brain can drive, built on
 * Electron's own Chromium. No new dependencies.
 *
 * - One hidden BrowserWindow in its own NON-persistent session partition (`jarvis-web-agent`):
 *   no cookies or logins from the app or the user's browser, nothing written to disk.
 * - No preload, contextIsolation, sandbox, nodeIntegration off, webSecurity on, dialogs off,
 *   audio muted. Every permission request is denied, downloads are cancelled, window.open is
 *   denied, HTTP auth and client certificates are refused.
 * - Only public http(s) URLs: the same public-address rules as safe-fetch.js (DNS is resolved
 *   and every address must be public). Checked on open(), on every navigation / redirect /
 *   frame navigation, and for every request of the session (webRequest.onBeforeRequest), so a
 *   sub-resource cannot reach a private address either. If a response still came from a
 *   private address (DNS rebinding between our check and Chromium's own lookup), the session
 *   is closed at once.
 * - The DOM is read and indexed in an isolated world with code written here; page-provided
 *   strings are never evaluated in main. Element references live in the isolated world, where
 *   the page cannot see or fake them.
 * - Typing into password / payment / one-time-code fields is refused (product rule: Jarvis never
 *   enters credentials or payment details). The field is re-checked at the moment of typing.
 * - One session at a time, actions run one by one, per-action timeout, max 60 actions per
 *   session, idle auto-close after 5 minutes.
 *
 * - Ask before a click / typing / Enter that matters (web-safety.js, ported from ERIX): when the target
 *   commits the user (submit, buy, pay, send, delete, sign in ...) the user is asked on the app's approval
 *   banner (`askUser`), naming the target and the text around it, and saying so when other elements on the
 *   page look the same. The engine's own question (browser.py, buy / pay / sign up / send) counts as the
 *   yes (`approved`), except when the target is ambiguous. No banner available = refused. Every such
 *   action is written to the security log ('risky_action', area 'web'). Setting: askBeforeImportant.
 * - Page text, link targets, labels, titles and addresses go to the model with card numbers (Luhn),
 *   tokens, keys and one-time codes masked (web-safety.js redactSnapshot). Setting: redactPageText.
 *
 * The guards themselves (URL policy, session and page rules, field classifier, isolated-world
 * scripts, ask-before-important, the page actions) live in browser/guards.js, shared with the
 * visible Jarvis Browser (docs/JARVIS_WORKSPACE_PLAN.md decision 2). They are re-exported here so
 * older callers (chrome-control.js classifyField, tests) keep working.
 */
const dns = require('dns');
const guards = require('./browser/guards');
const { checkOutsideUrl } = require('./outside-url');
const turnStops = require('./turn-stops');
const {
  precheckUrl, checkUrl, isBlockedHostname, isInlineScheme, classifyField, pageScript, pageSnapshot, pageTarget, pageInspect,
  safeHost, withTimeout, GuardError, ASK_SECS, MAX_TEXT_CHARS, MAX_SCREENSHOT_B64, MAX_URL_CHARS,
} = guards;

const GATED = new Set(['click', 'type', 'press']);

const PARTITION = 'jarvis-web-agent';      // no "persist:" prefix = in memory only
const IDLE_CLOSE_MS = 5 * 60 * 1000;
const ACTION_TIMEOUT_MS = 20000;
const OPEN_TIMEOUT_MS = 30000;
const MAX_ACTIONS = 60;
const MAX_TYPE_CHARS = 2000;
const ACTIONS = ['open', 'read', 'click', 'type', 'press', 'scroll', 'back', 'screenshot', 'close'];
const KEYS = { enter: 'Enter', tab: 'Tab', escape: 'Escape', esc: 'Escape' };
const SCROLL_DIRS = ['up', 'down', 'top', 'bottom'];

// ── Action validation (pure) ────────────────────────────────────────────────

function asIndex(value) {
  const n = Number(value);
  return Number.isInteger(n) && n >= 0 && n < 10000 ? n : null;
}

/**
 * Checks an action and its arguments. Returns { ok:true, action, args } with clean args, or
 * { ok:false, code, message }.
 */
function validateAction(action, args) {
  const name = String(action || '').toLowerCase();
  const a = args && typeof args === 'object' && !Array.isArray(args) ? args : {};
  if (!ACTIONS.includes(name)) return { ok: false, code: 'bad_action', message: `Unknown browser action. Use one of: ${ACTIONS.join(', ')}.` };
  switch (name) {
    case 'open': {
      const url = String(a.url ?? '').trim();
      if (!url) return { ok: false, code: 'bad_request', message: 'url is required.' };
      // Round 4: the address the brain wrote must be a plain one (outside-url.js: no credentials,
      // backslash, hidden characters or disguised host). The browser rules (guards.js checkUrl) then
      // parse it, look the name up, and load the address as they parsed it.
      if (!checkOutsideUrl(url, { http: true }).ok) return { ok: false, code: 'invalid_url', message: 'Only a plain http or https address can be opened.' };
      return { ok: true, action: name, args: { url: url.slice(0, MAX_URL_CHARS + 1) } };
    }
    case 'click': {
      const index = asIndex(a.index);
      if (index === null) return { ok: false, code: 'bad_request', message: 'index must be a number from the last read.' };
      return { ok: true, action: name, args: { index, approved: a.approved === true } };
    }
    case 'type': {
      const index = asIndex(a.index);
      if (index === null) return { ok: false, code: 'bad_request', message: 'index must be a number from the last read.' };
      if (typeof a.text !== 'string') return { ok: false, code: 'bad_request', message: 'text is required.' };
      if (a.text.length > MAX_TYPE_CHARS) return { ok: false, code: 'bad_request', message: `text is longer than ${MAX_TYPE_CHARS} characters.` };
      if (/[\u0000-\u0008\u000b-\u001f\u007f]/.test(a.text)) return { ok: false, code: 'bad_request', message: 'text has control characters.' };
      return { ok: true, action: name, args: { index, text: a.text, approved: a.approved === true } };
    }
    case 'press': {
      const key = KEYS[String(a.key ?? '').trim().toLowerCase()];
      if (!key) return { ok: false, code: 'bad_request', message: 'key must be Enter, Tab or Escape.' };
      return { ok: true, action: name, args: { key, approved: a.approved === true } };
    }
    case 'scroll': {
      const dir = String(a.direction ?? a.dir ?? 'down').trim().toLowerCase();
      if (!SCROLL_DIRS.includes(dir)) return { ok: false, code: 'bad_request', message: 'direction must be up, down, top or bottom.' };
      return { ok: true, action: name, args: { direction: dir } };
    }
    default:
      return { ok: true, action: name, args: {} };
  }
}

// ── The service ──────────────────────────────────────────────────────────────

const refuse = (code, message) => ({ ok: false, code, message });

class WebAgent {
  /**
   * @param {object} [opts]
   * @param {object} [opts.electron]  { BrowserWindow, session } (tests pass fakes)
   * @param {Function} [opts.lookup]  dns.lookup (tests)
   * @param {(kind:string, fields:object)=>void} [opts.onSecurity]  security.log
   * @param {(q:{summary:string,detail:string,timeoutSecs:number})=>Promise<boolean>} [opts.askUser]  the approval
   *        banner (voice-beta-manager askUser); resolves true only for Approve in time
   * @param {() => {askBeforeImportant:boolean, redactPageText:boolean}} [opts.getSettings]  web-safety settings
   */
  constructor({ electron, lookup, onSecurity, askUser, getSettings, idleMs = IDLE_CLOSE_MS, actionTimeoutMs = ACTION_TIMEOUT_MS, openTimeoutMs = OPEN_TIMEOUT_MS, maxActions = MAX_ACTIONS } = {}) {
    this._electron = electron || null;
    this._lookup = lookup || dns.lookup;
    this._onSecurity = typeof onSecurity === 'function' ? onSecurity : null;
    this._askUser = typeof askUser === 'function' ? askUser : null;
    this._getSettings = typeof getSettings === 'function' ? getSettings : null;
    this._idleMs = idleMs;
    this._actionTimeoutMs = actionTimeoutMs;
    this._openTimeoutMs = openTimeoutMs;
    this._maxActions = maxActions;
    this._dnsCache = new Map();
    this._win = null;
    this._actions = 0;
    this._idleTimer = null;
    this._queue = Promise.resolve();
    this._sessionReady = false;
    this._blocked = null;        // last request the policy blocked (for a clear error)
    this._ses = null;
    this._closed = false;
    this._gateFn = guards.createImportantGate({
      askUser: this._askUser ? (q) => this._askUser(q) : null,
      onSecurity: (kind, fields) => this._security(kind, fields),
      inspectTimeoutMs: actionTimeoutMs,
    });
  }

  _e() {
    if (!this._electron) this._electron = require('electron');
    return this._electron;
  }

  status() {
    return { open: Boolean(this._win && !this._win.isDestroyed()), actions: this._actions, maxActions: this._maxActions };
  }

  /**
   * Runs one action. Never throws. Actions run one at a time.
   * @returns {Promise<object>} { ok:true, ... } or { ok:false, code, message }
   */
  run(action, args) {
    // A job of a turn the user stopped while it waited here does not start (turn-stops.js).
    const job = this._queue.then(() => (turnStops.currentStopped() ? refuse('stopped', turnStops.STOPPED_TEXT) : this._run(action, args)));
    this._queue = job.catch(() => {});
    return job;
  }

  async _run(action, args) {
    if (this._closed) return refuse('closed', 'The browser is shut down.');
    const v = validateAction(action, args);
    if (!v.ok) return refuse(v.code, v.message);
    if (v.action === 'close') return { ok: true, closed: this.close('asked') };
    if (v.action !== 'open' && !this._alive()) return refuse('no_session', 'No page is open. Use browse_open first.');
    if (this._actions >= this._maxActions) {
      return refuse('action_limit', `This browsing session reached ${this._maxActions} actions. Close it and tell the user what you found so far.`);
    }
    this._actions += 1;
    this._touch();
    try {
      if (GATED.has(v.action)) {
        // Outside the action timeout: the user may take up to ASK_SECS to answer.
        const stop = await this._gate(v.action, v.args);
        if (stop) return stop;
        if (!this._alive()) return refuse('no_session', 'The browser closed while waiting. Use browse_open first.');
      }
      const timeout = v.action === 'open' ? this._openTimeoutMs : this._actionTimeoutMs;
      const wc = () => (this._alive() ? this._win.webContents : null);
      return await withTimeout(this[`_${v.action}`](v.args), timeout, () => { try { wc()?.stop(); } catch { /* ignore */ } });
    } catch (err) {
      if (err instanceof GuardError) return refuse(err.code, err.message);
      return refuse('browser_failed', String(err?.message || err).slice(0, 300));
    } finally {
      this._touch();
    }
  }

  _alive() {
    return Boolean(this._win && !this._win.isDestroyed() && !this._win.webContents.isDestroyed());
  }

  _touch() {
    clearTimeout(this._idleTimer);
    if (!this._alive()) return;
    this._idleTimer = setTimeout(() => this.close('idle'), this._idleMs);
    this._idleTimer.unref?.();
  }

  _security(kind, fields) {
    try { this._onSecurity?.(kind, { source: 'web-agent', ...fields }); } catch { /* never break the browser */ }
  }

  /** web-safety settings; both on when not wired or unreadable. */
  _settings() {
    return guards.readSafetySettings(this._getSettings);
  }

  /** Ask before important (browser/guards.js createImportantGate). */
  async _gate(action, args) {
    return this._gateFn(action, args, { wc: this._win.webContents, settings: this._settings() });
  }

  /** Session rules, set once: no permissions, no downloads, every request checked. */
  _prepareSession(ses) {
    if (this._sessionReady) return;
    this._sessionReady = true;
    guards.prepareSession(ses, {
      lookup: this._lookup,
      cache: this._dnsCache,
      onBlocked: (url, r) => this._noteBlocked(url, r),
      // The web agent has one page: a private answer after our check ends the session.
      onPrivateResponse: (details) => {
        this._security('web_agent_blocked', { reason: 'private_address_after_check', host: safeHost(details.url) });
        setImmediate(() => this.close('private_address'));
      },
    });
  }

  _noteBlocked(url, result) {
    this._blocked = { url, code: result.code, message: result.message, at: Date.now() };
    this._security('web_agent_blocked', { reason: result.code, host: safeHost(url) });
  }

  _ensureWindow() {
    if (this._alive()) return this._win;
    const { BrowserWindow, session } = this._e();
    const ses = session.fromPartition(PARTITION);
    this._prepareSession(ses);
    const win = new BrowserWindow({
      show: false,
      width: 1280,
      height: 900,
      paintWhenInitiallyHidden: true,
      skipTaskbar: true,
      webPreferences: guards.pagePreferences(ses, {
        disableDialogs: true,
        backgroundThrottling: false,
        autoplayPolicy: 'document-user-activation-required',
      }),
    });
    const wc = win.webContents;
    try { wc.setAudioMuted(true); } catch { /* ignore */ }
    // window.open is denied (a target=_blank link is opened here by _click instead).
    guards.guardContents(wc, { onBlocked: (url, r) => this._noteBlocked(url, r) });
    wc.on('render-process-gone', () => this.close('crashed'));
    this._win = win;
    this._ses = ses;
    return win;
  }

  async _open({ url }) {
    const checked = await checkUrl(url, { lookup: this._lookup, cache: this._dnsCache });
    if (!checked.ok) {
      this._security('web_agent_blocked', { reason: checked.code, host: safeHost(url) });
      return refuse(checked.code, checked.message);
    }
    const fresh = !this._alive();
    if (fresh) this._actions = 1;
    const win = this._ensureWindow();
    this._blocked = null;
    try {
      await win.webContents.loadURL(checked.url.href);
    } catch (err) {
      if (this._blocked && Date.now() - this._blocked.at < 5000) return refuse(this._blocked.code, this._blocked.message);
      // A page that fails a sub-resource still loads; only a main-frame failure lands here.
      if (!/ERR_ABORTED/.test(String(err?.message))) return refuse('load_failed', `The page did not load (${String(err?.code || err?.message || 'error').slice(0, 80)}).`);
    }
    return this._summary();
  }

  async _summary() {
    return guards.pageSummary(this._win.webContents, { redact: this._settings().redactPageText });
  }

  async _read() {
    const snap = await guards.readPage(this._win.webContents, { redact: this._settings().redactPageText });
    if (!snap.ok) return snap;
    return { ...snap, actions: this._actions, maxActions: this._maxActions };
  }

  async _click({ index }) {
    const r = await guards.clickIndex(this._win.webContents, index);
    if (!r.ok) return r;
    // window.open / target=_blank is denied; open the link here instead (same checks).
    if (r.openUrl) return this._open({ url: r.openUrl });
    return this._summary();
  }

  async _type({ index, text }) {
    return guards.typeIndex(this._win.webContents, index, text, {
      onRefused: (kind) => this._security('web_agent_refused', { reason: `typing_into_${kind}_field` }),
    });
  }

  async _press({ key }) {
    await guards.pressKey(this._win.webContents, key);
    return this._summary();
  }

  async _scroll({ direction }) {
    return guards.scrollPage(this._win.webContents, direction);
  }

  async _back() {
    const r = await guards.goHistory(this._win.webContents, 'back');
    if (!r.ok) return r;
    return this._summary();
  }

  async _screenshot() {
    return guards.capturePng(this._win.webContents);
  }

  /** Closes the browsing session (window + its memory-only session data goes with it). */
  close(reason = 'asked') {
    clearTimeout(this._idleTimer);
    this._idleTimer = null;
    const win = this._win;
    this._win = null;
    this._actions = 0;
    // The partition lives in memory for the whole app run: wipe it so the next session starts clean.
    const ses = this._ses;
    if (ses) {
      try { ses.clearStorageData().catch(() => {}); } catch { /* ignore */ }
      try { ses.clearCache().catch(() => {}); } catch { /* ignore */ }
    }
    if (!win || win.isDestroyed()) return false;
    try { win.destroy(); } catch { /* already gone */ }
    if (reason !== 'asked') console.log(`[WebAgent] session closed (${reason})`);
    return true;
  }

  /** App quit. */
  shutdown() {
    this._closed = true;
    this.close('quit');
  }
}

module.exports = {
  WebAgent,
  precheckUrl,
  checkUrl,
  isBlockedHostname,
  isInlineScheme,
  classifyField,
  validateAction,
  pageScript,
  pageSnapshot,
  pageTarget,
  pageInspect,
  ACTIONS,
  ASK_SECS,
  PARTITION,
  MAX_ACTIONS,
  MAX_TEXT_CHARS,
  MAX_SCREENSHOT_B64,
};
