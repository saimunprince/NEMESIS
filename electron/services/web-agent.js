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
 */
const dns = require('dns');
const net = require('net');
const { isPublicAddress } = require('./safe-fetch');
const webSafety = require('./web-safety');

const ASK_SECS = 90;                      // the banner's own timeout; the engine waits longer (browser.py)
const GATED = new Set(['click', 'type', 'press']);

const PARTITION = 'jarvis-web-agent';      // no "persist:" prefix = in memory only
const ISOLATED_WORLD_ID = 1977;
const IDLE_CLOSE_MS = 5 * 60 * 1000;
const ACTION_TIMEOUT_MS = 20000;
const OPEN_TIMEOUT_MS = 30000;
const MAX_ACTIONS = 60;
const MAX_TEXT_CHARS = 30000;
const MAX_LINKS = 60;
const MAX_CONTROLS = 60;
const MAX_TYPE_CHARS = 2000;
const MAX_URL_CHARS = 4000;
const MAX_SCREENSHOT_B64 = 1200 * 1024;  // under the engine's 2 MB request cap
const SCREENSHOT_MAX_WIDTH = 1280;
const DNS_CACHE_MS = 60 * 1000;
const ACTIONS = ['open', 'read', 'click', 'type', 'press', 'scroll', 'back', 'screenshot', 'close'];
const KEYS = { enter: 'Enter', tab: 'Tab', escape: 'Escape', esc: 'Escape' };
const SCROLL_DIRS = ['up', 'down', 'top', 'bottom'];

class WebAgentError extends Error {
  constructor(code, message) {
    super(message || code);
    this.code = code;
  }
}

// ── URL policy (pure) ────────────────────────────────────────────────────────

// Same list as safe-fetch.js isBlockedHostname (kept in step by hand; that one is not exported).
function isBlockedHostname(host) {
  const h = String(host || '').toLowerCase().replace(/\.$/, '');
  return h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')
    || h.endsWith('.home.arpa') || h === 'metadata' || h === 'wpad' || !h.includes('.');
}

/**
 * The checks that need no DNS. Returns { ok:true, url, host, ip } or { ok:false, code, message }.
 * `ip` is set when the host is an IP literal (already checked here).
 */
function precheckUrl(raw) {
  const text = String(raw ?? '').trim();
  if (!text || text.length > MAX_URL_CHARS) return { ok: false, code: 'invalid_url', message: 'Invalid URL.' };
  let u;
  try { u = new URL(text); } catch { return { ok: false, code: 'invalid_url', message: 'Invalid URL.' }; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') {
    return { ok: false, code: 'protocol_refused', message: 'Only http and https pages can be opened.' };
  }
  if (u.username || u.password) return { ok: false, code: 'credentials_refused', message: 'URLs with credentials are not allowed.' };
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (!host) return { ok: false, code: 'invalid_url', message: 'Invalid URL.' };
  if (net.isIP(host)) {
    if (!isPublicAddress(host)) return { ok: false, code: 'address_refused', message: 'Private, loopback and link-local addresses are not allowed.' };
    return { ok: true, url: u, host, ip: host };
  }
  if (isBlockedHostname(host)) return { ok: false, code: 'address_refused', message: 'Local network names are not allowed.' };
  return { ok: true, url: u, host, ip: null };
}

function lookupAll(lookup, host) {
  return new Promise((resolve) => {
    try {
      lookup(host, { all: true, verbatim: true }, (err, addrs) => {
        if (err) return resolve(null);
        const list = Array.isArray(addrs) ? addrs : [{ address: addrs }];
        return resolve(list.map((a) => a.address));
      });
    } catch { resolve(null); }
  });
}

/**
 * Full check: pre-check plus DNS, every address must be public.
 * @returns {Promise<{ok:true, url:URL} | {ok:false, code:string, message:string}>}
 */
async function checkUrl(raw, { lookup = dns.lookup, cache = null, now = Date.now } = {}) {
  const pre = precheckUrl(raw);
  if (!pre.ok || pre.ip) return pre.ok ? { ok: true, url: pre.url } : pre;
  const key = pre.host.toLowerCase();
  const hit = cache && cache.get(key);
  if (hit && now() - hit.at < DNS_CACHE_MS) return hit.ok ? { ok: true, url: pre.url } : { ...hit.refusal };
  const addrs = await lookupAll(lookup, pre.host);
  let refusal = null;
  if (!addrs || !addrs.length) refusal = { ok: false, code: 'dns_failed', message: `Could not resolve ${pre.host}.` };
  else if (addrs.some((a) => !isPublicAddress(a))) refusal = { ok: false, code: 'address_refused', message: 'That host resolves to a private, loopback or link-local address.' };
  // Only a definite answer is cached; a DNS failure may be temporary.
  if (cache && (!refusal || refusal.code === 'address_refused')) cache.set(key, { at: now(), ok: !refusal, refusal });
  return refusal || { ok: true, url: pre.url };
}

/** Requests of the agent's session that need no address check at all (in-page data). */
function isInlineScheme(raw) {
  return /^(data|blob|about):/i.test(String(raw || ''));
}

// ── Field classifier (pure; its source also runs inside the page) ──────────

/**
 * Is this a field Jarvis must never type into? Returns 'password' | 'payment' | 'code' | ''.
 * `f` = { tag, type, autocomplete, name, id, label, placeholder }.
 * Kept free of outside references: its source text is sent into the page's isolated world.
 */
function classifyField(f) {
  const lower = (v) => String(v == null ? '' : v).toLowerCase();
  const type = lower(f && f.type);
  const auto = lower(f && f.autocomplete);
  const words = [f && f.name, f && f.id, f && f.label, f && f.placeholder].map(lower).join(' ');
  if (type === 'password') return 'password';
  if (/\b(current-password|new-password)\b/.test(auto)) return 'password';
  if (/\bcc-[a-z-]+/.test(auto) || /\btransaction-(amount|currency)\b/.test(auto)) return 'payment';
  if (/\bone-time-code\b/.test(auto)) return 'code';
  if (/pass(word|wd|code|phrase)|\bpwd\b/.test(words)) return 'password';
  if (/card.?(number|no\b|num)|\bcc.?(num|number|cvc|cvv|exp)|\bcvc\b|\bcvv2?\b|\bcsc\b|security.?code|expir(y|ation)|\biban\b|routing.?number|sort.?code|account.?number|\bpin\b(?!.?code)/.test(words)) return 'payment';
  if (/\botp\b|one.?time.?(code|password)|verification.?code|2fa|two.?factor/.test(words)) return 'code';
  return '';
}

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

// ── Code that runs in the page's isolated world ──────────────────────────────
//
// Built only from functions in this file and JSON-encoded values; nothing from the page.

/* eslint-disable no-undef */
function pageSnapshot(opts) {
  const classify = CLASSIFY; // replaced by the classifier source below
  const clean = (s, n) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, n);
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const st = getComputedStyle(el);
    return st.visibility !== 'hidden' && st.display !== 'none' && Number(st.opacity) !== 0;
  };
  const labelOf = (el) => {
    let t = el.getAttribute('aria-label') || '';
    if (!t && el.id) {
      try { const l = document.querySelector(`label[for="${CSS.escape(el.id)}"]`); if (l) t = l.innerText; } catch (e) { /* ignore */ }
    }
    if (!t && el.closest('label')) t = el.closest('label').innerText;
    if (!t) t = el.getAttribute('placeholder') || el.getAttribute('title') || el.getAttribute('name') || '';
    if (!t && (el.tagName === 'BUTTON' || el.tagName === 'A' || el.getAttribute('role') === 'button')) t = el.innerText;
    if (!t && el.tagName === 'INPUT' && /^(submit|button|reset)$/i.test(el.type)) t = el.value;
    return clean(t, 120);
  };
  const fieldOf = (el) => ({
    tag: el.tagName.toLowerCase(), type: el.getAttribute('type') || '', autocomplete: el.getAttribute('autocomplete') || '',
    name: el.getAttribute('name') || '', id: el.id || '', label: labelOf(el), placeholder: el.getAttribute('placeholder') || '',
  });
  const refs = [];
  const links = [];
  const controls = [];
  for (const a of document.querySelectorAll('a[href]')) {
    if (links.length >= opts.maxLinks) break;
    if (!/^https?:/i.test(a.href) || !visible(a)) continue;
    const text = clean(a.innerText || a.getAttribute('aria-label') || a.title, 120);
    if (!text) continue;
    refs.push(a);
    links.push({ index: refs.length - 1, text, href: a.href.slice(0, 500) });
  }
  const sel = 'input:not([type=hidden]), textarea, select, button, [role=button], [contenteditable=""], [contenteditable=true]';
  for (const el of document.querySelectorAll(sel)) {
    if (controls.length >= opts.maxControls) break;
    if (!visible(el) || el.disabled) continue;
    const f = fieldOf(el);
    const kind = f.tag === 'button' || el.getAttribute('role') === 'button' || /^(submit|button|reset|image)$/i.test(f.type) ? 'button'
      : f.tag === 'select' ? 'select' : (f.tag === 'input' && /^(checkbox|radio)$/i.test(f.type)) ? f.type.toLowerCase() : 'field';
    const sensitive = kind === 'field' || kind === 'select' ? classify(f) : '';
    refs.push(el);
    const item = { index: refs.length - 1, kind, label: f.label };
    if (kind === 'field') item.type = clean(f.type || f.tag, 20);
    if (sensitive) item.blocked = sensitive;
    if (kind === 'checkbox' || kind === 'radio') item.checked = Boolean(el.checked);
    if (kind === 'select') item.options = Array.from(el.options || []).slice(0, 15).map((o) => clean(o.text, 60));
    controls.push(item);
  }
  window.__jarvisRefs = refs;
  const body = document.body ? document.body.innerText : '';
  return {
    url: location.href,
    title: clean(document.title, 300),
    text: String(body || '').replace(/\n{3,}/g, '\n\n').slice(0, opts.maxText),
    truncated: String(body || '').length > opts.maxText,
    links,
    controls,
  };
}

function pageTarget(opts) {
  const classify = CLASSIFY;
  const refs = window.__jarvisRefs || [];
  const el = refs[opts.index];
  if (!el || !el.isConnected) return { ok: false, code: 'stale_index', message: 'That element is gone. Read the page again.' };
  const tag = el.tagName.toLowerCase();
  const attr = (n) => el.getAttribute(n) || '';
  let label = attr('aria-label');
  if (!label && el.id) {
    try { const l = document.querySelector(`label[for="${CSS.escape(el.id)}"]`); if (l) label = l.innerText; } catch (e) { /* ignore */ }
  }
  if (!label && el.closest('label')) label = el.closest('label').innerText;
  const editable = tag === 'textarea' || tag === 'select' || el.isContentEditable
    || (tag === 'input' && !/^(submit|button|reset|image|checkbox|radio|file|hidden|range|color)$/i.test(attr('type')));
  const sensitive = classify({ tag, type: attr('type'), autocomplete: attr('autocomplete'), name: attr('name'), id: el.id, label, placeholder: attr('placeholder') });
  el.scrollIntoView({ block: 'center', inline: 'center' });
  if (opts.focus && editable && !sensitive) {
    el.focus();
    if (tag === 'select') {
      const want = String(opts.text || '').toLowerCase().trim();
      const opt = Array.from(el.options).find((o) => o.text.toLowerCase().trim() === want || o.value.toLowerCase() === want)
        || Array.from(el.options).find((o) => o.text.toLowerCase().includes(want));
      if (!opt) return { ok: false, code: 'no_option', message: 'No option with that text.' };
      el.value = opt.value;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    } else if (typeof el.select === 'function') {
      el.select();
    } else {
      const range = document.createRange();
      range.selectNodeContents(el);
      const s = getSelection(); s.removeAllRanges(); s.addRange(range);
    }
  }
  const r = el.getBoundingClientRect();
  const a = tag === 'a' ? el : el.closest('a[href]');
  return {
    ok: true,
    tag,
    editable,
    sensitive,
    href: a && /^https?:/i.test(a.href) ? a.href : '',
    newTab: Boolean(a && /^_blank$/i.test(a.target || '')),
    x: Math.round(r.left + r.width / 2),
    y: Math.round(r.top + r.height / 2),
    inView: r.width > 0 && r.height > 0 && r.top >= 0 && r.left >= 0 && r.bottom <= innerHeight && r.right <= innerWidth,
  };
}

/**
 * What a click / typing / Enter would act on, for web-safety.js: the target's label, kind and the text
 * around it, the form it would submit, and every other indexed element's label (for the ambiguity check).
 * `opts.focused` = the focused element (Enter). Returns { ok:true, none:true } when nothing is focused.
 */
function pageInspect(opts) {
  const clean = (s, n) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, n);
  const visible = (el) => {
    try {
      const r = el.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) return false;
      const st = getComputedStyle(el);
      return st.visibility !== 'hidden' && st.display !== 'none' && Number(st.opacity) !== 0;
    } catch (e) { return true; } // unknown counts as visible: it can only add a question, never remove one
  };
  const labelOf = (el) => {
    let t = el.getAttribute('aria-label') || '';
    if (!t && el.id) {
      try { const l = document.querySelector(`label[for="${CSS.escape(el.id)}"]`); if (l) t = l.innerText; } catch (e) { /* ignore */ }
    }
    if (!t && el.closest('label')) t = el.closest('label').innerText;
    if (!t && (el.tagName === 'BUTTON' || el.tagName === 'A' || el.getAttribute('role') === 'button')) t = el.innerText;
    if (!t && el.tagName === 'INPUT' && /^(submit|button|reset|image)$/i.test(el.getAttribute('type') || '')) t = el.value || el.getAttribute('alt') || '';
    if (!t) t = el.getAttribute('placeholder') || el.getAttribute('title') || el.getAttribute('name') || '';
    return clean(t, 120);
  };
  const kindOf = (el) => {
    const tag = el.tagName.toLowerCase();
    const type = (el.getAttribute('type') || '').toLowerCase();
    if (tag === 'a') return 'link';
    if (tag === 'button' || el.getAttribute('role') === 'button' || /^(submit|button|reset|image)$/.test(type)) return 'button';
    if (tag === 'select') return 'select';
    if (tag === 'input' && /^(checkbox|radio)$/.test(type)) return type;
    return 'field';
  };
  const refs = window.__jarvisRefs || [];
  const el = opts.focused ? document.activeElement : refs[opts.index];
  if (opts.focused && (!el || el === document.body || el === document.documentElement)) return { ok: true, none: true };
  if (!el || !el.isConnected) return { ok: false, code: 'stale_index', message: 'That element is gone. Read the page again.' };
  const label = labelOf(el);
  let context = '';
  let up = el.parentElement;
  for (let i = 0; up && i < 6; i += 1, up = up.parentElement) {
    const text = clean(up.innerText, 400);
    if (text.length > label.length + 10) { context = text.slice(0, 240); break; }
  }
  const form = el.form || el.closest('form');
  const out = { ok: true, index: opts.focused ? -1 : opts.index, label, kind: kindOf(el), context, name: el.getAttribute('name') || '', id: el.id || '' };
  // The form only names the act for Enter, or for a button that has no words of its own (an icon).
  if (form && (opts.focused || !label)) {
    const subs = form.querySelectorAll('button:not([type]), button[type=submit], input[type=submit], input[type=image]');
    out.formLabels = Array.from(subs).slice(0, 5).map(labelOf).filter(Boolean);
    out.formName = clean(form.getAttribute('aria-label') || form.getAttribute('name') || form.id || '', 80);
    out.formAction = clean(form.getAttribute('action') ? form.action : '', 300);
  }
  out.others = refs.slice(0, 300).map((r, i) => (i === opts.index || !r || !r.isConnected ? null
    : { index: i, label: labelOf(r), kind: kindOf(r), visible: visible(r), enabled: !r.disabled })).filter(Boolean);
  return out;
}

function pageClickFallback(opts) {
  const el = (window.__jarvisRefs || [])[opts.index];
  if (!el || !el.isConnected) return false;
  el.click();
  return true;
}

function pageScroll(opts) {
  const h = Math.round(innerHeight * 0.8);
  if (opts.direction === 'top') scrollTo(0, 0);
  else if (opts.direction === 'bottom') scrollTo(0, document.documentElement.scrollHeight);
  else scrollBy(0, opts.direction === 'up' ? -h : h);
  return { y: Math.round(scrollY), max: Math.max(0, document.documentElement.scrollHeight - innerHeight) };
}
/* eslint-enable no-undef */

/** The isolated-world script for one of the page functions above, with its options. */
function pageScript(fn, opts) {
  const source = fn.toString().replace('CLASSIFY', `(${classifyField.toString()})`);
  return `(${source})(${JSON.stringify(opts || {})})`;
}

// ── The service ──────────────────────────────────────────────────────────────

const refuse = (code, message) => ({ ok: false, code, message });

function withTimeout(promise, ms, onTimeout) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => {
        try { onTimeout?.(); } catch { /* ignore */ }
        reject(new WebAgentError('timeout', 'The browser did not finish in time.'));
      }, ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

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
    const job = this._queue.then(() => this._run(action, args));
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
      if (err instanceof WebAgentError) return refuse(err.code, err.message);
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
    try {
      const s = this._getSettings?.();
      if (s && typeof s === 'object') {
        return { askBeforeImportant: s.askBeforeImportant !== false, redactPageText: s.redactPageText !== false };
      }
    } catch { /* fall through to the safe defaults */ }
    return { ...webSafety.DEFAULTS };
  }

  /**
   * Before a click / typing / Enter: null = go ahead, or a refusal. A target that commits the user is asked
   * about on the approval banner; the engine's own yes (`approved`) is enough unless the target is ambiguous.
   */
  async _gate(action, args) {
    if (!this._settings().askBeforeImportant) return null;
    if (action === 'press' && args.key !== 'Enter') return null;
    let info;
    try {
      info = await withTimeout(this._isolated(pageInspect, { index: action === 'press' ? -1 : args.index, focused: action === 'press' }), this._actionTimeoutMs);
    } catch (err) {
      return refuse('check_failed', `Could not check what that would do on the page (${String(err?.message || err).slice(0, 120)}). Read the page again.`);
    }
    if (!info || typeof info !== 'object') return refuse('check_failed', 'Could not check what that would do on the page. Read the page again.');
    if (!info.ok) return refuse(info.code || 'stale_index', info.message || 'That element is gone. Read the page again.');
    if (info.none) return null; // Enter with nothing focused submits nothing
    const target = { ...info, key: args.key };
    const risk = webSafety.riskOf(action, target);
    if (risk.level !== 'dangerous') return null;

    let ambiguity = null;
    if (action !== 'press' && info.label) {
      const self = { label: info.label, kind: info.kind, visible: true, enabled: true };
      const others = Array.isArray(info.others) ? info.others : [];
      const r = webSafety.resolve(info.label, [self, ...others], { want: action === 'type' ? webSafety.WANT_TYPE : webSafety.WANT_CLICK, consequence: webSafety.CONSEQUENTIAL });
      if (r.needsUser) ambiguity = { tied: r.tied, options: r.candidates.map((c) => c.el.label || '') };
    }
    const host = this._alive() ? safeHost(this._win.webContents.getURL()) : '';
    const record = (outcome) => this._security('risky_action', {
      area: 'web', action, host, word: risk.word, target: webSafety.redactPageText(String(info.label || '').slice(0, 80)).text, ambiguous: Boolean(ambiguity), outcome,
    });

    if (args.approved === true && !ambiguity) {
      record('approved_by_user_in_engine');
      return null;
    }
    if (!this._askUser) {
      record('refused_no_banner');
      return refuse('needs_user', 'This would commit the user (submit, buy, pay, send, delete or sign in) and there is no way to ask them on screen right now. It was not done. Tell the user what you were about to do and let them do it themselves.');
    }
    const q = webSafety.approvalText({ action, target: { ...info, typed: action === 'type' ? args.text : '' }, host, risk, ambiguity });
    let yes = false;
    try { yes = (await this._askUser({ summary: q.summary, detail: q.detail, timeoutSecs: ASK_SECS })) === true; } catch { yes = false; }
    record(yes ? 'approved' : 'declined');
    if (yes) return null;
    return refuse('declined', 'The user was asked on screen before this step (it would submit, buy, pay, send, delete or sign in) and said no or did not answer. It was not done. Do not try it again or another way; tell them briefly that you stopped before that step.');
  }

  /** Session rules, set once: no permissions, no downloads, every request checked. */
  _prepareSession(ses) {
    if (this._sessionReady) return;
    this._sessionReady = true;
    ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
    ses.setPermissionCheckHandler(() => false);
    if (typeof ses.setDevicePermissionHandler === 'function') ses.setDevicePermissionHandler(() => false);
    if (typeof ses.setDisplayMediaRequestHandler === 'function') ses.setDisplayMediaRequestHandler((_req, callback) => callback({}));
    ses.on('will-download', (event, item) => {
      event.preventDefault();
      try { item.cancel(); } catch { /* already gone */ }
    });
    ses.webRequest.onBeforeRequest((details, callback) => {
      const url = details.url;
      if (isInlineScheme(url)) return callback({});
      if (/^wss?:/i.test(url)) {
        const asHttp = url.replace(/^ws/i, 'http');
        return void checkUrl(asHttp, { lookup: this._lookup, cache: this._dnsCache })
          .then((r) => { if (!r.ok) this._noteBlocked(url, r); callback(r.ok ? {} : { cancel: true }); })
          .catch(() => callback({ cancel: true }));
      }
      return void checkUrl(url, { lookup: this._lookup, cache: this._dnsCache })
        .then((r) => { if (!r.ok) this._noteBlocked(url, r); callback(r.ok ? {} : { cancel: true }); })
        .catch(() => callback({ cancel: true }));
    });
    // Chromium resolves DNS again after our check. If the answer it used is private, end the session.
    ses.webRequest.onResponseStarted((details) => {
      if (details.ip && !isPublicAddress(details.ip)) {
        this._security('web_agent_blocked', { reason: 'private_address_after_check', host: safeHost(details.url) });
        setImmediate(() => this.close('private_address'));
      }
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
      webPreferences: {
        session: ses,
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        nodeIntegrationInSubFrames: false,
        webSecurity: true,
        allowRunningInsecureContent: false,
        webviewTag: false,
        disableDialogs: true,
        navigateOnDragDrop: false,
        spellcheck: false,
        backgroundThrottling: false,
        autoplayPolicy: 'document-user-activation-required',
      },
    });
    const wc = win.webContents;
    try { wc.setAudioMuted(true); } catch { /* ignore */ }
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    const guard = (event, legacyUrl) => {
      const url = String(event?.url || legacyUrl || '');
      const pre = precheckUrl(url);
      if (!pre.ok && !isInlineScheme(url)) {
        event.preventDefault();
        this._noteBlocked(url, pre);
      }
    };
    wc.on('will-navigate', guard);
    wc.on('will-redirect', guard);
    wc.on('will-frame-navigate', (details) => {
      const url = details?.url;
      if (url && !isInlineScheme(url) && !precheckUrl(url).ok) {
        details.preventDefault?.();
        this._noteBlocked(url, precheckUrl(url));
      }
    });
    wc.on('will-attach-webview', (event) => event.preventDefault());
    wc.on('login', (event, _details, _auth, callback) => { event.preventDefault(); callback(); });
    wc.on('select-client-certificate', (event, _url, _list, callback) => { event.preventDefault(); callback(); });
    wc.on('render-process-gone', () => this.close('crashed'));
    this._win = win;
    this._ses = ses;
    return win;
  }

  async _waitSettled(wc, capMs = 15000) {
    await delay(250);
    if (wc.isDestroyed() || !wc.isLoading()) return;
    await new Promise((resolve) => {
      let timer = null;
      const done = () => { clearTimeout(timer); wc.removeListener('did-stop-loading', done); resolve(); };
      timer = setTimeout(done, capMs);
      wc.on('did-stop-loading', done);
    });
  }

  async _isolated(fn, opts) {
    const wc = this._win.webContents;
    return wc.executeJavaScriptInIsolatedWorld(ISOLATED_WORLD_ID, [{ code: pageScript(fn, opts) }], false);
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
    const wc = this._win.webContents;
    const out = { ok: true, url: wc.getURL(), title: String(wc.getTitle() || '').slice(0, 300) };
    return this._settings().redactPageText ? webSafety.redactSnapshot(out) : out;
  }

  async _read() {
    let snap = await this._isolated(pageSnapshot, { maxText: MAX_TEXT_CHARS, maxLinks: MAX_LINKS, maxControls: MAX_CONTROLS });
    if (!snap || typeof snap !== 'object') return refuse('read_failed', 'The page could not be read.');
    if (this._settings().redactPageText) snap = webSafety.redactSnapshot(snap);
    return { ok: true, ...snap, actions: this._actions, maxActions: this._maxActions };
  }

  async _click({ index }) {
    const t = await this._isolated(pageTarget, { index });
    if (!t || !t.ok) return refuse(t?.code || 'click_failed', t?.message || 'Could not click that.');
    const wc = this._win.webContents;
    if (t.href && t.newTab) {
      // window.open / target=_blank is denied; open the link here instead (same checks).
      return this._open({ url: t.href });
    }
    if (t.inView) {
      await delay(80);
      wc.sendInputEvent({ type: 'mouseMove', x: t.x, y: t.y });
      wc.sendInputEvent({ type: 'mouseDown', x: t.x, y: t.y, button: 'left', clickCount: 1 });
      wc.sendInputEvent({ type: 'mouseUp', x: t.x, y: t.y, button: 'left', clickCount: 1 });
    } else {
      await this._isolated(pageClickFallback, { index });
    }
    await this._waitSettled(wc);
    return this._summary();
  }

  async _type({ index, text }) {
    const probe = await this._isolated(pageTarget, { index, focus: false });
    if (!probe || !probe.ok) return refuse(probe?.code || 'type_failed', probe?.message || 'Could not type there.');
    if (probe.sensitive) {
      this._security('web_agent_refused', { reason: `typing_into_${probe.sensitive}_field` });
      return refuse('sensitive_field', 'That is a password, payment or verification-code field. Jarvis never types those: ask the user to fill it in themselves.');
    }
    if (!probe.editable) return refuse('not_editable', 'That element is not a text field.');
    const t = await this._isolated(pageTarget, { index, focus: true, text });
    if (!t || !t.ok) return refuse(t?.code || 'type_failed', t?.message || 'Could not type there.');
    if (t.sensitive) return refuse('sensitive_field', 'That field cannot be typed into.');
    if (t.tag !== 'select') this._win.webContents.insertText(text);
    await delay(100);
    return { ok: true, typed: text.length };
  }

  async _press({ key }) {
    const wc = this._win.webContents;
    wc.sendInputEvent({ type: 'keyDown', keyCode: key });
    if (key === 'Enter') wc.sendInputEvent({ type: 'char', keyCode: '\r' });
    wc.sendInputEvent({ type: 'keyUp', keyCode: key });
    await this._waitSettled(wc);
    return this._summary();
  }

  async _scroll({ direction }) {
    const pos = await this._isolated(pageScroll, { direction });
    return { ok: true, ...(pos && typeof pos === 'object' ? pos : {}) };
  }

  async _back() {
    const wc = this._win.webContents;
    const history = wc.navigationHistory;
    const can = history && typeof history.canGoBack === 'function' ? history.canGoBack() : wc.canGoBack();
    if (!can) return refuse('no_history', 'There is no earlier page.');
    if (history && typeof history.goBack === 'function') history.goBack(); else wc.goBack();
    await this._waitSettled(wc);
    return this._summary();
  }

  async _screenshot() {
    const wc = this._win.webContents;
    let image = await wc.capturePage();
    if (!image || image.isEmpty()) return refuse('screenshot_failed', 'The page has nothing to show yet.');
    let { width } = image.getSize();
    if (width > SCREENSHOT_MAX_WIDTH) { image = image.resize({ width: SCREENSHOT_MAX_WIDTH }); width = SCREENSHOT_MAX_WIDTH; }
    let data = image.toPNG().toString('base64');
    for (let i = 0; i < 4 && data.length > MAX_SCREENSHOT_B64; i += 1) {
      width = Math.round(width * 0.7);
      image = image.resize({ width });
      data = image.toPNG().toString('base64');
    }
    if (data.length > MAX_SCREENSHOT_B64) return refuse('screenshot_too_large', 'The screenshot is too large.');
    return { ok: true, url: wc.getURL(), image: { data, mimeType: 'image/png' } };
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

function safeHost(url) {
  try { return new URL(String(url)).hostname.slice(0, 120); } catch { return ''; }
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

module.exports = {
  WebAgent,
  WebAgentError,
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
