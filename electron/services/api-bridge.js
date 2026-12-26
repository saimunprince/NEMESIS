'use strict';
/**
 * The page still posts a few forms to "https://jarvis.local/api/<name>" (the address its makers'
 * site used to have). The main process sends those requests here instead, and each one is
 * answered from the project's own Supabase:
 *
 *   submit-feedback   → table `feedback`
 *   interview         → table `feedback` (category "interview")
 *
 * Signed in, the row carries the account; signed out, it goes in without one (the tables accept
 * inserts from anyone and can be read only from the dashboard).
 *
 * A voice note sent with feedback (`audio` base64, `audio_mime`, `audio_seconds`) is kept only
 * when the owner switched it on (app_config "feedback_voice" true, after running
 * supabase/feedback-voice.sql) and the user is signed in: the sound goes, with the user's own
 * sign-in, to the private bucket "feedback-voice" as "<user id>/<48 hex>.<ext>" (the folder the
 * storage policy allows that user), and the row carries that path in `voice_path` and the length in
 * `voice_seconds`. The answer says `voiceStored: true` only when both were saved; otherwise
 * `voiceStored: false` and `voiceReason`: voice_off, signed_out, bucket_missing, upload_failed,
 * voice_columns_missing or voice_refused. The sound and the tokens are never written to the log.
 */
const crypto = require('crypto');

const MAX_BODY = 6 * 1024 * 1024;
const VOICE_BUCKET = 'feedback-voice';
const MAX_VOICE_BYTES = 2 * 1024 * 1024;
const MAX_VOICE_SECONDS = 120;
const VOICE_TYPES = { 'audio/webm': 'webm', 'audio/ogg': 'ogg', 'audio/mp4': 'm4a' };
const USER_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const TIMEOUT_MS = 20000;
const text = (value, limit) => String(value ?? '').trim().slice(0, limit);
/** What a voice note sent alone (no rating, no words) gets back when it could not be kept. */
const VOICE_ONLY_ERRORS = {
  signed_out: 'Sign in to send a voice note, or write a few words.',
  bucket_missing: 'Voice notes are not set up on the server yet. Please write a few words instead.',
  upload_failed: 'The voice note could not be saved. Please try again later, or write a few words.',
};

/**
 * Checks a voice note. Returns { ok, bytes, mime, seconds, ext } or { ok: false, error }.
 * The length is what the page measured; the size limit is what really bounds it.
 */
function readVoice(body) {
  const raw = typeof body.audio === 'string' ? body.audio.replace(/^data:[^,]*,/, '') : '';
  // Cheap check before decoding: base64 is 4 characters for 3 bytes.
  if (raw.length > Math.ceil(MAX_VOICE_BYTES / 3) * 4 + 4) return { ok: false, error: 'That voice note is too large (2 MB at most). Record a shorter one.' };
  if (!raw || !/^[A-Za-z0-9+/]+={0,2}$/.test(raw)) return { ok: false, error: 'The voice note could not be read. Record it again.' };
  const bytes = Buffer.from(raw, 'base64');
  if (!bytes.length) return { ok: false, error: 'The voice note could not be read. Record it again.' };
  if (bytes.length > MAX_VOICE_BYTES) return { ok: false, error: 'That voice note is too large (2 MB at most). Record a shorter one.' };
  const mime = String(body.audio_mime ?? '').split(';')[0].trim().toLowerCase();
  const ext = Object.prototype.hasOwnProperty.call(VOICE_TYPES, mime) ? VOICE_TYPES[mime] : '';
  if (!ext) return { ok: false, error: 'That kind of sound file is not accepted for a voice note.' };
  const seconds = Number(body.audio_seconds);
  if (!Number.isFinite(seconds) || seconds <= 0) return { ok: false, error: 'The voice note has no length. Record it again.' };
  if (seconds > MAX_VOICE_SECONDS) return { ok: false, error: 'That voice note is too long (2 minutes at most).' };
  return { ok: true, bytes, mime, ext, seconds: Math.round(seconds * 10) / 10 };
}

function createApiBridge({ account, appVersion, billing, appConfig = null, bridgeToken = '', log = console }) {
  // No "Access-Control-Allow-Origin: *" (security review E-16): only the app's own page may call
  // these routes. The CORS headers echo the caller's origin only after `checkCaller` accepted it.
  const headers = (allowOrigin, extra = {}) => ({
    'Content-Type': 'application/json; charset=utf-8',
    ...(allowOrigin ? {
      'Access-Control-Allow-Origin': allowOrigin,
      'Access-Control-Allow-Headers': 'authorization, content-type, x-jarvis-bridge',
      'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
      Vary: 'Origin',
    } : null),
    'Cache-Control': 'no-store',
    ...extra,
  });

  async function insert(table, row) {
    const project = account.publicConfig();
    if (!project) return { ok: false, error: 'This build has no server set up.' };
    const token = await account.token();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      const res = await fetch(`${project.url}/rest/v1/${table}`, {
        method: 'POST',
        headers: { apikey: project.key, 'Content-Type': 'application/json', Prefer: 'return=minimal', ...(token ? { Authorization: `Bearer ${token}` } : null) },
        body: JSON.stringify(row),
        signal: controller.signal,
      });
      if (res.ok) return { ok: true };
      // PostgREST names the problem in "code" (PGRST204 = the table has no such column).
      let code = '';
      try { code = String((await res.json())?.code || '').slice(0, 20); } catch { /* no body */ }
      log.warn(`[Bridge] ${table}: HTTP ${res.status}${/^[A-Za-z0-9]+$/.test(code) ? ` ${code}` : ''}`);
      return { ok: false, code, error: 'The server did not accept it. Please try again later.' };
    } catch (err) {
      log.warn(`[Bridge] ${table}:`, err?.message || err);
      return { ok: false, error: 'Could not reach the server. Check your internet connection and try again.' };
    } finally {
      clearTimeout(timer);
    }
  }

  /** The signed-in user's id and token, or null when signed out. */
  async function signedInUser() {
    let userId = '';
    try { userId = String(account.status?.()?.userId || '').toLowerCase(); } catch { userId = ''; }
    if (!USER_ID.test(userId)) return null;
    const token = await account.token();
    return token ? { userId, token } : null;
  }

  /**
   * Puts a voice note in the private bucket, in the user's own folder, under a name nobody can
   * guess. Returns { ok, path } or { ok: false, reason } (reason 'bucket_missing' or 'upload_failed').
   */
  async function uploadVoice(voice, user) {
    const project = account.publicConfig();
    if (!project) return { ok: false, reason: 'upload_failed' };
    const name = `${user.userId}/${crypto.randomBytes(24).toString('hex')}.${voice.ext}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      const res = await fetch(`${project.url}/storage/v1/object/${VOICE_BUCKET}/${name}`, {
        method: 'POST',
        headers: { apikey: project.key, Authorization: `Bearer ${user.token}`, 'Content-Type': voice.mime, 'x-upsert': 'false' },
        body: voice.bytes,
        signal: controller.signal,
      });
      if (res.ok) return { ok: true, path: name };
      // Storage answers {"statusCode":"404","error":"Bucket not found",…} when the SQL was not run.
      let answer = null;
      try { answer = await res.json(); } catch { /* no body */ }
      const said = `${answer?.error || ''} ${answer?.message || ''}`;
      if (/bucket not found/i.test(said)) {
        log.warn(`[Bridge] voice note upload: the bucket "${VOICE_BUCKET}" does not exist (run supabase/feedback-voice.sql)`);
        return { ok: false, reason: 'bucket_missing' };
      }
      log.warn(`[Bridge] voice note upload: HTTP ${res.status}`);
      return { ok: false, reason: 'upload_failed' };
    } catch (err) {
      log.warn('[Bridge] voice note upload:', err?.name === 'AbortError' ? 'timed out' : (err?.message || err));
      return { ok: false, reason: 'upload_failed' };
    } finally {
      clearTimeout(timer);
    }
  }

  const voiceOn = () => { try { return appConfig?.get('feedback_voice') === true; } catch { return false; } };

  const routes = {
    // The payment screen's methods and price (app_config "payment", see services/billing.js).
    async 'get-payment-config'() {
      const config = billing?.pageConfig();
      return config ? { ok: true, body: { success: true, version: 1, config } } : { ok: false, error: 'Payment is not set up yet.' };
    },
    async 'submit-feedback'(body) {
      const rating = Math.max(0, Math.min(5, Math.round(Number(body.rating) || 0)));
      const message = text(body.message, 6000) || text(body.transcript, 6000);
      const hasAudio = body.audio !== undefined && body.audio !== null && body.audio !== '';
      if (!rating && !message && !(hasAudio && voiceOn())) return { ok: false, error: 'Write a few words or pick a rating first.' };
      const row = {
        rating: rating || null,
        category: text(body.category, 40) || 'general',
        message,
        email: text(body.email, 200) || null,
        name: text(body.name, 120) || null,
        source: text(body.source, 60) || null,
        app_version: text(body.app_version, 30) || appVersion,
        platform: text(body.platform, 20) || process.platform,
      };
      if (!hasAudio) return insert('feedback', row);

      // Every answer from here says whether the voice note was kept, and why not.
      const withoutVoice = async (voiceReason) => {
        if (!rating && !message) return { ok: false, error: VOICE_ONLY_ERRORS[voiceReason] || VOICE_ONLY_ERRORS.upload_failed };
        const kept = await insert('feedback', row);
        return kept.ok ? { ok: true, body: { success: true, voiceStored: false, voiceReason } } : kept;
      };
      // Not switched on by the owner: the note is dropped here and never leaves this PC.
      if (!voiceOn()) return withoutVoice('voice_off');
      const voice = readVoice(body);
      if (!voice.ok) return { ok: false, status: 400, error: voice.error };
      if (!account.publicConfig()) return { ok: false, error: 'This build has no server set up.' };
      // Only a signed-in user may store a voice note (storage policy: their own folder).
      const user = await signedInUser();
      if (!user) return withoutVoice('signed_out');
      const up = await uploadVoice(voice, user);
      if (!up.ok) return withoutVoice(up.reason);
      const saved = await insert('feedback', { ...row, voice_path: up.path, voice_seconds: voice.seconds });
      if (saved.ok) return { ok: true, body: { success: true, voiceStored: true } };
      // The table has no voice columns yet (supabase/feedback-voice.sql not run): keep the words.
      if (saved.code === 'PGRST204') return withoutVoice('voice_columns_missing');
      // Row-level security refused the voice row (42501): keep the words.
      if (saved.code === '42501') return withoutVoice('voice_refused');
      return saved;
    },
    async interview(body) {
      const message = text(typeof body.answers === 'object' ? JSON.stringify(body.answers) : body.message || body.transcript, 12000);
      if (!message) return { ok: true };
      return insert('feedback', { category: 'interview', message, email: text(body.email, 200) || null, name: text(body.name, 120) || null, app_version: appVersion, platform: process.platform });
    },
  };

  /** Handles "/__api/<name>". Returns false when the address is not one of ours. */
  return function handle(req, res) {
    let name = '';
    try { name = new URL(req.url, 'http://127.0.0.1').pathname.replace(/^\/__api\//, ''); } catch { /* bad url */ }
    if (!req.url.startsWith('/__api/')) return false;
    const caller = checkCaller(req, undefined, bridgeToken);
    if (!caller.ok) {
      log.warn(`[Bridge] refused ${name || '?'}: ${caller.reason}`);
      res.writeHead(403, headers(null));
      res.end(JSON.stringify({ success: false, error: 'forbidden' }));
      return true;
    }
    const reply = (r, status, body) => { r.writeHead(status, headers(caller.allowOrigin)); r.end(JSON.stringify(body)); };
    if (req.method === 'OPTIONS') { res.writeHead(204, headers(caller.allowOrigin)); res.end(); return true; }
    if (req.method === 'GET' && name === 'get-payment-config') {
      routes[name]().then((result) => reply(res, result.ok ? 200 : 404, result.ok ? result.body : { success: false, error: result.error }));
      return true;
    }
    const route = routes[name];
    if (!route) { reply(res, 404, { success: false, error: 'not_available' }); return true; }
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => { size += chunk.length; if (size > MAX_BODY) req.destroy(); else chunks.push(chunk); });
    req.on('end', async () => {
      let body = {};
      try { body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}; } catch { return reply(res, 400, { success: false, error: 'bad_request' }); }
      try {
        const result = await route(body && typeof body === 'object' ? body : {});
        reply(res, result.ok ? 200 : (result.status || 502), result.ok ? (result.body || { success: true }) : { success: false, error: result.error });
      } catch (err) {
        log.warn(`[Bridge] ${name} failed:`, err?.message || err);
        reply(res, 500, { success: false, error: 'Something went wrong. Please try again.' });
      }
    });
    return true;
  };
}

/**
 * Who may call the bridge (E-16). The static server listens on 127.0.0.1:<port>; the port is the
 * socket's own local port, so nothing has to be passed in.
 *   - Host must be exactly "127.0.0.1:<port>" or "localhost:<port>" (stops DNS rebinding).
 *   - Origin, when sent, must be the page server's own origin (http://127.0.0.1:<port> or
 *     http://localhost:<port>). The page's forms reach us through the "https://jarvis.local/api/…"
 *     redirect, which makes the browser send "Origin: null"; that is accepted only when the
 *     Referer is our own page (a foreign site's sandboxed frame cannot claim that).
 *   - No Origin at all (QA-SEC-11, 23 Dec 2026): only with the X-Jarvis-Bridge token, which main adds
 *     to the app's own requests. A browser always sends Origin on a POST, so a request without one is
 *     another program on this PC (perhaps of another Windows account): refused without the token.
 * Returns { ok, allowOrigin?, reason? }.
 */
function tokenOk(req, bridgeToken) {
  const sent = String(req.headers?.['x-jarvis-bridge'] || '');
  return Boolean(bridgeToken) && sent.length === bridgeToken.length && require('crypto').timingSafeEqual(Buffer.from(sent), Buffer.from(bridgeToken));
}

function checkCaller(req, port = req?.socket?.localPort, bridgeToken = '') {
  const p = Number(port);
  if (!Number.isInteger(p) || p <= 0) return { ok: false, reason: 'no port' };
  const own = new Set([`http://127.0.0.1:${p}`, `http://localhost:${p}`]);
  const host = String(req.headers?.host || '').toLowerCase();
  if (host !== `127.0.0.1:${p}` && host !== `localhost:${p}`) return { ok: false, reason: 'bad host' };
  const origin = req.headers?.origin;
  if (origin === undefined) return tokenOk(req, bridgeToken) ? { ok: true, allowOrigin: null } : { ok: false, reason: 'no origin and no token' };
  const o = String(origin).toLowerCase();
  if (own.has(o)) return { ok: true, allowOrigin: o };
  if (o === 'null') {
    // Main adds this header only to requests made inside the app (see setupSession in main.js).
    if (tokenOk(req, bridgeToken)) return { ok: true, allowOrigin: 'null' };
    let refOrigin = '';
    try { refOrigin = new URL(String(req.headers?.referer || '')).origin.toLowerCase(); } catch { /* none */ }
    if (own.has(refOrigin)) return { ok: true, allowOrigin: 'null' };
    return { ok: false, reason: 'null origin' };
  }
  return { ok: false, reason: 'bad origin' };
}

module.exports = { createApiBridge, checkCaller, readVoice };
