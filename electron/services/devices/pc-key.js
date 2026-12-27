'use strict';
/**
 * This PC's own signing key for what it sends a phone (docs/DEVICE_PROTOCOL.md section 9).
 *
 * An ECDSA P-256 pair, made the first time it is needed and kept in its own encrypted file,
 * written through the key store and only when the key store has protected storage (as the device
 * list, registry.js). A phone gets the public half in `device-enrolled` and `device-session` and
 * keeps it; from then on it acts only on messages from this PC that carry a good signature.
 *
 * `sign(event, payload, pc)` → { ok: true, payload } with `pcSig` added, or { ok: false, code }.
 * `n` counts up across restarts (max(last + 1, now)), so an old message stays old.
 * A key file that cannot be read is replaced by a new key: phones that hold the old one then
 * refuse this PC's messages until they are linked again.
 */
const crypto = require('crypto');
const P = require('./protocol');

function createPcKey({ store, now = () => Date.now(), log = console }) {
  let key = null; // { privateKey: KeyObject, publicKey: SPKI base64 }
  let loading = null;
  let last = 0;

  function fromSaved(data) {
    try {
      if (!data || typeof data.privateKey !== 'string' || typeof data.publicKey !== 'string' || !P.importPublicKey(data.publicKey)) return null;
      const privateKey = crypto.createPrivateKey({ key: Buffer.from(data.privateKey, 'base64'), format: 'der', type: 'pkcs8' });
      const made = crypto.createPublicKey(privateKey).export({ format: 'der', type: 'spki' }).toString('base64');
      return made === data.publicKey ? { privateKey, publicKey: data.publicKey } : null;
    } catch {
      return null;
    }
  }

  async function load() {
    if (key) return key;
    if (!store.protected()) return null;
    let read;
    try {
      read = store.read();
    } catch {
      read = { status: 'unreadable' };
    }
    const saved = read.status === 'ok' ? fromSaved(read.data) : null;
    if (saved) return (key = saved);
    if (read.status !== 'missing') log.warn?.('[Devices] this PC\'s signing key could not be read; a new one is made, linked phones must be linked again');
    const pair = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const made = {
      privateKey: pair.privateKey,
      publicKey: pair.publicKey.export({ format: 'der', type: 'spki' }).toString('base64'),
    };
    // On disk before it is used: a key a phone has kept must still be here after a restart.
    await store.write({ v: 1, publicKey: made.publicKey, privateKey: pair.privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64') });
    return (key = made);
  }

  const ready = () => {
    if (!loading) loading = load().finally(() => { loading = null; });
    return loading;
  };

  return {
    async sign(event, payload, pc) {
      if (typeof event !== 'string' || !P.PC_EVENTS.includes(event)) return { ok: false, code: 'bad_request' };
      if (!P.isPlainObject(payload) || typeof pc !== 'string' || !P.TARGET.test(pc)) return { ok: false, code: 'bad_request' };
      let mine;
      try {
        mine = await ready();
      } catch (err) {
        return { ok: false, code: err?.code || 'write_failed' };
      }
      if (!mine) return { ok: false, code: 'secure_storage_unprotected' };
      last = Math.max(last + 1, now());
      try {
        return { ok: true, payload: P.signPcMessage(mine.privateKey, mine.publicKey, event, payload, { pc, n: last, ts: now() }) };
      } catch {
        return { ok: false, code: 'bad_request' };
      }
    },
  };
}

module.exports = { createPcKey };
