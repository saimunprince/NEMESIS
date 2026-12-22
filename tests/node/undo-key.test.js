'use strict';
// Intelligence plan I8: the undo store's signing key is made once, kept in the key store (encrypted by
// the secret store) and handed to the engine at start, so the undo history outlives an engine restart.
// It is never written in plain text: with no secret store there is no key and the engine falls back to
// a random one for that run. The secret store here is a fake: no real keyring is touched.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const store = require('../../electron/services/key-store');
const { undoKey, FILE, ENV } = require('../../electron/services/undo-key');

const quiet = { error() {}, warn() {}, log() {}, info() {} };
const rev = (b) => Buffer.from(Buffer.from(b).reverse());
const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'undo-key-'));
const syncFake = () => ({
  isEncryptionAvailable: () => true,
  encryptString: (text) => rev(Buffer.from(text, 'utf8')),
  decryptString: (b) => rev(b).toString('utf8'),
});

test.afterEach(() => store._setSafeStorageForTest(null));

test('the key is made once and is the same after a restart', () => {
  store._setSafeStorageForTest(syncFake());
  const dir = tmpDir();
  const first = undoKey(dir, { log: quiet });
  assert.match(first, /^[0-9a-f]{64}$/);
  assert.equal(undoKey(dir, { log: quiet }), first);
  // "Restart": the key store forgets everything it held in memory and reads the file again.
  store._setSafeStorageForTest(syncFake());
  assert.equal(undoKey(dir, { log: quiet }), first);
});

test('the key on disk is encrypted, never plain text', () => {
  store._setSafeStorageForTest(syncFake());
  const dir = tmpDir();
  const key = undoKey(dir, { log: quiet });
  const raw = fs.readFileSync(path.join(dir, FILE), 'utf8');
  assert.equal(JSON.parse(raw).enc, store.ENC_MARK);
  assert.ok(!raw.includes(key), 'the key itself must not be readable in the file');
  for (const name of fs.readdirSync(dir)) assert.ok(!fs.readFileSync(path.join(dir, name), 'utf8').includes(key), name);
});

test('no secret store: no key, and nothing is written', () => {
  store._setSafeStorageForTest({ isEncryptionAvailable: () => false });
  const dir = tmpDir();
  const warned = [];
  assert.equal(undoKey(dir, { log: { warn: (line) => warned.push(line) } }), '');
  assert.deepEqual(fs.readdirSync(dir), []);
  assert.equal(warned.length, 1);
  assert.match(warned[0], /secure_storage_unavailable/);
});

test('a weak store (a fixed built-in password) is refused too', () => {
  const weak = {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => 'basic_text',
    encryptString: (text) => Buffer.concat([Buffer.from('v10'), rev(Buffer.from(text, 'utf8'))]),
    decryptString: (b) => rev(Buffer.from(b).subarray(3)).toString('utf8'),
  };
  store._setSafeStorageForTest(weak, { os: 'linux' });
  const dir = tmpDir();
  assert.equal(undoKey(dir, { log: quiet }), '');
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('a damaged or foreign file gives a new key, not a crash', () => {
  store._setSafeStorageForTest(syncFake());
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, FILE), JSON.stringify({ key: 'not-a-key' }));
  const key = undoKey(dir, { log: quiet });
  assert.match(key, /^[0-9a-f]{64}$/);
  assert.equal(undoKey(dir, { log: quiet }), key);
  fs.writeFileSync(path.join(dir, FILE), '{broken');
  assert.match(undoKey(dir, { log: quiet }), /^[0-9a-f]{64}$/);
});

test('a plain-text key file planted in the data folder is never taken as the key', () => {
  // Review of I8: the app only ever writes this file encrypted, so a readable one was put there by something else.
  store._setSafeStorageForTest(syncFake());
  const dir = tmpDir();
  const real = undoKey(dir, { log: quiet });
  const planted = 'ab'.repeat(32);
  for (const shape of [{ key: planted }, { key: planted, enc: 'something-else' }, { key: planted, data: 'x' }]) {
    fs.writeFileSync(path.join(dir, FILE), JSON.stringify(shape));
    store._setSafeStorageForTest(syncFake());   // "restart"
    const warned = [];
    const next = undoKey(dir, { log: { warn: (line) => warned.push(line) } });
    assert.notEqual(next, planted);
    assert.notEqual(next, real);                 // the planted file replaced the app's own: a new key, old history is not trusted
    assert.match(next, /^[0-9a-f]{64}$/);
    assert.equal(warned.length, 1);
    assert.ok(!warned[0].includes(planted) && !warned[0].includes(next));
    const raw = fs.readFileSync(path.join(dir, FILE), 'utf8');
    assert.equal(JSON.parse(raw).enc, store.ENC_MARK);
    assert.ok(!raw.includes(planted));
    store._setSafeStorageForTest(syncFake());
    assert.equal(undoKey(dir, { log: quiet }), next);   // and that new key is the one kept
  }
});

test('a key that could not be saved in the background is said in the log', async () => {
  const asyncFake = {
    isEncryptionAvailable: () => true,
    isAsyncEncryptionAvailable: async () => true,
    encryptString: (text) => rev(Buffer.from(text, 'utf8')),
    decryptString: (b) => rev(b).toString('utf8'),
    decryptStringAsync: async (b) => ({ shouldReEncrypt: false, result: rev(b).toString('utf8') }),
    encryptStringAsync: async () => { throw new Error('keyring went away'); },
  };
  const dir = tmpDir();
  store._setSafeStorageForTest(asyncFake);
  await store.init(dir, { log: quiet });
  const warned = [];
  const key = undoKey(dir, { log: { warn: (line) => warned.push(line) } });
  assert.match(key, /^[0-9a-f]{64}$/);            // this run still has a key
  await store.flush();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(fs.existsSync(path.join(dir, FILE)), false);
  assert.equal(warned.length, 1);
  assert.match(warned[0], /not saved/);
  assert.ok(!warned[0].includes(key));
  // A write that works says nothing.
  asyncFake.encryptStringAsync = async (text) => rev(Buffer.from(text, 'utf8'));
  const dir2 = tmpDir();
  const quietly = [];
  undoKey(dir2, { log: { warn: (line) => quietly.push(line) } });
  await store.flush();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(fs.existsSync(path.join(dir2, FILE)), true);
  assert.deepEqual(quietly, []);
});

test('no data folder: no key; a failing store never throws and never logs the key', () => {
  assert.equal(undoKey('', { log: quiet }), '');
  const lines = [];
  const failing = { readObject: () => null, writeObject: () => { const e = new Error('disk full'); e.code = 'write_failed'; throw e; } };
  assert.equal(undoKey(tmpDir(), { store: failing, log: { warn: (line) => lines.push(line) } }), '');
  assert.equal(lines.length, 1);
  assert.ok(!/[0-9a-f]{64}/.test(lines[0]));
});

test('the engine is given the key under the name it takes out of its environment', () => {
  assert.equal(ENV, 'JARVIS_VOICE_UNDO_KEY');
  const engine = fs.readFileSync(path.join(__dirname, '../../jarvis-voice/jarvis_voice/undo.py'), 'utf8');
  assert.ok(engine.includes(`KEY_ENV = "${ENV}"`));
  assert.ok(engine.includes('os.environ.pop(KEY_ENV'));
  const manager = fs.readFileSync(path.join(__dirname, '../../electron/services/voice-beta-manager.js'), 'utf8');
  assert.ok(manager.includes('env[undoKeys.ENV] = undoKey'));
});
