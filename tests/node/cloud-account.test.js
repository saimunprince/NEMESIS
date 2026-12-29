'use strict';
// Tests for electron/services/cloud-account.js with a fake key store, fake JWTs and a fake fetch.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createCloudAccount } = require('../../electron/services/cloud-account');

const quietLog = { warn() {}, log() {}, error() {} };
const PROJECT = { supabaseUrl: 'https://abcdef.supabase.co/', publishableKey: 'sb_publishable_x', phoneUrl: 'https://phone.example' };

/** An unsigned JWT with the given claims (the app only decodes, never verifies). */
function jwt(claims) {
  const part = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
  return `${part({ alg: 'HS256', typ: 'JWT' })}.${part(claims)}.sig`;
}

/** A key store that keeps objects in memory, keyed by file name. */
function fakeKeyStore(initial = {}) {
  const files = new Map(Object.entries(initial));
  return {
    files,
    readObject: (file) => (files.has(file) ? structuredClone(files.get(file)) : null),
    writeObject: (file, value) => { files.set(file, structuredClone(value)); },
  };
}

function setup(t, { config = PROJECT, session = null } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-account-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const configFile = path.join(dir, 'cloud.json');
  if (config) fs.writeFileSync(configFile, JSON.stringify(config));
  const sessionFile = path.join(dir, 'profile', 'account.json');
  const keyStore = fakeKeyStore(session ? { [sessionFile]: session } : {});
  const account = createCloudAccount({ configFile, sessionFile, keyStore, log: quietLog });
  return { account, keyStore, sessionFile };
}

function fakeFetch(t, handler) {
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const call = { url: String(url), method: init.method, headers: init.headers, body: init.body ? JSON.parse(init.body) : undefined };
    calls.push(call);
    const reply = await handler(call);
    const status = reply?.status ?? 200;
    return { ok: status >= 200 && status < 300, status, json: async () => reply?.data ?? null };
  };
  t.after(() => { globalThis.fetch = original; });
  return calls;
}

const now = () => Math.floor(Date.now() / 1000);

function savedSession(claims = {}, extra = {}) {
  return {
    accessToken: jwt({ sub: 'u1', email: 'me@x.com', exp: now() + 3600, ...claims }),
    refreshToken: 'r1',
    expiresAt: now() + 3600,
    userId: 'u1',
    email: 'me@x.com',
    ...extra,
  };
}

// ── status shapes ───────────────────────────────────────────────────────────

test('status: no cloud.json → not configured, signed out', (t) => {
  const { account } = setup(t, { config: null });
  assert.deepEqual(account.status(), { configured: false, signedIn: false, email: '', userId: '', phoneUrl: '' });
  assert.equal(account.publicConfig(), null);
  assert.equal(account.config(), null);
  assert.equal(account.profile(), null);
});

test('status: a non-Supabase address is not accepted as a project', (t) => {
  const { account } = setup(t, { config: { supabaseUrl: 'https://evil.example.com', publishableKey: 'k' } });
  assert.equal(account.status().configured, false);
});

test('status: configured and signed out', (t) => {
  const { account } = setup(t);
  assert.deepEqual(account.status(), { configured: true, signedIn: false, email: '', userId: '', phoneUrl: 'https://phone.example' });
  assert.deepEqual(account.publicConfig(), { url: 'https://abcdef.supabase.co', key: 'sb_publishable_x' });
  assert.equal(account.config(), null, 'the session config needs a session');
});

test('status: a saved session is picked up from the key store', (t) => {
  const { account } = setup(t, { session: savedSession() });
  assert.deepEqual(account.status(), { configured: true, signedIn: true, email: 'me@x.com', userId: 'u1', phoneUrl: 'https://phone.example' });
  assert.deepEqual(account.config(), { url: 'https://abcdef.supabase.co', anonKey: 'sb_publishable_x' });
});

test('status: a saved session without a refresh token is ignored', (t) => {
  const { account } = setup(t, { session: { ...savedSession(), refreshToken: '' } });
  assert.equal(account.status().signedIn, false);
});

// ── profile ─────────────────────────────────────────────────────────────────

test('profile: name and https picture from the token\'s user_metadata', (t) => {
  const { account } = setup(t, { session: savedSession({ user_metadata: { full_name: '  Alex  ', avatar_url: 'https://img.example/a.png' } }) });
  assert.deepEqual(account.profile(), { email: 'me@x.com', name: 'Alex', avatarUrl: 'https://img.example/a.png' });
});

test('profile: falls back to name / picture; rejects non-https pictures; clips the name', (t) => {
  const { account } = setup(t, { session: savedSession({ user_metadata: { name: 'x'.repeat(100), picture: 'http://img.example/a.png' } }) });
  const profile = account.profile();
  assert.equal(profile.name.length, 80);
  assert.equal(profile.avatarUrl, null);
});

test('profile: a token for another email shows no name or picture', (t) => {
  const { account } = setup(t, { session: savedSession({ email: 'other@x.com', user_metadata: { full_name: 'Other' } }) });
  assert.deepEqual(account.profile(), { email: 'me@x.com', name: '', avatarUrl: null });
});

test('profile: an undecodable token still gives the email', (t) => {
  const { account } = setup(t, { session: savedSession({}, { accessToken: 'garbage' }) });
  assert.deepEqual(account.profile(), { email: 'me@x.com', name: '', avatarUrl: null });
});

// ── sign-in / sign-out ──────────────────────────────────────────────────────

test('signIn: input is checked before any network call', async (t) => {
  const calls = fakeFetch(t, () => { throw new Error('no network expected'); });
  const { account } = setup(t);
  assert.deepEqual(await account.signIn({ email: 'bad', password: 'secret1' }), { ok: false, code: 'bad_email', message: 'Enter your email address.' });
  assert.deepEqual(await account.signIn({ email: 'a@b.co', password: '123' }), { ok: false, code: 'short_password', message: 'The password needs at least 6 characters.' });
  const { account: unconfigured } = setup(t, { config: null });
  assert.deepEqual(await unconfigured.signIn({ email: 'a@b.co', password: 'secret1' }), { ok: false, code: 'not_configured', message: 'Accounts are not set up in this build.' });
  assert.equal(calls.length, 0);
});

test('signIn: stores the session (from the JWT) in the key store', async (t) => {
  const access = jwt({ sub: 'u9', email: 'new@x.com', exp: now() + 1000 });
  const calls = fakeFetch(t, () => ({ data: { access_token: access, refresh_token: 'r9', user: { id: 'u9', email: 'new@x.com' } } }));
  const { account, keyStore, sessionFile } = setup(t);
  const result = await account.signIn({ email: ' New@X.com ', password: 'secret1' });
  assert.equal(result.ok, true);
  assert.equal(result.signedIn, true);
  assert.equal(result.email, 'new@x.com');
  assert.equal(calls[0].url, 'https://abcdef.supabase.co/auth/v1/token?grant_type=password');
  assert.deepEqual(calls[0].body, { email: 'new@x.com', password: 'secret1' });
  const stored = keyStore.files.get(sessionFile);
  assert.equal(stored.refreshToken, 'r9');
  assert.equal(stored.userId, 'u9');
  assert.equal(JSON.stringify(stored).includes('secret1'), false, 'the password is never stored');
});

test('signIn: server error codes become friendly messages', async (t) => {
  fakeFetch(t, () => ({ status: 400, data: { error_code: 'invalid_credentials' } }));
  const { account } = setup(t);
  assert.deepEqual(await account.signIn({ email: 'a@b.co', password: 'secret1' }), { ok: false, code: 'invalid_credentials', message: 'Wrong email or password.' });
});

test('signIn: network failure', async (t) => {
  fakeFetch(t, () => { throw new TypeError('fetch failed'); });
  const { account } = setup(t);
  const result = await account.signIn({ email: 'a@b.co', password: 'secret1' });
  assert.equal(result.code, 'network');
  assert.equal(result.ok, false);
});

test('signUp: no session back → needs email confirmation', async (t) => {
  fakeFetch(t, () => ({ data: { id: 'u1' } }));
  const { account } = setup(t);
  const result = await account.signUp({ email: 'a@b.co', password: 'secret1' });
  assert.equal(result.ok, true);
  assert.equal(result.needsConfirmation, true);
  assert.equal(result.signedIn, false);
});

test('signOut: clears the session and tells the server', async (t) => {
  const calls = fakeFetch(t, () => ({ status: 204 }));
  const session = savedSession();
  const { account } = setup(t, { session });
  const result = await account.signOut();
  assert.equal(result.ok, true);
  assert.equal(result.signedIn, false);
  assert.equal(calls[0].url, 'https://abcdef.supabase.co/auth/v1/logout?scope=local');
  assert.equal(calls[0].headers.Authorization, `Bearer ${session.accessToken}`);
});

// ── token ───────────────────────────────────────────────────────────────────

test('token: null when signed out; the stored token while it is fresh', async (t) => {
  const calls = fakeFetch(t, () => { throw new Error('no network expected'); });
  assert.equal(await setup(t).account.token(), null);
  const session = savedSession();
  assert.equal(await setup(t, { session }).account.token(), session.accessToken);
  assert.equal(calls.length, 0);
});

test('token: refreshed shortly before it runs out (one request for parallel callers)', async (t) => {
  const fresh = jwt({ sub: 'u1', email: 'me@x.com', exp: now() + 3600 });
  const calls = fakeFetch(t, () => ({ data: { access_token: fresh, refresh_token: 'r2' } }));
  const { account, keyStore, sessionFile } = setup(t, { session: savedSession({}, { expiresAt: now() + 30 }) });
  const [a, b] = await Promise.all([account.token(), account.token()]);
  assert.equal(a, fresh);
  assert.equal(b, fresh);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://abcdef.supabase.co/auth/v1/token?grant_type=refresh_token');
  assert.deepEqual(calls[0].body, { refresh_token: 'r1' });
  assert.equal(keyStore.files.get(sessionFile).refreshToken, 'r2');
});

test('token: a refused refresh ends the session', async (t) => {
  fakeFetch(t, () => ({ status: 400, data: { error_code: 'refresh_token_not_found' } }));
  const { account } = setup(t, { session: savedSession({}, { expiresAt: now() + 30 }) });
  assert.equal(await account.token(), null);
  assert.equal(account.status().signedIn, false);
});

test('token: offline refresh keeps a not-yet-expired token, drops an expired one', async (t) => {
  fakeFetch(t, () => { throw new TypeError('fetch failed'); });
  const almost = savedSession({}, { expiresAt: now() + 30 });
  const { account } = setup(t, { session: almost });
  assert.equal(await account.token(), almost.accessToken);
  assert.equal(account.status().signedIn, true);
  const expired = setup(t, { session: savedSession({}, { expiresAt: now() - 10 }) }).account;
  assert.equal(await expired.token(), null);
  assert.equal(expired.status().signedIn, true, 'a network failure does not sign out');
});

test('token: signing out while the refresh is on its way gives null and does not bring the session back', async (t) => {
  const past = Math.floor(Date.now() / 1000) - 60;
  const stored = { accessToken: jwt({ sub: 'u1', email: 'a@b.co', exp: past }), refreshToken: 'r1', expiresAt: past, userId: 'u1', email: 'a@b.co' };
  const { account } = setup(t, { session: stored });
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  fakeFetch(t, async (call) => {
    if (call.url.includes('grant_type=refresh_token')) {
      await gate;
      return { data: { access_token: jwt({ sub: 'u1', email: 'a@b.co', exp: past + 7200 }), refresh_token: 'r2' } };
    }
    return { data: {} };
  });
  assert.equal(account.status().signedIn, true);
  const pending = account.token();
  await account.signOut();
  release();
  assert.equal(await pending, null);
  assert.equal(account.status().signedIn, false);
  assert.equal(await account.token(), null);
});

// Production readiness 5A (26 Dec 2026): "done once per account per PC" was kept on the session object,
// which every sign-in, sign-out and token refresh replaces: each sign-in sent the local notes and to-dos
// again (rows deleted in the account came back). The record now lives beside the session file.
test('uploadLocal: once per account per PC, across sign-out and sign-in again', async (t) => {
  const access = jwt({ sub: 'u9', email: 'new@x.com', exp: now() + 1000 });
  const calls = fakeFetch(t, (call) => (call.url.includes('/auth/v1/token') ? { data: { access_token: access, refresh_token: 'r9', user: { id: 'u9', email: 'new@x.com' } } } : { status: 201 }));
  const { account, keyStore } = setup(t);
  const tables = { notes: [{ id: 'n1', text: 'hello' }], tasks: [] };
  const posts = () => calls.filter((c) => c.url.includes('/rest/v1/')).length;
  await account.signIn({ email: 'new@x.com', password: 'secret1' });
  assert.deepEqual(account.setUploadConsent(true), { ok: true, answer: 'yes' });
  assert.deepEqual(await account.uploadLocal(tables), { ok: true, sent: { notes: 1 } });
  assert.equal(posts(), 1);
  await account.signOut();
  await account.signIn({ email: 'new@x.com', password: 'secret1' });
  assert.deepEqual(await account.uploadLocal(tables), { ok: true, skipped: true });
  assert.equal(posts(), 1, 'no second upload');
  // A new run of the app (a new service on the same files) remembers it too.
  const again = createCloudAccount({ configFile: [...keyStore.files.keys()][0].replace(/profile[\\/].*$/, 'cloud.json'), sessionFile: [...keyStore.files.keys()].find((f) => f.endsWith('account.json')), keyStore, log: quietLog });
  assert.deepEqual(await again.uploadLocal(tables), { ok: true, skipped: true });
  assert.equal(posts(), 1);
});

test('signInWithGoogle: the "is Google on" check has a time limit', async (t) => {
  let signal = null;
  const original = globalThis.fetch;
  globalThis.fetch = async (_url, init = {}) => { signal = init.signal; return { ok: false, status: 400, json: async () => null }; };
  t.after(() => { globalThis.fetch = original; });
  const { account } = setup(t);
  const res = await account.signInWithGoogle({ openBrowser: () => {} });
  assert.equal(res.ok, false);
  assert.ok(signal instanceof AbortSignal);
});

// Owner rule (approval before data upload): local notes and to-dos go up only after the user said yes,
// once per account; no answer means no upload; the answer is remembered per account.
test('uploadLocal: nothing goes up until the user said yes for this account; a no is remembered', async (t) => {
  let who = 'u1';
  const calls = fakeFetch(t, (call) => (call.url.includes('/auth/v1/token')
    ? { data: { access_token: jwt({ sub: who, email: `${who}@x.com`, exp: now() + 1000 }), refresh_token: `r-${who}`, user: { id: who, email: `${who}@x.com` } } }
    : { status: 201 }));
  const { account, keyStore, sessionFile } = setup(t);
  const tables = { notes: [{ id: 'n1', text: 'hello' }], tasks: [{ id: 't1', title: 'milk' }] };
  const posts = () => calls.filter((c) => c.url.includes('/rest/v1/')).length;

  assert.equal(account.uploadConsent(), null, 'signed out: nothing to ask');
  await account.signIn({ email: 'u1@x.com', password: 'secret1' });
  assert.deepEqual(account.uploadConsent(), { answer: null, uploaded: false });
  assert.deepEqual(await account.uploadLocal(tables), { ok: true, skipped: true, consent: 'none' });
  assert.equal(posts(), 0, 'no answer: no upload');

  assert.deepEqual(account.setUploadConsent(false), { ok: true, answer: 'no' });
  assert.deepEqual(await account.uploadLocal(tables), { ok: true, skipped: true, consent: 'no' });
  assert.equal(posts(), 0);
  // Remembered across sign-out, sign-in and a new run.
  await account.signOut();
  await account.signIn({ email: 'u1@x.com', password: 'secret1' });
  const again = createCloudAccount({ configFile: path.join(path.dirname(path.dirname(sessionFile)), 'cloud.json'), sessionFile, keyStore, log: quietLog });
  assert.deepEqual(again.uploadConsent(), { answer: 'no', uploaded: false });

  // Another account on this PC is asked on its own.
  await account.signOut();
  who = 'u2';
  await account.signIn({ email: 'u2@x.com', password: 'secret1' });
  assert.deepEqual(account.uploadConsent(), { answer: null, uploaded: false });
  account.setUploadConsent(true);
  assert.deepEqual(await account.uploadLocal(tables), { ok: true, sent: { notes: 1, tasks: 1 } });
  assert.deepEqual(account.uploadConsent(), { answer: 'yes', uploaded: true });
  assert.equal(JSON.stringify(keyStore.files.get(path.join(path.dirname(sessionFile), 'account-upload-consent.json'))).includes('hello'), false);
  await account.signOut();
  assert.deepEqual(account.setUploadConsent(true), { ok: false, code: 'signed_out' });
});

// Main-side messages were English only: every failure the sign-in screen can show carries a code the
// page turns into the user's language (src/renderer/features/signin/strings.ts `signin.err.*`).
test('account failures carry a code for the page to translate', async () => {
  const src = fs.readFileSync(path.join(__dirname, '..', '..', 'electron', 'services', 'cloud-account.js'), 'utf8');
  const strings = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'renderer', 'features', 'signin', 'strings.ts'), 'utf8');
  // No failure answer is built with a message and no code.
  const bare = src.split(/\r?\n/).filter((line) => /\{ ok: false, message:/.test(line));
  assert.deepEqual(bare, []);
  const codes = new Set([...src.matchAll(/ok: (?:false|true, needsConfirmation: true), (?:\.\.\.\(problem \? null : \{ )?code: '([a-z_]+)'(?: \}\))?, message:/g)].map((m) => m[1]));
  for (const code of Object.keys(require('../../electron/services/cloud-account').MESSAGES || {})) codes.add(code);
  assert.ok(codes.size >= 10, [...codes].join(','));
  for (const code of codes) {
    const rows = strings.split(`'signin.err.${code}':`).length - 1;
    assert.equal(rows, 2, `signin.err.${code} needs an English and a Bangla row`);
  }
});
