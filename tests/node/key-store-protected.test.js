'use strict';
// Remediation S01, "no secret through a weak store": key-store.js protectedStorage() combines
// Electron's answer with the platform probe (secretsStatus). On Linux a secret is refused with
// `secure_storage_unprotected` unless a real keyring backs the store; files a weak store wrote
// earlier still open, are reported, and are encrypted again at the next good save.
// The Linux store is a fake here: real keyring behaviour needs the office Ubuntu PC.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const store = require('../../electron/services/key-store');

const quiet = { error() {}, warn() {}, log() {} };
const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ks-protected-'));
const rev = (b) => Buffer.from(Buffer.from(b).reverse());

/**
 * A Linux-like safeStorage. Like Chromium, blobs of the fixed-password fallback ('basic_text')
 * start with 'v10' and keyring blobs with 'v11'; both decrypt with either backend here (a real
 * keyring store still opens v10 blobs with the fixed password).
 * `backend` may be changed during a test; `noBackendCall` = no getSelectedStorageBackend at all.
 */
function linuxFake({ backend = 'gnome_libsecret', available = true, withAsync = false, noBackendCall = false } = {}) {
  const s = {
    backend,
    available,
    isEncryptionAvailable: () => s.available,
    encryptString: (text) => Buffer.concat([Buffer.from(s.backend === 'basic_text' ? 'v10' : 'v11'), rev(Buffer.from(text, 'utf8'))]),
    decryptString: (b) => rev(Buffer.from(b).subarray(3)).toString('utf8'),
  };
  if (!noBackendCall) s.getSelectedStorageBackend = () => s.backend;
  if (withAsync) {
    s.isAsyncEncryptionAvailable = async () => s.available;
    s.encryptStringAsync = async (text) => s.encryptString(text);
    s.decryptStringAsync = async (b) => ({ shouldReEncrypt: false, result: s.decryptString(b) });
  }
  return s;
}
const prefixOf = (file) => Buffer.from(JSON.parse(fs.readFileSync(file, 'utf8')).data, 'base64').subarray(0, 3).toString('latin1');

test.afterEach(() => store._setSafeStorageForTest(null));

test('regression (audit S01 reproduction): basic_text no longer saves keys', async () => {
  // The audit: on Linux with no keyring Electron says encryption is available and uses
  // 'basic_text'; writeKeys and writeObject then saved the key under the fixed password.
  store._setSafeStorageForTest(linuxFake({ backend: 'basic_text' }), { os: 'linux' });
  const f = path.join(tmpDir(), 'secret_key.json');
  assert.throws(() => store.writeKeys(f, { geminiKey: 'AIzaWEAK' }), (e) => e.code === 'secure_storage_unprotected');
  assert.throws(() => store.writeObject(f, { refreshToken: 'r1' }), (e) => e.code === 'secure_storage_unprotected');
  await assert.rejects(store.writeKeysDurable(f, { geminiKey: 'AIzaWEAK' }), (e) => e.code === 'secure_storage_unprotected');
  await assert.rejects(store.writeObjectDurable(f, { keys: { groq: 'gsk_1' } }), (e) => e.code === 'secure_storage_unprotected');
  assert.equal(fs.existsSync(f), false);
  assert.deepEqual(store.protectedStorage(), { available: true, backend: 'basic_text', protected: false });
});

test('no keyring at all (encryption unavailable): refused as before, no file', async () => {
  store._setSafeStorageForTest(linuxFake({ available: false, backend: '' }), { os: 'linux' });
  const f = path.join(tmpDir(), 'secret_key.json');
  assert.throws(() => store.writeKeys(f, { geminiKey: 'AIzaX' }), (e) => e.code === 'secure_storage_unavailable');
  await assert.rejects(store.writeKeysDurable(f, { geminiKey: 'AIzaX' }), (e) => e.code === 'secure_storage_unavailable');
  await assert.rejects(store.writeObjectDurable(f, { token: 't' }), (e) => e.code === 'secure_storage_unavailable');
  assert.equal(fs.existsSync(f), false);
});

for (const [label, backend] of [['unknown backend', 'unknown'], ['empty backend', ''], ['no backend call at all', null]]) {
  test(`${label}: counts as unprotected`, async () => {
    store._setSafeStorageForTest(linuxFake(backend === null ? { noBackendCall: true } : { backend }), { os: 'linux' });
    const f = path.join(tmpDir(), 'secret_key.json');
    assert.equal(store.protectedStorage().protected, false);
    assert.throws(() => store.writeKeys(f, { apiKey: 'sk-1' }), (e) => e.code === 'secure_storage_unprotected');
    await assert.rejects(store.writeKeysDurable(f, { apiKey: 'sk-1' }), (e) => e.code === 'secure_storage_unprotected');
    assert.equal(fs.existsSync(f), false);
  });
}

test('a real keyring backend saves; data with no secret is still written through a weak store', async () => {
  store._setSafeStorageForTest(linuxFake({ backend: 'kwallet6' }), { os: 'linux' });
  const f = path.join(tmpDir(), 'secret_key.json');
  assert.equal(await store.writeKeysDurable(f, { geminiKey: 'AIzaGOOD' }), true);
  assert.equal(prefixOf(f), 'v11');
  assert.deepEqual(store.readKey(f, ['geminiKey']), { saved: true, value: 'AIzaGOOD' });

  store._setSafeStorageForTest(linuxFake({ backend: 'basic_text' }), { os: 'linux' });
  const auth = path.join(tmpDir(), 'auth.json');
  store.writeObject(auth, { email: 'a@local', approved: true, authenticatedAt: 1, local: true });
  assert.equal(store.readObject(auth).email, 'a@local');
  assert.deepEqual(store.status().weakFiles, [], 'a file with no secret is not reported as a weak key file');
});

test('Windows and macOS need no backend name', () => {
  for (const sys of ['windows', 'macos']) {
    store._setSafeStorageForTest(linuxFake({ noBackendCall: true }), { os: sys });
    const f = path.join(tmpDir(), 'k.json');
    assert.equal(store.protectedStorage().protected, true, sys);
    assert.equal(store.writeKeys(f, { apiKey: 'sk-1' }), true);
  }
});

test('store that disappears after start: the next save is refused, the earlier key stays', async () => {
  const fake = linuxFake({ backend: 'gnome_libsecret', withAsync: true });
  store._setSafeStorageForTest(fake, { os: 'linux' });
  const dir = tmpDir();
  await store.init(dir, { log: quiet });
  const f = path.join(dir, 'secret_key.json');
  await store.writeKeysDurable(f, { geminiKey: 'AIzaOLD' });
  const before = fs.readFileSync(f, 'utf8');
  fake.backend = 'basic_text'; // the keyring went away; Chromium would now use its fixed password
  await assert.rejects(store.writeKeysDurable(f, { geminiKey: 'AIzaNEW' }), (e) => e.code === 'secure_storage_unprotected');
  assert.equal(fs.readFileSync(f, 'utf8'), before);
  assert.deepEqual(store.readKey(f, ['geminiKey']), { saved: true, value: 'AIzaOLD' });
  // And when the store stops answering altogether, encryption itself fails: coded, file kept.
  fake.backend = 'gnome_libsecret';
  fake.encryptStringAsync = async () => { throw new Error('keyring daemon gone'); };
  await assert.rejects(store.writeKeysDurable(f, { geminiKey: 'AIzaNEW' }), (e) => e.code === 'encrypt_failed');
  assert.equal(fs.readFileSync(f, 'utf8'), before);
});

test('weak then good: a basic_text file still opens, is reported, and is encrypted again on the next good save', async () => {
  const dir = tmpDir();
  const f = path.join(dir, 'secret_key.json');
  // Written by an older build through basic_text (v10 blob).
  const weakFake = linuxFake({ backend: 'basic_text' });
  fs.writeFileSync(f, JSON.stringify({ enc: store.ENC_MARK, data: weakFake.encryptString(JSON.stringify({ geminiKey: 'AIzaWEAKFILE' })).toString('base64') }));
  assert.equal(prefixOf(f), 'v10');

  // Still on the weak store: readable (nobody is locked out), reported, and a new save is refused.
  store._setSafeStorageForTest(weakFake, { os: 'linux' });
  assert.deepEqual(store.readKey(f, ['geminiKey']), { saved: true, value: 'AIzaWEAKFILE' });
  assert.deepEqual(store.status().weakFiles, ['secret_key.json']);
  assert.equal(store.status().protected, false);
  assert.throws(() => store.writeKeys(f, { geminiKeyBackup: 'AIzaB' }), (e) => e.code === 'secure_storage_unprotected');

  // A keyring is set up: the file still opens and is still listed until it is written again.
  const good = linuxFake({ backend: 'gnome_libsecret' });
  store._setSafeStorageForTest(good, { os: 'linux' });
  assert.deepEqual(store.readKey(f, ['geminiKey']), { saved: true, value: 'AIzaWEAKFILE' });
  assert.deepEqual(store.status().weakFiles, ['secret_key.json']);
  assert.equal(await store.writeKeysDurable(f, { geminiKeyBackup: 'AIzaB' }), true);
  assert.equal(prefixOf(f), 'v11');
  assert.deepEqual(store.status().weakFiles, []);
  assert.deepEqual(store.readKey(f, ['geminiKey']), { saved: true, value: 'AIzaWEAKFILE' });
});

test('weak then good (async start-up): init encrypts a basic_text file again once a keyring answers', async () => {
  const dir = tmpDir();
  const f = path.join(dir, 'secret_key.json');
  const weakFake = linuxFake({ backend: 'basic_text' });
  fs.writeFileSync(f, JSON.stringify({ enc: store.ENC_MARK, data: weakFake.encryptString(JSON.stringify({ geminiKey: 'AIzaW' })).toString('base64') }));

  const warnings = [];
  store._setSafeStorageForTest(linuxFake({ backend: 'basic_text', withAsync: true }), { os: 'linux' });
  await store.init(dir, { log: { ...quiet, warn: (m) => warnings.push(m) } });
  assert.ok(warnings.some((w) => /without a keyring/.test(w)), 'start-up says to set up a keyring');
  await store.flush();
  assert.equal(prefixOf(f), 'v10', 'not written again through the weak store');

  store._setSafeStorageForTest(linuxFake({ backend: 'gnome_libsecret', withAsync: true }), { os: 'linux' });
  await store.init(dir, { log: quiet });
  await store.flush();
  assert.equal(prefixOf(f), 'v11');
  assert.deepEqual(store.status().weakFiles, []);
  assert.deepEqual(store.readKey(f, ['geminiKey']), { saved: true, value: 'AIzaW' });
});

test('session-only keys: refused by a weak store, kept in memory for this run, never on disk', async () => {
  store._setSafeStorageForTest(linuxFake({ backend: 'basic_text' }), { os: 'linux' });
  const f = path.join(tmpDir(), 'secret_key.json');
  await assert.rejects(
    store.writeKeysDurable(f, { geminiKey: 'AIzaSESSION' }, { sessionOnlyWhenUnprotected: true }),
    (e) => e.code === 'secure_storage_unprotected' && e.sessionOnly === true,
  );
  assert.equal(fs.existsSync(f), false);
  assert.deepEqual(store.readKey(f, ['geminiKey']), { saved: true, value: 'AIzaSESSION' });
  assert.deepEqual(store.status().sessionOnlyFiles, ['secret_key.json']);
  // Without the option nothing is kept.
  const g = path.join(tmpDir(), 'other.json');
  await assert.rejects(store.writeKeysDurable(g, { apiKey: 'sk-x' }), (e) => e.code === 'secure_storage_unprotected' && !e.sessionOnly);
  assert.deepEqual(store.readKey(g, ['apiKey']), { saved: false, value: null });
});

test('a legacy plain-text file on a weak store: still opens, never in plain text again, encrypted properly on a keyring', () => {
  const f = path.join(tmpDir(), 'keys.json');
  fs.writeFileSync(f, JSON.stringify({ apiKey: 'gsk_legacy' }));
  store._setSafeStorageForTest(linuxFake({ backend: 'basic_text' }), { os: 'linux' });
  assert.deepEqual(store.readKey(f, ['apiKey']), { saved: true, value: 'gsk_legacy' });
  // The same secret, already readable as plain text, moves into the envelope (adds nothing,
  // exposes less); the file is then listed as weak so the user is told to set up a keyring.
  assert.equal(prefixOf(f), 'v10');
  assert.deepEqual(store.status().weakFiles, ['keys.json']);
  assert.throws(() => store.writeKeys(f, { apiKey: 'gsk_new' }), (e) => e.code === 'secure_storage_unprotected');
  store._setSafeStorageForTest(linuxFake({ backend: 'gnome_libsecret' }), { os: 'linux' });
  assert.deepEqual(store.readKey(f, ['apiKey']), { saved: true, value: 'gsk_legacy' });
  assert.equal(store.writeKeys(f, { apiKey: 'gsk_legacy' }), true);
  assert.equal(prefixOf(f), 'v11');
});

// ── Independent check, 19 Dec: writes through a weak store that expose nothing new ────────────
const weakEnvelope = (f, obj) => fs.writeFileSync(f, JSON.stringify({ enc: store.ENC_MARK, data: linuxFake({ backend: 'basic_text' }).encryptString(JSON.stringify(obj)).toString('base64') }));

test('weak store: clearing one of two keys rewrites the file without it, and it stays gone after a restart', async () => {
  const f = path.join(tmpDir(), 'secret_key.json');
  weakEnvelope(f, { geminiKey: 'AIzaA', geminiKeyBackup: 'AIzaB' });
  store._setSafeStorageForTest(linuxFake({ backend: 'basic_text' }), { os: 'linux' });
  assert.equal(await store.writeKeysDurable(f, { geminiKey: '' }, { sessionOnlyWhenUnprotected: true }), true);
  assert.deepEqual(store.status().sessionOnlyFiles, [], 'a removal is not a session-only key');
  assert.deepEqual(store.readKey(f, ['geminiKey']), { saved: true, value: null });
  store._setSafeStorageForTest(linuxFake({ backend: 'basic_text' }), { os: 'linux' }); // restart
  assert.deepEqual(store.readKey(f, ['geminiKey']), { saved: true, value: null });
  assert.deepEqual(store.readKey(f, ['geminiKeyBackup']), { saved: true, value: 'AIzaB' });
  const onDisk = JSON.parse(linuxFake().decryptString(Buffer.from(JSON.parse(fs.readFileSync(f, 'utf8')).data, 'base64')));
  assert.equal(onDisk.geminiKey, '', 'the cleared key is gone from the file itself');
});

test('weak store, async start-up: clearing a key goes through persist too', async () => {
  const dir = tmpDir();
  const f = path.join(dir, 'secret_key.json');
  weakEnvelope(f, { geminiKey: 'AIzaA', geminiKeyBackup: 'AIzaB' });
  store._setSafeStorageForTest(linuxFake({ backend: 'basic_text', withAsync: true }), { os: 'linux' });
  await store.init(dir, { log: quiet });
  assert.equal(await store.writeKeysDurable(f, { geminiKeyBackup: '' }), true);
  store._setSafeStorageForTest(linuxFake({ backend: 'basic_text' }), { os: 'linux' }); // restart
  assert.deepEqual(store.readKey(f, ['geminiKeyBackup']), { saved: true, value: null });
  assert.deepEqual(store.readKey(f, ['geminiKey']), { saved: true, value: 'AIzaA' });
});

test('weak store: a setting that is not secret can still be changed in a file that holds keys; a new or changed key cannot', () => {
  const f = path.join(tmpDir(), 'voice_beta.json');
  weakEnvelope(f, { version: 1, keys: { groq: 'gsk_1', openai: 'sk-2' }, askBeforeIrreversible: false });
  store._setSafeStorageForTest(linuxFake({ backend: 'basic_text' }), { os: 'linux' });
  const cur = store.readObject(f);
  store.writeObject(f, { ...cur, askBeforeIrreversible: true });
  assert.equal(store.readObject(f).askBeforeIrreversible, true);
  store.writeObject(f, { ...store.readObject(f), keys: { groq: 'gsk_1', openai: '' } }); // remove one key
  assert.deepEqual(store.readObject(f).keys, { groq: 'gsk_1', openai: '' });
  assert.deepEqual(store.status().weakFiles, ['voice_beta.json'], 'still listed: the keyring advice stays');
  const before = fs.readFileSync(f, 'utf8');
  for (const keys of [{ groq: 'gsk_CHANGED', openai: '' }, { groq: 'gsk_1', openai: 'sk-NEW' }, { groq: 'gsk_1', moved: { openai: 'gsk_1' } }]) {
    assert.throws(() => store.writeObject(f, { ...cur, keys }), (e) => e.code === 'secure_storage_unprotected', JSON.stringify(keys));
  }
  assert.equal(fs.readFileSync(f, 'utf8'), before);
});

test('weak store never rewrites a file a keyring encrypted (no downgrade), even for a setting that is not secret', async () => {
  const f = path.join(tmpDir(), 'voice_beta.json');
  const fake = linuxFake({ backend: 'gnome_libsecret' });
  store._setSafeStorageForTest(fake, { os: 'linux' });
  store.writeObject(f, { keys: { groq: 'gsk_1' }, askBeforeIrreversible: false });
  assert.equal(prefixOf(f), 'v11');
  const before = fs.readFileSync(f, 'utf8');
  fake.backend = 'basic_text'; // keyring gone
  assert.throws(() => store.writeObject(f, { keys: { groq: 'gsk_1' }, askBeforeIrreversible: true }), (e) => e.code === 'secure_storage_unprotected');
  await assert.rejects(store.writeObjectDurable(f, { keys: { groq: 'gsk_1' }, askBeforeIrreversible: true }), (e) => e.code === 'secure_storage_unprotected');
  assert.equal(fs.readFileSync(f, 'utf8'), before);
});

test('keyring named but the blob comes from the fixed-password fallback (v10): the secret is refused, nothing written', async () => {
  const f = path.join(tmpDir(), 'secret_key.json');
  const fake = linuxFake({ backend: 'gnome_libsecret', withAsync: true });
  fake.encryptString = (text) => Buffer.concat([Buffer.from('v10'), rev(Buffer.from(text, 'utf8'))]);
  store._setSafeStorageForTest(fake, { os: 'linux' });
  assert.equal(store.protectedStorage().protected, true, 'the backend name alone says keyring');
  assert.throws(() => store.writeKeys(f, { geminiKey: 'AIzaX' }), (e) => e.code === 'secure_storage_unprotected');
  await assert.rejects(store.writeKeysDurable(f, { geminiKey: 'AIzaX' }, { sessionOnlyWhenUnprotected: true }), (e) => e.code === 'secure_storage_unprotected' && e.sessionOnly === true);
  assert.equal(fs.existsSync(f), false);
  assert.deepEqual(store.readKey(f, ['geminiKey']), { saved: true, value: 'AIzaX' }, 'kept for this run only');
  assert.deepEqual(store.status().weakFiles, []);

  // Async path (persist), same answer.
  const dir = tmpDir();
  store._setSafeStorageForTest(fake, { os: 'linux' });
  await store.init(dir, { log: quiet });
  const g = path.join(dir, 'secret_key.json');
  await assert.rejects(store.writeKeysDurable(g, { geminiKey: 'AIzaY' }), (e) => e.code === 'secure_storage_unprotected');
  assert.equal(fs.existsSync(g), false);
  assert.deepEqual(store.readKey(g, ['geminiKey']), { saved: false, value: null });
  // Data with no secret is not affected.
  assert.equal(await store.writeObjectDurable(path.join(dir, 'auth.json'), { email: 'a@local' }), true);
});
