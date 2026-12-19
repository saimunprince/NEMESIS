'use strict';
// A stand-in phone for the trusted-device tests: makes its key with WebCrypto (as phone/app.js
// does), signs requests in canonical JSON, and can sign the DER way (as Android Keystore does).
const crypto = require('crypto');
const { canonicalJson, toB64url } = require('../../electron/services/devices/protocol');

const subtle = crypto.webcrypto.subtle;

async function makePhone({ deviceId = toB64url(crypto.randomBytes(16)), name = 'Android phone · Chrome', platform = 'web' } = {}) {
  const pair = await subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']);
  const publicKey = Buffer.from(await subtle.exportKey('spki', pair.publicKey)).toString('base64');
  let counter = 0;
  const phone = {
    deviceId,
    name,
    platform,
    publicKey,
    privateKey: pair.privateKey,
    sessionId: toB64url(crypto.randomBytes(16)),
    enrolMessage(target, nonce = toB64url(crypto.randomBytes(16))) {
      return { type: 'enrol', v: 1, deviceId, name, platform, publicKey, nonce, target };
    },
    /** A signed request. `counterValue` forces the counter; `signWith` signs with another key. */
    async request(kind, body, { ts = Date.now(), sessionId = phone.sessionId, counterValue, signWith } = {}) {
      counter = counterValue ?? counter + 1;
      const env = { v: 1, deviceId, sessionId, counter, ts, kind, body };
      const data = Buffer.from(canonicalJson(env), 'utf8');
      const sig = Buffer.from(await subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, signWith || pair.privateKey, data));
      return { ...env, sig: toB64url(sig) };
    },
  };
  return phone;
}

/** A phone whose key lives in node:crypto, signing DER (Android Keystore's form). */
function makeDerPhone({ deviceId = toB64url(crypto.randomBytes(16)) } = {}) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  let counter = 0;
  const phone = {
    deviceId,
    name: 'Pixel 8',
    platform: 'android',
    publicKey: publicKey.export({ format: 'der', type: 'spki' }).toString('base64'),
    sessionId: toB64url(crypto.randomBytes(16)),
    enrolMessage(target, nonce = toB64url(crypto.randomBytes(16))) {
      return { type: 'enrol', v: 1, deviceId, name: phone.name, platform: phone.platform, publicKey: phone.publicKey, nonce, target };
    },
    async request(kind, body, { ts = Date.now(), sessionId = phone.sessionId } = {}) {
      counter += 1;
      const env = { v: 1, deviceId, sessionId, counter, ts, kind, body };
      const sig = crypto.sign('sha256', Buffer.from(canonicalJson(env), 'utf8'), { key: privateKey, dsaEncoding: 'der' });
      return { ...env, sig: toB64url(sig) };
    },
  };
  return phone;
}

/** An in-memory key store adapter: `protected` can be switched, writes can be made to fail. */
function memoryStore({ protectedStorage = true } = {}) {
  const store = {
    data: null,
    writes: 0,
    failNext: false,
    isProtected: protectedStorage,
    protected: () => store.isProtected,
    read: () => (store.data ? { status: 'ok', data: JSON.parse(JSON.stringify(store.data)) } : { status: 'missing' }),
    async write(data) {
      if (!store.isProtected) {
        const err = new Error('unprotected');
        err.code = 'secure_storage_unprotected';
        throw err;
      }
      if (store.failNext) {
        store.failNext = false;
        const err = new Error('disk full');
        err.code = 'write_failed';
        throw err;
      }
      store.writes += 1;
      store.data = JSON.parse(JSON.stringify(data));
    },
  };
  return store;
}

/** Timers that never fire on their own (the lazy save is driven by `flush`). */
const stillTimers = { setTimeout: () => ({ unref() {} }), clearTimeout() {} };

module.exports = { makePhone, makeDerPhone, memoryStore, stillTimers };
