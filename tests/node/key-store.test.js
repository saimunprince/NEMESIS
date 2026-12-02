'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const store = require('../../electron/services/key-store');

// Fake safeStorage: "encrypts" by reversing + base64 so plaintext is never visible on disk.
const fake = (available = true, failDecrypt = false) => ({
  isEncryptionAvailable: () => available,
  encryptString: (s) => Buffer.from(Buffer.from(s, 'utf8').reverse()),
  decryptString: (b) => { if (failDecrypt) throw new Error('bad blob'); return Buffer.from(b).reverse().toString('utf8'); },
});
const tmpFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ks-')), 'keys.json');

test.afterEach(() => store._setSafeStorageForTest(null));

test('encrypted round trip, other fields kept, no plaintext on disk', () => {
  store._setSafeStorageForTest(fake());
  const f = tmpFile();
  assert.equal(store.writeKeys(f, { geminiKey: 'AIzaPRIMARY' }), true);
  store.writeKeys(f, { geminiKeyBackup: 'AIzaBACKUP' });
  const raw = fs.readFileSync(f, 'utf8');
  assert.ok(!raw.includes('AIzaPRIMARY'));
  assert.equal(JSON.parse(raw).enc, store.ENC_MARK);
  assert.deepEqual(store.readKey(f, ['geminiKey']), { saved: true, value: 'AIzaPRIMARY' });
  assert.deepEqual(store.readKey(f, ['geminiKeyBackup']), { saved: true, value: 'AIzaBACKUP' });
  assert.deepEqual(store.readKey(f, ['nope']), { saved: false, value: null });
  // no temp files left behind
  assert.deepEqual(fs.readdirSync(path.dirname(f)), ['keys.json']);
});

test('cleared key reads as saved + null', () => {
  store._setSafeStorageForTest(fake());
  const f = tmpFile();
  store.writeKeys(f, { apiKey: '' });
  assert.deepEqual(store.readKey(f, ['apiKey']), { saved: true, value: null });
});

test('E-11: no secure storage → refuse to save secrets, file untouched', () => {
  store._setSafeStorageForTest(fake(false));
  const f = tmpFile();
  assert.throws(() => store.writeKeys(f, { apiKey: 'sk-secret' }), (e) => e.code === 'secure_storage_unavailable');
  assert.equal(fs.existsSync(f), false);
  assert.throws(() => store.writeObject(f, { refreshToken: 'r1' }), (e) => e.code === 'secure_storage_unavailable');
  assert.throws(() => store.writeObject(f, { version: 1, keys: { gemini: 'AIza1' } }), (e) => e.code === 'secure_storage_unavailable');
  assert.equal(fs.existsSync(f), false);
  // data with no secret (auth.json's shape) may still be written
  store.writeObject(f, { email: 'a@local', approved: true, authenticatedAt: 1, local: true, token: undefined });
  assert.equal(JSON.parse(fs.readFileSync(f, 'utf8')).email, 'a@local');
});

test('E-11: legacy plaintext file is still read, and re-encrypted when possible', () => {
  const f = tmpFile();
  fs.writeFileSync(f, JSON.stringify({ apiKey: 'gsk_legacy' }));
  store._setSafeStorageForTest(fake(false));
  assert.deepEqual(store.readKey(f, ['apiKey']), { saved: true, value: 'gsk_legacy' });
  assert.ok(fs.readFileSync(f, 'utf8').includes('gsk_legacy'), 'not rewritten without encryption');
  store._setSafeStorageForTest(fake(true));
  assert.deepEqual(store.readKey(f, ['apiKey']), { saved: true, value: 'gsk_legacy' });
  const raw = fs.readFileSync(f, 'utf8');
  assert.ok(!raw.includes('gsk_legacy'));
  assert.equal(JSON.parse(raw).enc, store.ENC_MARK);
});

test('E-12: decrypt failure → writeKeys aborts, keeps the file and a .bak', () => {
  store._setSafeStorageForTest(fake());
  const f = tmpFile();
  store.writeKeys(f, { geminiKey: 'AIzaONE', geminiKeyBackup: 'AIzaTWO' });
  const before = fs.readFileSync(f, 'utf8');
  store._setSafeStorageForTest(fake(true, true));
  assert.equal(store.readObject(f), null);
  assert.throws(() => store.writeKeys(f, { geminiKey: 'AIzaNEW' }), (e) => e.code === 'key_file_unreadable');
  assert.equal(fs.readFileSync(f, 'utf8'), before);
  assert.equal(fs.readFileSync(`${f}.bak`, 'utf8'), before);
  // and once decryption works again, both keys are still there
  store._setSafeStorageForTest(fake());
  assert.deepEqual(store.readKey(f, ['geminiKeyBackup']), { saved: true, value: 'AIzaTWO' });
});

test('E-12: corrupt JSON is not clobbered either', () => {
  store._setSafeStorageForTest(fake());
  const f = tmpFile();
  fs.writeFileSync(f, '{"enc": "jarvis-dpapi-v1", "da');
  assert.throws(() => store.writeKeys(f, { apiKey: 'x' }), (e) => e.code === 'key_file_unreadable');
  assert.equal(fs.readFileSync(f, 'utf8'), '{"enc": "jarvis-dpapi-v1", "da');
});

test('encrypted file without secure storage reads as nothing (no crash)', () => {
  store._setSafeStorageForTest(fake());
  const f = tmpFile();
  store.writeKeys(f, { apiKey: 'k1' });
  store._setSafeStorageForTest(fake(false));
  assert.equal(store.readObject(f), null);
  assert.deepEqual(store.readKey(f, ['apiKey']), { saved: false, value: null });
});
