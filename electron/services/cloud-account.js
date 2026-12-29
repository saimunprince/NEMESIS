'use strict';
/**
 * The user's Jarvis account, on the project's own Supabase.
 *
 * Signed out, Jarvis works as before: notes and to-dos live in the local store on this PC.
 * Signed in, the page talks to Supabase with this account's session, so notes and to-dos sync
 * and the phone (signed in to the same account) can find this PC.
 *
 * The session (access + refresh token) is kept in the profile folder, encrypted with the OS key
 * store. The password is sent to Supabase once, over HTTPS, and is never written anywhere.
 */
const fs = require('fs');
const http = require('http');
const path = require('path');
const crypto = require('crypto');

const REFRESH_EARLY_SECS = 90;
const TIMEOUT_MS = 20000;

function readConfig(file) {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    const url = String(raw.supabaseUrl || '').trim().replace(/\/+$/, '');
    const key = String(raw.publishableKey || '').trim();
    if (/^https:\/\/[a-z0-9-]+\.supabase\.co$/i.test(url) && key) return { url, key, phoneUrl: String(raw.phoneUrl || '').trim() };
  } catch { /* no cloud configured */ }
  return null;
}

function decodeJwt(token) {
  try { return JSON.parse(Buffer.from(String(token).split('.')[1], 'base64url').toString('utf8')); } catch { return null; }
}

const MESSAGES = {
  invalid_credentials: 'Wrong email or password.',
  email_not_confirmed: 'Open the confirmation link we emailed you, then sign in.',
  user_already_exists: 'An account with this email already exists. Sign in instead.',
  weak_password: 'Choose a longer password (at least 6 characters).',
  over_email_send_rate_limit: 'Too many emails were sent just now. Try again in a few minutes.',
  email_address_invalid: 'That email address does not look right.',
  signup_disabled: 'New accounts are switched off right now.',
};
const SESSION_NOT_SAVED = 'Signed in for now, but the sign-in could not be saved on this PC: you will need to sign in again after Jarvis restarts.';
const SESSION_NOT_SAVED_KEYRING = 'Signed in for now, but this PC has no protected key store (keyring), so the sign-in is not saved: you will need to sign in again after Jarvis restarts. Set up GNOME Keyring or KWallet to stay signed in.';

function createCloudAccount({ configFile, sessionFile, keyStore, log = console }) {
  const config = readConfig(configFile);
  let session = null;
  let refreshing = null;
  /** S02: the key store's code when this run's sign-in could not be written ('' when it was). */
  let sessionNotSaved = '';
  /** D6: the Google sign-in that is waiting for the browser, if any: `{ cancel() }`. */
  let googleWait = null;

  try {
    const saved = keyStore.readObject(sessionFile);
    if (saved && saved.refreshToken) session = saved;
  } catch { /* start signed out */ }

  // Accounts this PC's local notes and to-dos already went up to (uploadLocal). Beside the session file,
  // not in the session: a sign-in, sign-out or token refresh replaces the session.
  const uploadedFile = path.join(path.dirname(sessionFile), 'account-uploaded.json');
  const uploadedTo = () => {
    try {
      const saved = keyStore.readObject(uploadedFile);
      return Array.isArray(saved?.users) ? saved.users.filter((u) => typeof u === 'string') : [];
    } catch { return []; }
  };

  // Owner rule, approval before data upload: the user's answer to "copy this PC's notes and to-dos
  // to the account?", per account ('yes' / 'no'). No answer means nothing goes up.
  const consentFile = path.join(path.dirname(sessionFile), 'account-upload-consent.json');
  const consents = () => {
    try {
      const saved = keyStore.readObject(consentFile)?.answers;
      return saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {};
    } catch { return {}; }
  };
  // A file that is there but did not read (damaged, or the key store was not ready) is copied
  // aside before a new one is written over it.
  const keepUnreadable = (file, readable) => {
    let good = false;
    try { good = readable(keyStore.readObject(file)); } catch { good = false; }
    if (!good) require('./set-aside').copyAsideDamaged(file, { log, label: 'Account' });
  };
  const consentOf = (userId) => {
    const a = Object.prototype.hasOwnProperty.call(consents(), userId) ? consents()[userId] : null;
    return a === 'yes' || a === 'no' ? a : null;
  };

  const save = () => {
    try {
      if (session) { fs.mkdirSync(path.dirname(sessionFile), { recursive: true }); keyStore.writeObject(sessionFile, session); }
      else if (fs.existsSync(sessionFile)) fs.unlinkSync(sessionFile);
    } catch (err) { log.warn('[Account] could not save the session:', err?.message || err); }
  };

  async function call(pathname, body, token) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      const res = await fetch(`${config.url}/auth/v1/${pathname}`, {
        method: 'POST',
        headers: { apikey: config.key, 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : null) },
        body: JSON.stringify(body || {}),
        // The key, the token and the password go to the account server only: a redirect is an error, never followed.
        redirect: 'error',
        signal: controller.signal,
      });
      let data = null;
      try { data = await res.json(); } catch { /* empty body */ }
      if (res.ok) return { ok: true, data: data || {} };
      const code = String(data?.error_code || data?.code || data?.error || res.status);
      return { ok: false, code, message: MESSAGES[code] || String(data?.msg || data?.error_description || data?.message || 'The account server refused the request.') };
    } catch (err) {
      return err?.name === 'AbortError'
        ? { ok: false, code: 'timeout', message: 'The account server did not answer in time.' }
        : { ok: false, code: 'network', message: 'Could not reach the account server. Check the internet connection.' };
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Remediation S02: a sign-in says whether its session was really written. The session stays
   * live in memory either way; only "stay signed in after a restart" depends on the file.
   */
  async function saveSession() {
    if (!session) { save(); sessionNotSaved = ''; return { saved: true }; }
    try {
      fs.mkdirSync(path.dirname(sessionFile), { recursive: true });
      if (typeof keyStore.writeObjectDurable === 'function') await keyStore.writeObjectDurable(sessionFile, session);
      else keyStore.writeObject(sessionFile, session);
      sessionNotSaved = '';
      return { saved: true };
    } catch (err) {
      log.warn('[Account] could not save the session:', err?.code || err?.message || err);
      const keyring = err?.code === 'secure_storage_unprotected' || err?.code === 'secure_storage_unavailable';
      sessionNotSaved = err?.code || 'write_failed';
      return { saved: false, code: sessionNotSaved, message: keyring ? SESSION_NOT_SAVED_KEYRING : SESSION_NOT_SAVED };
    }
  }
  const signedIn = async () => {
    const out = await saveSession();
    return out.saved ? { ok: true, ...view() } : { ok: true, sessionSaved: false, code: out.code, message: out.message, ...view() };
  };

  function adopt(data, { persist = true } = {}) {
    if (!data?.access_token || !data?.refresh_token) return false;
    const claims = decodeJwt(data.access_token) || {};
    session = {
      accessToken: data.access_token,
      refreshToken: data.refresh_token,
      expiresAt: Number(claims.exp) || Math.floor(Date.now() / 1000) + (Number(data.expires_in) || 3600),
      userId: String(data.user?.id || claims.sub || ''),
      email: String(data.user?.email || claims.email || ''),
    };
    if (persist) save();
    return true;
  }

  /** Name and picture from the signed-in account (Google fills user_metadata); read from the stored token, never sent anywhere. */
  function profile() {
    if (!session) return null;
    const claims = decodeJwt(session.accessToken) || {};
    const meta = claims.user_metadata && typeof claims.user_metadata === 'object' ? claims.user_metadata : {};
    if (claims.email && session.email && String(claims.email).toLowerCase() !== session.email.toLowerCase()) return { email: session.email, name: '', avatarUrl: null };
    const name = String(meta.full_name || meta.name || '').trim().slice(0, 80);
    const picture = String(meta.avatar_url || meta.picture || '');
    return { email: session.email, name, avatarUrl: /^https:\/\//i.test(picture) && picture.length <= 2048 ? picture : null };
  }

  // `sessionSaved: false` (+ `sessionCode`, the key store's code) while signed in with a session
  // this run could not write: the account card says so even after the page loads again.
  const view = () => ({
    configured: Boolean(config),
    signedIn: Boolean(session),
    email: session?.email || '',
    userId: session?.userId || '',
    phoneUrl: config?.phoneUrl || '',
    ...(session && sessionNotSaved ? { sessionSaved: false, sessionCode: sessionNotSaved } : null),
  });

  const clean = (value) => String(value ?? '').trim();
  const checkInput = (email, password) => {
    // Each failure carries a code: the page says it in the user's language (features/signin/strings.ts).
    if (!config) return { ok: false, code: 'not_configured', message: 'Accounts are not set up in this build.' };
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { ok: false, code: 'bad_email', message: 'Enter your email address.' };
    if (password.length < 6) return { ok: false, code: 'short_password', message: 'The password needs at least 6 characters.' };
    return null;
  };

  return {
    status: view,
    config: () => (config && session ? { url: config.url, anonKey: config.key } : null),
    /** The address and public key of the project (safe to hand to the phone page). */
    publicConfig: () => (config ? { url: config.url, key: config.key } : null),

    async signUp({ email, password } = {}) {
      email = clean(email).toLowerCase(); password = String(password ?? '');
      const problem = checkInput(email, password);
      if (problem) return problem;
      const res = await call('signup', { email, password });
      if (!res.ok) return res;
      if (adopt(res.data, { persist: false })) return signedIn();
      return { ok: true, needsConfirmation: true, code: 'confirm_email', message: 'Almost there: open the confirmation link we emailed you, then sign in.', ...view() };
    },

    async signIn({ email, password } = {}) {
      email = clean(email).toLowerCase(); password = String(password ?? '');
      const problem = checkInput(email, password);
      if (problem) return problem;
      const res = await call('token?grant_type=password', { email, password });
      if (!res.ok) return res;
      if (!adopt(res.data, { persist: false })) return { ok: false, code: 'incomplete_answer', message: 'The account server sent an incomplete answer.' };
      return signedIn();
    },

    /**
     * Google sign-in in the user's browser. A one-time page on this PC (127.0.0.1) receives the
     * answer; the code is exchanged with a secret that never left this PC (PKCE). Needs Google
     * switched on under Supabase → Authentication → Providers, and "http://127.0.0.1" allowed
     * under URL Configuration → Redirect URLs.
     */
    async signInWithGoogle({ openBrowser, resultPage, waitMs = 5 * 60 * 1000 } = {}) {
      if (!config) return { ok: false, code: 'not_configured', message: 'Accounts are not set up in this build.' };
      const CANCELLED = { ok: false, code: 'cancelled', message: 'The Google sign-in was cancelled.' };
      // One at a time: a new attempt ends the one still waiting.
      if (googleWait) googleWait.cancel();
      const wait = { cancelled: false, cancel() { this.cancelled = true; } };
      googleWait = wait;
      const release = () => { if (googleWait === wait) googleWait = null; };
      // Ask first whether Google is switched on, so the browser does not open on an error page.
      try {
        const probe = await fetch(`${config.url}/auth/v1/authorize?provider=google&redirect_to=${encodeURIComponent('http://127.0.0.1/callback')}`, { redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS) });
        if (wait.cancelled) { release(); return CANCELLED; }
        if (probe.status === 400) { release(); return { ok: false, code: 'google_off', message: 'Google sign-in is not switched on for this server yet. Use email for now.' }; }
      } catch { release(); return wait.cancelled ? CANCELLED : { ok: false, code: 'network', message: 'Could not reach the account server. Check the internet connection.' }; }
      const verifier = crypto.randomBytes(48).toString('base64url');
      const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
      const page = (kind, extra = {}) => (resultPage ? resultPage({ kind, ...extra }) : `<!doctype html><meta charset="utf-8"><title>Jarvis</title><p style="font:16px system-ui;padding:40px">${kind === 'ok' ? 'You are signed in. You can close this tab.' : 'Sign-in did not work. You can close this tab.'}</p>`);
      return new Promise((resolve) => {
        let finished = false;
        const server = http.createServer(async (req, res) => {
          let url;
          try { url = new URL(req.url, 'http://127.0.0.1'); } catch { res.writeHead(400); return res.end(); }
          if (url.pathname !== '/callback') { res.writeHead(404); return res.end(); }
          // Cancelled or already answered: a late callback signs nobody in.
          if (finished) { res.writeHead(410); return res.end(); }
          const code = url.searchParams.get('code');
          const problem = url.searchParams.get('error_description') || url.searchParams.get('error');
          let result;
          if (!code) result = { ok: false, ...(problem ? null : { code: 'google_no_code' }), message: problem || 'Google did not send a sign-in code.' };
          else {
            const exchanged = await call('token?grant_type=pkce', { auth_code: code, code_verifier: verifier });
            if (finished) { res.writeHead(410); return res.end(); }
            result = exchanged.ok && adopt(exchanged.data, { persist: false }) ? await signedIn() : { ok: false, code: exchanged.code || 'google_unfinished', message: exchanged.message || 'The sign-in could not be finished.' };
          }
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
          res.end(page(result.ok ? 'ok' : 'fail', result.ok ? { email: view().email } : { message: result.message }));
          done(result);
        });
        const timer = setTimeout(() => done({ ok: false, code: 'google_timeout', message: 'The sign-in window was left open too long. Try again.' }), waitMs);
        function done(result, closeNow = false) {
          if (finished) return;
          finished = true;
          clearTimeout(timer);
          release();
          const close = () => { try { server.close(); server.closeAllConnections?.(); } catch { /* closed */ } };
          // The result page is still being sent after a real callback; a cancel has nothing to send.
          if (closeNow) close(); else setTimeout(close, 1500);
          resolve(result);
        }
        wait.cancel = () => { wait.cancelled = true; done(CANCELLED, true); };
        server.on('error', () => done({ ok: false, code: 'google_page_failed', message: 'Could not start the sign-in page on this PC.' }));
        server.listen(0, '127.0.0.1', () => {
          const redirect = `http://127.0.0.1:${server.address().port}/callback`;
          const authorize = `${config.url}/auth/v1/authorize?${new URLSearchParams({ provider: 'google', redirect_to: redirect, code_challenge: challenge, code_challenge_method: 's256' })}`;
          Promise.resolve(openBrowser(authorize)).catch(() => done({ ok: false, code: 'browser_failed', message: 'Could not open the browser.' }));
        });
      });
    },

    /** D6: stop waiting for the browser. The callback server closes and the pending sign-in answers `cancelled`. */
    cancelGoogleSignIn() {
      if (!googleWait) return { ok: true, cancelled: false };
      googleWait.cancel();
      return { ok: true, cancelled: true };
    },

    async signOut() {
      const token = session?.accessToken;
      session = null;
      sessionNotSaved = '';
      save();
      if (config && token) await call('logout?scope=local', {}, token);
      return { ok: true, ...view() };
    },

    /** For the page's one question: this account's answer, and whether the rows already went up. Null when signed out. */
    uploadConsent() {
      if (!session || !session.userId) return null;
      return { answer: consentOf(session.userId), uploaded: (session.uploaded || []).includes(session.userId) || uploadedTo().includes(session.userId) };
    },

    /** The user answered the question (main checks the answer came from a real click first). */
    setUploadConsent(yes) {
      if (!session || !session.userId) return { ok: false, code: 'signed_out' };
      const answer = yes === true ? 'yes' : 'no';
      try {
        fs.mkdirSync(path.dirname(consentFile), { recursive: true });
        keepUnreadable(consentFile, (saved) => Boolean(saved?.answers) && typeof saved.answers === 'object' && !Array.isArray(saved.answers));
        keyStore.writeObject(consentFile, { answers: { ...consents(), [session.userId]: answer } });
      } catch (err) {
        log.warn('[Account] could not save the upload answer:', err?.code || err?.message || err);
        return { ok: false, code: 'write_failed' };
      }
      return { ok: true, answer };
    },

    /**
     * First sign-in on this PC: the notes and to-dos made before there was an account go up to it.
     * Rows the account already has (same id) are left alone. Done once per account per PC, and only after the user said yes (setUploadConsent).
     */
    async uploadLocal(tables) {
      if (!config || !session) return { ok: false };
      if ((session.uploaded || []).includes(session.userId) || uploadedTo().includes(session.userId)) return { ok: true, skipped: true };
      // Nothing leaves this PC until the user said yes for this account.
      const consent = consentOf(session.userId);
      if (consent !== 'yes') return { ok: true, skipped: true, consent: consent || 'none' };
      const token = await this.token();
      if (!token) return { ok: false };
      const sent = {};
      for (const [name, rows] of Object.entries(tables || {})) {
        if (!rows.length) continue;
        const body = rows.map((row) => ({ ...row, user_id: session.userId }));
        try {
          const res = await fetch(`${config.url}/rest/v1/${name}?on_conflict=id`, {
            method: 'POST',
            headers: { apikey: config.key, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Prefer: 'resolution=ignore-duplicates,return=minimal' },
            body: JSON.stringify(body),
            redirect: 'error',
          });
          if (!res.ok) { log.warn(`[Account] could not upload local ${name}: HTTP ${res.status}`); return { ok: false, sent }; }
          sent[name] = rows.length;
        } catch (err) { log.warn(`[Account] could not upload local ${name}:`, err?.message || err); return { ok: false, sent }; }
      }
      try {
        fs.mkdirSync(path.dirname(uploadedFile), { recursive: true });
        keepUnreadable(uploadedFile, (saved) => Array.isArray(saved?.users));
        keyStore.writeObject(uploadedFile, { users: [...new Set([...uploadedTo(), session.userId])] });
      } catch (err) { log.warn('[Account] could not note the upload:', err?.code || err?.message || err); }
      return { ok: true, sent };
    },

    /** A valid access token, refreshed when it is about to run out. Null when signed out. */
    profile,

    async token() {
      if (!config || !session) return null;
      const now = Math.floor(Date.now() / 1000);
      if (session.expiresAt - now > REFRESH_EARLY_SECS) return session.accessToken;
      if (!refreshing) {
        refreshing = (async () => {
          const asked = session;
          const res = await call('token?grant_type=refresh_token', { refresh_token: asked.refreshToken });
          // Signed out (or signed in again) while the server was answering: this answer belongs to
          // a session that is gone, and must not bring it back.
          if (!session) return null;
          if (session !== asked) return session.accessToken;
          if (res.ok && adopt(res.data)) return session.accessToken;
          // A refresh the server refuses means the session is over; a network failure does not.
          if (!res.ok && res.code !== 'network') { log.warn('[Account] session ended:', res.code); session = null; save(); return null; }
          return session.expiresAt > now ? session.accessToken : null;
        })().finally(() => { refreshing = null; });
      }
      return refreshing;
    },
  };
}

module.exports = { createCloudAccount, MESSAGES };
