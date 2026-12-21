'use strict';
/**
 * Browser guards: the one set of rules for every Chromium page Jarvis drives or shows
 * (docs/JARVIS_WORKSPACE_PLAN.md decision 2, docs/DECISIONS.md 0006). Used by the hidden web
 * agent (web-agent.js), the visible Jarvis Browser (browser/controller.js) and, for the field
 * classifier, Chrome control (chrome-control.js).
 *
 * - Only public http(s) URLs: the public-address rules of safe-fetch.js (DNS is resolved and
 *   every address must be public). Checked before a load, on every navigation / redirect / frame
 *   navigation (no DNS there; the request check below does it), and for every request of the
 *   session (webRequest.onBeforeRequest), so a sub-resource cannot reach a private address
 *   either. A response that still came from a private address (DNS rebinding between our check
 *   and Chromium's own lookup) is reported with the webContents it belongs to, so the caller
 *   closes that one tab, not every page of the session.
 * - Every permission request is denied, except the few a caller asks the user about per site
 *   (ASKABLE_PERMISSIONS through onPermission / checkPermission: the Jarvis Browser only); HTTP
 *   auth and client certificates are refused;
 *   <webview> cannot be attached. Downloads are cancelled unless the caller handles them
 *   (browser/downloads.js asks the user every time).
 * - The DOM is read and indexed in an isolated world with code written here; page-provided
 *   strings are never evaluated in main. Element references live in the isolated world, where
 *   the page cannot see or fake them.
 * - Typing into password / payment / one-time-code fields is refused (classifyField). The
 *   field is re-checked at the moment of typing.
 * - Ask before a click / typing / Enter that commits the user (createImportantGate, rules in
 *   web-safety.js).
 * - A webContents guarded here is registered (markGuarded / isGuarded) so the app-wide
 *   navigation guard in main.js (main/nav-guard.js), which keeps app windows on the app's own
 *   pages, leaves it to these rules instead of cancelling every link click on a website.
 */
const dns = require('dns');
const net = require('net');
const { isPublicAddress, isBlockedHostname } = require('../safe-fetch');
const webSafety = require('../web-safety');

const ISOLATED_WORLD_ID = 1977;
const MAX_URL_CHARS = 4000;
const DNS_CACHE_MS = 60 * 1000;
const ASK_SECS = 90;                      // the banner's own timeout; the engine waits longer (browser.py)
const MAX_SCREENSHOT_B64 = 1200 * 1024;  // under the engine's 2 MB request cap
const SCREENSHOT_MAX_WIDTH = 1280;
const MAX_TEXT_CHARS = 30000;
const MAX_LINKS = 60;
const MAX_CONTROLS = 60;

class GuardError extends Error {
  constructor(code, message) {
    super(message || code);
    this.code = code;
  }
}

const refuse = (code, message) => ({ ok: false, code, message });

// ── Guarded webContents (the app-wide navigation guard leaves these alone) ──

const guarded = new WeakSet();
/** Marks a webContents as driven by these guards. */
function markGuarded(wc) { if (wc && typeof wc === 'object') guarded.add(wc); return wc; }
/** True for the web agent's and the Jarvis Browser's pages. */
function isGuarded(wc) { return Boolean(wc && typeof wc === 'object' && guarded.has(wc)); }

// ── URL policy (pure) ────────────────────────────────────────────────────────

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

/** Requests of a guarded session that need no address check at all (in-page data). */
function isInlineScheme(raw) {
  return /^(data|blob|about):/i.test(String(raw || ''));
}

function safeHost(url) {
  try { return new URL(String(url)).hostname.slice(0, 120); } catch { return ''; }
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

/**
 * Before a tab gives its page back (suspension): is the person in the middle of something here,
 * and where is the page scrolled? Busy = a focused editable field, or a field whose value differs
 * from the one the page loaded with (typed but not sent). Only these facts leave the page, never a
 * value.
 */
function pageSuspendState() {
  const editable = (el) => {
    if (!el || el === document.body) return false;
    if (el.isContentEditable) return true;
    const tag = String(el.tagName || '').toLowerCase();
    if (tag === 'textarea' || tag === 'select') return true;
    if (tag !== 'input') return false;
    return !['button', 'submit', 'reset', 'image', 'checkbox', 'radio', 'range', 'color', 'file', 'hidden'].includes(String(el.type || '').toLowerCase());
  };
  let reason = '';
  try {
    if (editable(document.activeElement)) reason = 'focused';
    if (!reason) {
      for (const el of document.querySelectorAll('input, textarea, select')) {
        const type = String(el.type || '').toLowerCase();
        if (type === 'hidden' || el.disabled) continue;
        if (el.tagName === 'SELECT') {
          if ([...el.options].some((o) => o.selected !== o.defaultSelected)) { reason = 'unsent'; break; }
        } else if (type === 'checkbox' || type === 'radio') {
          if (el.checked !== el.defaultChecked) { reason = 'unsent'; break; }
        } else if (type !== 'button' && type !== 'submit' && type !== 'reset' && type !== 'image' && el.value !== el.defaultValue) { reason = 'unsent'; break; }
      }
    }
  } catch { reason = ''; }
  return { busy: Boolean(reason), reason, x: Math.round(scrollX || 0), y: Math.round(scrollY || 0) };
}

/** After a suspended tab loaded again: back to where it was scrolled. */
function pageScrollRestore(opts) {
  scrollTo(Number(opts.x) || 0, Number(opts.y) || 0);
  return { x: Math.round(scrollX), y: Math.round(scrollY) };
}
/* eslint-enable no-undef */
/** The isolated-world script for one of the page functions above, with its options. */
function pageScript(fn, opts) {
  const source = fn.toString().replace('CLASSIFY', `(${classifyField.toString()})`);
  return `(${source})(${JSON.stringify(opts || {})})`;
}

/** Runs one of the page functions in the page's isolated world. */
function isolated(wc, fn, opts) {
  return wc.executeJavaScriptInIsolatedWorld(ISOLATED_WORLD_ID, [{ code: pageScript(fn, opts) }], false);
}

// ── Session and page rules ───────────────────────────────────────────────────

/** The permissions a person may be asked about, per site. Everything else is always denied. */
const ASKABLE_PERMISSIONS = Object.freeze(['camera', 'microphone', 'geolocation', 'notifications', 'clipboard-read']);

/**
 * Electron's permission name (+ details) → the askable names it means; [] when it is not one.
 * 'media' is the camera and / or the microphone (details.mediaTypes on a request,
 * details.mediaType on a check); a media request that names neither is not askable.
 */
function askablePermissions(permission, details = {}) {
  if (permission === 'media') {
    const types = Array.isArray(details?.mediaTypes) ? details.mediaTypes : details?.mediaType ? [details.mediaType] : [];
    const out = [];
    if (types.includes('video')) out.push('camera');
    if (types.includes('audio')) out.push('microphone');
    return out.length === types.length ? out : [];
  }
  return ASKABLE_PERMISSIONS.includes(permission) && permission !== 'camera' && permission !== 'microphone' ? [permission] : [];
}

/** The origin of a public http(s) page address ('https://example.com'), or ''. */
function permissionOrigin(url) {
  try {
    const u = new URL(String(url || ''));
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.origin : '';
  } catch { return ''; }
}

/**
 * Session rules, set once per session: no permissions, downloads cancelled (or handed to
 * `onDownload`), every request checked.
 * @param {object} ses  Electron session
 * @param {object} o
 * @param {Function} [o.lookup]       dns.lookup (tests)
 * @param {Map} [o.cache]             DNS answers
 * @param {(url:string, result:object, details:object) => void} [o.onBlocked]  a request was refused
 * @param {(details:object) => void} [o.onPrivateResponse]  a response came from a private address
 *        (details.webContentsId names the page: close that one)
 * @param {(event, item, wc) => void} [o.onDownload]  downloads; default: cancelled
 * @param {(wc, names: string[], origin: string, answer: (allow: boolean) => void) => void} [o.onPermission]
 *        an askable permission was requested (names from askablePermissions); default: denied
 * @param {(wc, names: string[], origin: string) => boolean} [o.checkPermission]  a page asks
 *        whether it has one; default: no
 */
function prepareSession(ses, { lookup = dns.lookup, cache = new Map(), onBlocked, onPrivateResponse, onDownload, onPermission, checkPermission } = {}) {
  ses.setPermissionRequestHandler((wc, permission, callback, details) => {
    let answered = false;
    const answer = (allow) => { if (answered) return; answered = true; try { callback(Boolean(allow)); } catch { /* the page is gone */ } };
    const names = askablePermissions(permission, details);
    const origin = permissionOrigin(details?.requestingUrl || (wc && typeof wc.getURL === 'function' ? wc.getURL() : ''));
    if (typeof onPermission !== 'function' || !names.length || !origin) return answer(false);
    try { onPermission(wc, names, origin, answer); } catch { answer(false); }
  });
  ses.setPermissionCheckHandler((wc, permission, requestingOrigin, details) => {
    const names = askablePermissions(permission, details);
    const origin = permissionOrigin(requestingOrigin || details?.requestingUrl);
    if (typeof checkPermission !== 'function' || !names.length || !origin) return false;
    try { return checkPermission(wc, names, origin) === true; } catch { return false; }
  });
  if (typeof ses.setDevicePermissionHandler === 'function') ses.setDevicePermissionHandler(() => false);
  if (typeof ses.setDisplayMediaRequestHandler === 'function') ses.setDisplayMediaRequestHandler((_req, callback) => callback({}));
  ses.on('will-download', (event, item, wc) => {
    if (typeof onDownload === 'function') {
      try { onDownload(event, item, wc); return; } catch { /* fall through: cancel */ }
    }
    event.preventDefault();
    try { item.cancel(); } catch { /* already gone */ }
  });
  const blocked = (url, r, details) => { try { onBlocked?.(url, r, details); } catch { /* never break a request */ } };
  ses.webRequest.onBeforeRequest((details, callback) => {
    const url = details.url;
    if (isInlineScheme(url)) return callback({});
    const asHttp = /^wss?:/i.test(url) ? url.replace(/^ws/i, 'http') : url;
    return void checkUrl(asHttp, { lookup, cache })
      .then((r) => { if (!r.ok) blocked(url, r, details); callback(r.ok ? {} : { cancel: true }); })
      .catch(() => callback({ cancel: true }));
  });
  // Chromium resolves DNS again after our check. If the answer it used is private, the caller
  // closes the page that asked (one tab, not the whole session).
  ses.webRequest.onResponseStarted((details) => {
    if (details.ip && !isPublicAddress(details.ip)) {
      try { onPrivateResponse?.(details); } catch { /* the caller logs */ }
    }
  });
  return ses;
}

/**
 * Page rules for one webContents: navigations, redirects and frame navigations pre-checked,
 * no <webview>, no HTTP auth, no client certificates, window.open handed to `onWindowOpen`
 * (default: denied). Marks it guarded (see isGuarded).
 * @param {object} wc
 * @param {object} o
 * @param {(url:string, result:object) => void} [o.onBlocked]
 * @param {(details:object) => void} [o.onWindowOpen]  called for a pop-up; it is always denied here
 */
function guardContents(wc, { onBlocked, onWindowOpen } = {}) {
  markGuarded(wc);
  const blocked = (url, r) => { try { onBlocked?.(url, r); } catch { /* ignore */ } };
  wc.setWindowOpenHandler((details) => {
    try { onWindowOpen?.(details || {}); } catch { /* refused */ }
    return { action: 'deny' };
  });
  const guard = (event, legacyUrl) => {
    const url = String(event?.url || legacyUrl || '');
    const pre = precheckUrl(url);
    if (!pre.ok && !isInlineScheme(url)) {
      event.preventDefault();
      blocked(url, pre);
    }
  };
  wc.on('will-navigate', guard);
  wc.on('will-redirect', guard);
  wc.on('will-frame-navigate', (details) => {
    const url = details?.url;
    if (url && !isInlineScheme(url)) {
      const pre = precheckUrl(url);
      if (!pre.ok) {
        details.preventDefault?.();
        blocked(url, pre);
      }
    }
  });
  wc.on('will-attach-webview', (event) => event.preventDefault());
  wc.on('login', (event, _details, _auth, callback) => { event.preventDefault(); callback(); });
  wc.on('select-client-certificate', (event, _url, _list, callback) => { event.preventDefault(); callback(); });
  return wc;
}

/** webPreferences for a guarded page: no preload, sandboxed, isolated, no Node. */
function pagePreferences(ses, extra = {}) {
  return {
    session: ses,
    contextIsolation: true,
    sandbox: true,
    nodeIntegration: false,
    nodeIntegrationInSubFrames: false,
    nodeIntegrationInWorker: false,
    webSecurity: true,
    allowRunningInsecureContent: false,
    webviewTag: false,
    navigateOnDragDrop: false,
    spellcheck: false,
    ...extra,
  };
}

// ── Ask before important ─────────────────────────────────────────────────────

/**
 * Before a click / typing / Enter: null = go ahead, or a refusal. A target that commits the user
 * is asked about on the approval banner; the engine's own yes (`approved`) is enough unless the
 * target is ambiguous.
 * @param {object} o
 * @param {Function} [o.askUser]   the approval banner; resolves true only for Approve in time
 * @param {(kind:string, fields:object) => void} [o.onSecurity]
 * @param {number} [o.inspectTimeoutMs]
 */
function createImportantGate({ askUser, onSecurity, inspectTimeoutMs = 20000 } = {}) {
  return async function gate(action, args, { wc, settings }) {
    if (settings && settings.askBeforeImportant === false) return null;
    if (action === 'press' && args.key !== 'Enter') return null;
    if (action !== 'click' && action !== 'type' && action !== 'press') return null;
    let info;
    try {
      info = await withTimeout(isolated(wc, pageInspect, { index: action === 'press' ? -1 : args.index, focused: action === 'press' }), inspectTimeoutMs);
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
    let host = '';
    try { host = wc.isDestroyed() ? '' : safeHost(wc.getURL()); } catch { host = ''; }
    const record = (outcome) => {
      try {
        onSecurity?.('risky_action', {
          area: 'web', action, host, word: risk.word, target: webSafety.redactPageText(String(info.label || '').slice(0, 80)).text, ambiguous: Boolean(ambiguity), outcome,
        });
      } catch { /* never break the browser */ }
    };

    if (args.approved === true && !ambiguity) {
      record('approved_by_user_in_engine');
      return null;
    }
    if (typeof askUser !== 'function') {
      record('refused_no_banner');
      return refuse('needs_user', 'This would commit the user (submit, buy, pay, send, delete or sign in) and there is no way to ask them on screen right now. It was not done. Tell the user what you were about to do and let them do it themselves.');
    }
    const q = webSafety.approvalText({ action, target: { ...info, typed: action === 'type' ? args.text : '' }, host, risk, ambiguity });
    let yes = false;
    try { yes = (await askUser({ summary: q.summary, detail: q.detail, timeoutSecs: ASK_SECS })) === true; } catch { yes = false; }
    record(yes ? 'approved' : 'declined');
    if (yes) return null;
    return refuse('declined', 'The user was asked on screen before this step (it would submit, buy, pay, send, delete or sign in) and said no or did not answer. It was not done. Do not try it again or another way; tell them briefly that you stopped before that step.');
  };
}

/** web-safety settings; both on when not wired or unreadable. */
function readSafetySettings(getSettings) {
  try {
    const s = getSettings?.();
    if (s && typeof s === 'object') {
      return { askBeforeImportant: s.askBeforeImportant !== false, redactPageText: s.redactPageText !== false };
    }
  } catch { /* fall through to the safe defaults */ }
  return { ...webSafety.DEFAULTS };
}

// ── Page actions (shared by the web agent and the Jarvis Browser's automation) ──

function withTimeout(promise, ms, onTimeout) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => {
        try { onTimeout?.(); } catch { /* ignore */ }
        reject(new GuardError('timeout', 'The browser did not finish in time.'));
      }, ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitSettled(wc, capMs = 15000) {
  await delay(250);
  if (wc.isDestroyed() || !wc.isLoading()) return;
  await new Promise((resolve) => {
    let timer = null;
    const done = () => { clearTimeout(timer); wc.removeListener('did-stop-loading', done); resolve(); };
    timer = setTimeout(done, capMs);
    wc.on('did-stop-loading', done);
  });
}

/** { ok, url, title } of the page, redacted when the setting says so. */
function pageSummary(wc, { redact = true } = {}) {
  const out = { ok: true, url: wc.getURL(), title: String(wc.getTitle() || '').slice(0, 300) };
  return redact ? webSafety.redactSnapshot(out) : out;
}

async function readPage(wc, { redact = true } = {}) {
  let snap = await isolated(wc, pageSnapshot, { maxText: MAX_TEXT_CHARS, maxLinks: MAX_LINKS, maxControls: MAX_CONTROLS });
  if (!snap || typeof snap !== 'object') return refuse('read_failed', 'The page could not be read.');
  if (redact) snap = webSafety.redactSnapshot(snap);
  return { ok: true, ...snap };
}

/**
 * Clicks the element with this index. A link that would open a new tab is not clicked:
 * { ok:true, openUrl } tells the caller to open it (same checks as any open).
 */
async function clickIndex(wc, index) {
  const t = await isolated(wc, pageTarget, { index });
  if (!t || !t.ok) return refuse(t?.code || 'click_failed', t?.message || 'Could not click that.');
  if (t.href && t.newTab) return { ok: true, openUrl: t.href };
  if (t.inView) {
    await delay(80);
    wc.sendInputEvent({ type: 'mouseMove', x: t.x, y: t.y });
    wc.sendInputEvent({ type: 'mouseDown', x: t.x, y: t.y, button: 'left', clickCount: 1 });
    wc.sendInputEvent({ type: 'mouseUp', x: t.x, y: t.y, button: 'left', clickCount: 1 });
  } else {
    await isolated(wc, pageClickFallback, { index });
  }
  await waitSettled(wc);
  return { ok: true };
}

/** Types into a field; password / payment / code fields are refused (`onRefused(kind)` is told). */
async function typeIndex(wc, index, text, { onRefused } = {}) {
  const probe = await isolated(wc, pageTarget, { index, focus: false });
  if (!probe || !probe.ok) return refuse(probe?.code || 'type_failed', probe?.message || 'Could not type there.');
  if (probe.sensitive) {
    try { onRefused?.(probe.sensitive); } catch { /* ignore */ }
    return refuse('sensitive_field', 'That is a password, payment or verification-code field. Jarvis never types those: ask the user to fill it in themselves.');
  }
  if (!probe.editable) return refuse('not_editable', 'That element is not a text field.');
  const t = await isolated(wc, pageTarget, { index, focus: true, text });
  if (!t || !t.ok) return refuse(t?.code || 'type_failed', t?.message || 'Could not type there.');
  if (t.sensitive) return refuse('sensitive_field', 'That field cannot be typed into.');
  if (t.tag !== 'select') wc.insertText(text);
  await delay(100);
  return { ok: true, typed: text.length };
}

async function pressKey(wc, key) {
  wc.sendInputEvent({ type: 'keyDown', keyCode: key });
  if (key === 'Enter') wc.sendInputEvent({ type: 'char', keyCode: '\r' });
  wc.sendInputEvent({ type: 'keyUp', keyCode: key });
  await waitSettled(wc);
  return { ok: true };
}

async function scrollPage(wc, direction) {
  const pos = await isolated(wc, pageScroll, { direction });
  return { ok: true, ...(pos && typeof pos === 'object' ? pos : {}) };
}

/** Back or forward in the page's own history. */
async function goHistory(wc, dir) {
  const history = wc.navigationHistory;
  const back = dir === 'back';
  const can = history && typeof history[back ? 'canGoBack' : 'canGoForward'] === 'function'
    ? history[back ? 'canGoBack' : 'canGoForward']()
    : (typeof wc[back ? 'canGoBack' : 'canGoForward'] === 'function' ? wc[back ? 'canGoBack' : 'canGoForward']() : false);
  if (!can) return refuse('no_history', back ? 'There is no earlier page.' : 'There is no later page.');
  if (history && typeof history[back ? 'goBack' : 'goForward'] === 'function') history[back ? 'goBack' : 'goForward']();
  else wc[back ? 'goBack' : 'goForward']();
  await waitSettled(wc);
  return { ok: true };
}

/** A PNG of the page, scaled down until it fits the engine's request cap. */
async function capturePng(wc) {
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

module.exports = {
  pageSuspendState,
  pageScrollRestore,
  ASKABLE_PERMISSIONS,
  askablePermissions,
  permissionOrigin,
  GuardError,
  markGuarded,
  isGuarded,
  precheckUrl,
  checkUrl,
  isBlockedHostname,
  isInlineScheme,
  safeHost,
  classifyField,
  pageScript,
  pageSnapshot,
  pageTarget,
  pageInspect,
  pageClickFallback,
  pageScroll,
  isolated,
  prepareSession,
  guardContents,
  pagePreferences,
  createImportantGate,
  readSafetySettings,
  withTimeout,
  delay,
  waitSettled,
  pageSummary,
  readPage,
  clickIndex,
  typeIndex,
  pressKey,
  scrollPage,
  goHistory,
  capturePng,
  ISOLATED_WORLD_ID,
  ASK_SECS,
  MAX_URL_CHARS,
  MAX_TEXT_CHARS,
  MAX_SCREENSHOT_B64,
};
