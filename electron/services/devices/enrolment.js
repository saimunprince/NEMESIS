'use strict';
/**
 * Enrolment of a phone (docs/DEVICE_PROTOCOL.md section 3).
 *
 * Only on a PC that is signed in, not locked and has protected storage. One enrolment waits at a
 * time; it is confirmed by the user on this PC after comparing the 6-digit code with the phone,
 * and is dropped after ENROL_MS, on lock and on sign-out. Nothing is stored before the confirm.
 */
const P = require('./protocol');

function createEnrolment({ registry, isSignedIn, isLocked, now = () => Date.now(), randomId = P.randomId }) {
  /** { request, pcNonce, code, expiresAt } */
  let waiting = null;

  /** Why an enrolment cannot happen now, or '' when it can. */
  function blocked() {
    if (!isSignedIn()) return 'signed_out';
    if (isLocked()) return 'locked';
    if (registry.state !== 'ok') return 'registry_unreadable';
    if (!registry.isProtected()) return 'secure_storage_unprotected';
    return '';
  }

  function current() {
    if (waiting && waiting.expiresAt <= now()) waiting = null;
    return waiting;
  }

  return {
    /**
     * The phone asked to enrol. Resolves { ok: true, reply, code } (reply goes back to the phone
     * as `device-enrol-reply`) or { ok: false, code, deviceId? }.
     */
    begin(raw, { target }) {
      const parsed = P.parseEnrol(raw);
      if (!parsed.ok) return { ok: false, code: 'bad_request' };
      const request = parsed.value;
      if (request.target !== target) return { ok: false, code: 'wrong_target' };
      const why = blocked();
      if (why) return { ok: false, code: why, deviceId: request.deviceId };
      const pcNonce = randomId();
      const known = registry.get(request.deviceId);
      waiting = {
        request,
        pcNonce,
        code: P.pairingCode(request.publicKey, request.nonce, pcNonce),
        expiresAt: now() + P.ENROL_MS,
        replaces: Boolean(known && !known.revoked),
      };
      return { ok: true, reply: { deviceId: request.deviceId, target, nonce: pcNonce }, code: waiting.code };
    },

    /** What Settings shows: the waiting phone and its code, or null. */
    pending() {
      const w = current();
      if (!w) return null;
      return { deviceId: w.request.deviceId, name: w.request.name, platform: w.request.platform, code: w.code, expiresAt: w.expiresAt, replaces: w.replaces };
    },

    /** The user confirmed the code on this PC. Resolves once the device is on disk. */
    async confirm(deviceId) {
      const w = current();
      if (!w || w.request.deviceId !== deviceId) return { ok: false, code: 'expired' };
      const why = blocked();
      if (why) return { ok: false, code: why, target: w.request.target };
      waiting = null;
      try {
        const device = await registry.add(w.request);
        return { ok: true, device, target: w.request.target };
      } catch (err) {
        return { ok: false, code: err?.code || 'write_failed', target: w.request.target };
      }
    },

    /** The user said no (or the code did not match). */
    reject(deviceId) {
      const w = current();
      if (!w || w.request.deviceId !== deviceId) return { ok: false, code: 'expired' };
      waiting = null;
      return { ok: true, target: w.request.target };
    },

    /** Lock or sign-out: a waiting enrolment is dropped. Returns what was dropped, if anything. */
    drop() {
      const w = current();
      waiting = null;
      return w ? { deviceId: w.request.deviceId, target: w.request.target } : null;
    },
  };
}

module.exports = { createEnrolment };
