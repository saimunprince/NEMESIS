'use strict';
// N4: the cockpit link's code is kept encrypted in <userData>/cockpit-link.json by the app's key store,
// as face_lock.json is. Run: node --test tests/node/cockpit-link-code-at-rest.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const keyStore = require('../../electron/services/key-store');
const { createCockpitLink, FILE_NAME } = require('../../electron/services/cockpit-link');
const { createPageCalls } = require('../../electron/services/cockpit-link/page-calls');

/** A stand-in for the system's key store: what it writes is not the text it was given. */
function fakeStore({ available = true } = {}) {
  const flip = (buf) => Buffer.from(buf.map((b) => b ^ 0x5a));
  return {
    isEncryptionAvailable: () => available,
    encryptString: (text) => flip(Buffer.from(`sealed:${text}`, 'utf8')),
    decryptString: (buf) => { const t = flip(Buffer.from(buf)).toString('utf8'); if (!t.startsWith('sealed:')) throw new Error('not ours'); return t.slice(7); },
  };
}

function rig(dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-rest-'))) {
  const warned = [];
  const link = createCockpitLink({ userDataDir: dir, calls: createPageCalls(), mayAct: () => true, ports: [0], log: { log() {}, warn: (...a) => warned.push(a.join(' ')) } });
  started.push(link);
  return { dir, link, warned, file: path.join(dir, FILE_NAME), codeOf: () => link.address().split('#')[1] || '' };
}
const onDisk = (file) => fs.readFileSync(file, 'utf8');

// A failed check must not leave a server open (the run would never end).
const started = [];
test.afterEach(() => { for (const link of started.splice(0)) { try { link.stop(); } catch { /* not started */ } } keyStore._setSafeStorageForTest(null); });

test('with a key store the file holds no code in clear, and the next start reads the same code', async () => {
  keyStore._setSafeStorageForTest(fakeStore());
  const a = rig();
  assert.equal((await a.link.set(true)).on, true);
  const code = a.codeOf();
  assert.match(code, /^[0-9a-f]{64}$/);
  const raw = onDisk(a.file);
  assert.equal(raw.includes(code), false, 'the code is not in the file as text');
  assert.equal(JSON.parse(raw).enc, 'jarvis-dpapi-v1');
  assert.equal('code' in JSON.parse(raw), false);
  a.link.stop();

  const b = rig(a.dir);
  assert.equal(b.link.status().on, true);
  assert.equal(await b.link.begin(), true);
  assert.equal(b.codeOf(), code, 'the same code after a restart');
  // A new code is written the same way.
  assert.equal(b.link.renew().on, true);
  const next = b.codeOf();
  assert.notEqual(next, code);
  assert.equal(onDisk(b.file).includes(next), false);
  assert.deepEqual([...a.warned, ...b.warned], []);
  b.link.stop();
  fs.rmSync(a.dir, { recursive: true, force: true });
});

test('a plain file from an older build is read, and put away encrypted on that first read', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-rest-'));
  const code = 'ab'.repeat(32);
  fs.writeFileSync(path.join(dir, FILE_NAME), JSON.stringify({ on: true, code }));
  keyStore._setSafeStorageForTest(fakeStore());
  const r = rig(dir);
  assert.equal(r.link.status().on, true);
  const raw = onDisk(r.file);
  assert.equal(raw.includes(code), false, 'converted without a save by the owner');
  assert.equal(JSON.parse(raw).enc, 'jarvis-dpapi-v1');
  assert.equal(await r.link.begin(), true);
  assert.equal(r.codeOf(), code, 'the code linked cockpits already have still works');
  r.link.stop();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('no key store on this PC: the file stays as before (plain, readable again) and the log says so once', async () => {
  keyStore._setSafeStorageForTest(fakeStore({ available: false }));
  const a = rig();
  assert.equal((await a.link.set(true)).on, true);
  const code = a.codeOf();
  assert.equal(JSON.parse(onDisk(a.file)).code, code);
  assert.equal(JSON.parse(onDisk(a.file)).on, true);
  a.link.renew(); await a.link.set(false); await a.link.set(true);
  assert.equal(a.warned.filter((w) => /no protected key store/.test(w)).length, 1, 'said once');
  assert.equal(a.warned.some((w) => w.includes(code) || w.includes(a.codeOf())), false, 'never the code');
  a.link.stop();
  const b = rig(a.dir);
  assert.equal(b.link.status().on, true);
  b.link.stop();
  fs.rmSync(a.dir, { recursive: true, force: true });
});

test('an encrypted file that cannot be opened reads as off with no code, never as a code', async () => {
  keyStore._setSafeStorageForTest(fakeStore());
  const a = rig();
  await a.link.set(true);
  a.link.stop();
  keyStore._setSafeStorageForTest(fakeStore({ available: false }));
  const b = rig(a.dir);
  assert.deepEqual([b.link.status().on, b.link.address()], [false, '']);
  assert.equal(await b.link.begin(), false);
  fs.rmSync(a.dir, { recursive: true, force: true });
});
