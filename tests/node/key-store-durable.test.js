'use strict';
// Remediation S02, "saved means written": key-store.js writeKeysDurable / writeObjectDurable resolve
// only once the file is on disk, reject with a coded error otherwise, and leave the earlier file
// and value in place. Also the callers that tell the user "saved" (Face Lock, account sign-in).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const store = require('../../electron/services/key-store');

const quiet = { error() {}, warn() {}, log() {} };
const rev = (b) => Buffer.from(Buffer.from(b).reverse());
const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ks-durable-'));

/** Sync fake safeStorage (no async API: the old sync path). */
const syncFake = () => ({
  isEncryptionAvailable: () => true,
  encryptString: (s) => rev(Buffer.from(s, 'utf8')),
  decryptString: (b) => rev(b).toString('utf8'),
});

/** Async fake (Electron 45): `encrypt` can be swapped per test to fail or to be slow. */
const asyncFake = () => {
  const s = {
    encrypt: async (text) => rev(Buffer.from(text, 'utf8')),
    isEncryptionAvailable: () => true,
    isAsyncEncryptionAvailable: async () => true,
    encryptString: (text) => rev(Buffer.from(text, 'utf8')),
    decryptString: (b) => rev(b).toString('utf8'),
    decryptStringAsync: async (b) => ({ shouldReEncrypt: false, result: rev(b).toString('utf8') }),
  };
  s.encryptStringAsync = (text) => s.encrypt(text);
  return s;
};

async function asyncStore() {
  const dir = tmpDir();
  const fake = asyncFake();
  store._setSafeStorageForTest(fake);
  await store.init(dir, { log: quiet });
  return { dir, fake, file: path.join(dir, 'secret_key.json') };
}

test.afterEach(() => store._setSafeStorageForTest(null));

test('resolves only once the file is on disk (async store)', async () => {
  const { file, fake } = await asyncStore();
  fake.encrypt = (text) => new Promise((resolve) => setTimeout(() => resolve(rev(Buffer.from(text, 'utf8'))), 30));
  const done = store.writeKeysDurable(file, { geminiKey: 'AIzaDURABLE' }).then((v) => ({ v, onDisk: fs.existsSync(file) }));
  assert.equal(fs.existsSync(file), false, 'not written yet');
  const { v, onDisk } = await done;
  assert.equal(v, true);
  assert.equal(onDisk, true, 'the promise resolved only after the file existed');
  assert.ok(!fs.readFileSync(file, 'utf8').includes('AIzaDURABLE'));
});

test('encryption rejects: coded error, earlier file untouched, earlier key read back', async () => {
  const { file, fake } = await asyncStore();
  await store.writeKeysDurable(file, { geminiKey: 'AIzaOLD' });
  const before = fs.readFileSync(file, 'utf8');
  fake.encrypt = async () => { throw new Error('keyring locked'); };
  await assert.rejects(store.writeKeysDurable(file, { geminiKey: 'AIzaNEW' }), (e) => e.code === 'encrypt_failed' && !/AIza/.test(e.message));
  assert.equal(fs.readFileSync(file, 'utf8'), before);
  assert.deepEqual(store.readKey(file, ['geminiKey']), { saved: true, value: 'AIzaOLD' });
  assert.equal(await store.flush(file), false);
});

test('encryption rejects in the sync path too (no async API)', async () => {
  const f = path.join(tmpDir(), 'keys.json');
  const fake = syncFake();
  store._setSafeStorageForTest(fake);
  await store.writeKeysDurable(f, { apiKey: 'gsk_OLD' });
  const before = fs.readFileSync(f, 'utf8');
  fake.encryptString = () => { throw new Error('no store'); };
  await assert.rejects(store.writeKeysDurable(f, { apiKey: 'gsk_NEW' }), (e) => e.code === 'encrypt_failed');
  assert.equal(fs.readFileSync(f, 'utf8'), before);
  assert.deepEqual(store.readKey(f, ['apiKey']), { saved: true, value: 'gsk_OLD' });
});

test('disk write fails: write_failed, earlier file untouched, earlier key read back, no temp file left', async (t) => {
  const { file, dir } = await asyncStore();
  await store.writeKeysDurable(file, { geminiKey: 'AIzaOLD' });
  const before = fs.readFileSync(file, 'utf8');
  const realWrite = fs.writeFileSync;
  fs.writeFileSync = (p, ...rest) => {
    if (String(p).startsWith(dir)) { const err = new Error('ENOSPC: no space left on device'); err.code = 'ENOSPC'; throw err; }
    return realWrite(p, ...rest);
  };
  t.after(() => { fs.writeFileSync = realWrite; });
  await assert.rejects(store.writeKeysDurable(file, { geminiKey: 'AIzaNEW' }), (e) => e.code === 'write_failed' && /ENOSPC/.test(e.message));
  fs.writeFileSync = realWrite;
  assert.equal(fs.readFileSync(file, 'utf8'), before);
  assert.deepEqual(store.readKey(file, ['geminiKey']), { saved: true, value: 'AIzaOLD' });
  assert.deepEqual(fs.readdirSync(dir), ['secret_key.json']);
});

test('two saves in a row, the first failing: the first value never reaches the disk', async () => {
  const { file, fake } = await asyncStore();
  await store.writeKeysDurable(file, { geminiKey: 'AIzaOLD' });
  let calls = 0;
  const good = fake.encrypt;
  fake.encrypt = async (text) => { calls += 1; if (calls === 1) throw new Error('first fails'); return good(text); };
  const first = store.writeKeysDurable(file, { geminiKey: 'AIzaFIRST' });
  const second = store.writeKeysDurable(file, { geminiKeyBackup: 'AIzaSECOND' });
  await assert.rejects(first, (e) => e.code === 'encrypt_failed');
  assert.equal(await second, true);
  // A fresh start reads what is on disk: the old primary key and the second save's backup key.
  const dir = path.dirname(file);
  store._setSafeStorageForTest(asyncFake());
  await store.init(dir, { log: quiet });
  assert.deepEqual(store.readKey(file, ['geminiKey']), { saved: true, value: 'AIzaOLD' });
  assert.deepEqual(store.readKey(file, ['geminiKeyBackup']), { saved: true, value: 'AIzaSECOND' });
});

test('quit during a write: flush() waits until the durable write is on disk', async () => {
  const { file, fake } = await asyncStore();
  fake.encrypt = (text) => new Promise((resolve) => setTimeout(() => resolve(rev(Buffer.from(text, 'utf8'))), 40));
  let settled = false;
  const saving = store.writeKeysDurable(file, { geminiKey: 'AIzaQUIT' }).then(() => { settled = true; });
  // Called before the queued write has even started: flush must still wait for it.
  await store.flush();
  assert.equal(settled, true);
  assert.ok(fs.existsSync(file));
  store._setSafeStorageForTest(asyncFake());
  await store.init(path.dirname(file), { log: quiet });
  assert.deepEqual(store.readKey(file, ['geminiKey']), { saved: true, value: 'AIzaQUIT' });
  await saving;
});

test('writeObjectDurable: same promise for whole objects (async and sync)', async () => {
  const { file, fake } = await asyncStore();
  const f = path.join(path.dirname(file), 'account.json');
  assert.equal(await store.writeObjectDurable(f, { refreshToken: 'r1' }), true);
  fake.encrypt = async () => { throw new Error('gone'); };
  await assert.rejects(store.writeObjectDurable(f, { refreshToken: 'r2' }), (e) => e.code === 'encrypt_failed');
  assert.deepEqual(store.readObject(f), { refreshToken: 'r1' });

  store._setSafeStorageForTest(syncFake());
  const g = path.join(tmpDir(), 'facelock.json');
  assert.equal(await store.writeObjectDurable(g, { pin: 'hash' }), true);
  assert.deepEqual(store.readObject(g), { pin: 'hash' });
});

test('regression (audit S02 reproduction, durable API): a failed background encryption is no longer "saved"', async () => {
  // The audit: persist() encrypted in the background and only logged a failure; writeKeys returned
  // true and the caller never learned that no file was written.
  const { file, fake } = await asyncStore();
  fake.encrypt = async () => { throw new Error('encryption failed'); };
  await assert.rejects(store.writeKeysDurable(file, { geminiKey: 'AIzaLOST' }), (e) => e.code === 'encrypt_failed');
  assert.equal(fs.existsSync(file), false);
  assert.deepEqual(store.readKey(file, ['geminiKey']), { saved: false, value: null });
});

test('audit S02 reproduction on the old sync API: writeKeys still answers before the disk (known limit); flush(file) tells the truth', async () => {
  // writeKeys / writeObject keep their sync shape for the callers not moved yet: in async mode
  // `true` means "accepted". A caller that tells the user "saved" must use writeKeysDurable or
  // await flush(file), which reports this failure. Remaining callers: docs/SECURITY_AUDIT.md, S02 limits.
  const { file, fake } = await asyncStore();
  fake.encrypt = async () => { throw new Error('encryption failed'); };
  assert.equal(store.writeKeys(file, { geminiKey: 'AIzaLOST' }), true, 'the gap the durable API closes');
  assert.equal(await store.flush(file), false);
  assert.equal(fs.existsSync(file), false);
  assert.deepEqual(store.readKey(file, ['geminiKey']), { saved: false, value: null }, 'the failed value is not served from memory');
});

test('the old fire-and-forget writeObject never throws an unhandled rejection on a failed write', async () => {
  const { file, fake } = await asyncStore();
  fake.encrypt = async () => { throw new Error('nope'); };
  const unhandled = [];
  const onUnhandled = (r) => unhandled.push(r);
  process.on('unhandledRejection', onUnhandled);
  store.writeObject(file, { token: 't' });
  assert.equal(await store.flush(file), false);
  await new Promise((r) => setTimeout(r, 10));
  process.off('unhandledRejection', onUnhandled);
  assert.deepEqual(unhandled, []);
});

// ── Callers that tell the user "saved" ─────────────────────────────────────

test('Face Lock enrol and PIN change report save_failed when the durable write fails, state unchanged', async () => {
  const { FaceLockManager } = require('../../electron/services/facelock-manager');
  const core = require('../../electron/services/facelock-core');
  const base = Array.from({ length: core.EMBEDDING_DIM }, (_, i) => (i % 7) + 1);
  const templates = [0, 1, 2].map((n) => base.map((v, i) => (i === n ? v + 0.5 : v)));
  let fail = true;
  const written = [];
  const fakeStore = {
    readObject: () => null,
    writeObject: () => { throw new Error('sync write must not be used'); },
    writeObjectDurable: async (_f, value) => { if (fail) { const e = new Error('disk full'); e.code = 'write_failed'; throw e; } written.push(value); return true; },
    encryptionAvailable: () => true,
    storageBackend: () => '',
  };
  const mgr = new FaceLockManager({ userDataDir: tmpDir(), store: fakeStore, platform: 'win32' });
  const origError = console.error;
  console.error = () => {};
  try {
    const bad = await mgr.enroll({ templates, pin: '482915' });
    assert.deepEqual(bad, { ok: false, reason: 'save_failed' });
    assert.equal(mgr.isEnabled(), false);
    fail = false;
    const ok = await mgr.enroll({ templates, pin: '482915' });
    assert.equal(ok.ok, true);
    assert.equal(written.length, 1);
    // PIN change: needs a ticket from a verify first.
    const v = mgr.verifyPin({ pin: '482915', purpose: 'manage' });
    fail = true;
    const pinBefore = mgr.state.pin;
    assert.deepEqual(await mgr.changePin({ pin: '583926', ticket: v.ticket }), { ok: false, reason: 'save_failed' });
    assert.deepEqual(mgr.state.pin, pinBefore);
  } finally {
    console.error = origError;
  }
});

test('account sign-in says when the session could not be saved (still signed in for this run)', async (t) => {
  const { createCloudAccount } = require('../../electron/services/cloud-account');
  const dir = tmpDir();
  const configFile = path.join(dir, 'cloud.json');
  fs.writeFileSync(configFile, JSON.stringify({ supabaseUrl: 'https://abcdef.supabase.co/', publishableKey: 'sb_publishable_x' }));
  const sessionFile = path.join(dir, 'profile', 'account.json');
  const part = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const access = `${part({ alg: 'HS256' })}.${part({ sub: 'u1', email: 'me@x.com', exp: Math.floor(Date.now() / 1000) + 3600 })}.sig`;
  const original = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ access_token: access, refresh_token: 'r1', user: { id: 'u1', email: 'me@x.com' } }) });
  t.after(() => { globalThis.fetch = original; });
  let code = 'secure_storage_unprotected';
  const keyStore = {
    readObject: () => null,
    writeObject: () => {},
    writeObjectDurable: async () => { if (code) { const e = new Error('no'); e.code = code; throw e; } return true; },
  };
  const account = createCloudAccount({ configFile, sessionFile, keyStore, log: quiet });
  const weak = await account.signIn({ email: 'me@x.com', password: 'secret123' });
  assert.equal(weak.ok, true);
  assert.equal(weak.signedIn, true);
  assert.equal(weak.sessionSaved, false);
  assert.equal(weak.code, 'secure_storage_unprotected');
  assert.match(weak.message, /keyring/i);
  code = 'write_failed';
  const failed = await account.signIn({ email: 'me@x.com', password: 'secret123' });
  assert.equal(failed.sessionSaved, false);
  assert.doesNotMatch(failed.message, /keyring/i);
  code = null;
  const good = await account.signIn({ email: 'me@x.com', password: 'secret123' });
  assert.equal(good.ok, true);
  assert.equal(good.sessionSaved, undefined);
});

// ── Callers moved after the independent check (19 Dec): no "saved" before the file is on disk ──

test('Chrome pairing: no code is shown when the secret could not be written', async () => {
  const { createChromeControl } = require('../../electron/services/chrome-control');
  const dir = tmpDir();
  let code = 'encrypt_failed';
  const writes = [];
  const keyStore = {
    readKey: () => ({ saved: false, value: null }),
    writeKeys: () => { throw new Error('the durable call must be used'); },
    writeKeysDurable: async (f, fields) => { writes.push(fields); if (code) { const e = new Error('no'); e.code = code; throw e; } return true; },
  };
  const control = createChromeControl({ userDataDir: dir, keyStore, isLocked: () => false, emit: () => {}, recordRisk: () => {}, log: { warn() {} } });
  try {
    await control.setEnabled(true);
    const failed = await control.pair();
    assert.equal(failed.ok, false);
    assert.equal(failed.code, 'not_saved');
    assert.doesNotMatch(JSON.stringify(failed), /JARVIS-/, 'no pairing code that would not work');
    code = 'secure_storage_unprotected';
    assert.equal((await control.pair()).code, 'secure_storage_unavailable', 'a weak store gets the "cannot store it safely" text');
    assert.equal(writes.length, 2);
  } finally {
    await control.shutdown();
  }
});

test('Home Assistant and mail IPC: a failed write answers write_failed, not saved', async (t) => {
  const { handlers, invoke } = require('./_ipc-electron-stub');
  const { registerHome } = require('../../electron/main/ipc/home-handlers');
  const { registerMailCalendar } = require('../../electron/main/ipc/mail-calendar-handlers');
  const { dir, fake } = await asyncStore();
  fake.encrypt = async () => { throw new Error('keyring locked'); };
  const win = { isDestroyed: () => false, webContents: { send() {} } };
  registerHome({ userDataDir: dir, keyStore: store, isLocked: () => false, askUser: async () => false, getWindow: () => win, fetchImpl: async () => new Response('[]', { status: 200 }), log: quiet });
  const home = await invoke('home:set-connection', { url: 'http://192.168.1.20:8123', token: 'abc.def' });
  assert.equal(home.ok, false);
  assert.equal(home.code, 'write_failed'); // the service's own coded answer (durable-save.js)
  assert.equal(fs.existsSync(path.join(dir, 'home-assistant.json')), false);

  registerMailCalendar({ userDataDir: dir, keyStore: store, openBrowser: async () => {}, isLocked: () => false, getWindow: () => win, startWatch: false, log: quiet });
  const mail = await invoke('mail-calendar:set-client', { provider: 'microsoft', clientId: '0123abcd-1234-5678-9abc-def012345678' });
  assert.equal(mail.ok, false);
  assert.equal(mail.code, 'write_failed');

  // Once the store works again the same calls answer as before.
  fake.encrypt = async (text) => rev(Buffer.from(text, 'utf8'));
  assert.equal((await invoke('home:set-connection', { url: 'http://192.168.1.20:8123', token: 'abc.def' })).ok, true);
  assert.equal(fs.existsSync(path.join(dir, 'home-assistant.json')), true);
  assert.equal((await invoke('mail-calendar:set-client', { provider: 'microsoft', clientId: '0123abcd-1234-5678-9abc-def012345678' })).ok, true);
  t.after(() => { for (const ch of [...handlers.keys()]) if (ch.startsWith('home:') || ch.startsWith('mail-calendar:')) handlers.delete(ch); });
});

test('connectors IPC: add answers failed when the token never reached the disk', async () => {
  const { registerConnectors } = require('../../electron/main/ipc/connectors-handlers');
  const { dir, fake } = await asyncStore();
  const handlers = new Map();
  const ipcMain = { handle: (ch, fn) => handlers.set(ch, fn) };
  const service = {
    add: async () => { store.writeObject(path.join(dir, 'connectors-secrets.json'), { secrets: { abc123: { token: 't' } } }); return { ok: true, id: 'abc123' }; },
    remove: () => ({ ok: true }),
    list: () => [], busyNow: () => false, shutdown() {},
  };
  registerConnectors({ userDataDir: dir, keyStore: store, isLocked: () => false, ipcMain, service, log: quiet });
  fake.encrypt = async () => { throw new Error('nope'); };
  const draft = { kind: 'remote', name: 'x', url: 'https://example.com/mcp' };
  const failed = await handlers.get('connectors:add')({}, { draft });
  assert.equal(failed.ok, false);
  assert.equal(failed.code, 'failed');
  fake.encrypt = async (text) => rev(Buffer.from(text, 'utf8'));
  assert.equal((await handlers.get('connectors:add')({}, { draft })).ok, true);
});
