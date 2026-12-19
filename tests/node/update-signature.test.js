'use strict';
// Signed updates (electron/services/update-signature.js, docs/ROAMIES_IDEAS_PLAN.md R18).
// Every key here is made by the test and thrown away; no release key exists or is written.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  RELEASE_KEYS, FORMAT, MESSAGES, verifyUpdate, installVerified, compareVersions, parseManifest,
} = require('../../electron/services/update-signature');

function keyPair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  return { privateKey, pub: publicKey.export({ format: 'der', type: 'spki' }).toString('base64') };
}

function scratch() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-update-sig-'));
}

/** A fake installer and a manifest for it, signed with `privateKey`. */
function release(dir, privateKey, { version = '2.0.0', name = 'Jarvis-Setup-2.0.0.exe', body = 'installer bytes '.repeat(1000), patch } = {}) {
  const file = path.join(dir, name);
  fs.writeFileSync(file, body);
  const data = Buffer.from(body);
  const manifest = { format: FORMAT, version, file: { name, size: data.length, sha512: crypto.createHash('sha512').update(data).digest('hex') } };
  if (patch) patch(manifest);
  const bytes = Buffer.from(JSON.stringify(manifest, null, 2));
  const signature = crypto.sign(null, bytes, privateKey).toString('base64');
  return { file, bytes, signature };
}

test('no release key is built in yet, and with none every update is refused', async () => {
  assert.equal(RELEASE_KEYS.length, 0);
  assert.ok(Object.isFrozen(RELEASE_KEYS));
  const dir = scratch();
  const { privateKey } = keyPair();
  const r = release(dir, privateKey);
  const out = await verifyUpdate({ manifest: r.bytes, signature: r.signature, installerPath: r.file, stagingDir: path.join(dir, 'staging'), currentVersion: '1.0.0' });
  assert.deepEqual(out, { ok: false, code: 'no_key', message: MESSAGES.no_key });
});

test('a release signed with the trusted key and a matching file passes', async () => {
  const dir = scratch();
  const k = keyPair();
  const r = release(dir, k.privateKey);
  const out = await verifyUpdate({ manifest: r.bytes, signature: r.signature, installerPath: r.file, stagingDir: path.join(dir, 'staging'), currentVersion: '1.4.2', keys: [k.pub] });
  assert.equal(out.ok, true);
  assert.equal(out.version, '2.0.0');
  assert.equal(out.file, 'Jarvis-Setup-2.0.0.exe');
  // The checked copy lives in a fresh folder inside the staging folder, under the signed name.
  assert.equal(path.basename(out.staged), 'Jarvis-Setup-2.0.0.exe');
  assert.equal(path.dirname(path.dirname(out.staged)), path.join(dir, 'staging'));
  assert.notEqual(out.staged, r.file);
  assert.deepEqual(fs.readFileSync(out.staged), fs.readFileSync(r.file));
});

test('a second trusted key (a key change) is accepted too', async () => {
  const dir = scratch();
  const oldKey = keyPair();
  const newKey = keyPair();
  const r = release(dir, newKey.privateKey);
  const out = await verifyUpdate({ manifest: r.bytes, signature: r.signature, installerPath: r.file, stagingDir: path.join(dir, 'staging'), currentVersion: '1.0.0', keys: [oldKey.pub, newKey.pub] });
  assert.equal(out.ok, true);
});

test('a signature by another key is refused', async () => {
  const dir = scratch();
  const trusted = keyPair();
  const attacker = keyPair();
  const r = release(dir, attacker.privateKey);
  const out = await verifyUpdate({ manifest: r.bytes, signature: r.signature, installerPath: r.file, stagingDir: path.join(dir, 'staging'), currentVersion: '1.0.0', keys: [trusted.pub] });
  assert.equal(out.code, 'bad_signature');
  assert.equal(out.ok, false);
});

test('a manifest changed after signing is refused (one byte)', async () => {
  const dir = scratch();
  const k = keyPair();
  const r = release(dir, k.privateKey);
  const changed = Buffer.from(r.bytes.toString('utf8').replace('2.0.0', '9.0.0'));
  const out = await verifyUpdate({ manifest: changed, signature: r.signature, installerPath: r.file, stagingDir: path.join(dir, 'staging'), currentVersion: '1.0.0', keys: [k.pub] });
  assert.equal(out.code, 'bad_signature');
});

test('an installer swapped after signing is refused by its hash', async () => {
  const dir = scratch();
  const k = keyPair();
  const r = release(dir, k.privateKey, { body: 'AAAA' });
  fs.writeFileSync(r.file, 'BBBB'); // same size, other bytes
  const out = await verifyUpdate({ manifest: r.bytes, signature: r.signature, installerPath: r.file, stagingDir: path.join(dir, 'staging'), currentVersion: '1.0.0', keys: [k.pub] });
  assert.equal(out.code, 'wrong_hash');
});

test('a truncated or padded installer is refused by its size', async () => {
  const dir = scratch();
  const k = keyPair();
  const r = release(dir, k.privateKey, { body: 'AAAA' });
  fs.writeFileSync(r.file, 'AAAAA');
  const out = await verifyUpdate({ manifest: r.bytes, signature: r.signature, installerPath: r.file, stagingDir: path.join(dir, 'staging'), currentVersion: '1.0.0', keys: [k.pub] });
  assert.equal(out.code, 'wrong_size');
});

test('another file than the one the manifest names is refused', async () => {
  const dir = scratch();
  const k = keyPair();
  const r = release(dir, k.privateKey);
  const other = path.join(dir, 'other.exe');
  fs.copyFileSync(r.file, other);
  const out = await verifyUpdate({ manifest: r.bytes, signature: r.signature, installerPath: other, stagingDir: path.join(dir, 'staging'), currentVersion: '1.0.0', keys: [k.pub] });
  assert.equal(out.code, 'wrong_file');
});

test('a signed but older or equal version is refused (no downgrade)', async () => {
  const dir = scratch();
  const k = keyPair();
  for (const [version, current] of [['1.0.0', '1.0.0'], ['0.9.9', '1.0.0'], ['1.0.0-beta', '1.0.0']]) {
    const r = release(dir, k.privateKey, { version });
    const out = await verifyUpdate({ manifest: r.bytes, signature: r.signature, installerPath: r.file, stagingDir: path.join(dir, 'staging'), currentVersion: current, keys: [k.pub] });
    assert.equal(out.code, 'not_newer', `${version} over ${current}`);
  }
});

test('a signed manifest with a path in the file name or a bad shape is refused', async () => {
  const dir = scratch();
  const k = keyPair();
  const bad = [
    (m) => { m.file.name = '../Jarvis-Setup-2.0.0.exe'; },
    (m) => { m.file.name = 'sub\\Jarvis-Setup-2.0.0.exe'; },
    (m) => { m.file.sha512 = 'abc'; },
    (m) => { m.file.size = -1; },
    (m) => { m.format = 'other/1'; },
    (m) => { m.version = 'latest'; },
  ];
  for (const patch of bad) {
    const r = release(dir, k.privateKey, { patch });
    const out = await verifyUpdate({ manifest: r.bytes, signature: r.signature, installerPath: r.file, stagingDir: path.join(dir, 'staging'), currentVersion: '1.0.0', keys: [k.pub] });
    assert.equal(out.code, 'bad_manifest');
  }
});

test('missing, malformed or wrong-length signatures are refused before anything else', async () => {
  const dir = scratch();
  const k = keyPair();
  const r = release(dir, k.privateKey);
  for (const signature of ['', 'not base64 !!', Buffer.alloc(10).toString('base64'), 'A'.repeat(500)]) {
    const out = await verifyUpdate({ manifest: r.bytes, signature, installerPath: r.file, stagingDir: path.join(dir, 'staging'), currentVersion: '1.0.0', keys: [k.pub] });
    assert.equal(out.code, 'bad_signature_file');
  }
});

test('keys that are not Ed25519 (or not keys) are not trusted', async () => {
  const dir = scratch();
  const k = keyPair();
  const rsa = crypto.generateKeyPairSync('rsa', { modulusLength: 1024 }).publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
  const r = release(dir, k.privateKey);
  const out = await verifyUpdate({ manifest: r.bytes, signature: r.signature, installerPath: r.file, stagingDir: path.join(dir, 'staging'), currentVersion: '1.0.0', keys: [rsa, 'nonsense'] });
  assert.equal(out.code, 'bad_key');
});

test('installVerified installs only after a pass, and tells the user on a refusal', async () => {
  const dir = scratch();
  const k = keyPair();
  const good = release(dir, k.privateKey);
  const installed = [];
  const told = [];
  const logged = [];
  const ok = await installVerified({
    manifest: good.bytes, signature: good.signature, installerPath: good.file, stagingDir: path.join(dir, 'staging'), currentVersion: '1.0.0', keys: [k.pub],
    install: (f) => installed.push(f), notify: (m, c) => told.push([c, m]), record: (f) => logged.push(f),
  });
  assert.equal(ok.ok, true);
  assert.deepEqual(installed, [ok.staged]);
  assert.notEqual(ok.staged, good.file);
  assert.deepEqual(told, []);

  const attacker = keyPair();
  const evil = release(dir, attacker.privateKey, { name: 'evil.exe' });
  const refused = await installVerified({
    manifest: evil.bytes, signature: evil.signature, installerPath: evil.file, stagingDir: path.join(dir, 'staging'), currentVersion: '1.0.0', keys: [k.pub],
    install: (f) => installed.push(f), notify: (m, c) => told.push([c, m]), record: (f) => logged.push(f),
  });
  assert.equal(refused.ok, false);
  assert.deepEqual(installed, [ok.staged], 'nothing more was installed');
  assert.deepEqual(told, [['bad_signature', MESSAGES.bad_signature]]);
  assert.deepEqual(logged.map((l) => l.code), ['ok', 'bad_signature']);
});

test('installVerified with the built-in keys (none) refuses and never installs', async () => {
  const dir = scratch();
  const k = keyPair();
  const r = release(dir, k.privateKey);
  let installs = 0;
  const out = await installVerified({ manifest: r.bytes, signature: r.signature, installerPath: r.file, stagingDir: path.join(dir, 'staging'), currentVersion: '1.0.0', install: () => { installs += 1; }, record: () => {} });
  assert.equal(out.code, 'no_key');
  assert.equal(installs, 0);
});

test('a download swapped after the check is never installed: the checked copy is', async () => {
  const dir = scratch();
  const k = keyPair();
  const body = 'GOOD INSTALLER '.repeat(500);
  const r = release(dir, k.privateKey, { body });
  const installedBytes = [];
  const out = await installVerified({
    manifest: r.bytes, signature: r.signature, installerPath: r.file, stagingDir: path.join(dir, 'staging'), currentVersion: '1.0.0', keys: [k.pub],
    // record() runs after the check and before install(): the moment a swap would happen.
    record: () => fs.writeFileSync(r.file, 'EVIL INSTALLER'),
    install: (f) => installedBytes.push(fs.readFileSync(f, 'utf8')),
  });
  assert.equal(out.ok, true);
  assert.equal(fs.readFileSync(r.file, 'utf8'), 'EVIL INSTALLER', 'the download really was swapped');
  assert.deepEqual(installedBytes, [body]);
});

test('verifyUpdate alone: a swap after it returns does not change the checked copy', async () => {
  const dir = scratch();
  const k = keyPair();
  const r = release(dir, k.privateKey, { body: 'CHECKED' });
  const out = await verifyUpdate({ manifest: r.bytes, signature: r.signature, installerPath: r.file, stagingDir: path.join(dir, 'staging'), currentVersion: '1.0.0', keys: [k.pub] });
  fs.writeFileSync(r.file, 'SWAPPED');
  assert.equal(fs.readFileSync(out.staged, 'utf8'), 'CHECKED');
});

test('a refused download leaves no copy behind; a larger one is not copied past its signed size', async () => {
  const dir = scratch();
  const staging = path.join(dir, 'staging');
  const k = keyPair();
  const r = release(dir, k.privateKey, { body: 'AAAA' });
  fs.writeFileSync(r.file, 'BBBB');
  assert.equal((await verifyUpdate({ manifest: r.bytes, signature: r.signature, installerPath: r.file, stagingDir: staging, currentVersion: '1.0.0', keys: [k.pub] })).code, 'wrong_hash');
  assert.deepEqual(fs.readdirSync(staging), []);
  fs.writeFileSync(r.file, 'A'.repeat(1024 * 1024));
  assert.equal((await verifyUpdate({ manifest: r.bytes, signature: r.signature, installerPath: r.file, stagingDir: staging, currentVersion: '1.0.0', keys: [k.pub] })).code, 'wrong_size');
  assert.deepEqual(fs.readdirSync(staging), []);
  fs.rmSync(r.file);
  assert.equal((await verifyUpdate({ manifest: r.bytes, signature: r.signature, installerPath: r.file, stagingDir: staging, currentVersion: '1.0.0', keys: [k.pub] })).code, 'unreadable');
  assert.deepEqual(fs.readdirSync(staging), []);
});

test('no staging folder, or a relative one, refuses the update', async () => {
  const dir = scratch();
  const k = keyPair();
  const r = release(dir, k.privateKey);
  for (const stagingDir of [undefined, '', 'staging', 42]) {
    const out = await verifyUpdate({ manifest: r.bytes, signature: r.signature, installerPath: r.file, stagingDir, currentVersion: '1.0.0', keys: [k.pub] });
    assert.equal(out.code, 'no_staging', String(stagingDir));
  }
  let installs = 0;
  const out = await installVerified({ manifest: r.bytes, signature: r.signature, installerPath: r.file, currentVersion: '1.0.0', keys: [k.pub], install: () => { installs += 1; }, record: () => {} });
  assert.equal(out.code, 'no_staging');
  assert.equal(installs, 0);
});

test('without an installer the checked copy is removed', async () => {
  const dir = scratch();
  const staging = path.join(dir, 'staging');
  const k = keyPair();
  const r = release(dir, k.privateKey);
  const out = await installVerified({ manifest: r.bytes, signature: r.signature, installerPath: r.file, stagingDir: staging, currentVersion: '1.0.0', keys: [k.pub], record: () => {} });
  assert.equal(out.code, 'no_installer');
  assert.deepEqual(fs.readdirSync(staging), []);
});

test('pre-releases are ordered the semver way', () => {
  assert.equal(compareVersions('1.0.0-beta.10', '1.0.0-beta.9'), 1);
  assert.equal(compareVersions('1.0.0-beta.9', '1.0.0-beta.10'), -1);
  const order = ['1.0.0-alpha', '1.0.0-alpha.1', '1.0.0-alpha.beta', '1.0.0-beta', '1.0.0-beta.2', '1.0.0-beta.11', '1.0.0-rc.1', '1.0.0'];
  for (let i = 0; i < order.length; i++) {
    for (let j = 0; j < order.length; j++) {
      assert.equal(compareVersions(order[i], order[j]), Math.sign(i - j), `${order[i]} vs ${order[j]}`);
    }
  }
  assert.equal(compareVersions('1.0.0-1', '1.0.0-alpha'), -1, 'numeric below alphanumeric');
  assert.equal(compareVersions('1.0.0-rc.99999999999999999999', '1.0.0-rc.100000000000000000000'), -1, 'long numbers');
  assert.equal(compareVersions('1.0.0-beta..1', '1.0.0'), null, 'an empty part is not a version');
});

test('a signed old pre-release is not taken as newer (no downgrade inside pre-releases)', async () => {
  const dir = scratch();
  const k = keyPair();
  const r = release(dir, k.privateKey, { version: '2.0.0-beta.9' });
  const out = await verifyUpdate({ manifest: r.bytes, signature: r.signature, installerPath: r.file, stagingDir: path.join(dir, 'staging'), currentVersion: '2.0.0-beta.10', keys: [k.pub] });
  assert.equal(out.code, 'not_newer');
  const up = release(dir, k.privateKey, { version: '2.0.0-beta.10' });
  const ok = await verifyUpdate({ manifest: up.bytes, signature: up.signature, installerPath: up.file, stagingDir: path.join(dir, 'staging'), currentVersion: '2.0.0-beta.9', keys: [k.pub] });
  assert.equal(ok.ok, true);
});

test('every refusal has a plain message', () => {
  for (const [code, text] of Object.entries(MESSAGES)) {
    assert.match(text, /^This update was not installed: /, code);
  }
});

test('compareVersions and parseManifest', () => {
  assert.equal(compareVersions('1.2.3', '1.2.3'), 0);
  assert.equal(compareVersions('1.10.0', '1.9.9'), 1);
  assert.equal(compareVersions('v2.0.0', '10.0.0'), -1);
  assert.equal(compareVersions('1.0.0', '1.0.0-rc.1'), 1);
  assert.equal(compareVersions('1.0', '1.0.0'), null);
  assert.equal(parseManifest(Buffer.from('{}')), null);
  assert.equal(parseManifest(Buffer.alloc(0)), null);
});

test('the module has no private key, no network and no process start', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', '..', 'electron', 'services', 'update-signature.js'), 'utf8');
  assert.doesNotMatch(src, /PRIVATE KEY|generateKeyPair|child_process|https?\.request|fetch\(/);
});
