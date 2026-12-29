'use strict';
// electron/services/cloud-account.js: an upload answer file (or the "already uploaded" list) that is
// there but cannot be read counts as "no answer" (nothing goes up), and is copied aside before a
// new answer is written over it.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createCloudAccount } = require('../../electron/services/cloud-account');

const quiet = { warn() {}, log() {}, error() {} };
const PROJECT = { supabaseUrl: 'https://abcdef.supabase.co/', publishableKey: 'sb_publishable_x', phoneUrl: 'https://phone.example' };
const now = () => Math.floor(Date.now() / 1000);
const jwt = (claims) => {
  const part = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
  return `${part({ alg: 'HS256', typ: 'JWT' })}.${part(claims)}.sig`;
};

/** Like the real key store on disk: a file that is not JSON reads as null, a write replaces the file. */
function diskKeyStore() {
  return {
    readObject: (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } },
    writeObject: (file, value) => fs.writeFileSync(file, JSON.stringify(value)),
  };
}

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-account-unreadable-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const configFile = path.join(dir, 'cloud.json');
  fs.writeFileSync(configFile, JSON.stringify(PROJECT));
  const profile = path.join(dir, 'profile');
  fs.mkdirSync(profile);
  const sessionFile = path.join(profile, 'account.json');
  fs.writeFileSync(sessionFile, JSON.stringify({
    accessToken: jwt({ sub: 'u1', email: 'me@x.com', exp: now() + 3600 }), refreshToken: 'r1', expiresAt: now() + 3600, userId: 'u1', email: 'me@x.com',
  }));
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url) => { calls.push(String(url)); return { ok: true, status: 200, json: async () => null }; };
  t.after(() => { globalThis.fetch = original; });
  const make = () => createCloudAccount({ configFile, sessionFile, keyStore: diskKeyStore(), log: quiet });
  const asides = (name) => fs.readdirSync(profile).filter((n) => n.startsWith(`${name}.damaged-`));
  return { profile, make, calls, asides };
}

const tables = { notes: [{ id: 'n1', text: 'a' }] };

test('an unreadable upload answer is "no answer": nothing goes up, and it is kept before a new answer is saved', async (t) => {
  const env = setup(t);
  const file = path.join(env.profile, 'account-upload-consent.json');
  const damaged = '{"answers":{"u1":"yes"';
  fs.writeFileSync(file, damaged);
  const account = env.make();
  assert.deepEqual(account.uploadConsent(), { answer: null, uploaded: false });
  assert.deepEqual(await account.uploadLocal(tables), { ok: true, skipped: true, consent: 'none' });
  assert.deepEqual(env.calls, [], 'nothing left this PC');
  assert.deepEqual(env.asides('account-upload-consent.json'), [], 'reading moves nothing');

  assert.deepEqual(account.setUploadConsent(false), { ok: true, answer: 'no' });
  const kept = env.asides('account-upload-consent.json');
  assert.equal(kept.length, 1);
  assert.equal(fs.readFileSync(path.join(env.profile, kept[0]), 'utf8'), damaged);
  assert.equal(account.uploadConsent().answer, 'no');
  account.setUploadConsent(true);
  assert.equal(env.asides('account-upload-consent.json').length, 1, 'a readable file is not copied again');
});

test('answers of the wrong shape never count as a yes', async (t) => {
  const env = setup(t);
  const file = path.join(env.profile, 'account-upload-consent.json');
  for (const bad of ['"yes"', '{"answers":"yes"}', '{"answers":["yes"]}', '{"answers":{"u1":true}}', '{"answers":{"u1":"YES"}}', '{"u1":"yes"}']) {
    fs.writeFileSync(file, bad);
    const account = env.make();
    assert.equal(account.uploadConsent().answer, null, bad);
    assert.equal((await account.uploadLocal(tables)).skipped, true, bad);
  }
  assert.deepEqual(env.calls, []);
});

test('an unreadable "already uploaded" list is kept before the new list is written', async (t) => {
  const env = setup(t);
  const file = path.join(env.profile, 'account-uploaded.json');
  const damaged = '{"users":["someone-el';
  fs.writeFileSync(file, damaged);
  const account = env.make();
  account.setUploadConsent(true);
  assert.equal((await account.uploadLocal(tables)).ok, true);
  const kept = env.asides('account-uploaded.json');
  assert.equal(kept.length, 1);
  assert.equal(fs.readFileSync(path.join(env.profile, kept[0]), 'utf8'), damaged);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { users: ['u1'] });
});
