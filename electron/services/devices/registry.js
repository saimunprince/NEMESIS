'use strict';
/**
 * The PC's list of trusted devices (docs/DEVICE_PROTOCOL.md sections 4 to 7).
 *
 * Holds each enrolled phone's public key, name, platform, permissions, dates and last counter,
 * in one encrypted file written through the key store, and only when the key store has protected
 * storage. Sessions live in memory only, so a restart ends them all.
 *
 * `verify(raw, { target })` is the gate every remote request passes before anything else: the
 * order of its checks is the table in the protocol document.
 *
 * Saving: changes the user makes (enrol, revoke, permissions) and every new session are written
 * before the call returns ("saved" means on disk). The counter and last-seen time of ordinary
 * requests are written a few seconds later in one go; that is safe because a session never
 * outlives the process, and every session start is written at once (see `verify`).
 *
 * Records are changed in place, never swapped for a copy taken before an awaited write: `verify`
 * keeps moving a record's counter while a write runs, and a copy put back afterwards would move
 * the counter backwards (a replay passes) or undo a revoke made meanwhile. Writes run one at a
 * time and each takes its snapshot when it runs, so a later write never carries older data.
 */
const fs = require('fs');
const P = require('./protocol');

/** 'windows' | 'macos' | 'linux', from the platform layer (electron/platform). */
function currentOs() {
  try {
    return require('../../platform').current().os;
  } catch {
    return '';
  }
}

const LAZY_SAVE_MS = 10_000; // first value: counters and last-seen are written at most this often
const MAX_DEVICES = 50; // first value: a list longer than this is a mistake or an attack
// First value: revoked records kept (newest first) so a revoked phone is answered 'revoked' and a
// re-enrolled one keeps its counter. Older ones are dropped; such a phone is then 'unknown_device',
// still refused. Counted apart from MAX_DEVICES so revokes never push a linked phone out.
const MAX_REVOKED = 50;

function storeError(code, message) {
  const err = new Error(message || code);
  err.code = code;
  return err;
}

/**
 * The key store as this registry uses it. `protected()` is true only with real protected storage
 * (never Linux `basic_text`). Uses the key store's own check when it has one (S01), else asks
 * Electron and the Linux backend.
 */
function keyStoreAdapter(keyStore, file, platform = currentOs()) {
  const isProtected = () => {
    try {
      if (typeof keyStore.protectedStorage === 'function') {
        const answer = keyStore.protectedStorage();
        // S01's answer: { available, backend, protected } (electron/platform/probes/secrets.js).
        return typeof answer === 'boolean' ? answer : Boolean(answer && answer.protected === true);
      }
      if (!keyStore.encryptionAvailable()) return false;
      if (platform !== 'linux') return true;
      const backend = String(keyStore.storageBackend?.() || '');
      return Boolean(backend) && backend !== 'basic_text' && backend !== 'unknown';
    } catch {
      return false;
    }
  };
  return {
    protected: isProtected,
    read() {
      if (!fs.existsSync(file)) return { status: 'missing' };
      const data = keyStore.readObject(file);
      return data && typeof data === 'object' ? { status: 'ok', data } : { status: 'unreadable' };
    },
    async write(data) {
      if (!isProtected()) throw storeError('secure_storage_unprotected', 'This PC has no protected storage for secrets, so the device list was not saved.');
      if (typeof keyStore.writeObjectDurable === 'function') {
        await keyStore.writeObjectDurable(file, data);
        return;
      }
      keyStore.writeObject(file, data);
      const ok = await keyStore.flush(file);
      if (ok === false) throw storeError('write_failed', 'The device list could not be written.');
    },
  };
}

/** The records worth keeping: every active one (up to MAX_DEVICES), then the newest revoked ones. */
function keepRecords(list) {
  const good = list.filter((d) => d && typeof d.deviceId === 'string');
  const active = good.filter((d) => !d.revoked).slice(0, MAX_DEVICES);
  const revoked = good
    .filter((d) => d.revoked)
    .sort((a, b) => (Number(b.revokedAt) || 0) - (Number(a.revokedAt) || 0))
    .slice(0, MAX_REVOKED);
  return [...active, ...revoked];
}

function createDeviceRegistry({ store, now = () => Date.now(), log = console, timers = { setTimeout, clearTimeout }, accountId = () => '' }) {
  // A device belongs to the account the PC was signed in to when it was enrolled: signed in to
  // another account, this PC does not know it.
  const mine = (d) => !d.accountId || !accountId() || d.accountId === accountId();
  /** deviceId -> record (see the protocol document, section 4). */
  const devices = new Map();
  /** deviceId -> { id, expiresAt } */
  const sessions = new Map();
  let state = 'new'; // new | ok | unreadable
  let chain = Promise.resolve();
  let lazy = null;

  function load() {
    if (state !== 'new') return state;
    let read;
    try {
      read = store.read();
    } catch {
      read = { status: 'unreadable' };
    }
    if (read.status === 'missing') {
      state = 'ok';
      return state;
    }
    const list = read.status === 'ok' && Array.isArray(read.data?.devices) ? read.data.devices : null;
    if (!list) {
      state = 'unreadable';
      log.warn?.('[Devices] the trusted-device list could not be read; no device is accepted until it can be');
      return state;
    }
    for (const d of keepRecords(list)) {
      devices.set(d.deviceId, {
        deviceId: d.deviceId,
        name: String(d.name || 'Phone').slice(0, 60),
        platform: String(d.platform || 'web').slice(0, 20),
        publicKey: d.revoked ? '' : String(d.publicKey || ''),
        permissions: P.cleanPermissions(d.permissions),
        createdAt: Number(d.createdAt) || 0,
        lastSeen: Number(d.lastSeen) || 0,
        revoked: Boolean(d.revoked),
        revokedAt: d.revoked ? Number(d.revokedAt) || 0 : null,
        counter: Number.isSafeInteger(d.counter) ? d.counter : 0,
        accountId: typeof d.accountId === 'string' ? d.accountId.slice(0, 80) : '',
      });
    }
    state = 'ok';
    return state;
  }

  /**
   * The list to write: the live records, with `patch` (one device's record as it will be once
   * this write succeeds) laid over them. Taken when the write runs, not when it is queued.
   */
  function snapshot(patch) {
    const out = [];
    for (const d of devices.values()) out.push(patch && patch.deviceId === d.deviceId ? patch.apply(d) : d);
    if (patch && !devices.has(patch.deviceId)) out.push(patch.apply(undefined));
    return { v: 1, devices: keepRecords(out).map((d) => ({ ...d, permissions: [...d.permissions] })) };
  }

  /**
   * Queues one write after the earlier ones. `commit` runs right after a successful write, in the
   * same step, so the next write's snapshot already holds it; its result is what `save` resolves.
   */
  function save({ patch = null, commit = null } = {}) {
    const run = chain.then(async () => {
      await store.write(snapshot(patch));
      return commit ? commit() : undefined;
    });
    chain = run.catch(() => {});
    return run;
  }

  function saveLater() {
    if (lazy) return;
    lazy = timers.setTimeout(() => {
      lazy = null;
      save().catch((err) => log.warn?.('[Devices] could not save counters:', err?.code || err?.message || err));
    }, LAZY_SAVE_MS);
    lazy?.unref?.();
  }

  function view(d) {
    return {
      deviceId: d.deviceId,
      name: d.name,
      platform: d.platform,
      permissions: [...d.permissions],
      createdAt: d.createdAt,
      lastSeen: d.lastSeen,
      revoked: d.revoked,
      live: liveSession(d.deviceId) !== null,
    };
  }

  function liveSession(deviceId) {
    const s = sessions.get(deviceId);
    if (!s) return null;
    if (s.expiresAt <= now()) {
      sessions.delete(deviceId);
      return null;
    }
    return s;
  }

  const ready = () => load() === 'ok';
  const isProtected = () => {
    try {
      return Boolean(store.protected());
    } catch {
      return false;
    }
  };

  return {
    load,
    get state() {
      return load();
    },
    isProtected,

    /** Enrolled (not revoked) devices, for Settings. */
    list() {
      if (!ready()) return [];
      return [...devices.values()].filter((d) => !d.revoked && mine(d)).map(view);
    },

    get(deviceId) {
      if (!ready()) return null;
      const d = devices.get(deviceId);
      return d ? view(d) : null;
    },

    /** Store a confirmed device (new, or re-enrolled with a new key). Resolves once it is on disk. */
    async add({ deviceId, name, platform, publicKey }) {
      if (!ready()) throw storeError('registry_unreadable');
      if (!isProtected()) throw storeError('secure_storage_unprotected');
      if (!devices.has(deviceId) && [...devices.values()].filter((d) => !d.revoked).length >= MAX_DEVICES) throw storeError('too_many_devices');
      const old = devices.get(deviceId);
      const oldWasRevoked = Boolean(old && old.revoked);
      const record = {
        deviceId,
        name,
        platform,
        publicKey,
        permissions: [...P.DEFAULT_PERMISSIONS],
        createdAt: now(),
        lastSeen: now(),
        revoked: false,
        revokedAt: null,
        // A re-enrolled device keeps counting from where it was: an old request stays old.
        counter: old ? old.counter : 0,
        accountId: String(accountId() || '').slice(0, 80),
      };
      // The old record's counter may move while the write runs: keep the higher one.
      const counterNow = () => Math.max(record.counter, devices.get(deviceId)?.counter || 0);
      await save({
        patch: { deviceId, apply: () => ({ ...record, counter: counterNow() }) },
        commit: () => {
          const live = devices.get(deviceId);
          // Revoked while this write ran: the revoke wins (its own write follows this one).
          if (live && live.revoked && !oldWasRevoked) throw storeError('revoked');
          record.counter = counterNow();
          devices.set(deviceId, record);
          sessions.delete(deviceId);
        },
      });
      return view(record);
    },

    /**
     * Revoke: the key goes, the session ends, the next request is refused. Takes effect in memory
     * at once, even when saving fails (the failure is returned so the page can say so).
     */
    async revoke(deviceId) {
      if (!ready()) return { ok: false, code: 'registry_unreadable' };
      const d = devices.get(deviceId);
      if (!d || d.revoked) return { ok: false, code: 'not_found' };
      d.revoked = true;
      d.revokedAt = now();
      d.publicKey = '';
      d.permissions = [];
      sessions.delete(deviceId);
      try {
        await save();
        return { ok: true };
      } catch (err) {
        log.warn?.('[Devices] revoke not saved:', err?.code || err?.message || err);
        return { ok: false, code: err?.code || 'write_failed', revokedForNow: true };
      }
    },

    /**
     * Replace one device's permissions. Resolves once it is on disk; nothing changes if not. The
     * live record is changed only after the write, and only if it was not revoked meanwhile.
     */
    async setPermissions(deviceId, permissions) {
      if (!ready()) return { ok: false, code: 'registry_unreadable' };
      const d = devices.get(deviceId);
      if (!d || d.revoked || !mine(d)) return { ok: false, code: 'not_found' };
      const perms = P.cleanPermissions(permissions);
      const current = () => devices.get(deviceId) === d && !d.revoked;
      try {
        return await save({
          patch: { deviceId, apply: (live) => (live === d && !d.revoked ? { ...d, permissions: [...perms] } : live) },
          commit: () => {
            if (!current()) return { ok: false, code: 'not_found' };
            d.permissions = [...perms];
            return { ok: true, device: view(d) };
          },
        });
      } catch (err) {
        return { ok: false, code: err?.code || 'write_failed' };
      }
    },

    /** True when some device holding `permission` has a live session now. */
    anyLive(permission) {
      if (!ready()) return false;
      for (const d of devices.values()) {
        if (!d.revoked && mine(d) && d.permissions.includes(permission) && liveSession(d.deviceId)) return true;
      }
      return false;
    },

    /** Signed out, or the account changed: every session ends. */
    endSessions() {
      sessions.clear();
    },

    /**
     * The gate (protocol section 5). Resolves { ok: true, deviceId, kind, body, permissions,
     * session? } or { ok: false, code, deviceId?, kind?, counter? }. `wrong_target` means "for
     * another PC": the caller says nothing back.
     */
    async verify(raw, { target }) {
      const parsed = P.parseEnvelope(raw);
      const echo = (code, extra = {}) => ({ ok: false, code, ...extra });
      if (!parsed.ok) {
        const deviceId = raw && typeof raw.deviceId === 'string' && /^[A-Za-z0-9_-]{22}$/.test(raw.deviceId) ? raw.deviceId : undefined;
        return echo('bad_request', deviceId ? { deviceId } : {});
      }
      const env = parsed.value;
      if (env.body.target !== target) return echo('wrong_target');
      const about = { deviceId: env.deviceId, kind: env.kind, counter: env.counter };
      if (!ready()) return echo('registry_unreadable', about);
      const d = devices.get(env.deviceId);
      if (!d || !mine(d)) return echo('unknown_device', about);
      if (d.revoked || !d.publicKey) return echo('revoked', about);
      if (!P.verifySignature(d.publicKey, env)) return echo('bad_signature', about);
      if (env.counter <= d.counter) return echo('replayed', about);
      d.counter = env.counter;
      const t = now();
      if (Math.abs(t - env.ts) > P.WINDOW_MS) {
        saveLater();
        return echo('stale', about);
      }
      if (env.kind === 'session') {
        const session = { id: env.sessionId, expiresAt: t + P.SESSION_MS };
        d.lastSeen = t;
        // The counter that started this session is on disk before the session is used: a copy of
        // this request sent again after a restart is refused as `replayed`.
        try {
          await save();
        } catch (err) {
          return echo(err?.code || 'write_failed', about);
        }
        // Revoked while the save ran: no session.
        if (d.revoked) return echo('revoked', about);
        sessions.set(d.deviceId, session);
        return { ok: true, deviceId: d.deviceId, kind: 'session', body: env.body, permissions: [...d.permissions], session: { ...session } };
      }
      const s = sessions.get(d.deviceId);
      if (!s || s.id !== env.sessionId) {
        saveLater();
        return echo('no_session', about);
      }
      if (s.expiresAt <= t) {
        sessions.delete(d.deviceId);
        saveLater();
        return echo('session_expired', about);
      }
      const need = P.KIND_PERMISSION[env.kind];
      if (need && !d.permissions.includes(need)) {
        saveLater();
        return echo('not_permitted', about);
      }
      d.lastSeen = t;
      saveLater();
      return { ok: true, deviceId: d.deviceId, kind: env.kind, body: env.body, permissions: [...d.permissions] };
    },

    /** Writes what is waiting (quit). */
    async flush() {
      if (lazy) {
        timers.clearTimeout(lazy);
        lazy = null;
        if (state === 'ok' && devices.size) await save().catch(() => {});
      }
      await chain;
    },
  };
}

module.exports = { createDeviceRegistry, keyStoreAdapter, LAZY_SAVE_MS, MAX_DEVICES, MAX_REVOKED };
