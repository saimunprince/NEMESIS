'use strict';
/**
 * .ics calendars the user added in Settings → Mail & calendar (B3): read-only calendars that
 * read_calendar, find_free_time, meeting_prep and the daily brief include next to Google / Microsoft.
 *
 *   - A link: a private subscription address (Google's "secret address in iCal format", an Outlook
 *     published calendar, ...). It works like a password, so it is kept only in the OS-encrypted
 *     key store (key-store.js, `secretUrl`; refused when secure storage is unavailable) and never
 *     sent to the window: Settings shows the host name only. https only (webcal:// is https), and
 *     every request goes through safe-fetch.js (public addresses only, re-checked on each redirect,
 *     size cap, time-out, no cookies).
 *   - A file: an .ics file the user picked in the system's file dialog (the path is chosen in the
 *     main process, never typed by a page). Read again when it changes.
 *   - What was read is kept in memory only, for at least 15 minutes (REFRESH_MS); "Refresh now"
 *     reads again at once. Nothing from the calendars is written to disk.
 *   - While Face Lock / the sign-in hold is on, everything is refused; checked again after every wait.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { safeFetch } = require('../safe-fetch');
const { parseIcs, expandEvents, looksLikeIcs } = require('./ics');
const { line } = require('./text');
const { saveObject } = require('../durable-save');

const REFRESH_MS = 15 * 60 * 1000;
const MAX_SOURCES = 10;
const MAX_BYTES = 5 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 20000;
const FILE_NAME = 'mail-ics.json';

const MESSAGES = {
  locked: 'Jarvis is locked. Unlock it first.',
  url_invalid: 'That does not look like a calendar link. It must start with https:// (or webcal://).',
  http_refused: 'Only https links are used (an http link could be read or changed on the way).',
  too_many: `At most ${MAX_SOURCES} calendar links and files.`,
  duplicate: 'That calendar is already added.',
  not_found: 'That calendar is not in the list.',
  file_invalid: 'Pick an .ics calendar file.',
  file_unreadable: 'The calendar file could not be read.',
  file_too_large: 'The calendar file is too large (at most 5 MB).',
  not_calendar: 'That is not a calendar (.ics) file or link.',
  address_refused: 'That link points to this PC or the local network, which is not allowed.',
  fetch_failed: 'The calendar link could not be read.',
  timeout: 'The calendar server did not answer in time.',
  too_large: 'The calendar is too large (at most 5 MB).',
  unauthorized: 'The calendar server refused the link. It may have been reset: copy the new secret address.',
  gone: 'The calendar link no longer works. It may have been reset: copy the new secret address.',
  secure_storage_unavailable: 'Secure storage is not available on this PC, so the link was not saved.',
  secure_storage_unprotected: 'This PC has no protected key store (no keyring answers), so the calendar link was not saved. Set up a keyring (GNOME Keyring or KWallet), restart Jarvis and add it again.',
  key_file_unreadable: 'The saved calendar list could not be read, so it was left as it is.',
  write_failed: 'The calendar list could not be written to disk, so nothing was changed.',
  cancelled: 'No file was picked.',
};

const fail = (code, extra = {}) => ({ ok: false, code, message: MESSAGES[code] || 'It did not work.', ...extra });

/** webcal:// → https://; anything but https refused. Returns { url } or { error }. */
function normaliseUrl(raw) {
  let s = String(raw ?? '').trim();
  if (!s || s.length > 2000 || /\s/.test(s)) return { error: 'url_invalid' };
  if (/^webcals?:\/\//i.test(s)) s = s.replace(/^webcals?:\/\//i, 'https://');
  let u;
  try { u = new URL(s); } catch { return { error: 'url_invalid' }; }
  if (u.protocol === 'http:') return { error: 'http_refused' };
  if (u.protocol !== 'https:' || !u.hostname || u.username || u.password) return { error: 'url_invalid' };
  return { url: u.href };
}

/** What Settings may show of a link: the host only (the rest is the secret). */
const hostOf = (url) => { try { return new URL(url).hostname; } catch { return ''; } };

function fetchCode(res) {
  const status = Number(res?.status) || 0;
  if (status === 401 || status === 403) return 'unauthorized';
  if (status === 404 || status === 410) return 'gone';
  if (res?.code === 'address_refused' || res?.code === 'protocol_refused' || res?.code === 'credentials_refused') return 'address_refused';
  if (res?.code === 'timeout') return 'timeout';
  if (res?.code === 'too_large') return 'too_large';
  return 'fetch_failed';
}

/**
 * @param {object} o
 * @param {string} o.userDataDir
 * @param {object} o.keyStore                key-store.js (readObject / writeObject)
 * @param {() => boolean} [o.isLocked]
 * @param {Function} [o.fetchImpl]           safe-fetch.js's safeFetch (tests: a stand-in)
 * @param {object} [o.fsImpl]                fs (tests)
 * @param {(kind:'calendar', on:boolean) => void} [o.onBusy]  privacy flag while reading
 */
function createIcsSources({
  userDataDir,
  keyStore,
  isLocked = () => false,
  fetchImpl = safeFetch,
  fsImpl = fs,
  now = () => Date.now(),
  onBusy = () => {},
  log = console,
  refreshMs = REFRESH_MS,
} = {}) {
  if (!userDataDir) throw new Error('ics: userDataDir is required');
  if (!keyStore) throw new Error('ics: keyStore is required');
  const file = path.join(userDataDir, FILE_NAME);
  const cache = new Map(); // id -> { parsed, fetchedAt, error, mtimeMs, size, inflight }
  const locked = () => { try { return Boolean(isLocked()); } catch { return true; } };
  const refreshEvery = Math.max(REFRESH_MS, Number(refreshMs) || REFRESH_MS);

  function load() {
    try {
      const rec = keyStore.readObject(file);
      const list = Array.isArray(rec?.sources) ? rec.sources : [];
      return list.filter((s) => s && typeof s.id === 'string' && (s.kind === 'url' ? typeof s.secretUrl === 'string' : typeof s.path === 'string')).slice(0, MAX_SOURCES);
    } catch { return []; }
  }
  /**
   * Remediation S02: resolves once the list is on disk: null, or the code of what went wrong
   * (secure_storage_unavailable, secure_storage_unprotected, key_file_unreadable, write_failed).
   */
  async function save(list) {
    const out = await saveObject(keyStore, file, { sources: list.map((s) => ({ id: s.id, kind: s.kind, name: s.name, ...(s.kind === 'url' ? { secretUrl: s.secretUrl } : { path: s.path }), addedAt: s.addedAt })) });
    return out.ok ? null : out.code;
  }

  const busyOn = () => { try { onBusy('calendar', true); } catch { /* ignore */ } };
  const busyOff = () => { try { onBusy('calendar', false); } catch { /* ignore */ } };

  async function readSource(src) {
    if (src.kind === 'file') {
      let st;
      try { st = await fsImpl.promises.stat(src.path); } catch { return { error: 'file_unreadable' }; }
      if (!st.isFile()) return { error: 'file_unreadable' };
      if (st.size > MAX_BYTES) return { error: 'file_too_large' };
      const prev = cache.get(src.id);
      if (prev?.parsed && prev.mtimeMs === st.mtimeMs && prev.size === st.size) return { parsed: prev.parsed, unchanged: true, mtimeMs: st.mtimeMs, size: st.size };
      let text;
      try { text = await fsImpl.promises.readFile(src.path, 'utf8'); } catch { return { error: 'file_unreadable' }; }
      if (!looksLikeIcs(text)) return { error: 'not_calendar' };
      const parsed = parseIcs(text);
      return parsed.ok ? { parsed, mtimeMs: st.mtimeMs, size: st.size } : { error: 'not_calendar' };
    }
    const res = await fetchImpl({ url: src.secretUrl, method: 'GET', headers: { accept: 'text/calendar, text/plain;q=0.5, */*;q=0.1' } }, { maxBytes: MAX_BYTES, timeoutMs: FETCH_TIMEOUT_MS });
    if (!res?.success) return { error: fetchCode(res) };
    const text = typeof res.data === 'string' ? res.data : Buffer.isBuffer(res.data) ? res.data.toString('utf8') : '';
    if (!looksLikeIcs(text)) return { error: 'not_calendar' };
    const parsed = parseIcs(text);
    return parsed.ok ? { parsed } : { error: 'not_calendar' };
  }

  /** The source's calendar, from memory when fresh; read again when older than 15 min (or forced). */
  async function get(src, force = false) {
    const c = cache.get(src.id) || {};
    const fresh = c.parsed && now() - c.fetchedAt < refreshEvery;
    if (!force && fresh && src.kind === 'url') return c;
    if (c.inflight) return c.inflight;
    const run = (async () => {
      busyOn();
      let r;
      try { r = await readSource(src); } catch { r = { error: src.kind === 'file' ? 'file_unreadable' : 'fetch_failed' }; } finally { busyOff(); }
      const prev = cache.get(src.id) || {};
      const next = r.error
        ? { ...prev, error: r.error, failedAt: now(), inflight: null }
        : { parsed: r.parsed, fetchedAt: now(), error: '', mtimeMs: r.mtimeMs, size: r.size, inflight: null };
      if (r.error) warn(`${src.kind} "${src.name}": ${r.error}`);
      // A failed refresh keeps the last good copy (said as "stale"); it is tried again on the next read.
      if (r.error && prev.parsed) next.fetchedAt = prev.fetchedAt;
      if (load().some((s) => s.id === src.id)) cache.set(src.id, next);
      return next;
    })();
    cache.set(src.id, { ...c, inflight: run });
    return run;
  }

  function warn(msg) { try { (log.warn || log.log).call(log, `[Calendar link] ${msg}`); } catch { /* ignore */ } }

  function publicSource(s) {
    const c = cache.get(s.id) || {};
    return {
      id: s.id,
      name: s.name,
      kind: s.kind,
      where: s.kind === 'url' ? hostOf(s.secretUrl) : path.basename(s.path),
      fetchedAt: c.fetchedAt || 0,
      events: c.parsed ? c.parsed.events.length : null,
      error: c.error ? (MESSAGES[c.error] || c.error) : '',
      stale: Boolean(c.error && c.parsed),
    };
  }

  function list() {
    if (locked()) return fail('locked');
    return { ok: true, sources: load().map(publicSource), refreshMin: Math.round(refreshEvery / 60000), max: MAX_SOURCES };
  }

  const count = () => load().length;

  const newId = () => `c${crypto.randomBytes(5).toString('hex')}`;
  const cleanName = (name, fallback) => line(name, 60) || line(fallback, 60) || 'Calendar';

  async function addSource(src) {
    // The calendar is read once before it is kept: a wrong link is said at once, not later.
    const r = await (async () => { busyOn(); try { return await readSource(src); } catch { return { error: 'fetch_failed' }; } finally { busyOff(); } })();
    if (locked()) return fail('locked');
    if (r.error) return fail(r.error);
    const current = load();
    if (current.length >= MAX_SOURCES) return fail('too_many');
    if (!src.nameGiven && r.parsed.name) src.name = cleanName(r.parsed.name, src.name);
    const rec = { id: src.id, kind: src.kind, name: src.name, addedAt: now(), ...(src.kind === 'url' ? { secretUrl: src.secretUrl } : { path: src.path }) };
    const notSaved = await save([...current, rec]);
    if (notSaved) return fail(notSaved);
    cache.set(rec.id, { parsed: r.parsed, fetchedAt: now(), error: '', mtimeMs: r.mtimeMs, size: r.size, inflight: null });
    log.log?.(`[Calendar link] added a ${rec.kind === 'url' ? 'link' : 'file'}`);
    return { ...list(), ok: true, added: rec.id };
  }

  async function addUrl({ name, url } = {}) {
    if (locked()) return fail('locked');
    const n = normaliseUrl(url);
    if (n.error) return fail(n.error);
    const current = load();
    if (current.length >= MAX_SOURCES) return fail('too_many');
    if (current.some((s) => s.kind === 'url' && s.secretUrl === n.url)) return fail('duplicate');
    return addSource({ id: newId(), kind: 'url', secretUrl: n.url, name: cleanName(name, hostOf(n.url)), nameGiven: Boolean(line(name, 60)) });
  }

  async function addFile({ name, filePath } = {}) {
    if (locked()) return fail('locked');
    const p = String(filePath || '');
    if (!p || !path.isAbsolute(p) || path.extname(p).toLowerCase() !== '.ics') return fail('file_invalid');
    const current = load();
    if (current.length >= MAX_SOURCES) return fail('too_many');
    if (current.some((s) => s.kind === 'file' && path.resolve(s.path).toLowerCase() === path.resolve(p).toLowerCase())) return fail('duplicate');
    return addSource({ id: newId(), kind: 'file', path: path.resolve(p), name: cleanName(name, path.basename(p, path.extname(p))), nameGiven: Boolean(line(name, 60)) });
  }

  async function remove({ id } = {}) {
    if (locked()) return fail('locked');
    const current = load();
    if (!current.some((s) => s.id === id)) return fail('not_found');
    const notSaved = await save(current.filter((s) => s.id !== id));
    if (notSaved) return fail(notSaved);
    cache.delete(id);
    return { ...list(), ok: true };
  }

  async function refresh({ id } = {}) {
    if (locked()) return fail('locked');
    const current = load().filter((s) => !id || s.id === id);
    if (id && !current.length) return fail('not_found');
    await Promise.all(current.map((s) => get(s, true)));
    if (locked()) return fail('locked');
    return list();
  }

  /**
   * Events of every added calendar in [fromMs, toMs).
   * @returns {Promise<{ results: { id, name, events?, error?, message?, stale?, notes? }[] } | { ok:false, code }>}
   */
  async function events({ fromMs, toMs, max = 200 } = {}) {
    if (locked()) return fail('locked');
    const sources = load();
    const results = await Promise.all(sources.map(async (s) => {
      const c = await get(s);
      if (!c.parsed) return { id: s.id, name: s.name, error: c.error || 'fetch_failed', message: MESSAGES[c.error] || MESSAGES.fetch_failed };
      const { events: list, notes } = expandEvents(c.parsed, { fromMs, toMs, max });
      return {
        id: s.id,
        name: s.name,
        events: list.map((e) => ({ ...e, id: line(`${s.id}:${e.id}`, 420) })),
        notes,
        ...(c.error ? { stale: true, error: c.error, message: MESSAGES[c.error], fetchedAt: c.fetchedAt } : null),
      };
    }));
    if (locked()) return fail('locked');
    return { ok: true, results };
  }

  /** Signed out / quit: what was read leaves memory. */
  const clear = () => cache.clear();

  return { list, count, addUrl, addFile, remove, refresh, events, clear, MESSAGES };
}

module.exports = { createIcsSources, normaliseUrl, hostOf, REFRESH_MS, MAX_SOURCES, MESSAGES };
