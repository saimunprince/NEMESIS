'use strict';
// Round 4, R4-DATA-1: the phone link's private key is kept by the OS secure store, not in the clear
// beside the certificate; a file from before keeps its key (the phone does not have to trust a new
// certificate), and nothing is lost where the secure store cannot keep it.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { createPhoneServer } = require('../../electron/services/phone-server');

let hasSelfsigned = true;
try { require.resolve('selfsigned'); } catch { hasSelfsigned = false; }
const skip = !hasSelfsigned && 'selfsigned not installed';
const quietLog = { log() {}, warn() {} };
const ADDRESSES = ['192.168.50.7'];

function vault({ works = true } = {}) {
  const v = { key: '', writes: 0, read: () => v.key, write: async (key) => { v.writes += 1; if (!works) return false; v.key = key; return true; } };
  return v;
}
function server(tmp, keyVault) {
  return createPhoneServer({ phoneDir: tmp, certFile: path.join(tmp, 'phone-cert.json'), keyVault, getConfig: () => ({}), log: quietLog });
}
const onDisk = (tmp) => JSON.parse(fs.readFileSync(path.join(tmp, 'phone-cert.json'), 'utf8'));
const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'jv-phone-key-'));

test('a new certificate: the key goes to the vault and the file holds no key', { skip }, async () => {
  const tmp = tmpDir();
  const v = vault();
  const made = await server(tmp, v)._certificate(ADDRESSES);
  assert.match(made.key, /PRIVATE KEY/);
  assert.strictEqual(v.key, made.key);
  const file = onDisk(tmp);
  assert.deepStrictEqual(Object.keys(file).sort(), ['addresses', 'cert']);
  assert.ok(!fs.readFileSync(path.join(tmp, 'phone-cert.json'), 'utf8').includes('PRIVATE KEY'));
  // The next start reads the same certificate and key back.
  const again = await server(tmp, v)._certificate(ADDRESSES);
  assert.strictEqual(again.cert, made.cert);
  assert.strictEqual(again.key, made.key);
  assert.strictEqual(v.writes, 1, 'nothing is written again');
});

test('a file from before, key in the clear: same certificate and key, key moved out of the file', { skip }, async () => {
  const tmp = tmpDir();
  const old = await server(tmp, null)._certificate(ADDRESSES); // the earlier behaviour: no vault
  assert.ok(onDisk(tmp).key, 'the old file has the key in it');
  const v = vault();
  const now = await server(tmp, v)._certificate(ADDRESSES);
  assert.strictEqual(now.cert, old.cert, 'the certificate is not replaced');
  assert.strictEqual(now.key, old.key, 'the key is not replaced');
  assert.strictEqual(v.key, old.key);
  assert.strictEqual(onDisk(tmp).key, undefined);
  assert.strictEqual(onDisk(tmp).cert, old.cert);
});

test('a vault that cannot keep the key: the old file is left as it was and still works', { skip }, async () => {
  const tmp = tmpDir();
  const old = await server(tmp, null)._certificate(ADDRESSES);
  const before = fs.readFileSync(path.join(tmp, 'phone-cert.json'), 'utf8');
  const now = await server(tmp, vault({ works: false }))._certificate(ADDRESSES);
  assert.strictEqual(now.key, old.key);
  assert.strictEqual(fs.readFileSync(path.join(tmp, 'phone-cert.json'), 'utf8'), before);
  // And a vault that throws is the same as one that says no.
  const thrower = { read: () => { throw new Error('locked'); }, write: async () => { throw new Error('locked'); } };
  const third = await server(tmp, thrower)._certificate(ADDRESSES);
  assert.strictEqual(third.key, old.key);
  assert.strictEqual(fs.readFileSync(path.join(tmp, 'phone-cert.json'), 'utf8'), before);
});

test('a key that is not the certificate\'s own is not used: a new pair is made', { skip }, async () => {
  const tmpA = tmpDir();
  const tmpB = tmpDir();
  const vA = vault();
  const vB = vault();
  const a = await server(tmpA, vA)._certificate(ADDRESSES);
  await server(tmpB, vB)._certificate(ADDRESSES);
  vA.key = vB.key; // the vault now holds another certificate's key
  const now = await server(tmpA, vA)._certificate(ADDRESSES);
  assert.notStrictEqual(now.cert, a.cert);
  assert.strictEqual(vA.key, now.key);
  assert.strictEqual(onDisk(tmpA).key, undefined);
});

test('both file guards name the key file beside the certificate file', () => {
  const root = path.join(__dirname, '..', '..');
  for (const f of ['electron/services/command-policy.js', 'jarvis-voice/jarvis_voice/safety.py']) {
    assert.ok(fs.readFileSync(path.join(root, f), 'utf8').includes('phone-cert|phone-key'), f);
  }
  assert.ok(/keyVault:\s*\{/.test(fs.readFileSync(path.join(root, 'electron/main.js'), 'utf8')), 'main gives the phone server a vault');
});

test('the command guard refuses a command that reads the key file', () => {
  const { checkCommand } = require('../../electron/services/command-policy');
  for (const name of ['phone-key.json', 'phone-cert.json', 'google_oauth.json']) {
    const verdict = checkCommand(String.raw`Get-Content "$env:APPDATA\jarvis\${NAME}"`.replace('${NAME}', name));
    assert.strictEqual(verdict.allowed, false, name);
  }
});
