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

// ── Async safeStorage (Electron 45) ─────────────────────────────────────────
// Same reversible "encryption", but async; counts the old sync calls so the tests can prove
// the normal path never uses them.
const asyncFake = ({ available = true, reEncrypt = false } = {}) => {
  const calls = { syncDecrypt: 0, syncEncrypt: 0, asyncEncrypt: 0, asyncDecrypt: 0 };
  const rev = (b) => Buffer.from(Buffer.from(b).reverse());
  return {
    calls,
    isEncryptionAvailable: () => available,
    isAsyncEncryptionAvailable: async () => available,
    encryptString: (s) => { calls.syncEncrypt += 1; return rev(Buffer.from(s, 'utf8')); },
    decryptString: (b) => { calls.syncDecrypt += 1; return rev(b).toString('utf8'); },
    encryptStringAsync: async (s) => { calls.asyncEncrypt += 1; return rev(Buffer.from(s, 'utf8')); },
    decryptStringAsync: async (b) => { calls.asyncDecrypt += 1; return { shouldReEncrypt: reEncrypt, result: rev(b).toString('utf8') }; },
  };
};
const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ks-async-'));

test('async: init decrypts files, reads come from the cache with no sync call', async () => {
  const f = path.join(tmpDir(), 'secret_key.json');
  // Write a file the old way first.
  store._setSafeStorageForTest(fake());
  store.writeKeys(f, { geminiKey: 'AIzaOLD' });
  const s = asyncFake();
  store._setSafeStorageForTest(s);
  const r = await store.init(path.dirname(f));
  assert.deepEqual(r, { ok: true, available: true, loaded: 1 });
  assert.deepEqual(store.readKey(f, ['geminiKey']), { saved: true, value: 'AIzaOLD' });
  assert.equal(s.calls.syncDecrypt, 0);
  assert.equal(s.calls.asyncDecrypt, 1);
});

test('async: write is visible at once and on disk after flush, no sync encrypt', async () => {
  const dir = tmpDir();
  const f = path.join(dir, 'secret_key.json');
  const s = asyncFake();
  store._setSafeStorageForTest(s);
  await store.init(dir);
  store.writeKeys(f, { geminiKey: 'AIzaNEW' });
  store.writeKeys(f, { geminiKeyBackup: 'AIzaB' }); // second write merges with the pending first one
  assert.deepEqual(store.readKey(f, ['geminiKey']), { saved: true, value: 'AIzaNEW' });
  await store.flush();
  const raw = fs.readFileSync(f, 'utf8');
  assert.ok(!raw.includes('AIzaNEW'));
  assert.equal(s.calls.syncEncrypt, 0);
  // A fresh start reads both fields back from disk.
  const s2 = asyncFake();
  store._setSafeStorageForTest(s2);
  await store.init(dir);
  assert.deepEqual(store.readKey(f, ['geminiKey']), { saved: true, value: 'AIzaNEW' });
  assert.deepEqual(store.readKey(f, ['geminiKeyBackup']), { saved: true, value: 'AIzaB' });
  assert.deepEqual(fs.readdirSync(dir), ['secret_key.json']);
});

test('async: a file deleted outside the app reads as missing', async () => {
  const dir = tmpDir();
  const f = path.join(dir, 'facelock.json');
  store._setSafeStorageForTest(asyncFake());
  await store.init(dir);
  store.writeObject(f, { pin: '123456' });
  await store.flush();
  fs.unlinkSync(f);
  assert.equal(store.readObject(f), null);
});

test('async: a file changed outside the app is read again (sync fallback)', async () => {
  const dir = tmpDir();
  const f = path.join(dir, 'auth.json');
  const s = asyncFake();
  store._setSafeStorageForTest(s);
  await store.init(dir);
  store.writeObject(f, { token: 'one' });
  await store.flush();
  const blob = Buffer.from(Buffer.from(JSON.stringify({ token: 'two' }), 'utf8').reverse()).toString('base64');
  fs.writeFileSync(f, JSON.stringify({ enc: store.ENC_MARK, data: blob }));
  assert.deepEqual(store.readObject(f), { token: 'two' });
  assert.equal(s.calls.syncDecrypt, 1);
});

test('async: shouldReEncrypt rewrites the file; unavailable storage still fails closed', async () => {
  const dir = tmpDir();
  const f = path.join(dir, 'secret_key.json');
  store._setSafeStorageForTest(fake());
  store.writeKeys(f, { geminiKey: 'AIzaR' });
  const s = asyncFake({ reEncrypt: true });
  store._setSafeStorageForTest(s);
  await store.init(dir);
  await store.flush();
  assert.equal(s.calls.asyncEncrypt, 1);
  store._setSafeStorageForTest(asyncFake({ available: false }));
  await store.init(tmpDir());
  assert.throws(() => store.writeKeys(path.join(tmpDir(), 'k.json'), { geminiKey: 'x' }), (e) => e.code === 'secure_storage_unavailable');
});

test('async: a failed background write drops the stale cache entry and flush(file) reports it', async () => {
  const dir = tmpDir();
  const f = path.join(dir, 'secret_key.json');
  const s = asyncFake();
  store._setSafeStorageForTest(s);
  await store.init(dir);
  store.writeKeys(f, { geminiKey: 'AIzaOLD' });
  assert.equal(await store.flush(f), true);
  const errors = [];
  await store.init(dir, { log: { error: (...a) => errors.push(a.join(' ')), warn: () => {} } });
  s.encryptStringAsync = async () => { throw new Error('keyring locked'); };
  store.writeKeys(f, { geminiKey: 'AIzaNEW' });
  assert.equal(await store.flush(f), false);
  assert.ok(errors.some((e) => /could not save/.test(e)));
  // What is read is what is on disk (the old key), not a cache that claims the new one was saved.
  assert.deepEqual(store.readKey(f, ['geminiKey']), { saved: true, value: 'AIzaOLD' });
  // The next good write clears the failure.
  s.encryptStringAsync = async (x) => Buffer.from(Buffer.from(x, 'utf8').reverse());
  store.writeKeys(f, { geminiKey: 'AIzaNEW' });
  assert.equal(await store.flush(f), true);
  assert.deepEqual(store.readKey(f, ['geminiKey']), { saved: true, value: 'AIzaNEW' });
  await store.init(dir, { log: console });
});

test('async: init never asks the deprecated sync isEncryptionAvailable, even while it re-encrypts', async () => {
  const f = path.join(tmpDir(), 'secret_key.json');
  store._setSafeStorageForTest(fake());
  store.writeKeys(f, { geminiKey: 'AIzaOLD' });
  const s = asyncFake({ reEncrypt: true });
  let syncAsked = 0;
  s.isEncryptionAvailable = () => { syncAsked += 1; return true; };
  s.getSelectedStorageBackend = () => 'gnome_libsecret';
  store._setSafeStorageForTest(s, { os: 'linux' });
  const r = await store.init(path.dirname(f), { log: { log() {}, warn() {} } });
  assert.equal(r.loaded, 1);
  assert.equal(syncAsked, 0);
  assert.deepEqual(store.readKey(f, ['geminiKey']), { saved: true, value: 'AIzaOLD' });
  assert.equal(syncAsked, 0);
});
