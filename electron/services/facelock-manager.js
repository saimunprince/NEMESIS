'use strict';
// Written from docs/cleanroom/services-a.md (clean-room, 24 Dec 2026).
//
// The optional app lock from Settings > Profile. While it is off this class does nothing: no
// camera, no model, no overlay. Once set up, Jarvis opens locked, locks again whenever Windows (or
// the desktop) locks or sleeps, and opens only after a face or PIN check decided right here in the
// main process, so a reload or a new window cannot get round it.
//
// The face numbers and the PIN hash go to face_lock.json through the key store, which encrypts
// them; they never travel to a renderer. What it protects is the app, not the files: removing
// face_lock.json removes the lock, and that is also the answer to a forgotten PIN.

const fs = require('fs');
const path = require('path');
const rules = require('./facelock-core');
const platformLayer = require('../platform');

const FILE_NAME = 'face_lock.json';
const RULE_OK = 'Implemented but not manually verified';

const no = (reason) => ({ ok: false, reason });

class FaceLockManager {
  constructor({ userDataDir, store, now, platform } = {}) {
    this._file = path.join(userDataDir, FILE_NAME);
    this._store = store || require('./key-store');
    this._clock = typeof now === 'function' ? now : Date.now;
    this._os = platform ? platformLayer.osName(platform) : platformLayer.current().os;
    this._win = null;
    this._subscribers = [];
    this._pass = null; // the single management ticket, if one is out
    this.state = this.isSupported() ? this._load() : null;
    this._closed = this.state !== null; // a configured lock always starts closed
  }

  // A file that cannot be read is "off": a half-written file must never shut the owner out.
  // It is remembered, so the first write over it keeps a copy (_keepUnreadable).
  _load() {
    let state = null;
    try {
      state = rules.sanitizeState(this._store.readObject(this._file));
    } catch {
      state = null;
    }
    this._unreadable = state === null && fs.existsSync(this._file);
    return state;
  }

  // Before the first write over a file that did not read: a copy beside it, once, and a line in
  // the log. A copy, never a move: the read may have failed only because the key store was not
  // ready, and moving the file away would then remove a working lock.
  _keepUnreadable() {
    if (!this._unreadable) return;
    this._unreadable = false;
    require('./set-aside').copyAsideDamaged(this._file, { label: 'FaceLock', now: this._clock });
  }

  setWindow(win) {
    this._win = win || null;
  }

  getWindow() {
    return this._win;
  }

  onChange(listener) {
    this._subscribers.push(listener);
    return () => {
      this._subscribers = this._subscribers.filter((fn) => fn !== listener);
    };
  }

  // Only where the face numbers can be kept encrypted. The decision is the capability rule, so the
  // app's own capability report and this switch can never disagree.
  isSupported() {
    try {
      const { secretsStatus } = require('../platform/probes/secrets');
      const { RULES } = require('../platform/capabilities');
      const keys = this._store;
      const secrets = secretsStatus({
        os: this._os,
        encryptionAvailable: () => keys.encryptionAvailable(),
        storageBackend: () => (keys.storageBackend ? keys.storageBackend() : ''),
      });
      return RULES.faceLock({ desc: { os: this._os }, secrets }).status === RULE_OK;
    } catch {
      return false;
    }
  }

  isEnabled() {
    return this.state !== null;
  }

  isLocked() {
    return this.state !== null && this._closed;
  }

  // Never includes the templates or the PIN hash.
  status() {
    const rec = this.state;
    const on = rec !== null;
    return {
      enabled: on,
      locked: this.isLocked(),
      supported: this.isSupported(),
      pinLength: rules.PIN_LENGTH,
      threshold: rules.MATCH_THRESHOLD,
      maxAttempts: rules.MAX_FREE_ATTEMPTS,
      attemptsLeft: on ? rules.attemptsLeft(rec) : rules.MAX_FREE_ATTEMPTS,
      lockoutMs: on ? rules.lockoutRemaining(rec, this._clock()) : 0,
      templateCount: on ? rec.templates.length : 0,
      enrolledAt: on ? rec.createdAt : 0,
    };
  }

  _withStatus(reply) {
    reply.status = this.status();
    return reply;
  }

  // Shared front door of both checks. A refusal during a lockout is not an attempt.
  _refusal() {
    if (this.state === null) return this._withStatus(no('not_enabled'));
    if (rules.lockoutRemaining(this.state, this._clock()) > 0) return this._withStatus(no('lockout'));
    return null;
  }

  verifyFace({ embeddings, purpose } = {}) {
    const stop = this._refusal();
    if (stop) return stop;
    const m = rules.matchProbes(embeddings, this.state.templates);
    // Malformed prints come from a page bug, not from a person at the camera: never counted.
    if (m.reason === 'bad_input') return this._withStatus(no('bad_input'));
    return this._conclude(m.ok, purpose, { score: Math.round(m.score * 1000) / 1000, reason: m.reason });
  }

  verifyPin({ pin, purpose } = {}) {
    const stop = this._refusal();
    if (stop) return stop;
    const right = rules.verifyPin(String(pin ?? ''), this.state.pin);
    return this._conclude(right, purpose, { reason: right ? 'match' : 'wrong_pin' });
  }

  _conclude(passed, purpose, detail) {
    const before = this.state;
    if (!passed) {
      this._recordCounter(rules.registerFailure(before, this._clock()));
      return this._withStatus({ ok: false, ...detail });
    }
    const dirty = before.failCount !== 0 || before.lockoutUntil !== 0;
    if (dirty) this._recordCounter(rules.CLEAN_ATTEMPTS);
    if (purpose === 'manage') {
      // Proof for one management action; the lock itself stays as it is.
      this._pass = rules.newTicket(this._clock());
      return this._withStatus({ ok: true, ...detail, ticket: this._pass.value });
    }
    const opened = this._closed;
    this._closed = false;
    if (opened) this._announce('unlocked', 'verified');
    return this._withStatus({ ok: true, ...detail });
  }

  // Plain write. Memory is updated first, so the count holds for this run even if disk fails.
  _recordCounter(counter) {
    this.state = { ...this.state, failCount: counter.failCount, lockoutUntil: counter.lockoutUntil };
    try {
      this._store.writeObject(this._file, this.state);
    } catch (problem) {
      FaceLockManager._saveFailed(problem);
    }
  }

  static _saveFailed(problem) {
    const why = problem && (problem.code || problem.message);
    console.error('[FaceLock] Could not save state:', why || problem);
  }

  async _persist(next) {
    const keys = this._store;
    try {
      this._keepUnreadable();
      if (typeof keys.writeObjectDurable === 'function') await keys.writeObjectDurable(this._file, next);
      else keys.writeObject(this._file, next);
    } catch (problem) {
      FaceLockManager._saveFailed(problem);
      return false;
    }
    return true;
  }

  // Tickets are single use: presenting one spends whatever is held, right value or not.
  _spend(offered) {
    const held = this._pass;
    this._pass = null;
    if (!held || typeof offered !== 'string') return false;
    return offered === held.value && held.expiresAt > this._clock();
  }

  async enroll({ templates, pin, ticket } = {}) {
    if (!this.isSupported()) return no('unsupported');
    // First set-up needs no proof. After that, without it anyone at the open app could add a face.
    if (this.state !== null && !this._spend(ticket)) return no('verify_first');
    const prepared = rules.prepareTemplates(templates);
    if (!prepared.ok) return no(prepared.reason);
    if (!rules.isValidPin(pin)) return no('weak_pin');
    const at = this._clock();
    const fresh = { version: 1, enabled: true, templates: prepared.templates, pin: rules.hashPin(pin) };
    Object.assign(fresh, { createdAt: at, updatedAt: at, ...rules.CLEAN_ATTEMPTS });
    if (!(await this._persist(fresh))) return no('save_failed');
    this.state = rules.sanitizeState(fresh);
    this._closed = false; // the owner is the one sitting here
    this._announce('changed', 'enrolled');
    return { ok: true, status: this.status() };
  }

  async changePin({ pin, ticket } = {}) {
    if (this.state === null) return no('not_enabled');
    if (!this._spend(ticket)) return no('verify_first');
    if (!rules.isValidPin(pin)) return no('weak_pin');
    const next = { ...this.state, updatedAt: this._clock(), pin: rules.hashPin(pin) };
    if (!(await this._persist(next))) return no('save_failed');
    this.state = next;
    this._announce('changed', 'pin');
    return { ok: true, status: this.status() };
  }

  async disable({ ticket } = {}) {
    if (this.state === null) return { ok: true, status: this.status() };
    if (!this._spend(ticket)) return no('verify_first');
    // A queued background write (a cleared counter, say) must land before the delete, or it
    // would bring the file back.
    try {
      await require('./key-store').flush(this._file);
    } catch {
      /* nothing queued */
    }
    try {
      if (fs.existsSync(this._file)) fs.unlinkSync(this._file);
    } catch {
      return no('save_failed');
    }
    this.state = null;
    this._closed = false;
    this._announce('changed', 'disabled');
    return { ok: true, status: this.status() };
  }

  lock(reason = 'manual') {
    if (this.state === null) return false;
    if (!this._closed) {
      this._closed = true;
      this._pass = null; // proof from before the lock no longer counts
      this._announce('locked', reason);
    }
    return true;
  }

  attachPowerMonitor(powerMonitor) {
    if (!powerMonitor || typeof powerMonitor.on !== 'function') return;
    powerMonitor.on('lock-screen', () => this.lock('system-lock'));
    powerMonitor.on('suspend', () => this.lock('system-sleep'));
  }

  _announce(type, reason) {
    const note = { type, reason, status: this.status() };
    this._subscribers.slice().forEach((fn) => {
      try {
        fn(note);
      } catch (problem) {
        console.error('[FaceLock] listener failed:', problem);
      }
    });
    try {
      const target = this._win;
      if (target && !target.isDestroyed()) target.webContents.send('facelock:event', note);
    } catch {
      /* the window is on its way out */
    }
  }
}

module.exports = { FILE_NAME, FaceLockManager };
