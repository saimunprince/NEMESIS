'use strict';
// D6: a Google sign-in that waits for the browser can be cancelled. The cancel closes the loopback
// callback server at once and the pending sign-in answers `cancelled`; a callback that arrives
// afterwards signs nobody in.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { createCloudAccount } = require('../../electron/services/cloud-account');

const PROJECT = { supabaseUrl: 'https://abcdef.supabase.co/', publishableKey: 'sb_publishable_x', phoneUrl: 'https://phone.example' };
const quietLog = { log() {}, warn() {}, error() {} };

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-google-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const configFile = path.join(dir, 'cloud.json');
  fs.writeFileSync(configFile, JSON.stringify(PROJECT));
  const files = new Map();
  const keyStore = { readObject: (f) => files.get(f) || null, writeObject: (f, v) => { files.set(f, v); }, files };
  const calls = [];
  const original = globalThis.fetch;
  // The "is Google on" probe answers a redirect; a token exchange would be recorded here.
  globalThis.fetch = async (url) => { calls.push(String(url)); return { ok: false, status: 302, json: async () => null }; };
  t.after(() => { globalThis.fetch = original; });
  return { account: createCloudAccount({ configFile, sessionFile: path.join(dir, 'profile', 'account.json'), keyStore, log: quietLog }), calls };
}

const get = (url) => new Promise((resolve) => {
  const req = http.get(url, (res) => { res.resume(); res.on('end', () => resolve({ status: res.statusCode })); });
  req.on('error', (err) => resolve({ error: err.code || String(err) }));
});

test('cancelGoogleSignIn: the waiting sign-in answers `cancelled` at once and the callback server is closed', async (t) => {
  const { account, calls } = setup(t);
  let opened = () => {};
  const browser = new Promise((resolve) => { opened = resolve; });
  const pending = account.signInWithGoogle({ openBrowser: (url) => { opened(url); }, waitMs: 60_000 });
  const redirect = new URL(await Promise.race([browser, pending.then((r) => { throw new Error(`ended early: ${JSON.stringify(r)}`); })])).searchParams.get('redirect_to');
  assert.match(redirect, /^http:\/\/127\.0\.0\.1:\d+\/callback$/);

  const started = Date.now();
  assert.deepEqual(account.cancelGoogleSignIn(), { ok: true, cancelled: true });
  const result = await pending;
  assert.equal(result.ok, false);
  assert.equal(result.code, 'cancelled');
  assert.ok(Date.now() - started < 1000, 'answers at once, not after the wait');

  // The server no longer listens: a late callback reaches nothing and no token is exchanged.
  const late = await get(`${redirect}?code=abc`);
  assert.ok(late.error, `the callback port is closed (got ${JSON.stringify(late)})`);
  assert.equal(calls.filter((u) => u.includes('/auth/v1/token')).length, 0);
  assert.equal(account.status().signedIn, false);
});

test('cancelGoogleSignIn: nothing waiting is not an error; a cancel during the first check stops before the browser opens', async (t) => {
  const { account } = setup(t);
  assert.deepEqual(account.cancelGoogleSignIn(), { ok: true, cancelled: false });
  let opened = 0;
  const pending = account.signInWithGoogle({ openBrowser: () => { opened += 1; }, waitMs: 60_000 });
  // Still inside the "is Google on" probe (it has not been awaited yet).
  assert.deepEqual(account.cancelGoogleSignIn(), { ok: true, cancelled: true });
  const result = await pending;
  assert.equal(result.code, 'cancelled');
  assert.equal(opened, 0, 'the browser was not opened');
});

test('a second Google sign-in replaces the first: the first answers `cancelled`', async (t) => {
  const { account } = setup(t);
  const urls = [];
  let tick = () => {};
  const openBrowser = (url) => { urls.push(url); tick(); };
  const first = account.signInWithGoogle({ openBrowser, waitMs: 60_000 });
  await new Promise((resolve) => { tick = resolve; });
  const second = account.signInWithGoogle({ openBrowser, waitMs: 60_000 });
  assert.equal((await first).code, 'cancelled');
  await new Promise((resolve) => { tick = resolve; });
  assert.equal(urls.length, 2);
  account.cancelGoogleSignIn();
  assert.equal((await second).code, 'cancelled');
});
