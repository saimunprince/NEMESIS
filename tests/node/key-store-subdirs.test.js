'use strict';
// Problem report 22 Dec 2026: every start logged "[KeyStore] a key file changed outside the app" and
// Electron's "decryptString is deprecated". Start-up read only the key files at the top of userData;
// People's identity/<user>/identity_keys.json was then read with the deprecated sync call. Now
// init() also reads the folders it is given, so that first read comes from the async cache.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const store = require('../../electron/services/key-store');

const rev = (b) => Buffer.from(Buffer.from(b).reverse());

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ks-subdirs-'));
  const userDir = path.join(dir, 'identity', 'someone@local');
  fs.mkdirSync(userDir, { recursive: true });
  const file = path.join(userDir, 'identity_keys.json');
  const blob = rev(Buffer.from(JSON.stringify({ vault: 'k' }), 'utf8')).toString('base64');
  fs.writeFileSync(file, JSON.stringify({ enc: store.ENC_MARK, data: blob }));
  const calls = { sync: 0 };
  const warnings = [];
  const fake = {
    isEncryptionAvailable: () => true,
    isAsyncEncryptionAvailable: async () => true,
    encryptString: (t) => rev(Buffer.from(t, 'utf8')),
    decryptString: (b) => { calls.sync += 1; return rev(b).toString('utf8'); },
    encryptStringAsync: async (t) => rev(Buffer.from(t, 'utf8')),
    decryptStringAsync: async (b) => ({ shouldReEncrypt: false, result: rev(b).toString('utf8') }),
  };
  store._setSafeStorageForTest(fake);
  const log = { error() {}, info() {}, log() {}, warn: (m) => warnings.push(String(m)) };
  return { dir, file, calls, warnings, log };
}

test('a key file under a named sub-folder is read at start-up, with no sync call and no warning', async () => {
  const { dir, file, calls, warnings, log } = setup();
  const out = await store.init(dir, { log, subdirs: ['identity'] });
  assert.equal(out.loaded, 1);
  assert.deepEqual(store.readObject(file), { vault: 'k' });
  assert.equal(calls.sync, 0, 'the deprecated sync decrypt was not used');
  assert.deepEqual(warnings, []);
  store._setSafeStorageForTest(null);
});

test('without the sub-folder the old path is still there (the case the report showed)', async () => {
  const { dir, file, calls, warnings, log } = setup();
  await store.init(dir, { log });
  assert.deepEqual(store.readObject(file), { vault: 'k' });
  assert.equal(calls.sync, 1);
  assert.equal(warnings.length, 1);
  store._setSafeStorageForTest(null);
});
