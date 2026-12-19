'use strict';
/**
 * Mail and calendar (B2): the user's own Google (Gmail + Google Calendar) and Microsoft (Outlook /
 * Microsoft 365, through Microsoft Graph) accounts.
 *
 * Off until the user connects: nothing is read before that. Rules:
 *   - The user brings their own OAuth client (Google "Desktop app" client ID + secret, or a
 *     Microsoft app registration's client ID). Nothing is built into the app. The client, and the
 *     refresh token after sign-in, are kept only in the OS-encrypted key store (key-store.js), one
 *     file per provider in the profile folder. Access tokens live in memory only.
 *   - Sign-in: the system browser, PKCE, a one-time page on 127.0.0.1 (oauth.js).
 *   - Reading (calendar, mail search, one message) happens when asked; while it runs the window's
 *     privacy strip shows "Reading mail" / "Reading calendar" (event { type: 'busy' }).
 *   - Sending mail and adding a calendar event happen only after the user presses Approve on the
 *     app's approval banner, every time (`askUser`, answered in the main process; no page code and
 *     no brain can answer it). A draft is only saved in the user's own mailbox, never sent.
 *   - While Face Lock is on, everything is refused; it is checked again after every wait.
 *   - Every network call goes through http.js (fixed Google / Microsoft hosts, https, time-out,
 *     size cap, no redirects).
 *   - Mail and event text is someone else's text: it is cut and made plain here (text.js); the
 *     engine wraps it as untrusted data before the brain sees it (agent.py UNTRUSTED_APP_TOOLS).
 *   - .ics calendars (B3, ics-sources.js): read-only links / files the user added; read_calendar
 *     includes them (provider 'ics') next to the connected accounts, or alone when none is connected.
 */
const path = require('path');
const { apiRequest } = require('./http');
const { loopbackSignIn } = require('./oauth');
const { PROVIDERS } = require('./providers');
const { line, block, addressList } = require('./text');
const { recordRisk } = require('../security-log');
const { createIcsSources } = require('./ics-sources');
const { saveObject, STORE_CODES } = require('../durable-save');

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_RANGE_MS = 62 * DAY_MS;
const MAX_EVENTS = 50;
const MAX_MAIL_RESULTS = 20;
const MAX_SUBJECT = 250;
const MAX_MAIL_BODY = 20000;
const MAX_SEND_BODY = 3000;
const MAX_EVENT_MS = 14 * DAY_MS;
// The brain's tool call waits at most 90 s (engine bridge): the question, then the request, fit in that.
const APPROVAL_SECS = 40;
const REFRESH_EARLY_MS = 60 * 1000;
const PREFIX = { google: 'g', microsoft: 'm' };
const BY_PREFIX = { g: 'google', m: 'microsoft' };

const MESSAGES = {
  locked: 'Jarvis is locked. Unlock it first.',
  not_connected: 'No mail or calendar account is connected. The user can connect one in Settings → Mail & calendar.',
  choose_account: 'Both a Google and a Microsoft account are connected: say which one (account "google" or "microsoft").',
  unknown_provider: 'Unknown account type.',
  no_client: 'Enter the client ID first.',
  no_secret: 'Enter the client secret of the Google client first.',
  client_id_invalid: 'That client ID does not look right.',
  secret_invalid: 'That client secret does not look right.',
  busy: 'A sign-in is already waiting in the browser.',
  declined: 'The user did not approve it on screen (or did not answer in time), so it was not done.',
  expired: 'The sign-in ended (it was cancelled at the provider or expired). Connect again in Settings → Mail & calendar.',
  unauthorized: 'The provider did not accept the sign-in. Connect again in Settings → Mail & calendar.',
  forbidden: 'The account did not allow this. Connect again and allow every permission the sign-in page asks for.',
  not_found: 'That message or event was not found.',
  rate_limited: 'The provider asked to slow down. Try again in a minute.',
  rejected: 'The provider refused the request.',
  server_error: 'The provider had a problem. Try again later.',
  network: 'Could not reach the provider. Check the internet connection.',
  timeout: 'The provider did not answer in time.',
  too_large: 'The answer was too large.',
  range: 'The time range is not valid (at most 62 days, the end after the start).',
  id_invalid: 'That message id is not valid. Use an id from search_mail.',
  to_missing: 'At least one recipient is needed.',
  to_invalid: 'A recipient address is not valid.',
  to_too_many: 'Too many recipients (at most 20).',
  cc_invalid: 'A cc address is not valid.',
  cc_too_many: 'Too many cc recipients (at most 20).',
  subject_long: 'The subject is too long.',
  body_long: 'The message is too long.',
  send_long: 'The message is too long to show in full on the approval (at most 3000 characters). Save it as a draft (draft_mail) instead; the user can send it from their mailbox.',
  empty_mail: 'The message needs a subject or some text.',
  title_missing: 'The event needs a title.',
  time_invalid: 'The event times are not valid (the end after the start, at most 14 days long).',
  secure_storage_unavailable: 'Secure storage is not available on this PC, so nothing was saved.',
  secure_storage_unprotected: 'This PC has no protected key store (no keyring answers), so the sign-in was not saved. Set up a keyring (GNOME Keyring or KWallet), restart Jarvis and try again.',
  key_file_unreadable: 'The saved sign-in file could not be read, so it was left as it is.',
  write_failed: 'It could not be written to disk, so nothing was saved. The earlier settings stay.',
  failed: 'It did not work.',
};

const fail = (code, extra = {}) => ({ ok: false, code, message: MESSAGES[code] || MESSAGES.failed, ...extra });
const coded = (code, status) => Object.assign(new Error(MESSAGES[code] || code), { code, status });

function apiErrorCode(res) {
  const s = Number(res?.status) || 0;
  if (s === 401) return 'unauthorized';
  if (s === 403) return 'forbidden';
  if (s === 404) return 'not_found';
  if (s === 429) return 'rate_limited';
  if (s >= 500) return 'server_error';
  if (s >= 400) return 'rejected';
  return res?.code || 'failed';
}

function tokenErrorText(res) {
  const d = res?.data || {};
  const what = line(d.error_description || d.error || '', 200);
  if (!res?.status) return MESSAGES[res?.code] || MESSAGES.network;
  return what ? `The provider refused the sign-in: ${what}` : `The provider refused the sign-in (HTTP ${res.status}).`;
}

function msOf(value) {
  if (value === undefined || value === null || value === '') return null;
  const n = typeof value === 'number' ? value : Date.parse(String(value));
  return Number.isFinite(n) ? n : NaN;
}

/**
 * @param {object} o
 * @param {string} o.userDataDir
 * @param {object} o.keyStore                    key-store.js (readObject / writeObject / encryptionAvailable)
 * @param {(url:string) => any} o.openBrowser    shell.openExternal
 * @param {(o:object) => string} [o.resultPage]  login-result-page.js
 * @param {() => boolean} [o.isLocked]           Face Lock
 * @param {(q:{summary:string,detail:string,timeoutSecs:number}) => Promise<boolean>} [o.askUser]  the approval banner
 * @param {(event:object) => any} [o.emit]       → the window ('mail-calendar:event')
 * @param {Function} [o.fetchImpl]
 * @param {(pid:string) => any} [o.onSignedOut]  the sign-in of that provider is gone (Disconnect, ended
 *                                              at the provider, another client): its reminders go too (watch.js)
 */
function createMailCalendar({
  userDataDir,
  keyStore,
  openBrowser,
  resultPage,
  isLocked = () => false,
  askUser = async () => false,
  emit = () => {},
  fetchImpl = globalThis.fetch,
  now = () => Date.now(),
  log = console,
  providers = PROVIDERS,
  signInWaitMs,
  onSignedOut = () => {},
  icsFetchImpl,
  icsFs,
} = {}) {
  if (!userDataDir) throw new Error('mail-calendar: userDataDir is required');
  if (!keyStore) throw new Error('mail-calendar: keyStore is required');
  const ids = Object.keys(providers);
  const access = new Map(); // pid -> { token, expiresAt }
  const refreshing = new Map(); // pid -> Promise<string>
  const connecting = new Map(); // pid -> AbortController
  const errors = new Map(); // pid -> plain text
  const generation = Object.fromEntries(ids.map((pid) => [pid, 0]));
  const busy = { mail: 0, calendar: 0 };

  const fileOf = (pid) => path.join(userDataDir, `mail-${pid}.json`);
  const locked = () => { try { return Boolean(isLocked()); } catch { return true; } };
  const warn = (msg) => { try { (log.warn || log.log).call(log, `[Mail] ${msg}`); } catch { /* ignore */ } };

  function load(pid) {
    try {
      const rec = keyStore.readObject(fileOf(pid));
      return rec && typeof rec === 'object' ? rec : {};
    } catch { return {}; }
  }

  /**
   * Remediation S02: resolves once the file is on disk: null, or the code of what went wrong
   * (secure_storage_unavailable, secure_storage_unprotected, key_file_unreadable, write_failed).
   * On failure the earlier file stays as it was. Never throws. A file there that cannot be read is
   * not written over (key_file_unreadable, a copy at .bak) unless `replace`: the mail client set by
   * the user, which needs a new sign-in anyway, so nothing of the old file is kept.
   */
  async function store(pid, rec, { replace = false } = {}) {
    const out = await saveObject(keyStore, fileOf(pid), {
      clientId: String(rec.clientId || ''),
      clientSecret: String(rec.clientSecret || ''),
      refreshToken: String(rec.refreshToken || ''),
      address: String(rec.address || ''),
      connectedAt: Number(rec.connectedAt) || 0,
    }, { ifUnreadable: replace ? 'replace' : 'refuse' });
    if (out.replacedUnreadable) warn(`${pid}: the saved sign-in file could not be read; it was replaced (a copy is at mail-${pid}.json.bak)`);
    return out.ok ? null : out.code;
  }

  const safeEmit = (event) => { try { emit(event); } catch { /* no window */ } };
  const changed = () => safeEmit({ type: 'changed' });
  const busyState = () => ({ mail: busy.mail > 0, calendar: busy.calendar > 0 });
  function begin(kind) { busy[kind] += 1; safeEmit({ type: 'busy', ...busyState() }); }
  function end(kind) { busy[kind] = Math.max(0, busy[kind] - 1); safeEmit({ type: 'busy', ...busyState() }); }

  const connectedIds = () => ids.filter((pid) => Boolean(load(pid).refreshToken));

  // .ics calendars (read-only): their reading shows the same "Reading calendar" flag.
  const ics = createIcsSources({
    userDataDir,
    keyStore,
    isLocked: locked,
    onBusy: (kind, on) => (on ? begin(kind) : end(kind)),
    now,
    log,
    ...(icsFetchImpl ? { fetchImpl: icsFetchImpl } : null),
    ...(icsFs ? { fsImpl: icsFs } : null),
  });
  const icsCount = () => { try { return ics.count(); } catch { return 0; } };
  const signedOut = (pid) => { try { onSignedOut(pid); } catch (err) { warn(`${pid}: clearing its reminders failed (${err?.message || err})`); } };

  function status() {
    const isLockedNow = locked();
    let secure = true;
    try { secure = keyStore.encryptionAvailable ? Boolean(keyStore.encryptionAvailable()) : true; } catch { secure = false; }
    return {
      ok: true,
      locked: isLockedNow,
      secure,
      busy: busyState(),
      icsCalendars: icsCount(),
      providers: ids.map((pid) => {
        const p = providers[pid];
        const rec = load(pid);
        return {
          id: pid,
          name: p.name,
          clientId: String(rec.clientId || ''),
          hasSecret: Boolean(rec.clientSecret),
          needsSecret: p.needsSecret,
          connected: Boolean(rec.refreshToken),
          address: isLockedNow ? '' : String(rec.address || ''),
          error: errors.get(pid) || '',
          connecting: connecting.has(pid),
          redirectUri: p.redirectToRegister,
          revokes: p.revokes,
        };
      }),
    };
  }

  // ── tokens ──

  async function refresh(pid) {
    const p = providers[pid];
    const gen = generation[pid];
    const rec = load(pid);
    if (!rec.refreshToken) throw coded('not_connected');
    const form = { client_id: rec.clientId, grant_type: 'refresh_token', refresh_token: rec.refreshToken };
    if (p.needsSecret) form.client_secret = rec.clientSecret;
    if (pid === 'microsoft') form.scope = p.scopes.join(' ');
    const res = await apiRequest({ fetchImpl, url: p.tokenUrl, method: 'POST', form });
    if (generation[pid] !== gen) throw coded('not_connected');
    if (!res.ok) {
      const kind = String(res.data?.error || '');
      if (res.status && ['invalid_grant', 'invalid_client', 'unauthorized_client', 'interaction_required'].includes(kind)) {
        // The provider ended this sign-in: forget it here too, and say so in Settings.
        const notCleared = await store(pid, { ...load(pid), refreshToken: '', address: '' });
        if (notCleared) warn(`${pid}: the ended sign-in was not cleared from disk (${notCleared})`);
        access.delete(pid);
        errors.set(pid, MESSAGES.expired);
        warn(`${pid}: the sign-in ended (${kind})`);
        signedOut(pid);
        changed();
        throw coded('expired', res.status);
      }
      throw coded(res.status ? apiErrorCode(res) : res.code || 'network', res.status);
    }
    const token = String(res.data?.access_token || '');
    if (!token) throw coded('rejected');
    access.set(pid, { token, expiresAt: now() + (Number(res.data.expires_in) || 3600) * 1000 });
    const next = String(res.data.refresh_token || '');
    if (next && next !== rec.refreshToken) {
      const notSaved = await store(pid, { ...load(pid), refreshToken: next });
      if (notSaved) warn(`${pid}: the renewed sign-in was not saved (${notSaved})`);
    }
    return token;
  }

  async function accessToken(pid, force = false) {
    const cached = access.get(pid);
    if (!force && cached && cached.expiresAt - now() > REFRESH_EARLY_MS) return cached.token;
    if (!refreshing.has(pid)) refreshing.set(pid, refresh(pid).finally(() => refreshing.delete(pid)));
    return refreshing.get(pid);
  }

  /** The provider's authorised request: parsed answer, or throws { code }. One retry after a 401. */
  function caller(pid) {
    return async (method, url, opts = {}) => {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const token = await accessToken(pid, attempt > 0);
        const res = await apiRequest({ fetchImpl, url, method, headers: { ...(opts.headers || {}), Authorization: `Bearer ${token}` }, json: opts.json });
        if (res.status === 401 && attempt === 0) { access.delete(pid); continue; }
        if (!res.ok) throw coded(res.status ? apiErrorCode(res) : res.code || 'network', res.status);
        return res.data ?? {};
      }
      throw coded('unauthorized', 401);
    };
  }

  const codeOf = (err) => (err && typeof err.code === 'string' && MESSAGES[err.code] ? err.code : 'failed');

  // ── settings: the client, sign-in, sign-out ──

  async function setClient(pid, { clientId, clientSecret } = {}) {
    const p = providers[pid];
    if (!p) return fail('unknown_provider');
    if (locked()) return fail('locked');
    const rec = load(pid);
    const id = String(clientId ?? '').trim();
    if (id && !p.clientIdOk(id)) return fail('client_id_invalid');
    const next = { ...rec, clientId: id };
    if (clientSecret !== undefined && clientSecret !== null) {
      const secret = String(clientSecret).trim();
      if (secret && !p.secretOk(secret)) return fail('secret_invalid');
      next.clientSecret = p.needsSecret ? secret : '';
    }
    if (!id) next.clientSecret = '';
    // Another client: the old sign-in belonged to the old one.
    if (id !== String(rec.clientId || '') && rec.refreshToken) {
      next.refreshToken = '';
      next.address = '';
      access.delete(pid);
      generation[pid] += 1;
    }
    // The user's client setting is written even over a file that cannot be read (a copy is kept as
    // .bak): what that file held cannot be used anyway, and a new sign-in follows.
    const notSaved = await store(pid, next, { replace: true });
    if (notSaved) return fail(notSaved);
    if (rec.refreshToken && !next.refreshToken) signedOut(pid);
    errors.delete(pid);
    changed();
    return { ...status(), ok: true };
  }

  async function connect(pid) {
    const p = providers[pid];
    if (!p) return fail('unknown_provider');
    if (locked()) return fail('locked');
    if (typeof openBrowser !== 'function') return fail('failed');
    const rec = load(pid);
    if (!rec.clientId) return fail('no_client');
    if (p.needsSecret && !rec.clientSecret) return fail('no_secret');
    if (connecting.has(pid)) return fail('busy');
    const controller = new AbortController();
    connecting.set(pid, controller);
    errors.delete(pid);
    generation[pid] += 1;
    const gen = generation[pid];
    changed();

    const exchange = async ({ code, verifier, redirectUri }) => {
      const form = { client_id: rec.clientId, grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: redirectUri };
      if (p.needsSecret) form.client_secret = rec.clientSecret;
      if (pid === 'microsoft') form.scope = p.scopes.join(' ');
      const res = await apiRequest({ fetchImpl, url: p.tokenUrl, method: 'POST', form });
      if (!res.ok) return { ok: false, code: 'rejected', message: tokenErrorText(res) };
      const refreshToken = String(res.data?.refresh_token || '');
      const token = String(res.data?.access_token || '');
      if (!refreshToken || !token) return { ok: false, code: 'rejected', message: 'The provider did not give a lasting sign-in. Try again.' };
      if (generation[pid] !== gen) return { ok: false, code: 'cancelled', message: 'The sign-in was cancelled.' };
      access.set(pid, { token, expiresAt: now() + (Number(res.data.expires_in) || 3600) * 1000 });
      // The address is read once with the new token (shown in Settings and in approvals).
      let address = '';
      try { address = await p.profile(caller(pid)); } catch { address = ''; }
      if (generation[pid] !== gen) return { ok: false, code: 'cancelled', message: 'The sign-in was cancelled.' };
      const notSaved = await store(pid, { ...load(pid), refreshToken, address, connectedAt: now() });
      if (notSaved) {
        access.delete(pid);
        return { ok: false, code: notSaved, message: MESSAGES[notSaved] || MESSAGES.write_failed };
      }
      return { ok: true, email: address };
    };

    let result;
    try {
      const run = loopbackSignIn({
        authorizeUrl: (x) => p.authorizeUrl({ clientId: rec.clientId, ...x }),
        openBrowser,
        resultPage,
        exchange,
        signal: controller.signal,
        ...(signInWaitMs ? { waitMs: signInWaitMs } : null),
      });
      result = await run.promise;
    } catch (err) {
      result = { ok: false, code: 'failed', message: String(err?.message || err).slice(0, 200) };
    } finally {
      if (connecting.get(pid) === controller) connecting.delete(pid);
    }
    if (!result?.ok) {
      if (result?.code !== 'cancelled') errors.set(pid, line(result?.message || MESSAGES.failed, 300));
      changed();
      // A sign-in that worked but could not be saved keeps the key store's code (S02), so the page can say why.
      const kept = result?.code === 'cancelled' || STORE_CODES.includes(result?.code) ? result.code : 'sign_in_failed';
      return { ...fail(kept), message: result?.message || MESSAGES.failed };
    }
    log.log?.(`[Mail] ${pid} connected`);
    changed();
    return { ...status(), ok: true };
  }

  async function disconnect(pid) {
    const p = providers[pid];
    if (!p) return fail('unknown_provider');
    if (locked()) return fail('locked');
    const waiting = connecting.get(pid);
    if (waiting) { try { waiting.abort(); } catch { /* done */ } connecting.delete(pid); }
    generation[pid] += 1;
    access.delete(pid);
    errors.delete(pid);
    const rec = load(pid);
    const token = String(rec.refreshToken || '');
    if (token) {
      const notCleared = await store(pid, { ...rec, refreshToken: '', address: '', connectedAt: 0 });
      if (notCleared) return fail(notCleared);
    }
    let revoked = null;
    if (token && p.revokes && p.revokeUrl) {
      const res = await apiRequest({ fetchImpl, url: p.revokeUrl, method: 'POST', form: { token } });
      revoked = Boolean(res.ok);
    }
    log.log?.(`[Mail] ${pid} disconnected${revoked === null ? '' : revoked ? ' (revoked)' : ' (revoke failed)'}`);
    signedOut(pid);
    changed();
    return { ...status(), ok: true, revoked };
  }

  // ── what the tools use ──

  /** One connected provider: the one asked for, or the only one. */
  function pick(requested) {
    if (requested !== undefined && requested !== null && requested !== '') {
      if (!providers[requested]) return { error: 'unknown_provider' };
      return load(requested).refreshToken ? { pid: requested } : { error: 'not_connected' };
    }
    const list = connectedIds();
    if (!list.length) return { error: 'not_connected' };
    if (list.length > 1) return { error: 'choose_account' };
    return { pid: list[0] };
  }

  function targets(requested) {
    if (requested) {
      const one = pick(requested);
      return one.error ? one : { list: [one.pid] };
    }
    const list = connectedIds();
    return list.length ? { list } : { error: 'not_connected' };
  }

  /** The accounts to read and whether the .ics calendars are read too. */
  function calendarTargets(requested) {
    if (requested === 'ics') return icsCount() ? { list: [], ics: true } : { error: 'not_connected' };
    if (requested) return targets(requested);
    const list = connectedIds();
    const withIcs = icsCount() > 0;
    return list.length || withIcs ? { list, ics: withIcs } : { error: 'not_connected' };
  }

  async function readIcs(fromMs, toMs) {
    const res = await ics.events({ fromMs, toMs, max: 200 });
    if (!res.ok) return [{ pid: 'ics', error: res.code }];
    return res.results.map((r) => ({
      pid: 'ics',
      calendar: r.name,
      events: r.events ? r.events.map((e) => ({ ...e, calendar: r.name })) : undefined,
      error: r.error || '',
      message: r.message,
      stale: r.stale === true,
      notes: r.notes || [],
    }));
  }

  async function readCalendar({ from, to, max, provider } = {}) {
    if (locked()) return fail('locked');
    const t = calendarTargets(provider);
    if (t.error) return fail(t.error, t.error === 'not_connected' ? { connected: [] } : {});
    const fromMs = msOf(from) ?? now();
    const toMs = msOf(to) ?? fromMs + DAY_MS;
    if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || toMs <= fromMs || toMs - fromMs > MAX_RANGE_MS) return fail('range');
    const limit = Math.min(Math.max(Math.floor(Number(max) || 25), 1), MAX_EVENTS);
    begin('calendar');
    let results;
    try {
      const accounts = Promise.all(t.list.map(async (pid) => {
        try { return { pid, events: await providers[pid].listEvents(caller(pid), { fromMs, toMs, max: limit }) }; } catch (err) { return { pid, error: codeOf(err) }; }
      }));
      const links = t.ics ? readIcs(fromMs, toMs).catch(() => [{ pid: 'ics', error: 'failed' }]) : Promise.resolve([]);
      results = [...(await accounts), ...(await links)];
    } finally { end('calendar'); }
    if (locked()) return fail('locked');
    const events = results.flatMap((r) => (r.events || []).map((e) => ({ ...e, provider: r.pid }))).sort((a, b) => a.start - b.start).slice(0, limit);
    const problems = results.filter((r) => r.error).map((r) => ({
      provider: r.pid,
      code: r.events ? 'stale' : r.error,
      message: r.pid === 'ics' ? (r.message || MESSAGES[r.error] || MESSAGES.failed) + (r.events ? ' The copy read earlier is used.' : '') : MESSAGES[r.error],
      ...(r.calendar ? { calendar: r.calendar } : null),
    }));
    const notes = results.filter((r) => r.notes && r.notes.length).map((r) => ({ provider: r.pid, calendar: r.calendar, notes: r.notes }));
    const connected = [...t.list, ...(t.ics ? ['ics'] : [])];
    if (results.length && results.every((r) => !r.events)) return { ...fail(problems[0]?.code || 'failed'), errors: problems, connected };
    return { ok: true, events, errors: problems, notes, connected, from: fromMs, to: toMs };
  }

  async function searchMail({ query, max, provider } = {}) {
    if (locked()) return fail('locked');
    const t = targets(provider);
    if (t.error) return fail(t.error);
    const words = line(query, 200);
    const limit = Math.min(Math.max(Math.floor(Number(max) || 10), 1), MAX_MAIL_RESULTS);
    begin('mail');
    let results;
    try {
      results = await Promise.all(t.list.map(async (pid) => {
        try { return { pid, messages: await providers[pid].searchMail(caller(pid), { query: words, max: limit }) }; } catch (err) { return { pid, error: codeOf(err) }; }
      }));
    } finally { end('mail'); }
    if (locked()) return fail('locked');
    const messages = results
      .flatMap((r) => (r.messages || []).map((m) => ({ ...m, id: `${PREFIX[r.pid]}:${m.id}`, provider: r.pid })))
      .sort((a, b) => b.date - a.date)
      .slice(0, limit);
    const problems = results.filter((r) => r.error).map((r) => ({ provider: r.pid, code: r.error, message: MESSAGES[r.error] }));
    if (problems.length === results.length) return { ...fail(problems[0].code), errors: problems };
    return { ok: true, messages, errors: problems };
  }

  async function readMail({ id } = {}) {
    if (locked()) return fail('locked');
    const m = /^([gm]):(.+)$/.exec(String(id || ''));
    const pid = m ? BY_PREFIX[m[1]] : '';
    if (!m || !providers[pid] || !providers[pid].validMessageId(m[2])) return fail('id_invalid');
    if (!load(pid).refreshToken) return fail('not_connected');
    begin('mail');
    let message;
    try {
      message = await providers[pid].readMail(caller(pid), m[2]);
    } catch (err) {
      return fail(codeOf(err));
    } finally { end('mail'); }
    if (locked()) return fail('locked');
    return { ok: true, message: { ...message, id: `${m[1]}:${m[2]}`, provider: pid } };
  }

  function checkMail(raw) {
    const to = addressList(raw?.to, { field: 'to', min: 1 });
    if (to.error) return { error: to.error };
    const cc = addressList(raw?.cc, { field: 'cc' });
    if (cc.error) return { error: cc.error };
    const subject = line(raw?.subject, MAX_SUBJECT + 1);
    if (subject.length > MAX_SUBJECT) return { error: 'subject_long' };
    const body = block(raw?.body, MAX_MAIL_BODY);
    if (body.cut) return { error: 'body_long' };
    if (!subject && !body.text) return { error: 'empty_mail' };
    return { value: { to: to.value, cc: cc.value.filter((a) => !to.value.some((x) => x.toLowerCase() === a.toLowerCase())), subject, body: body.text } };
  }

  async function draftMail(raw = {}) {
    if (locked()) return fail('locked');
    const chosen = pick(raw.provider);
    if (chosen.error) return fail(chosen.error);
    const checked = checkMail(raw);
    if (checked.error) return fail(checked.error);
    const pid = chosen.pid;
    begin('mail');
    let draft;
    try {
      draft = await providers[pid].createDraft(caller(pid), checked.value);
    } catch (err) {
      return fail(codeOf(err));
    } finally { end('mail'); }
    if (locked()) return fail('locked');
    return { ok: true, provider: pid, account: load(pid).address || '', draftId: draft.id, to: checked.value.to, subject: checked.value.subject };
  }

  async function ask(summary, detail) {
    try { return (await askUser({ summary, detail, timeoutSecs: APPROVAL_SECS })) === true; } catch { return false; }
  }

  async function sendMail(raw = {}) {
    if (locked()) return fail('locked');
    const chosen = pick(raw.provider);
    if (chosen.error) return fail(chosen.error);
    const checked = checkMail(raw);
    if (checked.error) return fail(checked.error);
    // The approval shows the whole message: a longer one is saved as a draft instead.
    if (checked.value.body.length > MAX_SEND_BODY) return fail('send_long');
    const pid = chosen.pid;
    const mail = checked.value;
    const from = load(pid).address || `your ${providers[pid].name} account`;
    const summary = `Send an email from ${from} to ${mail.to.join(', ')}${mail.cc.length ? ` (cc ${mail.cc.join(', ')})` : ''}: "${mail.subject || '(no subject)'}"`;
    const detail = [`From: ${from}`, `To: ${mail.to.join(', ')}`, ...(mail.cc.length ? [`Cc: ${mail.cc.join(', ')}`] : []), `Subject: ${mail.subject || '(no subject)'}`, '', mail.body].join('\n');
    const approved = await ask(summary, detail);
    // Tamper-evident log: who/what in counts only, never addresses, subject or body.
    recordRisk('mail_send', { provider: pid, approved, recipients: mail.to.length + mail.cc.length });
    if (!approved) return fail('declined');
    // The wait was long: check everything again before anything leaves the PC.
    if (locked()) return fail('locked');
    if (!load(pid).refreshToken) return fail('not_connected');
    begin('mail');
    try {
      await providers[pid].send(caller(pid), mail);
    } catch (err) {
      return fail(codeOf(err));
    } finally { end('mail'); }
    log.log?.(`[Mail] ${pid}: a message was sent after approval`);
    recordRisk('mail_send', { provider: pid, sent: true });
    return { ok: true, provider: pid, from: load(pid).address || '', to: mail.to, subject: mail.subject };
  }

  async function addEvent(raw = {}) {
    if (locked()) return fail('locked');
    const chosen = pick(raw.provider);
    if (chosen.error) return fail(chosen.error);
    const title = line(raw.title, 200);
    if (!title) return fail('title_missing');
    const startMs = msOf(raw.start);
    const endMs = msOf(raw.end);
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs || endMs - startMs > MAX_EVENT_MS) return fail('time_invalid');
    const location = line(raw.location, 200);
    const notes = block(raw.notes, 2000).text;
    const pid = chosen.pid;
    const account = load(pid).address;
    const fmt = (ms) => new Date(ms).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
    const sameDay = new Date(startMs).toDateString() === new Date(endMs).toDateString();
    const when = `${fmt(startMs)} – ${sameDay ? new Date(endMs).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) : fmt(endMs)}`;
    const summary = `Add to your ${providers[pid].name} calendar${account ? ` (${account})` : ''}: "${title}", ${when}${location ? `, at ${location}` : ''}`;
    const detail = [`Event: ${title}`, `When: ${when}`, ...(location ? [`Where: ${location}`] : []), ...(notes ? ['', notes] : [])].join('\n');
    const approved = await ask(summary, detail);
    recordRisk('calendar_add', { provider: pid, approved });
    if (!approved) return fail('declined');
    if (locked()) return fail('locked');
    if (!load(pid).refreshToken) return fail('not_connected');
    begin('calendar');
    let event;
    try {
      event = await providers[pid].addEvent(caller(pid), { title, startMs, endMs, location, notes });
    } catch (err) {
      return fail(codeOf(err));
    } finally { end('calendar'); }
    log.log?.(`[Mail] ${pid}: a calendar event was added after approval`);
    recordRisk('calendar_add', { provider: pid, added: true });
    return { ok: true, provider: pid, event: { ...event, provider: pid } };
  }

  /** Quit: stop waiting sign-ins. */
  function stop() {
    for (const c of connecting.values()) { try { c.abort(); } catch { /* done */ } }
    connecting.clear();
    ics.clear();
  }

  /** Which providers are connected now, and the user's own addresses (mail watch, meeting prep). */
  const connected = () => connectedIds();
  const ownAddresses = () => (locked() ? [] : connectedIds().map((pid) => String(load(pid).address || '').toLowerCase()).filter(Boolean));

  return { status, setClient, connect, disconnect, readCalendar, searchMail, readMail, draftMail, sendMail, addEvent, stop, connected, ownAddresses, ics };
}

module.exports = { createMailCalendar, MESSAGES, MAX_RANGE_MS, MAX_EVENTS, MAX_MAIL_RESULTS };
