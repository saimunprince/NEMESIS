'use strict';
/**
 * Trusted devices (S03 / S04, docs/DEVICE_PROTOCOL.md): the registry, enrolment and the request
 * gate, as main.js uses them. `onEvent(name, payload)` tells the window what changed, so the
 * remote link (src/renderer/features/remote/useRemoteLink.ts) can tell the phone and end a call:
 *
 *   devices:changed       {}                                     the list or the waiting enrolment changed
 *   devices:enrolled      { deviceId, target, permissions }      confirmed on this PC
 *   devices:enrol-refused { deviceId, target, code }             refused on this PC, expired, or failed
 *   devices:revoked       { deviceId }                           end its call; tell the phone
 *   devices:permissions   { deviceId, permissions }              end its call when `talk` went
 *   devices:enrol-asked   { deviceId, name, platform }           a phone is waiting for the user (notification)
 */
const P = require('./protocol');
const { createDeviceRegistry, keyStoreAdapter } = require('./registry');
const { createEnrolment } = require('./enrolment');
const { createPcKey } = require('./pc-key');

const DEVICE_ID = /^[A-Za-z0-9_-]{22}$/;

function createDeviceTrust({ file, keyStore, store, pcKeyStore, isSignedIn, isLocked, accountId, onEvent = () => {}, now = () => Date.now(), log = console, timers, randomId }) {
  const registry = createDeviceRegistry({ store: store || keyStoreAdapter(keyStore, file), now, log, ...(timers ? { timers } : {}), ...(accountId ? { accountId } : {}) });
  const enrolment = createEnrolment({ registry, isSignedIn, isLocked, now, ...(randomId ? { randomId } : {}) });
  // This PC's own key for what it sends a phone, in a file beside the device list.
  const pcKeyFile = typeof file === 'string' ? file.replace(/(\.json)?$/, '-pc-key.json') : '';
  const pcKey = pcKeyStore || (keyStore && pcKeyFile) ? createPcKey({ store: pcKeyStore || keyStoreAdapter(keyStore, pcKeyFile), now, log }) : null;
  const tell = (name, payload) => {
    try {
      onEvent(name, payload);
    } catch {
      /* the window is gone */
    }
  };
  const goodId = (id) => typeof id === 'string' && DEVICE_ID.test(id);
  let selfId = ''; // this PC's id on the channel, as the page last signed with it

  return {
    registry,
    enrolment,

    /** Settings: the devices, the waiting enrolment, and whether this PC can enrol at all. */
    list() {
      const state = registry.state;
      return { ok: true, devices: registry.list(), pending: enrolment.pending(), protected: registry.isProtected(), readable: state === 'ok', permissions: [...P.PERMISSIONS] };
    },

    enrolBegin(args) {
      const target = String(args?.target || '');
      const result = enrolment.begin(args?.request, { target });
      if (result.ok) {
        const pending = enrolment.pending();
        tell('devices:changed', {});
        if (pending) tell('devices:enrol-asked', { deviceId: pending.deviceId, name: pending.name, platform: pending.platform });
      }
      return result;
    },

    async enrolConfirm(deviceId) {
      if (!goodId(deviceId)) return { ok: false, code: 'bad_request' };
      const result = await enrolment.confirm(deviceId);
      if (result.ok) tell('devices:enrolled', { deviceId, target: result.target, permissions: result.device.permissions });
      else if (result.target) tell('devices:enrol-refused', { deviceId, target: result.target, code: result.code });
      tell('devices:changed', {});
      return result.ok ? { ok: true, device: result.device } : { ok: false, code: result.code };
    },

    enrolReject(deviceId) {
      if (!goodId(deviceId)) return { ok: false, code: 'bad_request' };
      const result = enrolment.reject(deviceId);
      if (result.ok) tell('devices:enrol-refused', { deviceId, target: result.target, code: 'rejected' });
      tell('devices:changed', {});
      return result.ok ? { ok: true } : { ok: false, code: result.code };
    },

    /** The gate: every remote request, before anything else. */
    verify(args) {
      return registry.verify(args?.envelope, { target: String(args?.target || '') });
    },

    /**
     * A message for a phone, signed with this PC's key: { event, payload, pc } → { ok, payload }.
     * `pc` is this PC's id on the channel; left out (main's own task list), the id the page last
     * signed with is used. Never while signed out: there is no phone to tell.
     */
    async sign(args) {
      if (!pcKey) return { ok: false, code: 'not_ready' };
      let signedIn = false;
      try { signedIn = Boolean(isSignedIn?.()); } catch { signedIn = false; }
      if (!signedIn) return { ok: false, code: 'signed_out' };
      const pc = args?.pc === undefined ? selfId : args.pc;
      const result = await pcKey.sign(args?.event, args?.payload, pc);
      if (result.ok) selfId = pc;
      return result;
    },

    async revoke(deviceId) {
      if (!goodId(deviceId)) return { ok: false, code: 'bad_request' };
      const result = await registry.revoke(deviceId);
      if (result.ok || result.revokedForNow) tell('devices:revoked', { deviceId });
      tell('devices:changed', {});
      return result;
    },

    async setPermissions(args) {
      const deviceId = args?.deviceId;
      if (!goodId(deviceId) || !Array.isArray(args?.permissions)) return { ok: false, code: 'bad_request' };
      // Giving a phone rights (answer approvals, change settings, control the PC) needs an unlocked, signed-in Jarvis.
      const held = (() => { try { return Boolean(isLocked?.()) || !isSignedIn?.(); } catch { return true; } })();
      if (held) return { ok: false, code: 'locked' };
      const result = await registry.setPermissions(deviceId, args.permissions);
      if (result.ok) tell('devices:permissions', { deviceId, permissions: result.device.permissions });
      tell('devices:changed', {});
      return result;
    },

    anyLive: (permission) => registry.anyLive(permission),

    /** Face Lock locked: a waiting enrolment is dropped (enrolment needs an unlocked PC). */
    locked() {
      const dropped = enrolment.drop();
      if (dropped) {
        tell('devices:enrol-refused', { ...dropped, code: 'locked' });
        tell('devices:changed', {});
      }
    },

    /** Signed out: sessions end and a waiting enrolment is dropped. */
    signedOut() {
      registry.endSessions();
      const dropped = enrolment.drop();
      if (dropped) tell('devices:enrol-refused', { ...dropped, code: 'signed_out' });
      tell('devices:changed', {});
    },

    flush: () => registry.flush(),
  };
}

module.exports = { createDeviceTrust, ...P };
