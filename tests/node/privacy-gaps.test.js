'use strict';
// Privacy review, 23 Dec 2026: usage records only with consent, no hostname in the licence-device
// row, face templates encrypted at rest.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { createEvents } = require('../../electron/services/events');
const { createUsageSharing, registerUsageSharingHandlers, FILE_NAME } = require('../../electron/services/usage-sharing');
const { deviceLabel } = require('../../electron/services/device-label');
const { createFaceVault, ENC_MARK } = require('../../electron/services/visual-memory/face-vault');
const { FaceStore } = require('../../electron/services/visual-memory/faces');

const ROOT = path.join(__dirname, '..', '..');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-privacy-'));
const tick = () => new Promise((r) => setTimeout(r, 10));

// ── 1. usage records ─────────────────────────────────────────────────────────

function eventsWith(allowed) {
  const calls = [];
  const record = createEvents({
    getProject: () => ({ url: 'https://example.invalid', key: 'k' }),
    getToken: async () => null,
    appVersion: '1.0.0',
    deviceId: () => 'dev',
    ...(allowed === undefined ? {} : { allowed }),
    fetchImpl: async (url, init) => { calls.push({ url, init }); return { ok: true, status: 201 }; },
    log: { warn() {} },
  });
  return { record, calls };
}

test('usage records: nothing is sent by default, nor while the switch is off', async () => {
  for (const allowed of [undefined, () => false, () => { throw new Error('x'); }, () => 'yes']) {
    let built = 0;
    const { record, calls } = eventsWith(allowed);
    record('agent_run', { get steps() { built += 1; return 1; } });
    await tick();
    assert.equal(calls.length, 0);
    assert.equal(built, 0, 'the record is not even built (nothing kept for later)');
  }
});

test('usage records: sent once the user turned the switch on', async () => {
  let on = false;
  const { record, calls } = eventsWith(() => on);
  record('agent_run', { steps: 1 });
  on = true;
  record('agent_run', { steps: 2 });
  await tick();
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /\/rest\/v1\/events$/);
  assert.equal(JSON.parse(calls[0].init.body).data.steps, 2);
});

test('usage sharing: off for a new install and for one that never chose; the choice is saved', () => {
  const dir = tmp();
  assert.deepEqual(createUsageSharing({ userDataDir: dir }).status(), { ok: true, on: false, chosen: false });
  fs.writeFileSync(path.join(dir, FILE_NAME), '{"on":"true"}');
  assert.equal(createUsageSharing({ userDataDir: dir }).enabled(), false, 'only a real true counts');
  fs.writeFileSync(path.join(dir, FILE_NAME), 'not json');
  assert.equal(createUsageSharing({ userDataDir: dir }).enabled(), false);
  const s = createUsageSharing({ userDataDir: dir, now: () => 5 });
  assert.deepEqual(s.set(true), { ok: true, on: true, chosen: true });
  assert.equal(createUsageSharing({ userDataDir: dir }).enabled(), true);
  s.set(false);
  assert.equal(createUsageSharing({ userDataDir: dir }).enabled(), false);
});

test('usage sharing IPC: checks its argument; turning on is refused while locked, off never is', () => {
  const dir = tmp();
  const handlers = {};
  let locked = true;
  const sharing = createUsageSharing({ userDataDir: dir });
  registerUsageSharingHandlers({ handle: (ch, fn) => { handlers[ch] = fn; }, sharing, isLocked: () => locked });
  assert.equal(handlers['usage-sharing:get']().on, false);
  assert.equal(handlers['usage-sharing:set']({ on: 'yes' }).code, 'bad_request');
  assert.equal(handlers['usage-sharing:set'](null).code, 'bad_request');
  assert.equal(handlers['usage-sharing:set']({ on: true }).code, 'locked');
  assert.equal(sharing.enabled(), false);
  assert.equal(handlers['usage-sharing:set']({ on: false }).ok, true);
  locked = false;
  assert.equal(handlers['usage-sharing:set']({ on: true }).on, true);
});

test('usage sharing: main wires the switch into the records and the IPC is allowlisted', () => {
  const main = fs.readFileSync(path.join(ROOT, 'electron', 'main.js'), 'utf8');
  assert.match(main, /createEvents\(\{[^\n]*allowed: \(\) => services\.usageSharing\.enabled\(\)/);
  const preload = fs.readFileSync(path.join(ROOT, 'electron', 'preload.js'), 'utf8');
  assert.ok(preload.includes("'usage-sharing:get'") && preload.includes("'usage-sharing:set'"));
});

// ── 2. licence-device name ───────────────────────────────────────────────────

test('device label: kind of system and a short code from the device id, never the hostname', () => {
  const a = deviceLabel({ os: 'windows', id: 'abc123' });
  assert.match(a, /^Windows PC · [0-9a-f]{4}$/);
  assert.equal(deviceLabel({ os: 'windows', id: 'abc123' }), a, 'stable');
  assert.notEqual(deviceLabel({ os: 'windows', id: 'other' }), a);
  assert.ok(!a.includes('abc123'));
  assert.equal(deviceLabel({ os: 'linux', id: '' }), 'Linux PC');
  assert.match(deviceLabel({ os: 'linux', id: 'x' }), /^Linux PC · /);
  assert.match(deviceLabel({ os: 'plan9', id: 'x' }), /^Computer · /);
  assert.ok(!deviceLabel({ os: 'windows', id: os.hostname() }).includes(os.hostname()));
});

test('device label: main never puts os.hostname() in a device record', () => {
  const main = fs.readFileSync(path.join(ROOT, 'electron', 'main.js'), 'utf8');
  assert.ok(!/name:\s*os\.hostname\(\)/.test(main));
  assert.equal((main.match(/name: deviceLabel\(/g) || []).length, 2);
});

test('licence slots are matched on the device id, so the label does not matter', async () => {
  const { createBilling } = require('../../electron/services/billing');
  const sent = [];
  const realFetch = global.fetch;
  global.fetch = async (url, init = {}) => {
    sent.push({ url: String(url), init });
    if (String(url).includes('/licences?')) return { ok: true, status: 200, json: async () => [{ kind: 'lifetime', devices: 2 }], text: async () => '[{"kind":"lifetime","devices":2}]' };
    if (String(url).includes('/licence_devices?select')) return { ok: true, status: 200, json: async () => [{ device_id: 'ID-1', first_seen: '1' }, { device_id: 'ID-2', first_seen: '2' }], text: async () => '[{"device_id":"ID-1","first_seen":"1"},{"device_id":"ID-2","first_seen":"2"}]' };
    return { ok: true, status: 201, json: async () => null, text: async () => '' };
  };
  try {
    const billing = createBilling({
      account: { token: async () => 't', status: () => ({ signedIn: true, email: 'a@b.c' }), publicConfig: () => ({ url: 'https://example.invalid', key: 'k' }) },
      appConfig: { get: (k) => (k === 'licence_required' ? true : null) },
      base: () => ({ approved: true }),
      device: () => ({ id: 'ID-2', name: deviceLabel({ os: 'windows', id: 'ID-2' }) }),
      log: { warn() {} },
    });
    const env = await billing.access();
    assert.notEqual(env.reason, 'device_limit', 'a known device id keeps its slot');
    const upsert = sent.find((c) => c.init.method === 'POST');
    assert.ok(upsert, 'the device row is refreshed');
    const body = JSON.parse(upsert.init.body);
    assert.equal(body.device_id, 'ID-2');
    assert.match(body.name, /^Windows PC · [0-9a-f]{4}$/);
  } finally {
    global.fetch = realFetch;
  }
});

// ── 3. face templates encrypted at rest ─────────────────────────────────────

// A fake safeStorage (async API only, as the app uses) and the protection answer key-store gives.
function fakeSafeStorage({ prefix = 'v11', failDecrypt = false } = {}) {
  const enc = (text) => Buffer.concat([Buffer.from(prefix, 'latin1'), Buffer.from(Buffer.from(text, 'utf8').toString('base64').split('').reverse().join(''), 'latin1')]);
  const dec = (buf) => Buffer.from(buf.subarray(3).toString('latin1').split('').reverse().join(''), 'base64').toString('utf8');
  return {
    encryptStringAsync: async (text) => enc(text),
    decryptStringAsync: async (buf) => { if (failDecrypt) throw new Error('bad'); return { shouldReEncrypt: false, result: dec(buf) }; },
  };
}
const GOOD = () => ({ available: true, backend: 'dpapi', protected: true });
const vaultWith = (opts = {}) => createFaceVault({ safeStorage: fakeSafeStorage(opts), protectedStorage: GOOD, os: 'windows', ...opts.vault });

function vec(seed) {
  const v = [];
  for (let i = 0; i < 128; i += 1) v.push(Math.sin(seed + i * 0.37) + 1.5);
  return v;
}

function storeIn(dir, vault, logs = []) {
  return new FaceStore({ rootDir: dir, ownerProvider: () => 'acct1', now: () => 1000, vault, log: (lvl, msg) => logs.push(msg) });
}

test('faces: a taught face is written encrypted, and read back', async () => {
  const dir = tmp();
  const vault = vaultWith();
  const store = storeIn(dir, vault);
  const res = await store.enroll({ templates: [vec(1), vec(1.01)], name: 'Asha' });
  assert.equal(res.ok, true);
  const text = fs.readFileSync(path.join(dir, 'acct1.json'), 'utf8');
  assert.equal(JSON.parse(text).enc, ENC_MARK);
  assert.ok(!text.includes('Asha') && !text.includes('templates'), 'nothing readable on disk');
  const again = storeIn(dir, vault);
  assert.equal(again.peekStatus().self, null, 'nothing open before the first read');
  assert.equal((await again.status()).self.name, 'Asha');
  assert.equal(again.peekStatus().self.name, 'Asha');
  assert.equal((await again.identify([[{ embedding: vec(1), clear: true }]])).known[0].id, 'self');
  assert.equal((await again.rename('self', 'Asha R')).ok, true);
  assert.equal((await storeIn(dir, vault).status()).self.name, 'Asha R');
});

test('faces: refused with no plain fallback when safeStorage is missing, unavailable or not protected', async () => {
  const cases = [
    createFaceVault({ safeStorage: null, protectedStorage: GOOD, os: 'windows' }),
    createFaceVault({ safeStorage: {}, protectedStorage: GOOD, os: 'windows' }),
    createFaceVault({ safeStorage: fakeSafeStorage(), protectedStorage: () => ({ available: false, protected: false }), os: 'windows' }),
    createFaceVault({ safeStorage: fakeSafeStorage(), protectedStorage: () => ({ available: true, backend: 'basic_text', protected: false }), os: 'linux' }),
    createFaceVault({ safeStorage: fakeSafeStorage(), protectedStorage: () => { throw new Error('x'); }, os: 'linux' }),
  ];
  for (const vault of cases) {
    const dir = tmp();
    const store = storeIn(dir, vault);
    const res = await store.enroll({ templates: [vec(2)], name: 'X', photo: Buffer.from([1, 2, 3]) });
    assert.deepEqual(res, { ok: false, reason: 'not_protected' });
    assert.deepEqual(fs.readdirSync(dir), [], 'neither numbers nor photo written');
    await assert.rejects(vault.seal('{}'), (err) => /^secure_storage_/.test(err.code));
  }
});

test('faces: the default protection answer is key-store\'s (Face Lock\'s rule), basic_text refused', async () => {
  const keyStore = require('../../electron/services/key-store');
  try {
    keyStore._setSafeStorageForTest({ isEncryptionAvailable: () => true, getSelectedStorageBackend: () => 'basic_text' }, { os: 'linux' });
    const vault = createFaceVault({ safeStorage: fakeSafeStorage(), os: 'linux' });
    assert.deepEqual(vault.check(), { ok: false, code: 'secure_storage_unprotected' });
    keyStore._setSafeStorageForTest({ isEncryptionAvailable: () => true, getSelectedStorageBackend: () => 'gnome_libsecret' }, { os: 'linux' });
    assert.deepEqual(vault.check(), { ok: true });
  } finally {
    keyStore._setSafeStorageForTest(null);
  }
});

test('faces: a Linux blob with the fixed-password prefix is refused even when a keyring is named', async () => {
  const dir = tmp();
  const store = storeIn(dir, createFaceVault({ safeStorage: fakeSafeStorage({ prefix: 'v10' }), protectedStorage: GOOD, os: 'linux' }));
  const res = await store.enroll({ templates: [vec(3)] });
  assert.deepEqual(res, { ok: false, reason: 'not_protected' });
  assert.ok(!fs.existsSync(path.join(dir, 'acct1.json')));
});

test('faces: an old plain file is encrypted on first read and the plain copy is gone', async () => {
  const dir = tmp();
  const file = path.join(dir, 'acct1.json');
  fs.writeFileSync(file, JSON.stringify({ version: 1, people: [{ id: 'self', name: 'Old', relation: 'self', templates: [vec(4)], photo: false, createdAt: 1, updatedAt: 1 }] }));
  const logs = [];
  const store = storeIn(dir, vaultWith(), logs);
  assert.equal((await store.status()).self.name, 'Old');
  const text = fs.readFileSync(file, 'utf8');
  assert.equal(JSON.parse(text).enc, ENC_MARK);
  assert.ok(!text.includes('Old'));
  assert.deepEqual(fs.readdirSync(dir), ['acct1.json'], 'no plain copy or temp file left');
  assert.ok(logs.some((m) => /encrypted/.test(m)));
  assert.ok(logs.every((m) => !/\d\.\d{3}/.test(m)), 'no numbers in the log');
  assert.equal((await storeIn(dir, vaultWith()).status()).self.name, 'Old');
});

test('faces: with no protected store an old plain file is read but never rewritten plain; rename is refused', async () => {
  const dir = tmp();
  const file = path.join(dir, 'acct1.json');
  const plain = JSON.stringify({ version: 1, people: [{ id: 'self', name: 'Old', relation: 'self', templates: [vec(5)], createdAt: 1, updatedAt: 1 }] });
  fs.writeFileSync(file, plain);
  const store = storeIn(dir, createFaceVault({ safeStorage: fakeSafeStorage(), protectedStorage: () => ({ available: true, protected: false }), os: 'linux' }));
  assert.equal((await store.status()).self.name, 'Old');
  assert.deepEqual(await store.rename('self', 'New'), { ok: false, reason: 'not_protected' });
  assert.equal((await store.status()).self.name, 'Old', 'a refused rename changes nothing');
  assert.equal(fs.readFileSync(file, 'utf8'), plain);
  assert.equal((await store.forget()).ok, true, 'forgetting always works');
  assert.ok(!fs.existsSync(file));
});

test('faces: a file sealed elsewhere that cannot be opened counts as no face', async () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'acct1.json'), JSON.stringify({ enc: ENC_MARK, data: 'AAAA' }));
  const store = storeIn(dir, vaultWith({ failDecrypt: true }));
  assert.equal((await store.status()).self, null);
  assert.equal(await store.hasFaces(), false);
});

test('faces: concurrent first reads open the file once', async () => {
  const dir = tmp();
  const base = fakeSafeStorage();
  let opens = 0;
  const counting = { ...base, decryptStringAsync: async (b) => { opens += 1; return base.decryptStringAsync(b); } };
  const vault = createFaceVault({ safeStorage: counting, protectedStorage: GOOD, os: 'windows' });
  await storeIn(dir, vault).enroll({ templates: [vec(6)] });
  const fresh = storeIn(dir, vault);
  await Promise.all([fresh.status(), fresh.identify([[{ embedding: vec(6), clear: true }]]), fresh.hasFaces()]);
  assert.equal(opens, 1);
});
