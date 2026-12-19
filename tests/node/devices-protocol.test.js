'use strict';
// Trusted-device protocol v1 (docs/DEVICE_PROTOCOL.md): canonical JSON, the enrolment code,
// message shapes and the signature check, with fixed vectors other clients (Android) reproduce.
// Run: node --test tests/node/devices-protocol.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const P = require('../../electron/services/devices/protocol');
const { makePhone, makeDerPhone } = require('./devices-phone-sim');

// Fixed vectors (19 Dec 2026). The Android app's unit tests must give the same answers.
const VECTOR_SPKI = 'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAENNLBEQSgc08HSSoLX4hkUA+QyPRsA8EaWU1l/xijEwjsCINr09lPrtaMWtvCZbnqUYvmk6pBez21n3gDh0KwZw==';
const VECTOR_PKCS8 = 'MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgJ+/vY8yfpbAl0dxgo5VviL4kpmnoh8k6C8v6GRAYYlmhRANCAAQ00sERBKBzTwdJKgtfiGRQD5DI9GwDwRpZTWX/GKMTCOwIg2vT2U+u1oxa28JluepRi+aTqkF7PbWfeAOHQrBn';

test('canonical JSON: sorted keys, no spaces, the documented example', () => {
  const env = { v: 1, ts: 1766140000000, sessionId: 'BBBBBBBBBBBBBBBBBBBBBB', kind: 'hangup', deviceId: 'AAAAAAAAAAAAAAAAAAAAAA', counter: 5, body: { target: 'pc-1', callId: 'c1' } };
  assert.equal(
    P.canonicalJson(env),
    '{"body":{"callId":"c1","target":"pc-1"},"counter":5,"deviceId":"AAAAAAAAAAAAAAAAAAAAAA","kind":"hangup","sessionId":"BBBBBBBBBBBBBBBBBBBBBB","ts":1766140000000,"v":1}',
  );
});

test('canonical JSON: escapes, nesting, upper case before lower case, undefined left out', () => {
  assert.equal(P.canonicalJson({ b: 'a\u0001"\\/é\n', a: [1, null, true, { z: 1, Z: 2 }], gone: undefined }), '{"a":[1,null,true,{"Z":2,"z":1}],"b":"a\\u0001\\"\\\\/é\\n"}');
});

test('canonical JSON: fractions, NaN, infinities and non-plain objects have no canonical form', () => {
  for (const bad of [{ n: 1.5 }, { n: NaN }, { n: Infinity }, { d: new Date(0) }, { f() {} }, { big: 2 ** 60 }]) {
    assert.throws(() => P.canonicalJson(bad));
  }
});

test('the 6-digit code: fixed vector and the documented derivation', () => {
  const phoneNonce = 'AAAAAAAAAAAAAAAAAAAAAA';
  const pcNonce = '_____________________w';
  assert.equal(P.pairingCode(VECTOR_SPKI, phoneNonce, pcNonce), '389712');
  // The same, written out: SHA-256(SPKI || 16 x 0x00 || 16 x 0xff), first 4 bytes big-endian mod 10^6.
  const digest = crypto.createHash('sha256').update(Buffer.concat([Buffer.from(VECTOR_SPKI, 'base64'), Buffer.alloc(16, 0), Buffer.alloc(16, 0xff)])).digest();
  assert.equal(String(digest.readUInt32BE(0) % 1e6).padStart(6, '0'), '389712');
});

test('the code changes when the key or either nonce changes', () => {
  const a = P.pairingCode(VECTOR_SPKI, 'AAAAAAAAAAAAAAAAAAAAAA', 'BBBBBBBBBBBBBBBBBBBBBB');
  assert.notEqual(a, P.pairingCode(VECTOR_SPKI, 'AAAAAAAAAAAAAAAAAAAAAQ', 'BBBBBBBBBBBBBBBBBBBBBB'));
  assert.notEqual(a, P.pairingCode(VECTOR_SPKI, 'AAAAAAAAAAAAAAAAAAAAAA', 'BBBBBBBBBBBBBBBBBBBBCB'));
  assert.match(a, /^\d{6}$/);
});

test('only an EC P-256 SPKI key is accepted', () => {
  assert.ok(P.importPublicKey(VECTOR_SPKI));
  const rsa = crypto.generateKeyPairSync('rsa', { modulusLength: 1024 }).publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
  const p384 = crypto.generateKeyPairSync('ec', { namedCurve: 'secp384r1' }).publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
  assert.equal(P.importPublicKey(rsa), null);
  assert.equal(P.importPublicKey(p384), null);
  assert.equal(P.importPublicKey('not a key'), null);
  assert.equal(P.importPublicKey(null), null);
});

test('enrolment message: good shape passes; each bad field is refused', async () => {
  const phone = await makePhone();
  const good = phone.enrolMessage('pc-12345678');
  assert.equal(P.parseEnrol(good).ok, true);
  const bad = [
    { ...good, v: 2 },
    { ...good, type: 'join' },
    { ...good, deviceId: 'short' },
    { ...good, nonce: 'x'.repeat(30) },
    { ...good, target: 'a b' },
    { ...good, name: '' },
    { ...good, platform: 'Android Phone!' },
    { ...good, publicKey: VECTOR_SPKI.slice(0, 60) },
    null,
    [],
  ];
  for (const msg of bad) assert.equal(P.parseEnrol(msg).ok, false, JSON.stringify(msg)?.slice(0, 80));
});

test('a WebCrypto (P1363) signature verifies; a tampered body or another key does not', async () => {
  const phone = await makePhone();
  const other = await makePhone();
  const env = await phone.request('offer', { target: 'pc-12345678', callId: 'c1', sdp: 'v=0', iceServers: [] });
  const parsed = P.parseEnvelope(env);
  assert.equal(parsed.ok, true);
  assert.equal(P.verifySignature(phone.publicKey, parsed.value), true);
  assert.equal(P.verifySignature(other.publicKey, parsed.value), false, 'wrong key');
  const tampered = P.parseEnvelope({ ...env, body: { ...env.body, sdp: 'v=1' } });
  assert.equal(P.verifySignature(phone.publicKey, tampered.value), false, 'tampered body');
  const moved = P.parseEnvelope({ ...env, counter: env.counter + 1 });
  assert.equal(P.verifySignature(phone.publicKey, moved.value), false, 'changed counter');
});

test('a DER signature (Android Keystore) verifies too', async () => {
  const phone = makeDerPhone();
  const env = await phone.request('hangup', { target: 'pc-12345678', callId: 'c1', from: 'phone' });
  const parsed = P.parseEnvelope(env);
  assert.equal(parsed.ok, true);
  assert.equal(P.verifySignature(phone.publicKey, parsed.value), true);
});

test('the fixed vector key signs and verifies (for clients that import it)', () => {
  const key = crypto.createPrivateKey({ key: Buffer.from(VECTOR_PKCS8, 'base64'), format: 'der', type: 'pkcs8' });
  const env = { v: 1, deviceId: 'AAAAAAAAAAAAAAAAAAAAAA', sessionId: 'BBBBBBBBBBBBBBBBBBBBBB', counter: 5, ts: 1766140000000, kind: 'hangup', body: { target: 'pc-1', callId: 'c1' } };
  const sig = crypto.sign('sha256', Buffer.from(P.canonicalJson(env)), { key, dsaEncoding: 'ieee-p1363' });
  const parsed = P.parseEnvelope({ ...env, body: { ...env.body, target: 'pc-12345678' }, sig: P.toB64url(sig) });
  assert.equal(parsed.ok, true);
  // The target was changed after signing: not the signed text any more.
  assert.equal(P.verifySignature(VECTOR_SPKI, parsed.value), false);
  const right = P.parseEnvelope({ ...env, body: { ...env.body, target: 'pc-12345678' }, sig: P.toB64url(crypto.sign('sha256', Buffer.from(P.canonicalJson({ ...env, body: { ...env.body, target: 'pc-12345678' } })), { key, dsaEncoding: 'ieee-p1363' })) });
  assert.equal(P.verifySignature(VECTOR_SPKI, right.value), true);
});

test('envelope shape: extra fields, unknown kinds, fractions, missing target and oversize are refused', async () => {
  const phone = await makePhone();
  const env = await phone.request('ice', { target: 'pc-12345678', callId: 'c1', from: 'phone', candidates: [] });
  assert.equal(P.parseEnvelope(env).ok, true);
  const bad = [
    { ...env, extra: 1 },
    { ...env, kind: 'shell' },
    { ...env, v: 2 },
    { ...env, counter: 0 },
    { ...env, counter: 1.5 },
    { ...env, ts: '1' },
    { ...env, body: { callId: 'c1' } },
    { ...env, body: { target: 'pc-12345678', n: 0.5 } },
    { ...env, sessionId: 'short' },
    { ...env, sig: 'x' },
    { ...env, body: { target: 'pc-12345678', sdp: 'x'.repeat(P.MAX_REQUEST_CHARS) } },
  ];
  for (const e of bad) assert.equal(P.parseEnvelope(e).ok, false);
});

test('permissions: a new device gets talk and progress only; unknown names are dropped', () => {
  assert.deepEqual([...P.DEFAULT_PERMISSIONS], ['talk', 'progress']);
  assert.deepEqual(P.cleanPermissions(['computer', 'talk', 'root', 'talk', 5]), ['talk', 'computer']);
  assert.equal(P.KIND_PERMISSION.offer, 'talk');
  assert.equal(P.KIND_PERMISSION.character, 'settings');
  assert.equal(P.KIND_PERMISSION.approve, 'approve');
  assert.equal(P.KIND_PERMISSION.session, null);
});
