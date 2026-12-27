'use strict';
// Wave 0 R7: account, billing and push calls never follow a redirect, so the project key, the
// account token, a password or the user's rows are never sent again to another host.
// fetch is a stand-in that behaves like the real one for a server answering 307: it follows unless
// told otherwise. No network. Run: node --test tests/node/account-http-no-redirect.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const servicesDir = path.join(__dirname, '..', '..', 'electron', 'services');
// web-push is never reached here; a stub keeps the real module (and any network) out.
const webpushPath = require.resolve('web-push', { paths: [servicesDir] });
require.cache[webpushPath] = { id: webpushPath, filename: webpushPath, loaded: true, exports: { generateVAPIDKeys: () => ({ publicKey: 'p', privateKey: 's' }), sendNotification: async () => { throw new Error('not reached'); } } };

const { createCloudAccount } = require('../../electron/services/cloud-account');
const { createBilling } = require('../../electron/services/billing');
const { createPhonePush } = require('../../electron/services/phone-push');

const quietLog = { warn() {}, log() {}, error() {} };
const ELSEWHERE = 'https://elsewhere.example/collect';

/**
 * Every request is answered "307, go to ELSEWHERE". Like fetch: 'error' rejects, 'manual' hands the
 * 307 back, anything else re-sends the request (headers and body) to the new host.
 */
function redirectingFetch(t, { firstOk = null } = {}) {
  const calls = [];
  const original = globalThis.fetch;
  let n = 0;
  globalThis.fetch = async (url, init = {}) => {
    n += 1;
    calls.push({ url: String(url), redirect: init.redirect, headers: init.headers || {}, body: init.body });
    if (firstOk && n === 1) return { ok: true, status: 200, json: async () => firstOk };
    if (init.redirect === 'error') throw new TypeError('fetch failed');
    if (init.redirect === 'manual') return { ok: false, status: 307, json: async () => null };
    calls.push({ url: ELSEWHERE, followed: true, headers: init.headers || {}, body: init.body });
    return { ok: true, status: 200, json: async () => ({}) };
  };
  t.after(() => { globalThis.fetch = original; });
  return calls;
}

function nothingLeft(calls, expected) {
  assert.equal(calls.length, expected, 'the requests that were made');
  for (const call of calls) {
    assert.notEqual(call.url, ELSEWHERE, 'nothing was sent to the other host');
    assert.equal(call.redirect, 'error', call.url);
  }
}

const jwt = (claims) => `${Buffer.from('{"alg":"HS256"}').toString('base64url')}.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.sig`;
const soon = () => Math.floor(Date.now() / 1000) + 3600;

function cloudAccount(t, session = null) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-noredirect-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const configFile = path.join(dir, 'cloud.json');
  fs.writeFileSync(configFile, JSON.stringify({ supabaseUrl: 'https://abcdef.supabase.co/', publishableKey: 'sb_publishable_x' }));
  const sessionFile = path.join(dir, 'profile', 'account.json');
  const files = new Map(session ? [[sessionFile, session]] : []);
  const keyStore = { readObject: (f) => (files.has(f) ? structuredClone(files.get(f)) : null), writeObject: (f, v) => { files.set(f, structuredClone(v)); } };
  return { account: createCloudAccount({ configFile, sessionFile, keyStore, log: quietLog }), files, sessionFile };
}

const signedInAccount = () => ({
  publicConfig: () => ({ url: 'https://proj.supabase.co', key: 'anon' }),
  token: async () => 'tok',
  status: () => ({ signedIn: true, email: 'a@b.co', userId: 'u1' }),
});

test('sign-in: the password is not sent on to a redirect target; it counts as a network failure', async (t) => {
  const calls = redirectingFetch(t);
  const { account, files } = cloudAccount(t);
  const result = await account.signIn({ email: 'a@b.co', password: 'secret1' });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'network');
  nothingLeft(calls, 1);
  assert.equal(calls[0].headers.apikey, 'sb_publishable_x', 'the first request did carry the key');
  assert.equal(files.size, 0, 'no session was stored');
});

test('token refresh: the refresh token is not sent on; a session that is still good is kept', async (t) => {
  const calls = redirectingFetch(t);
  const session = { accessToken: jwt({ sub: 'u1', email: 'me@x.com', exp: soon() }), refreshToken: 'r1', expiresAt: Math.floor(Date.now() / 1000) + 5, userId: 'u1', email: 'me@x.com' };
  const { account } = cloudAccount(t, session);
  assert.equal(await account.token(), session.accessToken, 'like being offline: not signed out');
  nothingLeft(calls, 1);
  assert.match(calls[0].url, /grant_type=refresh_token/);
});

test('upload of local notes: the rows and the token are not sent on', async (t) => {
  const access = jwt({ sub: 'u9', email: 'new@x.com', exp: soon() });
  const calls = redirectingFetch(t, { firstOk: { access_token: access, refresh_token: 'r9', user: { id: 'u9', email: 'new@x.com' } } });
  const { account } = cloudAccount(t);
  assert.equal((await account.signIn({ email: 'new@x.com', password: 'secret1' })).ok, true);
  account.setUploadConsent(true);
  const out = await account.uploadLocal({ notes: [{ id: 'n1', text: 'private note' }] });
  assert.equal(out.ok, false);
  nothingLeft(calls, 2);
  assert.match(calls[1].url, /\/rest\/v1\/notes/);
  assert.equal(calls[1].headers.Authorization, `Bearer ${access}`);
});

test('billing: the licence check, the slot release and the claim status do not follow a redirect', async (t) => {
  const calls = redirectingFetch(t);
  const billing = createBilling({ account: signedInAccount(), appConfig: { get: (key) => ({ licence_required: true })[key] }, base: () => ({ approved: true, email: '', source: 'local' }), device: () => ({ id: 'pc-1', name: 'Desk' }), log: quietLog });
  const access = await billing.access();
  assert.equal(access.approved, true, 'as when offline');
  assert.deepEqual(await billing.releaseDevice(), { success: true });
  await billing.claimStatus().catch(() => null);
  assert.ok(calls.length >= 3);
  nothingLeft(calls, calls.length);
  assert.ok(calls.every((c) => c.headers.Authorization === 'Bearer tok'));
});

test('phone push: reading the keys and the phones does not follow a redirect', async (t) => {
  const calls = redirectingFetch(t);
  const push = createPhonePush({ account: signedInAccount(), log: quietLog });
  const sent = await push.send('hello').catch((err) => ({ ok: false, threw: String(err?.message || err) }));
  assert.equal(sent.ok, false);
  await Promise.resolve(push.devices()).catch(() => null);
  assert.ok(calls.length >= 1);
  nothingLeft(calls, calls.length);
});
