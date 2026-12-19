'use strict';
// Remediation S02 and S01 leftovers (wave 2): the services that keep a secret (connectors, mail and
// calendar, smart home, Chrome pairing, the People vault) now wait for the key store's durable
// write, so "saved" means on disk, and answer a coded error the page can show. Also the account's
// `sessionSaved: false` in its status, and the `keys:store-status` answer (weak files, names only).
// The secret store is a fake (async Electron 45 shape, or a Linux-like one): no real keyring here.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const store = require('../../electron/services/key-store');
const { saveObject, storeCode, STORE_CODES } = require('../../electron/services/durable-save');

const quiet = { error() {}, warn() {}, log() {}, info() {} };
const rev = (b) => Buffer.from(Buffer.from(b).reverse());
const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ks-callers-'));

/** Async fake (Electron 45): `encrypt` can be swapped per test to fail. */
function asyncFake() {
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
}
async function asyncStore() {
  const dir = tmpDir();
  const fake = asyncFake();
  store._setSafeStorageForTest(fake);
  await store.init(dir, { log: quiet });
  return { dir, fake };
}
const failEncrypt = (fake) => { fake.encrypt = async () => { throw new Error('keyring locked'); }; };
const healEncrypt = (fake) => { fake.encrypt = async (text) => rev(Buffer.from(text, 'utf8')); };

/** A Linux-like store (Chromium: fixed-password blobs start 'v10', keyring blobs 'v11'). */
function linuxFake(backend) {
  const s = {
    backend,
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => s.backend,
    encryptString: (text) => Buffer.concat([Buffer.from(s.backend === 'basic_text' ? 'v10' : 'v11'), rev(Buffer.from(text, 'utf8'))]),
    decryptString: (b) => rev(Buffer.from(b).subarray(3)).toString('utf8'),
  };
  return s;
}

test.afterEach(() => store._setSafeStorageForTest(null));

// ── durable-save.js ──

test('saveObject: resolves ok only once the file is on disk', async () => {
  const { dir, fake } = await asyncStore();
  const f = path.join(dir, 'home-assistant.json');
  fake.encrypt = (text) => new Promise((r) => setTimeout(() => r(rev(Buffer.from(text, 'utf8'))), 25));
  const done = saveObject(store, f, { token: 't1' }).then((out) => ({ out, onDisk: fs.existsSync(f) }));
  assert.equal(fs.existsSync(f), false);
  const { out, onDisk } = await done;
  assert.deepEqual(out, { ok: true });
  assert.equal(onDisk, true);
});

test('saveObject: a failed encryption or write is write_failed, the earlier file stays', async () => {
  const { dir, fake } = await asyncStore();
  const f = path.join(dir, 'mail-google.json');
  assert.equal((await saveObject(store, f, { refreshToken: 'old' })).ok, true);
  const before = fs.readFileSync(f, 'utf8');
  failEncrypt(fake);
  const out = await saveObject(store, f, { refreshToken: 'new' });
  assert.equal(out.ok, false);
  assert.equal(out.code, 'write_failed');
  assert.ok(out.message && !out.message.includes('new'), 'the message never carries the value');
  assert.equal(fs.readFileSync(f, 'utf8'), before);
  assert.equal(store.readObject(f).refreshToken, 'old');
});

test('saveObject: weak Linux store refuses a secret (secure_storage_unprotected); no encryption is secure_storage_unavailable', async () => {
  store._setSafeStorageForTest(linuxFake('basic_text'), { os: 'linux' });
  const f = path.join(tmpDir(), 'connectors-secrets.json');
  const weak = await saveObject(store, f, { secrets: { abc123: { token: 't' } } });
  assert.equal(weak.code, 'secure_storage_unprotected');
  assert.equal(fs.existsSync(f), false);
  store._setSafeStorageForTest({ isEncryptionAvailable: () => false, encryptString() { throw new Error('no'); }, decryptString() { throw new Error('no'); } });
  assert.equal((await saveObject(store, f, { token: 't' })).code, 'secure_storage_unavailable');
  assert.equal(fs.existsSync(f), false);
});

test('saveObject: a store without the durable call falls back to writeObject + flush(file)', async () => {
  const written = [];
  let flushed = true;
  const fake = { writeObject: (f, d) => written.push(d), flush: async () => flushed };
  assert.deepEqual(await saveObject(fake, 'x.json', { a: 1 }), { ok: true });
  flushed = false;
  assert.equal((await saveObject(fake, 'x.json', { a: 2 })).code, 'write_failed');
  const throwing = { writeObject: () => { throw Object.assign(new Error('unreadable'), { code: 'key_file_unreadable' }); } };
  assert.equal((await saveObject(throwing, 'x.json', {})).code, 'key_file_unreadable');
  assert.equal(written.length, 2);
  assert.equal(storeCode({ code: 'encrypt_failed' }), 'write_failed');
  assert.deepEqual(STORE_CODES, ['secure_storage_unavailable', 'secure_storage_unprotected', 'key_file_unreadable', 'write_failed']);
});

// ── connectors ──

function connectors(dir, extra = {}) {
  const { createConnectors } = require('../../electron/services/mcp/connectors');
  return createConnectors({
    userDataDir: dir,
    keyStore: store,
    isLocked: () => false,
    emit() {},
    recordRisk() {},
    fetchImpl: async () => { throw new Error('offline in tests'); },
    log: quiet,
    ...extra,
  });
}
const remote = (name, token) => ({ kind: 'remote', name, url: 'https://mcp.example.test/mcp', token, tokenHeader: '', policy: 'ask' });

test('connectors: a token that does not reach the disk adds no connector (coded answer)', async () => {
  const { dir, fake } = await asyncStore();
  const svc = connectors(dir);
  failEncrypt(fake);
  const r = await svc.add(remote('R', 'tok-1'));
  assert.equal(r.ok, false);
  assert.equal(r.code, 'write_failed');
  assert.equal(svc.list().connectors.length, 0);
  assert.equal(fs.existsSync(path.join(dir, 'connectors-secrets.json')), false);
  healEncrypt(fake);
  const ok = await svc.add(remote('R', 'tok-1'));
  assert.equal(ok.ok, true, JSON.stringify(ok));
  assert.equal(svc.list().connectors.length, 1);
  assert.equal(store.readObject(path.join(dir, 'connectors-secrets.json')).secrets[ok.connector.id].token, 'tok-1');
});

test('connectors: a weak Linux store refuses the token with secure_storage_unprotected', async () => {
  store._setSafeStorageForTest(linuxFake('basic_text'), { os: 'linux' });
  const dir = tmpDir();
  const r = await connectors(dir).add(remote('R', 'tok-1'));
  assert.equal(r.code, 'secure_storage_unprotected');
  assert.match(r.message, /keyring/);
  assert.equal(connectors(dir).list().connectors.length, 0);
});

test('connectors: two quick adds keep both tokens (changes run one after the other)', async () => {
  const { dir } = await asyncStore();
  const svc = connectors(dir);
  const [a, b] = await Promise.all([svc.add(remote('A', 'tok-a')), svc.add(remote('B', 'tok-b'))]);
  assert.equal(a.ok && b.ok, true);
  const secrets = store.readObject(path.join(dir, 'connectors-secrets.json')).secrets;
  assert.equal(secrets[a.connector.id].token, 'tok-a');
  assert.equal(secrets[b.connector.id].token, 'tok-b');
  assert.equal(svc.list().connectors.length, 2);
});

test('connectors: remove stops it at once; a token left on disk is said (secret_not_removed), not "removed"', async () => {
  const { dir, fake } = await asyncStore();
  const svc = connectors(dir);
  const added = await svc.add(remote('R', 'tok-1'));
  failEncrypt(fake);
  const r = await svc.remove(added.connector.id);
  assert.equal(r.ok, false);
  assert.equal(r.code, 'secret_not_removed');
  assert.equal(r.removed, true);
  assert.equal(r.storeCode, 'write_failed');
  assert.equal(svc.list().connectors.length, 0, 'the connector is gone from the list either way');
  healEncrypt(fake);
  assert.equal((await svc.remove(added.connector.id)).code, 'not_found');
});

// ── smart home ──

test('smart home: save, allowlist and forget wait for the disk and answer the store code', async () => {
  const { dir, fake } = await asyncStore();
  const { createHomeAssistant } = require('../../electron/services/home-assistant');
  const svc = createHomeAssistant({ userDataDir: dir, keyStore: store, log: quiet });
  failEncrypt(fake);
  const r = await svc.setConnection({ url: 'http://192.168.1.20:8123', token: 'abc.def' });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'write_failed');
  assert.match(r.message, /could not be written/);
  assert.equal(svc.status().configured, false);
  healEncrypt(fake);
  const ok = await svc.setConnection({ url: 'http://192.168.1.20:8123', token: 'abc.def' });
  assert.equal(ok.ok, true);
  assert.equal(svc.status().configured, true);
  failEncrypt(fake);
  assert.equal((await svc.setAllow({ domains: { light: 'control' } })).code, 'write_failed');
  const forgot = await svc.forget();
  assert.equal(forgot.code, 'write_failed', 'forget does not say done while the token is still on disk');
  assert.equal(store.readObject(path.join(dir, 'home-assistant.json')).token, 'abc.def');
});

test('smart home: a weak Linux store refuses the token (secure_storage_unprotected, with a message)', async () => {
  store._setSafeStorageForTest(linuxFake('basic_text'), { os: 'linux' });
  const { createHomeAssistant, MESSAGES } = require('../../electron/services/home-assistant');
  const svc = createHomeAssistant({ userDataDir: tmpDir(), keyStore: store, log: quiet });
  const r = await svc.setConnection({ url: 'http://192.168.1.20:8123', token: 'abc.def' });
  assert.equal(r.code, 'secure_storage_unprotected');
  assert.equal(r.message, MESSAGES.secure_storage_unprotected);
});

// ── mail and calendar ──

function mail(dir) {
  const { createMailCalendar } = require('../../electron/services/mail-calendar');
  return createMailCalendar({
    userDataDir: dir,
    keyStore: store,
    openBrowser: async () => {},
    resultPage: () => '<p></p>',
    isLocked: () => false,
    emit() {},
    fetchImpl: async () => new Response('{}', { status: 200 }),
    log: quiet,
  });
}
const MS_ID = '0123abcd-1234-5678-9abc-def012345678';

test('mail: the client and disconnect wait for the disk; a failure keeps the earlier file', async () => {
  const { dir, fake } = await asyncStore();
  const svc = mail(dir);
  failEncrypt(fake);
  const r = await svc.setClient('microsoft', { clientId: MS_ID });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'write_failed');
  assert.equal(fs.existsSync(path.join(dir, 'mail-microsoft.json')), false);
  healEncrypt(fake);
  assert.equal((await svc.setClient('microsoft', { clientId: MS_ID })).ok, true);
  // A stored sign-in, then a disconnect whose write fails: it is not reported as done.
  const file = path.join(dir, 'mail-microsoft.json');
  await store.writeObjectDurable(file, { ...store.readObject(file), refreshToken: 'refresh-1', address: 'me@outlook.com' });
  failEncrypt(fake);
  const off = await svc.disconnect('microsoft');
  assert.equal(off.ok, false);
  assert.equal(off.code, 'write_failed');
  assert.equal(store.readObject(file).refreshToken, 'refresh-1', 'the earlier file is unchanged');
});

test('mail: a weak Linux store refuses the client secret with secure_storage_unprotected', async () => {
  store._setSafeStorageForTest(linuxFake('basic_text'), { os: 'linux' });
  const r = await mail(tmpDir()).setClient('google', { clientId: '123456789012-abcdefghijklmnop.apps.googleusercontent.com', clientSecret: 'GOCSPX-abcdefghijklmnop' });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'secure_storage_unprotected');
  assert.match(r.message, /keyring/);
});

test('calendar links: add and remove wait for the disk', async () => {
  const { dir, fake } = await asyncStore();
  const { createIcsSources } = require('../../electron/services/mail-calendar/ics-sources');
  const ics = createIcsSources({ userDataDir: dir, keyStore: store, isLocked: () => false, log: quiet });
  const cal = path.join(dir, 'team.ics');
  fs.writeFileSync(cal, 'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:1\r\nDTSTART:20261220T100000Z\r\nDTEND:20261220T110000Z\r\nSUMMARY:Stand-up\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n');
  failEncrypt(fake);
  const r = await ics.addFile({ name: 'Team', filePath: cal });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'write_failed');
  healEncrypt(fake);
  const added = await ics.addFile({ name: 'Team', filePath: cal });
  assert.equal(added.ok, true, JSON.stringify(added));
  failEncrypt(fake);
  const gone = await ics.remove({ id: added.added });
  assert.equal(gone.code, 'write_failed');
  assert.equal(ics.list().sources.length, 1, 'still listed: the list on disk still holds it');
});

// ── Chrome pairing ──

test('Chrome: unpair says so when the old pairing code could not be cleared from disk', async () => {
  const { createChromeControl } = require('../../electron/services/chrome-control');
  let fail = false;
  const keyStore = {
    readKey: () => ({ saved: true, value: 'old-secret' }),
    writeKeysDurable: async () => { if (fail) throw Object.assign(new Error('disk full'), { code: 'write_failed' }); return true; },
  };
  const cc = createChromeControl({ userDataDir: tmpDir(), isLocked: () => false, keyStore, recordRisk() {}, log: quiet });
  fail = true;
  const r = await cc.unpair();
  assert.equal(r.ok, false);
  assert.equal(r.code, 'not_saved');
  fail = false;
  assert.notEqual((await cc.unpair()).ok, false);
});

// ── People vault ──

test('People vault: each key file write has its own outcome through the durable call', async () => {
  const { createVault } = require('../../electron/services/identity/vault');
  const disk = new Map();
  let code = '';
  const fakeStore = {
    readObject: (f) => (disk.has(f) ? JSON.parse(disk.get(f)) : null),
    writeObject: () => { throw new Error('the durable call is used instead'); },
    writeObjectDurable: async (f, data) => {
      await new Promise((r) => setTimeout(r, 5));
      if (code) throw Object.assign(new Error('no'), { code });
      disk.set(f, JSON.stringify(data));
      return true;
    },
    exists: (f) => disk.has(f),
  };
  const vault = createVault({ filePath: 'identity_keys.json', store: fakeStore, isProtected: () => true });
  vault.seal('p1', 'face', Buffer.from('x'));
  assert.equal(await vault.written(), true);
  assert.equal(vault.writeError(), '');
  assert.ok(JSON.parse(disk.get('identity_keys.json')).keys.p1);

  code = 'secure_storage_unprotected';
  vault.seal('p2', 'face', Buffer.from('y'));
  assert.equal(await vault.written(), false);
  assert.equal(vault.writeError(), 'secure_storage_unprotected');
  assert.equal(vault.hasKey('p2'), false, 'memory goes back to the keys on disk');
  assert.equal(vault.hasKey('p1'), true);
  assert.equal(JSON.parse(disk.get('identity_keys.json')).keys.p2, undefined);

  code = '';
  assert.equal(vault.dropKey('p1'), true);
  assert.equal(await vault.written(), true);
  assert.equal(vault.writeError(), '');
});

test('People vault on the real key store: a failed encryption rolls the new key back', async () => {
  const { dir, fake } = await asyncStore();
  const { createVault } = require('../../electron/services/identity/vault');
  const file = path.join(dir, 'identity_keys.json');
  const vault = createVault({ filePath: file, store, isProtected: () => true });
  vault.seal('p1', 'face', Buffer.from('x'));
  assert.equal(await vault.written(), true);
  failEncrypt(fake);
  vault.seal('p2', 'voice', Buffer.from('y'));
  assert.equal(await vault.written(), false);
  assert.equal(vault.writeError(), 'encrypt_failed');
  assert.equal(vault.hasKey('p2'), false);
  assert.ok(store.readObject(file).keys.p1);
  assert.equal(store.readObject(file).keys.p2, undefined);
});

// ── account ──

test('account: the status says sessionSaved:false after a sign-in that could not be saved, until a good save or sign-out', async (t) => {
  const { createCloudAccount } = require('../../electron/services/cloud-account');
  const dir = tmpDir();
  const configFile = path.join(dir, 'cloud.json');
  fs.writeFileSync(configFile, JSON.stringify({ supabaseUrl: 'https://abcdef.supabase.co/', publishableKey: 'sb_publishable_x' }));
  const part = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const access = `${part({ alg: 'HS256' })}.${part({ sub: 'u1', email: 'me@x.com', exp: Math.floor(Date.now() / 1000) + 3600 })}.sig`;
  const original = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ access_token: access, refresh_token: 'r1', user: { id: 'u1', email: 'me@x.com' } }) });
  t.after(() => { globalThis.fetch = original; });
  let code = 'secure_storage_unprotected';
  const keyStore = {
    readObject: () => null,
    writeObject: () => {},
    writeObjectDurable: async () => { if (code) throw Object.assign(new Error('no'), { code }); return true; },
  };
  const account = createCloudAccount({ configFile, sessionFile: path.join(dir, 'account.json'), keyStore, log: quiet });
  assert.equal((await account.signIn({ email: 'me@x.com', password: 'secret123' })).ok, true);
  assert.equal(account.status().sessionSaved, false, 'the page reads it again after the reload');
  assert.equal(account.status().sessionCode, 'secure_storage_unprotected');
  code = '';
  await account.signIn({ email: 'me@x.com', password: 'secret123' });
  assert.equal(account.status().sessionSaved, undefined);
  code = 'write_failed';
  await account.signIn({ email: 'me@x.com', password: 'secret123' });
  assert.equal(account.status().sessionCode, 'write_failed');
  await account.signOut();
  assert.equal(account.status().signedIn, false);
  assert.equal(account.status().sessionSaved, undefined);
});

// ── keys:store-status ──

test('keys:store-status: names only, odd names dropped, failure coded', async () => {
  const { registerKeyStoreStatus, storeStatus } = require('../../electron/main/ipc/key-store-status-handlers');
  const handlers = new Map();
  registerKeyStoreStatus({ ipcMain: { handle: (ch, fn) => handlers.set(ch, fn) }, keyStore: { status: () => ({ available: true, protected: false, backend: 'basic_text', weakFiles: ['secret_key.json', '../x', 42], sessionOnlyFiles: ['openrouter_key.json'], extra: 'AIzaSECRET' }) } });
  const out = await handlers.get('keys:store-status')();
  assert.deepEqual(out, { ok: true, available: true, protected: false, backend: 'basic_text', weakFiles: ['secret_key.json'], sessionOnlyFiles: ['openrouter_key.json'] });
  assert.deepEqual(storeStatus({ status: () => { throw new Error('x'); } }), { ok: false, code: 'failed' });
});

test('keys:store-status on the real key store: a file a fixed-password store wrote is listed; session-only keys too', async () => {
  const { storeStatus } = require('../../electron/main/ipc/key-store-status-handlers');
  const fake = linuxFake('basic_text');
  store._setSafeStorageForTest(fake, { os: 'linux' });
  const dir = tmpDir();
  const file = path.join(dir, 'secret_key.json');
  // Written by an older build through the fixed-password store ('v10').
  fs.writeFileSync(file, JSON.stringify({ enc: store.ENC_MARK, data: fake.encryptString(JSON.stringify({ geminiKey: 'AIzaOLD' })).toString('base64') }));
  assert.equal(store.readKey(file, ['geminiKey']).value, 'AIzaOLD', 'it still opens');
  await assert.rejects(store.writeKeysDurable(path.join(dir, 'openrouter_key.json'), { apiKey: 'sk-or-1' }, { sessionOnlyWhenUnprotected: true }), (e) => e.sessionOnly === true);
  const out = storeStatus(store);
  assert.equal(out.protected, false);
  assert.deepEqual(out.weakFiles, ['secret_key.json']);
  assert.deepEqual(out.sessionOnlyFiles, ['openrouter_key.json']);
  assert.ok(!JSON.stringify(out).includes('AIza') && !JSON.stringify(out).includes('sk-or'), 'never a value');
});

test('capability text: a weak store refuses secrets, never "saved with the fixed password"', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', '..', 'electron', 'platform', 'capabilities.js'), 'utf8');
  const line = src.split(/\r?\n/).find((l) => l.includes('if (!secrets.protected) return entry(PARTIAL'));
  assert.ok(line);
  assert.match(line, /secrets are refused and never written with Chromium's built-in fixed password/);
  assert.doesNotMatch(line, /saved with the fixed password/i);
});

// ── repairs after the independent check (wave 2) ──

/** A file the key store cannot open: an encrypted blob that does not decrypt to JSON. */
const breakFile = (f) => fs.writeFileSync(f, JSON.stringify({ enc: store.ENC_MARK, data: Buffer.from('not json at all').toString('base64') }));

test('saveObject: a file there that cannot be read is not written over (key_file_unreadable, copy at .bak)', async () => {
  const { dir } = await asyncStore();
  const f = path.join(dir, 'connectors-secrets.json');
  breakFile(f);
  const before = fs.readFileSync(f, 'utf8');
  const out = await saveObject(store, f, { secrets: { b: { token: 'tok-b' } } });
  assert.equal(out.ok, false);
  assert.equal(out.code, 'key_file_unreadable');
  assert.match(out.message, /connectors-secrets\.json\.bak/);
  assert.ok(!out.message.includes('tok-b'));
  assert.equal(fs.readFileSync(f, 'utf8'), before, 'left as it was');
  assert.equal(fs.readFileSync(`${f}.bak`, 'utf8'), before, 'a copy is kept');
  // 'replace' (the user's whole new value): written, and said.
  const replaced = await saveObject(store, f, { url: '', token: '' }, { ifUnreadable: 'replace' });
  assert.deepEqual(replaced, { ok: true, replacedUnreadable: true });
  assert.equal(fs.readFileSync(`${f}.bak`, 'utf8'), before, 'the old bytes stay in the copy');
  assert.deepEqual(store.readObject(f), { url: '', token: '' });
  // A missing or empty file is not "unreadable"; neither is a broken plain JSON file for a fake without readObject.
  const empty = path.join(dir, 'empty.json');
  fs.writeFileSync(empty, '  ');
  assert.deepEqual(await saveObject(store, empty, { a: 1 }), { ok: true });
  assert.deepEqual(await saveObject(store, path.join(dir, 'new.json'), { a: 1 }), { ok: true });
});

test('connectors: an unreadable secrets file is not written over; the other token is not lost', async () => {
  const { dir } = await asyncStore();
  const svc = connectors(dir);
  const a = await svc.add(remote('A', 'tok-a'));
  assert.equal(a.ok, true);
  const f = path.join(dir, 'connectors-secrets.json');
  const good = fs.readFileSync(f, 'utf8');
  // The key store stops opening the file (another keyring) while the file itself is fine.
  const realRead = store.readObject;
  const broken = { ...store, readObject: (p) => (p === f ? null : realRead(p)) };
  const svc2 = connectors(dir, { keyStore: broken });
  const b = await svc2.add(remote('B', 'tok-b'));
  assert.equal(b.ok, false);
  assert.equal(b.code, 'key_file_unreadable');
  assert.match(b.message, /not added/);
  assert.equal(fs.readFileSync(f, 'utf8'), good, 'the secrets file is untouched');
  assert.equal(svc2.list().connectors.length, 1);
  assert.equal(store.readObject(f).secrets[a.connector.id].token, 'tok-a', "A's token is still there");
});

test('connectors: two parallel adds of the same name: one is added, the other is bad_name (no stray token)', async () => {
  const { dir, fake } = await asyncStore();
  const svc = connectors(dir);
  fake.encrypt = (text) => new Promise((r) => setTimeout(() => r(rev(Buffer.from(text, 'utf8'))), 15));
  const [x, y] = await Promise.all([svc.add(remote('Same', 't1')), svc.add(remote('Same', 't2'))]);
  assert.deepEqual([x.ok, y.ok].sort(), [false, true]);
  assert.equal((x.ok ? y : x).code, 'bad_name');
  const listed = svc.list();
  assert.equal(listed.connectors.length, 1);
  assert.equal(listed.leftoverTokens, 0);
  const secrets = store.readObject(path.join(dir, 'connectors-secrets.json')).secrets;
  assert.deepEqual(Object.keys(secrets), [(x.ok ? x : y).connector.id]);
});

test('connectors: parallel adds at the limit: only one gets the last place (too_many)', async () => {
  const { dir, fake } = await asyncStore();
  const svc = connectors(dir);
  for (let i = 0; i < 19; i += 1) assert.equal((await svc.add({ kind: 'remote', name: `C${i}`, url: 'https://mcp.example.test/mcp', policy: 'ask' })).ok, true);
  fake.encrypt = (text) => new Promise((r) => setTimeout(() => r(rev(Buffer.from(text, 'utf8'))), 15));
  const out = await Promise.all([svc.add(remote('Last1', 't1')), svc.add(remote('Last2', 't2'))]);
  assert.equal(out.filter((r) => r.ok).length, 1);
  assert.equal(out.find((r) => !r.ok).code, 'too_many');
  assert.equal(svc.list().connectors.length, 20);
});

test('connectors: a lock that comes on while the token is written adds nothing and deletes the token again', async () => {
  const { dir, fake } = await asyncStore();
  let lockedNow = false;
  const svc = connectors(dir, { isLocked: () => lockedNow });
  fake.encrypt = (text) => new Promise((r) => setTimeout(() => { lockedNow = true; r(rev(Buffer.from(text, 'utf8'))); }, 10));
  const r = await svc.add(remote('R', 'tok-1'));
  assert.equal(r.code, 'locked');
  lockedNow = false;
  healEncrypt(fake);
  assert.equal(svc.list().connectors.length, 0);
  const f = path.join(dir, 'connectors-secrets.json');
  assert.deepEqual(store.readObject(f).secrets, {}, 'the token written before the lock is deleted again');
});

test('connectors: a token a remove could not delete is shown (leftoverTokens) and deleted by the next write that works', async () => {
  const { dir, fake } = await asyncStore();
  const events = [];
  const svc = connectors(dir, { emit: (e) => events.push(e) });
  const a = await svc.add(remote('A', 'tok-a'));
  const f = path.join(dir, 'connectors-secrets.json');
  failEncrypt(fake);
  const r = await svc.remove(a.connector.id);
  assert.equal(r.code, 'secret_not_removed');
  assert.match(r.message, /next change|opened again/);
  assert.doesNotMatch(r.message, /Try removing it again/);
  const listed = svc.list(); // starts a sweep, which fails while the store fails
  assert.equal(listed.leftoverTokens, 1);
  assert.equal((await svc.sweep()).ok, false);
  assert.equal(store.readObject(f).secrets[a.connector.id].token, 'tok-a');
  healEncrypt(fake);
  events.length = 0;
  assert.deepEqual(await svc.sweep(), { ok: true, removed: 1 });
  assert.ok(events.some((e) => e.type === 'changed'), 'the page is told');
  assert.equal(store.readObject(f).secrets[a.connector.id], undefined);
  assert.equal(svc.list().leftoverTokens, 0);
  // And a leftover also goes with the next add's write.
  const b = await svc.add(remote('B', 'tok-b'));
  failEncrypt(fake);
  await svc.remove(b.connector.id);
  healEncrypt(fake);
  const c = await svc.add(remote('C', 'tok-c'));
  assert.deepEqual(Object.keys(store.readObject(f).secrets), [c.connector.id]);
});

test('connectors: a broken connectors.json never makes the tokens leftovers', async () => {
  const { dir } = await asyncStore();
  const svc = connectors(dir);
  const a = await svc.add(remote('A', 'tok-a'));
  fs.writeFileSync(path.join(dir, 'connectors.json'), '{ broken');
  assert.equal(svc.list().leftoverTokens, 0);
  assert.deepEqual(await svc.sweep(), { ok: true, removed: 0 });
  assert.equal(store.readObject(path.join(dir, 'connectors-secrets.json')).secrets[a.connector.id].token, 'tok-a');
});

test('smart home: over an unreadable file, the allowlist is refused; a new address with its token and Forget replace it (copy kept)', async () => {
  const { dir } = await asyncStore();
  const { createHomeAssistant } = require('../../electron/services/home-assistant');
  const svc = createHomeAssistant({ userDataDir: dir, keyStore: store, log: quiet });
  const f = path.join(dir, 'home-assistant.json');
  breakFile(f);
  const before = fs.readFileSync(f, 'utf8');
  const allow = await svc.setAllow({ domains: { light: 'control' } });
  assert.equal(allow.code, 'key_file_unreadable');
  assert.equal(fs.readFileSync(f, 'utf8'), before);
  assert.equal((await svc.setConnection({ url: 'http://192.168.1.20:8123' })).code, 'token_needed');
  const set = await svc.setConnection({ url: 'http://192.168.1.20:8123', token: 'abc.def' });
  assert.notEqual(set.ok, false, JSON.stringify(set));
  assert.equal(store.readObject(f).token, 'abc.def');
  assert.equal(fs.readFileSync(`${f}.bak`, 'utf8'), before);
  breakFile(f);
  assert.notEqual((await svc.forget()).ok, false);
  assert.equal(store.readObject(f).token, '');
});

test('mail and calendar: setting the client replaces an unreadable file (copy kept); the calendar list is refused', async () => {
  const { dir } = await asyncStore();
  const svc = mail(dir);
  const f = path.join(dir, 'mail-microsoft.json');
  breakFile(f);
  const before = fs.readFileSync(f, 'utf8');
  const r = await svc.setClient('microsoft', { clientId: MS_ID });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(store.readObject(f).clientId, MS_ID);
  assert.equal(fs.readFileSync(`${f}.bak`, 'utf8'), before);
  const { createIcsSources } = require('../../electron/services/mail-calendar/ics-sources');
  const ics = createIcsSources({ userDataDir: dir, keyStore: store, isLocked: () => false, log: quiet });
  const listFile = path.join(dir, 'mail-ics.json');
  breakFile(listFile);
  const listBefore = fs.readFileSync(listFile, 'utf8');
  const cal = path.join(dir, 'team.ics');
  fs.writeFileSync(cal, 'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nEND:VCALENDAR\r\n');
  const added = await ics.addFile({ name: 'Team', filePath: cal });
  assert.equal(added.code, 'key_file_unreadable');
  assert.equal(fs.readFileSync(listFile, 'utf8'), listBefore);
});
