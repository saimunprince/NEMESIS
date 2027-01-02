'use strict';
/**
 * People and identity: the one place that holds face and voice templates and that says who
 * someone is and what they may do (docs/MULTI_USER_IDENTITY_PLAN.md).
 *
 * No Electron here: the database driver, the key store, the folder, the audit log and the event
 * sender are handed in, so the service runs in tests as it runs in the app.
 *
 * Off by default. While it is off nothing is matched, `decide` answers "allow, identity_off" and
 * the app behaves as it did before this existed.
 *
 * What never leaves this file: templates, PIN records, match scores. The page gets names, counts,
 * dates and the state.
 */
const fs = require('fs');
const path = require('path');
const faceCore = require('../facelock-core');
const { createStore } = require('./store');
const { createVault, vectorToBytes, bytesToVector } = require('./vault');
const { createFusion } = require('./fusion');
const match = require('./match');
const policy = require('./policy');
const roles = require('./roles');
const memoryRules = require('./memory-scope');
const { createOsProof } = require('./os-proof');

const DB_NAME = 'identity.db';
const KEYS_NAME = 'identity_keys.json';
/** Status, Problems: the People database failed SQLite's quick check (see _reportDamage). */
const DAMAGE = Object.freeze({
  openedTitle: 'The People database failed its health check',
  openedDetail: 'SQLite quick_check did not answer ok for identity.db. People still opened and nothing was deleted. If people, their PINs or their rules look wrong, close the app and keep a copy of the identity folder in the app data folder before changing anything in Settings, People.',
  notOpenedTitle: 'The People database is damaged and was not opened',
  notOpenedDetail: 'SQLite quick_check did not answer ok for identity.db and an upgrade of it was waiting, so nothing was written to it. People stays switched on and answers as "cannot open" until the file is repaired or replaced. Keep a copy of the identity folder in the app data folder first.',
});
/** The consent wording shown on the page; a new wording is a new version and asks again. */
const CONSENT_TEXT_VERSION = '2026-12-16';
const FACE_MODEL = { name: 'sface', version: '128' };
const MODALITIES = ['face', 'voice', 'memory'];
const MAX_PROFILES = 24;
const VOICE_SAMPLES_MIN = 4;
const VOICE_SAMPLES_MAX = 10;
/** An enrolment left half done is forgotten after this long. */
const VOICE_PENDING_MS = 10 * 60_000;
const LIMITS = { name: 60, nickname: 40, relationship: 40, language: 16, style: 200 };

const clip = (value, max) => String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);
const fail = (reason, extra) => ({ ok: false, reason, ...extra });

// ── who is it, and what is the answer: first values, not measured ones ──────────
/** The page may look at most this often; a faster look is refused (`too_often`) and changes nothing. */
const LOOK_MIN_GAP_MS = 2000;
/** After this many looks in a row that show faces and recognise nobody, looks pause this long. */
const LOOK_MISSES_BEFORE_PAUSE = 6;
const LOOK_PAUSE_MS = 60_000;
/**
 * Looks also pause when this many faces were not recognised within LOOK_FACES_WINDOW_MS, whatever
 * else the looks held: made-up prints sent beside a real face are counted too. Far above what the
 * camera watch sees of real people (one look every 10 s at most), so a guest beside the Owner never
 * reaches it. First values, not measured.
 */
const LOOK_UNKNOWN_FACES_MAX = 40;
const LOOK_FACES_WINDOW_MS = 60_000;
/** `identity_state` is written down at most this often; the last state is written when the gap ends. */
const STATE_AUDIT_GAP_MS = 3000;
/** A refusal because the store cannot be opened is written down at most this often. */
const FAULT_AUDIT_GAP_MS = 60_000;
/** D1: how long a spoken request waits for a stretch of speech main has not heard about yet. */
const TURN_WAIT_MS = 1500;
/** At most this many requests wait at once; more are answered at once, as they stand. */
const TURN_WAITS_MAX = 32;
/** The camera watch's periods (seconds), and how long a look counts: 2.5 periods, within bounds. */
const WATCH_PERIODS = [10, 15, 20];
const WATCH_DEFAULT = Object.freeze({ camera: false, everySec: 10 });
const FACE_FRESH_LOOKS = 2.5;
const FACE_FRESH_MIN_MS = 20_000;
const FACE_FRESH_MAX_MS = 60_000;
/** Beside the database: { on, mode }, so a store that cannot be opened is not taken for "People off". */
const MARKER_NAME = 'identity_state.json';
const TIMER_MAX_MS = 2_000_000_000;
const KNOWN_STATES = new Set(['recognized', 'authenticated']);
const GUEST_ACTOR = Object.freeze({ enabled: true, state: 'unknown', profile: null, authenticated: false });

/** A clock that never goes back: evidence age, proof and session follow it, never the wall clock. */
function forwardClock(clock) {
  let last = -Infinity;
  return () => {
    const value = Number(clock());
    if (Number.isFinite(value) && value > last) last = value;
    return last === -Infinity ? 0 : last;
  };
}

/** The process's own steady clock, in the wall clock's units and starting where it stood. */
function steadyClock() {
  const { performance } = require('perf_hooks');
  const base = Date.now() - performance.now();
  return () => base + performance.now();
}

/** A timer that never keeps the process alive. */
const unref = (timer) => { try { timer?.unref?.(); } catch { /* a fake timer */ } return timer; };

class IdentityService {
  /**
   * @param {object} o
   * @param {string} o.rootDir                       <userData>/identity
   * @param {() => string} [o.ownerProvider]         this installation's local account ('' when none): one People set per local account (D9)
   * @param {() => any} o.loadDriver                 gives the better-sqlite3 constructor, or null
   * @param {object} o.keyStore                      key-store.js or a fake (readObject, writeObject)
   * @param {() => boolean} o.isProtected            true only when the secret store really protects
   * @param {(kind: string, fields: object) => void} [o.audit]
   * @param {(event: object) => void} [o.send]       state changes for the page
   * @param {() => number} [o.now]                   the clock for evidence age, proof and session; kept
   *                                                  forward-only. Default: the process's steady clock.
   * @param {() => number} [o.wallNow]               the wall clock, for times shown to the page and
   *                                                  kept in the store. Default: `now` when given, else Date.now.
   * @param {object} [o.lines]                       match lines; match.DEFAULTS when absent
   * @param {object} [o.log]
   * @param {object} [o.osAuth]                      the system's own prompt (platform/os-auth.js) or a fake; none means it is not offered
   * @param {Function} [o.setTimer]                  setTimeout or a fake; every timer here is unref'd
   * @param {Function} [o.clearTimer]
   * @param {(entry: object) => void} [o.reportProblem]  Status, Problems (services/problems.js record): a store that failed its health check
   * @param {(db: object) => boolean} [o.checkStore]      the health check of the opened file (store.js checkIntegrity)
   */
  constructor({ rootDir, ownerProvider = () => '', loadDriver, keyStore, isProtected, audit = () => {}, send = () => {}, now = null, wallNow = null, lines = match.DEFAULTS, times, log = console, osAuth = null, setTimer = setTimeout, clearTimer = clearTimeout, reportProblem = null, checkStore = undefined, speakerModelPresent = null }) {
    this.rootDir = rootDir;
    /** Is the engine's speaker-print model on this PC? It does not ship; without it the People page is not shown. */
    this.speakerModelPresent = typeof speakerModelPresent === 'function' ? speakerModelPresent : null;
    this.reportProblem = typeof reportProblem === 'function' ? reportProblem : null;
    this.checkStore = checkStore;
    /** Accounts whose damaged store was already reported in this run: one entry per account. */
    this._damageReported = new Set();
    this.ownerProvider = ownerProvider;
    this.loadDriver = loadDriver;
    this.keyStore = keyStore;
    this.isProtected = isProtected;
    this.audit = (kind, fields) => { try { audit(kind, fields); } catch { /* a log must not break this */ } };
    this.send = send;
    this.now = forwardClock(typeof now === 'function' ? now : steadyClock());
    this.wallNow = typeof wallNow === 'function' ? wallNow : (typeof now === 'function' ? now : Date.now);
    this.setTimer = setTimer;
    this.clearTimer = clearTimer;
    /** The next time the state changes by time alone: one timer, so the page is told. */
    this._timer = null;
    /** `identity_state` entries: the last written, and one waiting for the gap to end. */
    this._stateAudit = { at: -Infinity, pending: null, timer: null };
    this._faultAuditAt = -Infinity;
    /** The page's looks: the last one, misses in a row, and a pause. */
    this._looks = { last: -Infinity, misses: 0, pausedUntil: -Infinity, unknown: [] };
    /** Spoken requests waiting for their stretches of speech (D1). */
    this._turnWaits = new Set();
    /** The speaker model the engine last printed with: { name, version } or null. */
    this.engineVoiceModel = null;
    /** What was last written to the marker file, per account. */
    this._markerText = '';
    /** A face freshness handed in (tests): the watch period does not change it. */
    this._faceFreshFixed = Boolean(times && times.faceFreshMs != null);
    this.lines = lines;
    this.log = log;
    this.db = null;
    this.store = null;
    this.vault = null;
    this.openedFor = null;
    this.openError = '';
    /** Opened templates, kept in memory only: profile id → { face: number[][], voice: number[][] }. */
    this.cache = new Map();
    this.deleteHooks = new Set();
    /** Voice recordings' prints of an enrolment in progress: profile id → { model, vectors, at }. */
    this.pendingVoice = new Map();
    this.fusion = createFusion({
      now: this.now,
      times,
      // D3: whether this person can be seen at all (face consent and usable samples of the model in use).
      hasFace: (profileId) => this._hasUsableFace(profileId),
      // D2 until the store says somebody has voice samples (_refreshPrints).
      printsInUse: false,
      onChange: (view, typed) => {
        this._auditState(view, typed);
        this._emit('state');
      },
    });
    // After every piece of evidence: a waiting spoken request may be complete, and the next deadline moved.
    this.fusion.subscribe((kind) => {
      if (kind === 'voice' || kind === 'reset') this._wakeTurns();
      this._armTimer();
    });
    // Proof by the system's own prompt (os-proof.js): off by default, and only ever the Owner.
    this.osProof = createOsProof(this, { osAuth });
  }

  // ── opening ────────────────────────────────────────────────────────────────

  /**
   * The folder of this installation's local account (D9): one People set per local account, as
   * every store of the app keeps its data. The name comes from that account (an email address in
   * the app, or 'local'): nothing that can leave the folder.
   */
  _account() {
    try {
      const name = String(this.ownerProvider() || '').toLowerCase().replace(/[^a-z0-9._@-]/g, '_').replace(/\.{2,}/g, '_').replace(/^\.+/, '').slice(0, 120);
      return name || 'local';
    } catch { return 'local'; }
  }

  /**
   * Opens the local account's database; a different account gets its own. `create`: make the
   * folder and the file when they are not there (only switching People on does). Without it
   * nothing is made on the disk: before People was ever switched on there is nothing to open.
   */
  _open({ create = false } = {}) {
    const account = this._account();
    if (this.store && this.openedFor === account) return true;
    const previous = this.openedFor;
    this.close();
    // Who was seen or heard belongs to the earlier account's people, not to this one's.
    const switched = () => { if (previous && previous !== account) this.fusion.reset('account'); };
    const dir = path.join(this.rootDir, account);
    const file = path.join(dir, DB_NAME);
    if (!create && !fs.existsSync(file)) { this.openError = 'not_set_up'; switched(); return false; }
    const Driver = this.loadDriver();
    if (!Driver) { this.openError = 'no_database_driver'; switched(); return false; }
    try {
      if (create) fs.mkdirSync(dir, { recursive: true });
      this.db = create ? new Driver(file) : new Driver(file, { fileMustExist: true });
      // Times kept in the store are shown to the page: the wall clock.
      this.store = createStore(this.db, { now: this.wallNow, check: this.checkStore });
      this.vault = createVault({ filePath: path.join(dir, KEYS_NAME), store: this.keyStore, isProtected: this.isProtected });
      this.openedFor = account;
      this.openError = '';
    } catch (err) {
      this.openError = err?.code || 'open_failed';
      this.log.warn?.('[Identity] could not open:', err?.message || err);
      if (this.openError === 'identity_store_damaged') this._reportDamage(account, 'not_opened');
      this.close();
      switched();
      return false;
    }
    switched();
    if (this.store.healthy === false) this._reportDamage(account, 'opened');
    this._writeMarker();
    this._applyWatch();
    this._refreshPrints();
    this._armTimer();
    return true;
  }

  /**
   * The store's file failed SQLite's quick check (store.js checkIntegrity). Said once per account
   * and run, in the log, the security log and Status, Problems, the way a damaged workspaces
   * database is (workspaces/recovery.js). `opened`: the file is at the current version and is
   * still used. `not_opened`: an upgrade was waiting, so nothing was written and People answers
   * as a store that cannot be opened (never as "People off").
   */
  _reportDamage(account, outcome) {
    if (this._damageReported.has(account)) return;
    this._damageReported.add(account);
    this.log.warn?.(`[Identity] the People database failed its health check (${outcome})`);
    this.audit('identity_store_damaged', { outcome });
    if (!this.reportProblem) return;
    try {
      this.reportProblem({
        kind: outcome === 'opened' ? 'warning' : 'failed',
        source: 'main',
        where: 'people',
        title: outcome === 'opened' ? DAMAGE.openedTitle : DAMAGE.notOpenedTitle,
        detail: outcome === 'opened' ? DAMAGE.openedDetail : DAMAGE.notOpenedDetail,
      });
    } catch { /* the list is optional */ }
  }

  /** Closes the store. Timers stop; the last state is written down; waiting requests are answered. */
  close() {
    try { this.db?.close?.(); } catch { /* already closed */ }
    this.db = null; this.store = null; this.vault = null; this.openedFor = null;
    this.cache.clear();
    this.pendingVoice?.clear();
    this._markerText = '';
    if (this._timer) { try { this.clearTimer(this._timer); } catch { /* gone */ } this._timer = null; }
    this._flushStateAudit();
    // A request waiting for its speech is answered right after this (as it stands: nobody's when
    // the stretches never came), never left hanging; not inside close, which _open calls.
    for (const wait of this._turnWaits) wait.release();
  }

  /** The local account changed (sign-out, another account): everything about who is here starts again. */
  accountChanged() { this.fusion.reset('account'); this.close(); this._emit('state'); }
  /** The screen locked, the PC slept, the app locked: whoever comes back proves themselves again. */
  reset(reason = 'reset') { this.fusion.reset(typeof reason === 'string' && reason ? reason.slice(0, 40) : 'reset'); }

  /** The engine (re)started: its stretch numbers start over, and earlier ones are never used (D1). */
  voiceEngineStarted() { this.fusion.newRun(); this._wakeTurns(); }

  // ── the marker beside the database (CORE-07) ───────────────────────────────

  _markerPath() { return path.join(this.rootDir, this._account(), MARKER_NAME); }

  /** { on, mode } as last written for this account, or null when there is none (never switched on). */
  _readMarker() {
    try {
      const raw = JSON.parse(fs.readFileSync(this._markerPath(), 'utf8'));
      return { on: raw && raw.on === true, mode: raw && raw.mode === 'enforce' ? 'enforce' : 'log' };
    } catch { return null; }
  }

  /** Writes { on, mode } from the open store when it changed. Only where the store already is. */
  _writeMarker() {
    if (!this.store) return;
    try {
      const on = this.store.meta.get('enabled', '0') === '1';
      const mode = on && this.store.meta.get('policy_mode', 'log') === 'enforce' ? 'enforce' : 'log';
      const text = JSON.stringify({ on, mode });
      if (this._markerText === text) return;
      const file = this._markerPath();
      const temp = `${file}.tmp`;
      fs.writeFileSync(temp, text);
      fs.renameSync(temp, file);
      this._markerText = text;
    } catch (err) { this.log.warn?.('[Identity] marker not written:', err?.message || err); }
  }

  /**
   * People was switched on (the marker says so) but its store cannot be opened now: a damaged
   * file, a driver that does not load, a newer version's file. Not "People off" (CORE-07).
   */
  _storeFault() {
    if (this.store || this._open()) return '';
    return this._markerFault();
  }

  /**
   * The same, when opening was just tried and failed: only the marker is read. No marker means
   * People was never switched on, and nothing changes from before it existed. A build from
   * before the marker that had People on leaves no marker; its file alone proves nothing, since
   * those builds made identity.db at every start. People has not shipped outside test machines,
   * so such an install is switched on again by hand if its store fails on the first new run.
   */
  _markerFault() {
    const marker = this._readMarker();
    return marker && marker.on ? 'cannot_open' : '';
  }

  /** The answer while the store cannot be opened: talk only, in the stage the marker last said. */
  _faultAnswer(kinds, { tool = '', channel = 'voice' } = {}) {
    const marker = this._readMarker() || { mode: 'log' };
    const onlyTalk = kinds.every((kind) => kind === 'talk');
    if (!onlyTalk) {
      const at = this.now();
      if (at - this._faultAuditAt >= FAULT_AUDIT_GAP_MS) {
        this._faultAuditAt = at;
        this.audit('identity_policy', { action: kinds[0] || '', effect: 'deny', reason: 'store_fault', channel, tool, mode: marker.mode });
      }
    }
    return { effect: onlyTalk ? 'allow' : 'deny', mode: marker.mode, reason: 'store_fault', who: '' };
  }

  // ── the time-driven state, and what is written down ────────────────────────

  /** One timer on the next time the state changes by time alone; unref'd, cleared on close. */
  _armTimer() {
    if (this._timer) { try { this.clearTimer(this._timer); } catch { /* gone */ } this._timer = null; }
    let next = null;
    const at = this.now();
    try { next = this.fusion.deadlines().find((when) => when > at) ?? null; } catch { next = null; }
    if (next == null) return;
    this._timer = unref(this.setTimer(() => {
      this._timer = null;
      try { this.fusion.check(); } catch { /* the state is read again at the next question */ }
      this._armTimer();
    }, Math.min(TIMER_MAX_MS, Math.max(1, Math.ceil(next - at)))));
  }

  /** `identity_state` at most every few seconds; a change inside the gap is written when it ends. */
  _auditState(view, typed) {
    const known = (v) => Boolean(v && KNOWN_STATES.has(v.state));
    const entry = {
      state: view.state,
      // A guess names nobody, in the log either (PAGE-12).
      profile: known(view) ? view.profileId || '' : '',
      proved: view.authenticated === true,
      conflict: view.conflict === true,
      typed: typed ? typed.state : '',
    };
    const memo = this._stateAudit;
    const at = this.now();
    if (!memo.timer && at - memo.at >= STATE_AUDIT_GAP_MS) {
      memo.at = at;
      memo.pending = null;
      this.audit('identity_state', entry);
      return;
    }
    memo.pending = entry;
    if (!memo.timer) memo.timer = unref(this.setTimer(() => { memo.timer = null; this._flushStateAudit(); }, Math.max(1, Math.ceil(memo.at + STATE_AUDIT_GAP_MS - at))));
  }

  _flushStateAudit() {
    const memo = this._stateAudit;
    if (memo.timer) { try { this.clearTimer(memo.timer); } catch { /* gone */ } memo.timer = null; }
    if (!memo.pending) return;
    const entry = memo.pending;
    memo.pending = null;
    memo.at = this.now();
    this.audit('identity_state', entry);
  }

  onProfileDeleted(hook) { this.deleteHooks.add(hook); return () => this.deleteHooks.delete(hook); }

  // ── what the page sees ─────────────────────────────────────────────────────

  isSupported() { try { return this.isProtected() === true; } catch { return false; } }
  isEnabled() { return this._open() && this.store.meta.get('enabled', '0') === '1'; }

  _profileView(profile) {
    const consent = this.store.consents.of(profile.id);
    const overrides = this.store.permissions.of(profile.id);
    // The Owner always keeps these two: a stored override of them is not read, and not shown.
    if (profile.role === 'owner') for (const action of roles.OWNER_KEEPS) delete overrides[action];
    return {
      ...profile,
      consent,
      // A yes given to a consent wording that no longer counts: the person is asked again.
      consentOutdated: Object.fromEntries(MODALITIES.map((m) => [m, Boolean(consent[m] && consent[m].outdated)])),
      faceSamples: this.store.templates.count(profile.id, 'face'),
      voiceSamples: this.store.templates.count(profile.id, 'voice'),
      hasPin: Boolean(this.store.credentials.get(profile.id, 'pin')),
      overrides,
      // What the person gets once proven, and which actions need that proof first.
      permissions: roles.matrix(profile.role, overrides),
      needsProof: roles.proofMatrix(profile.role, overrides),
    };
  }

  /** The short row for someone who may not see the whole profile: what a "who are you" picker needs. */
  _reducedView(profile) {
    return { id: profile.id, name: profile.nickname || profile.name, role: profile.role, enabled: profile.enabled, hasPin: Boolean(this.store.credentials.get(profile.id, 'pin')), reduced: true };
  }

  /**
   * The person at the screen as far as People's rules go: proven or not, which profile, and
   * whether they may manage people. Typed, because the People page is worked by hand.
   */
  _who() {
    const view = this.fusion.snapshot('typed');
    const proven = view.authenticated === true && Boolean(view.profileId);
    const profile = proven ? this.store.profiles.get(view.profileId) : null;
    const role = profile && profile.enabled ? profile.role : '';
    return {
      proven: Boolean(role),
      id: role ? profile.id : '',
      role,
      owner: role === 'owner',
      manager: Boolean(role) && this._mayManage(),
    };
  }

  /** A refusal in the page's words (D10): a proof would open it, or this person may not. */
  _refuse(who, word = 'not_allowed') { return fail(who.proven ? word : 'prove_first'); }

  /** The Owner's alone (D8): the rules stage, People off, person memory. */
  _ownerOnly() {
    const who = this._who();
    if (who.owner) return null;
    return this._refuse(who, 'owner_only');
  }

  /**
   * May the person at the screen act on this profile's biometrics (enrol, record, consent yes,
   * remove samples)? An Owner's or an Admin's: the Owner, or that person proven. Anyone else's:
   * a proven manager, who may not put a face or a voice on someone who gets more than they do
   * (D8: whoever's face it is would be recognised as that person). `self`: the person proven
   * themselves may (remove their own samples); removing never gives anything.
   */
  _mayTouchBiometrics(profile, { self = false } = {}) {
    const who = this._who();
    if (who.proven && who.id === profile.id && (self || profile.role === 'owner' || profile.role === 'admin' || who.manager)) return null;
    if (profile.role === 'owner' || profile.role === 'admin') {
      if (who.owner) return null;
      return this._refuse(who, who.manager ? 'owner_only' : 'not_allowed');
    }
    if (who.manager) return !self && this._givesMore(who, profile.role, this.store.permissions.of(profile.id)) ? fail('not_allowed') : null;
    return this._refuse(who);
  }

  /**
   * D8: would a person of `role` with `overrides` get more, once proven, than the proven giver
   * `who` gets themselves, for any kind of action? Never for the Owner (the Owner's role is the
   * top). Used where someone makes a person, changes their role, sets their PIN or their face or
   * voice: each of those lets whoever holds it act as that person.
   */
  _givesMore(who, role, overrides = {}) {
    if (who.owner) return false;
    const giver = who.id ? this.store.profiles.get(who.id) : null;
    if (!giver) return true;
    const own = this.store.permissions.of(giver.id);
    return roles.ACTIONS.some((a) => roles.looser(roles.provenEffect(role, a, overrides), roles.provenEffect(giver.role, a, own)));
  }

  /** Voice recordings of an enrolment that ran out are forgotten, whoever they were for. */
  _dropExpiredVoice() {
    const at = this.now();
    for (const [id, pending] of this.pendingVoice) if (at - pending.at > VOICE_PENDING_MS) this.pendingVoice.delete(id);
  }

  /**
   * What the page is shown. Until People was switched on once nothing is made on the disk: the
   * database file is only looked for. `state` is the typed side (the person at the screen),
   * `heard` the spoken side (who is speaking, as spoken requests are judged).
   */
  status() {
    const opened = this._open();
    const notSetUp = !opened && this.openError === 'not_set_up';
    const fault = opened ? '' : this._markerFault();
    const marker = fault ? this._readMarker() : null;
    const enabled = opened && this.store.meta.get('enabled', '0') === '1';
    let canOpen = opened;
    // Not set up yet is not "unavailable": switching on makes the store, when the driver loads.
    if (notSetUp && !fault) { try { canOpen = Boolean(this.loadDriver()); } catch { canOpen = false; } }
    return {
      supported: this.isSupported(),
      available: canOpen,
      reason: opened || (notSetUp && canOpen) ? '' : this.openError,
      enabled,
      hasOwner: opened ? Boolean(this.store.profiles.owner()) : false,
      biometrics: opened ? this.store.meta.get('biometrics', '1') === '1' : false,
      policyMode: enabled && this.store.meta.get('policy_mode', 'log') === 'enforce' ? 'enforce' : (marker && marker.mode === 'enforce' ? 'enforce' : 'log'),
      // "Each person has their own memory" (memory-scope.js): off at first.
      personMemory: enabled && this.store.meta.get(memoryRules.META_KEY, '0') === '1',
      consentTextVersion: CONSENT_TEXT_VERSION,
      pinLength: faceCore.PIN_LENGTH,
      osProof: this.osProof.info(),
      state: this._publicState('typed'),
      heard: this._heardView(),
      faceReady: enabled ? this._usable('face', FACE_MODEL) : false,
      voiceReady: enabled ? this._usable('voice', this.engineVoiceModel) : false,
      watch: this._watch(),
      fault,
      // The store opened, but SQLite's quick check of its file did not answer ok (see _reportDamage).
      storeDamaged: opened ? this.store.healthy === false : this.openError === 'identity_store_damaged',
      keysLost: this._keysLost(),
      // Version 1: Settings shows People only when this is true, or People is already on (so it can be turned off).
      speakerModel: this._speakerModel(),
    };
  }

  /** The speaker-print model file is there. A question that fails, or that nobody gave, is "no". */
  _speakerModel() {
    try { return this.speakerModelPresent ? this.speakerModelPresent() === true : false; } catch { return false; }
  }

  /** Only by asking the store's own question (vault.js, the other half of service.js), when there is one. */
  _keysLost() {
    try { return typeof this.keysLost === 'function' && this.store ? this.keysLost() === true : false; } catch { return false; }
  }

  /**
   * The state for the page: ids and words, never a score. A guess (candidate, ambiguous) names
   * nobody: no id, no name, no role (PAGE-12). Times are the wall clock's.
   */
  _publicState(channel) {
    const view = this.fusion.snapshot(channel);
    // The face at the screen and the voice that is speaking are two different people: the page
    // is told, even when it asks about the person at the keyboard (the identity chip).
    if (!view.conflict && channel !== 'voice' && this.fusion.snapshot('voice').conflict) view.conflict = true;
    const known = KNOWN_STATES.has(view.state);
    const profile = known && view.profileId && this.store ? this.store.profiles.get(view.profileId) : null;
    const wall = (at) => (at ? Math.round(this.wallNow() + (at - this.now())) : 0);
    return {
      ...view,
      profileId: profile ? view.profileId : null,
      proofUntil: wall(view.proofUntil),
      sessionUntil: wall(view.sessionUntil),
      name: profile ? (profile.nickname || profile.name) : '',
      role: profile ? profile.role : (this.isEnabled() ? 'guest' : ''),
    };
  }

  /** The spoken side for the page: { state, name, conflict, basis }; a name only for a known speaker. */
  _heardView() {
    if (!this.store) return { state: 'unknown', name: '', conflict: false, basis: 'none' };
    const view = this.fusion.snapshot('voice');
    const profile = KNOWN_STATES.has(view.state) && view.profileId ? this.store.profiles.get(view.profileId) : null;
    return { state: view.state, name: profile ? (profile.nickname || profile.name) : '', conflict: view.conflict === true, basis: view.basis };
  }

  /** Some enabled person agreed to this kind and has samples of `model` (any model when none is known). */
  _usable(modality, model) {
    try {
      return this.store.profiles.list().some((p) => p.enabled && this.store.consents.granted(p.id, modality)
        && (model ? this._modelMatches(p.id, modality, model) : this.store.templates.count(p.id, modality) > 0));
    } catch { return false; }
  }

  /** D3: this person can be seen: enabled, face consent, face samples of the face model in use. */
  _hasUsableFace(profileId) {
    try {
      if (!this.store) return false;
      const profile = this.store.profiles.get(String(profileId || ''));
      return Boolean(profile && profile.enabled && this.store.consents.granted(profile.id, 'face') && this._modelMatches(profile.id, 'face', FACE_MODEL));
    } catch { return false; }
  }

  /** The stored samples of this kind were made by exactly this model: name and version (D1). */
  _modelMatches(profileId, modality, model) {
    const row = this.store.templates.rows(profileId, modality)[0];
    return Boolean(row) && match.sameModel({ name: row.model, version: row.model_version }, model);
  }

  _storedVersion(profileId, modality) {
    const row = this.store.templates.rows(profileId, modality)[0];
    return row ? String(row.model_version || '') : '';
  }

  // ── the camera watch (per account, in the store) ───────────────────────────

  /** { camera, everySec }: whether the page looks on its own, and how often. */
  _watch() {
    if (!this.store) return { ...WATCH_DEFAULT };
    try {
      const every = Number(this.store.meta.get('watch_every', String(WATCH_DEFAULT.everySec)));
      return { camera: this.store.meta.get('watch_camera', '0') === '1', everySec: WATCH_PERIODS.includes(every) ? every : WATCH_DEFAULT.everySec };
    } catch { return { ...WATCH_DEFAULT }; }
  }

  /** A look counts for 2.5 periods of the watch, within fixed bounds (CORE-20). */
  _applyWatch() {
    if (this._faceFreshFixed) return;
    const ms = Math.min(FACE_FRESH_MAX_MS, Math.max(FACE_FRESH_MIN_MS, Math.round(FACE_FRESH_LOOKS * this._watch().everySec * 1000)));
    this.fusion.setTimes({ faceFreshMs: ms });
  }

  /**
   * The camera watch. Switching it on needs what managing people needs; switching it off, or
   * changing how often it looks, needs nothing (fewer looks, never more power).
   */
  setWatch({ camera, everySec } = {}) {
    if (!this.isEnabled()) return fail('disabled');
    const before = this._watch();
    const next = { ...before };
    if (camera !== undefined) {
      if (typeof camera !== 'boolean') return fail('bad_input');
      next.camera = camera;
    }
    if (everySec !== undefined) {
      if (!WATCH_PERIODS.includes(everySec)) return fail('bad_input');
      next.everySec = everySec;
    }
    if (next.camera && !before.camera && !this._mayManage()) return fail(this._manageRefusal());
    this.store.meta.set('watch_camera', next.camera ? '1' : '0');
    this.store.meta.set('watch_every', String(next.everySec));
    this._applyWatch();
    // The watch is off: what the camera saw is no evidence any more.
    if (before.camera && !next.camera) this.fusion.clearFaces();
    if (before.camera !== next.camera || before.everySec !== next.everySec) {
      this.audit('identity_change', { what: 'watch', camera: next.camera, everySec: next.everySec, by: this._managerId() });
    }
    this._emit('changed');
    return { ok: true, status: this.status() };
  }

  /** D10: `not_allowed` to someone proven, or known and refused whatever the proof; else `prove_first`. */
  _manageRefusal() {
    const actor = this.actor('typed');
    if (actor.authenticated) return 'not_allowed';
    const verdict = policy.decide(actor, 'manage_people');
    return verdict.effect === 'deny' && actor.profile ? 'not_allowed' : 'prove_first';
  }

  /**
   * The people, as much as the person at the screen may see: nothing while People is off; the
   * short row (id, shown name, role, hasPin) to someone not proven; their own whole row and the
   * short rows of the others to a proven person who does not manage people; everything to a
   * proven Owner or Admin (or anyone the Owner gave manage_people).
   */
  listProfiles() {
    if (!this._open()) return fail('unavailable', { profiles: [] });
    this._dropExpiredVoice();
    const extra = { roles: roles.ROLES, actions: roles.ACTIONS, effects: roles.EFFECTS, sensitive: roles.SENSITIVE };
    if (!this.isEnabled()) return { ok: true, profiles: [], ...extra };
    const who = this._who();
    const all = this.store.profiles.list();
    const profiles = all.map((p) => (who.manager || (who.proven && who.id === p.id) ? this._profileView(p) : this._reducedView(p)));
    return { ok: true, profiles, ...extra };
  }

  /**
   * Tells the page. After a change of people or switches ('changed') the marker beside the
   * database and the way speech is judged (D1 or D2) are brought up to date first.
   */
  _emit(type) {
    if (type === 'changed') { this._writeMarker(); this._refreshPrints(); }
    try { this.send({ type, status: this.status() }); } catch { /* window gone */ }
  }

  // ── who is asking ──────────────────────────────────────────────────────────

  /** The actor for policy.js, built from the fusion state. Only a known person has a profile. */
  actor(channel = 'voice') {
    const enabled = this.isEnabled();
    if (!enabled) return { enabled: false, state: 'unknown', profile: null, authenticated: false };
    const view = this.fusion.snapshot(channel === 'typed' ? 'typed' : 'voice');
    return this._actorFor(view.state, view.profileId, view.authenticated);
  }

  /**
   * A guess (candidate) is nobody: it carries no profile, so no role can be read from it.
   * `personMemory`: "each person has their own memory" is on (policy.js reads it for D7).
   */
  _actorFor(state, profileId, authenticated) {
    const known = KNOWN_STATES.has(state);
    const profile = known && profileId ? this.store.profiles.get(profileId) : null;
    if (!profile) return { enabled: true, state: known ? 'unknown' : state, profile: null, authenticated: false, personMemory: false };
    return {
      enabled: true,
      state,
      authenticated: authenticated === true,
      profile: { id: profile.id, role: profile.role, enabled: profile.enabled, overrides: this.store.permissions.of(profile.id) },
      personMemory: this.personMemory(),
    };
  }

  /**
   * policy.js's answer for one kind, with D7: while "each person has their own memory" is off
   * there is one memory, the Owner's, and own_memory is nobody else's.
   */
  _judge(actor, kind) {
    const verdict = policy.decide(actor, kind);
    if (kind === 'own_memory' && actor.enabled && verdict.effect !== 'deny' && actor.profile?.role !== 'owner' && !this.personMemory()) {
      return { effect: 'deny', reason: 'role_denies', role: actor.profile?.role || 'guest' };
    }
    return verdict;
  }

  /** The strictest answer over every kind a call touches; `action` says which kind gave it. */
  _judgeAll(actor, kinds) {
    let worst = null;
    for (const kind of kinds) {
      const verdict = this._judge(actor, kind);
      if (!worst || (roles.STRICTNESS[verdict.effect] ?? 3) > (roles.STRICTNESS[worst.effect] ?? 3)) worst = { ...verdict, action: kind };
    }
    return worst || { effect: 'deny', reason: 'unknown_action', action: '' };
  }

  /** "May the person Jarvis is dealing with do this?" Written to the audit log when not a plain allow. */
  decide(action, { channel = 'voice', quiet = false } = {}) {
    if (this._storeFault()) {
      const answer = this._faultAnswer([clip(action, 40)], { channel: channel === 'typed' ? 'typed' : 'voice' });
      return { effect: answer.effect, reason: 'store_fault', state: 'unknown', profileId: null };
    }
    const actor = this.actor(channel);
    const verdict = this._judge(actor, action);
    if (!quiet && actor.enabled && verdict.effect !== 'allow') {
      this.audit('identity_policy', { action, effect: verdict.effect, reason: verdict.reason, role: verdict.role || '', profile: actor.profile?.id || '', channel });
    }
    return { ...verdict, state: actor.state, profileId: actor.profile?.id || null };
  }

  /**
   * Whether the answers above are followed at a tool call (`enforce`) or only recorded (`log`).
   * It starts as `log`: a rule that would block is written down and the action goes on, so wrong
   * blocks show up before anyone is stopped by one. While the store cannot be opened: the stage
   * the marker beside it last said.
   */
  policyMode() {
    if (this.isEnabled()) return this.store.meta.get('policy_mode', 'log') === 'enforce' ? 'enforce' : 'log';
    if (this._storeFault()) return this._readMarker()?.mode === 'enforce' ? 'enforce' : 'log';
    return 'log';
  }

  /**
   * What the engine's gate starts in and is kept at: { enabled, mode }. A store that cannot be
   * opened while the marker says People is on keeps the gate on, in the marker's stage.
   */
  gateState() {
    try {
      if (this.isEnabled()) return { enabled: true, mode: this.policyMode() };
      if (this._storeFault()) return { enabled: true, mode: this._readMarker()?.mode === 'enforce' ? 'enforce' : 'log' };
    } catch { /* below */ }
    return { enabled: false, mode: 'log' };
  }

  setPolicyMode({ mode } = {}) {
    if (!this.isEnabled()) return fail('disabled');
    if (mode !== 'log' && mode !== 'enforce') return fail('bad_input');
    // The rules stage is one of the Owner's master switches (D8).
    const refused = this._ownerOnly();
    if (refused) return refused;
    this.store.meta.set('policy_mode', mode);
    this.audit('identity_change', { what: mode === 'enforce' ? 'rules_enforced' : 'rules_log_only', by: this._managerId() });
    this._emit('changed');
    return { ok: true, status: this.status() };
  }

  /**
   * The answer for the engine's question before a tool call, with the stage it is in, at once:
   * a stretch of speech main has not heard about yet counts as nobody's. The engine's own
   * question goes through answerToolAsync, which waits a moment for it.
   *
   * @param {{ action?: string, actions?: string[], channel?: 'voice'|'typed', origin?: 'spoken'|'typed'|'scheduled',
   *   tool?: string, stretches?: [number, number]|null, who?: string }} ask
   * @returns {{ effect: 'allow'|'confirm'|'prove'|'deny', mode: 'log'|'enforce', reason: string, who: string }}
   */
  answerTool(ask = {}) {
    try {
      return this._answer(ask || {});
    } catch (err) {
      this.log.warn?.('[Identity] could not answer:', err?.message || err);
      return this._brokenAnswer(ask);
    }
  }

  /**
   * The same answer, after waiting (at most TURN_WAIT_MS, never blocking the process) for the
   * stretches of speech behind a spoken request that main has not heard about yet (D1).
   */
  answerToolAsync(ask = {}) {
    try {
      const range = this._spokenRange(ask || {});
      if (!range || !this.isEnabled() || this.fusion.judgeTurn(range[0], range[1]).missing.length === 0 || this._turnWaits.size >= TURN_WAITS_MAX) {
        return Promise.resolve(this.answerTool(ask));
      }
      const run = this.fusion.run();
      return new Promise((resolve) => {
        const wait = { done: false, timer: null };
        const finish = () => {
          if (wait.done) return;
          wait.done = true;
          if (wait.timer) { try { this.clearTimer(wait.timer); } catch { /* gone */ } }
          this._turnWaits.delete(wait);
          // The engine started again while this waited: its numbers now mean other stretches.
          resolve(this.fusion.run() === run ? this.answerTool(ask) : this.answerTool({ ...ask, stretches: null }));
        };
        wait.check = () => { if (this.fusion.run() !== run || this.fusion.judgeTurn(range[0], range[1]).missing.length === 0) finish(); };
        wait.release = () => {
          if (wait.done) return;
          if (wait.timer) { try { this.clearTimer(wait.timer); } catch { /* gone */ } wait.timer = null; }
          queueMicrotask(finish);
        };
        wait.timer = unref(this.setTimer(finish, TURN_WAIT_MS));
        this._turnWaits.add(wait);
      });
    } catch (err) {
      this.log.warn?.('[Identity] could not answer:', err?.message || err);
      return Promise.resolve(this._brokenAnswer(ask));
    }
  }

  /** A stretch of speech arrived (or the evidence was dropped): waiting requests look again. */
  _wakeTurns() {
    for (const wait of [...this._turnWaits]) { try { wait.check(); } catch { /* answered at its timer */ } }
  }

  /** Something here failed: the stage decides. Enforced: only talk passes; else nothing is blocked. */
  _brokenAnswer(ask) {
    let gate = { enabled: false, mode: 'log' };
    try { gate = this.gateState(); } catch { /* People off */ }
    if (!gate.enabled) return { effect: 'allow', mode: 'log', reason: 'identity_off', who: '' };
    const onlyTalk = this._kinds(ask || {}).every((kind) => kind === 'talk');
    return { effect: onlyTalk ? 'allow' : 'deny', mode: gate.mode, reason: 'store_fault', who: '' };
  }

  /** Every kind a call touches, without repeats; none at all is an unknown kind (denied). */
  _kinds({ action, actions } = {}) {
    const out = [];
    for (const kind of [...(Array.isArray(actions) ? actions : []), action]) {
      if (typeof kind !== 'string' || !kind) continue;
      const clean = clip(kind, 40);
      if (!out.includes(clean)) out.push(clean);
      if (out.length >= 16) break;
    }
    return out.length ? out : [''];
  }

  /** Where the request came from: 'typed' (the person at the screen), 'scheduled' or 'spoken'. */
  _origin({ channel, origin } = {}) {
    if (origin === 'scheduled') return 'scheduled';
    if (origin === 'typed' || channel === 'typed') return 'typed';
    return 'spoken';
  }

  /** [first, last] of a spoken request judged by its stretches (D1), or null. */
  _spokenRange(ask) {
    if (this._origin(ask) !== 'spoken' || !this.fusion.printsInUse()) return null;
    const s = ask.stretches;
    if (!Array.isArray(s) || s.length !== 2 || !Number.isInteger(s[0]) || !Number.isInteger(s[1]) || s[0] < 0 || s[1] < s[0]) return null;
    return [s[0], s[1]];
  }

  _answer(ask) {
    const kinds = this._kinds(ask);
    const channel = ask.channel === 'typed' ? 'typed' : 'voice';
    const origin = this._origin(ask);
    const tool = clip(ask.tool, 80);
    if (this._storeFault()) return this._faultAnswer(kinds, { tool, channel });
    const mode = this.policyMode();
    if (!this.isEnabled()) return { effect: 'allow', mode, reason: 'identity_off', who: '' };

    let actor;
    let unclear = false;
    if (origin === 'scheduled') actor = this._scheduledActor(ask.who);
    else if (origin === 'typed') actor = this.actor('typed');
    else if (this.fusion.printsInUse()) ({ actor, unclear } = this._spokenActor(ask.stretches));
    else actor = this.actor('voice'); // D2: no speaker prints: the active person (plan 3.2)

    const verdict = this._judgeAll(actor, kinds);
    const reason = unclear && verdict.effect !== 'allow' ? 'speaker_unclear' : verdict.reason;
    const who = actor.profile && KNOWN_STATES.has(actor.state) ? actor.profile.id : '';
    if (verdict.effect !== 'allow') {
      this.audit('identity_policy', {
        action: verdict.action, actions: kinds.join(','), effect: verdict.effect, reason, role: verdict.role || '',
        profile: who, channel, origin, tool, mode,
      });
    }
    return { effect: verdict.effect, mode, reason, who };
  }

  /**
   * D1: a spoken request is person P's only when every stretch behind it was printed, not mixed
   * and recognised as P (with the stored samples' model). A proof counts only when it is P's.
   * A face at the screen that is clearly somebody else makes it ambiguous (plan 3.1).
   */
  _spokenActor(stretches) {
    const s = Array.isArray(stretches) && stretches.length === 2 && Number.isInteger(stretches[0]) && Number.isInteger(stretches[1]) ? stretches : null;
    const turn = s ? this.fusion.judgeTurn(s[0], s[1]) : null;
    if (!turn || !turn.profileId) return { actor: { ...GUEST_ACTOR }, unclear: true };
    const faces = this.fusion.faces();
    const sole = faces.length === 1 && faces[0].verdict === 'recognized' ? faces[0].profileId : null;
    if (sole && sole !== turn.profileId) return { actor: { ...GUEST_ACTOR, state: 'ambiguous' }, unclear: false };
    const typed = this.fusion.snapshot('typed');
    const proven = typed.authenticated && typed.basis === 'proof' && typed.profileId === turn.profileId;
    const actor = this._actorFor(proven ? 'authenticated' : 'recognized', turn.profileId, proven);
    return { actor, unclear: !actor.profile };
  }

  /** D5: a scheduled prompt is the person who made it: recognised, never proven; else a guest. */
  _scheduledActor(who) {
    const id = typeof who === 'string' ? clip(who, 40) : '';
    const profile = id ? this.store.profiles.get(id) : null;
    if (!profile || !profile.enabled) return { ...GUEST_ACTOR };
    return this._actorFor('recognized', profile.id, false);
  }

  /**
   * HS-06: the role of a known, enabled profile ('' for nobody or a removed / switched-off profile).
   * Only for a `who` the rules themselves answered with (answerTool); never a guess.
   */
  roleOf(profileId) {
    try {
      if (typeof profileId !== 'string' || !profileId || !this.isEnabled()) return '';
      const profile = this.store.profiles.get(clip(profileId, 40));
      return profile && profile.enabled ? String(profile.role || '') : '';
    } catch { return ''; }
  }

  /** People pages are worked by hand, so the channel is `typed`. */
  _mayManage() { return policy.decide(this.actor('typed'), 'manage_people').effect === 'allow'; }
  /** Who is acting at the screen, for the audit's `by`: a known person only, never a guess. */
  _managerId() { return this.actor('typed').profile?.id || ''; }
  _actingRole() { return this.actor('typed').profile?.role || 'guest'; }

  // ── switching on ───────────────────────────────────────────────────────────

  /**
   * First time: makes the Owner profile (the person of this installation's local account) with a
   * PIN, and proves them. Before that, a proof this installation already has is asked: the Face
   * Lock PIN (`lockPin`) when Face Lock is set up. Without Face Lock nothing else is asked (as
   * before), and the answer says so (`ownerProof: 'none'`).
   *
   * The Owner row and the sealed PIN are made in one step: on any failure nothing is left. Where
   * the key file is written in the background (the app's key store), the answer comes only after
   * that write reached the disk (a promise then); a failed write takes the Owner away again.
   *
   * Later: switching on needs the Owner's PIN, switching off a proven Owner (D8). Switching off
   * keeps everything stored.
   */
  setEnabled({ enabled, ownerName, pin, lockPin } = {}) {
    if (!enabled) {
      // Never set up: there is nothing to switch off.
      if (!this._open()) return this.openError === 'not_set_up' ? { ok: true, status: this.status() } : fail('unavailable');
      const store = this.store;
      if (store.meta.get('enabled', '0') !== '1') return { ok: true, status: this.status() };
      const refused = this._ownerOnly();
      if (refused) return refused;
      store.meta.set('enabled', '0');
      this.fusion.reset('disabled');
      this.cache.clear();
      this.pendingVoice.clear();
      this.audit('identity_change', { what: 'disabled', by: this._managerId() });
      this._emit('changed');
      return { ok: true, status: this.status() };
    }
    if (!this._open({ create: true })) return fail('unavailable');
    if (!this.isSupported()) return fail('unsupported');
    if (this._switchingOn) return fail('busy');
    const store = this.store;
    let owner = store.profiles.owner();
    // An Owner left with no readable PIN by an earlier first switch-on that failed half-way, while
    // People was never on: that is "not set up yet", not a locked People.
    if (owner && store.meta.get('enabled', '') === '' && this._pinState(owner.id).state !== 'ok') {
      store.profiles.remove(owner.id);
      try { this.vault.dropKey(owner.id); } catch { /* the key file is not written over */ }
      owner = null;
    }
    if (owner) {
      if (this.keysLost()) return fail('keys_lost');
      // Switching back on: the Owner's PIN, so that whoever sits at the open app cannot do it.
      const proof = this._checkPin(owner.id, String(pin ?? ''));
      if (!proof.ok) return proof;
      store.meta.set('enabled', '1');
      this.fusion.prove(owner.id, 'pin');
      this.audit('identity_change', { what: 'enabled', by: owner.id });
      this._emit('changed');
      return { ok: true, status: this.status() };
    }

    const name = clip(ownerName, LIMITS.name);
    if (!name) return fail('name_needed');
    if (!faceCore.isValidPin(String(pin ?? ''))) return fail('weak_pin');
    const install = this._installProof(lockPin);
    if (!install.ok) return install;
    const id = store.newId();
    try {
      store.transaction(() => {
        store.profiles.insert({ id, name, role: 'owner', relationship: 'self', account: this._account() });
        this._writePin(id, String(pin));
      });
    } catch (err) {
      try { this.vault.dropKey(id); } catch { /* no key was made, or the file is not written over */ }
      return fail(err?.code === 'secure_storage_unavailable' ? 'unsupported' : 'not_saved');
    }
    const finish = () => {
      store.meta.set('enabled', '1');
      this.fusion.prove(id, 'pin');
      this.audit('identity_change', { what: 'owner_created', profile: id, ownerProof: install.method });
      this.audit('identity_change', { what: 'enabled', by: id });
      this._emit('changed');
      return { ok: true, ownerProof: install.method, status: this.status() };
    };
    if (typeof this.keyStore?.flush !== 'function') return finish();
    // The app's key store writes in the background: wait for the key file before saying yes.
    this._switchingOn = Promise.resolve(this.vault.written())
      .then((saved) => {
        if (this.store !== store) return fail('interrupted');
        if (saved) return finish();
        store.profiles.remove(id);
        try { this.vault.dropKey(id); } catch { /* nothing more can be done */ }
        return fail('not_saved');
      }, () => fail('not_saved'))
      .finally(() => { this._switchingOn = null; });
    return this._switchingOn;
  }

  /**
   * main.js hands in how to ask for a proof this installation already has before the first Owner
   * is made: `{ isSetUp: () => boolean, check: (pin) => { ok, reason, status? } }` (Face Lock).
   */
  attachInstallProof(proof) {
    this.installProof = proof && typeof proof.isSetUp === 'function' && typeof proof.check === 'function' ? proof : null;
  }

  /** The Face Lock PIN when Face Lock is set up; otherwise nothing (`method: 'none'`). */
  _installProof(lockPin) {
    const proof = this.installProof;
    let setUp = false;
    try { setUp = Boolean(proof) && proof.isSetUp() === true; } catch { setUp = false; }
    if (!setUp) return { ok: true, method: 'none' };
    if (!lockPin) return fail('pin_needed', { proof: 'facelock' });
    let answer = null;
    try { answer = proof.check(String(lockPin)); } catch { answer = null; }
    if (answer && answer.ok === true) return { ok: true, method: 'facelock' };
    this.audit('identity_auth', { ok: false, method: 'facelock', purpose: 'owner_setup' });
    const left = Number(answer?.status?.attemptsLeft);
    const wait = Number(answer?.status?.lockoutMs);
    return fail(answer?.reason === 'lockout' ? 'locked_out' : 'wrong_pin', {
      proof: 'facelock',
      ...(Number.isFinite(left) ? { attemptsLeft: left } : {}),
      ...(Number.isFinite(wait) && wait > 0 ? { lockoutMs: wait } : {}),
    });
  }

  /** The one switch that stops face and voice matching at once; profiles and rules stay. */
  setBiometrics({ on } = {}) {
    if (!this._open()) return fail('unavailable');
    // People off: there is nothing to switch, and nobody to ask for a proof.
    if (!this.isEnabled()) return fail('disabled');
    // Switching OFF is always allowed, to anyone at the app: stopping the camera needs no proof.
    // ON needs a proven manager, in every state.
    if (on) {
      const who = this._who();
      if (!who.manager) return this._refuse(who);
    }
    this.store.meta.set('biometrics', on ? '1' : '0');
    if (!on) { this.fusion.reset('biometrics_off'); this.cache.clear(); this.pendingVoice.clear(); }
    this.audit('identity_change', { what: on ? 'biometrics_on' : 'biometrics_off', by: this._managerId() });
    this._emit('changed');
    return { ok: true, status: this.status() };
  }

  _biometricsOn() { return this.isEnabled() && this.store.meta.get('biometrics', '1') === '1'; }

  // ── people ─────────────────────────────────────────────────────────────────

  saveProfile(input = {}) {
    if (!this.isEnabled()) return fail('disabled');
    const who = this._who();
    if (!who.manager) return this._refuse(who);
    const store = this.store;
    const existing = input.id ? store.profiles.get(String(input.id)) : null;
    if (input.id && !existing) return fail('not_found');

    const name = clip(input.name, LIMITS.name);
    if (!name) return fail('name_needed');
    const role = existing?.role === 'owner' ? 'owner' : String(input.role || existing?.role || 'family');
    if (!roles.isRole(role)) return fail('bad_role');
    // There is one Owner, made when the feature was switched on.
    if (role === 'owner' && existing?.role !== 'owner') return fail('one_owner');
    // Only the Owner makes, changes or unmakes an Admin, and only the Owner changes the Owner (D8).
    const touchesAdmin = role === 'admin' || existing?.role === 'admin' || existing?.role === 'owner';
    if (touchesAdmin && !who.owner) return fail('owner_only');
    // Nobody gives a person more than they get themselves (D8), and nobody but the Owner changes
    // their own role: a new person's role, or a changed one, is measured against the giver's.
    if (!who.owner && (!existing || existing.role !== role)) {
      if (existing && existing.id === who.id) return fail('not_allowed');
      if (this._givesMore(who, role, existing ? store.permissions.of(existing.id) : {})) return fail('not_allowed');
    }
    // A new person's PIN is checked before anything is made.
    const newPin = !existing && input.pin != null && input.pin !== '' ? String(input.pin) : null;
    if (newPin !== null && !faceCore.isValidPin(newPin)) return fail('weak_pin');

    const next = {
      name,
      nickname: clip(input.nickname, LIMITS.nickname),
      relationship: clip(input.relationship, LIMITS.relationship),
      role,
      language: clip(input.language, LIMITS.language),
      style: clip(input.style, LIMITS.style),
      picturePath: existing?.picturePath || '',
      // The Owner cannot be disabled: nobody could switch them back on.
      enabled: existing?.role === 'owner' ? true : input.enabled !== false,
      // Their memory may be used while others are around (memory-scope.js). Not named: as it was.
      privateWithOthers: typeof input.privateWithOthers === 'boolean' ? input.privateWithOthers : existing?.privateWithOthers === true,
    };
    let saved;
    if (existing) {
      saved = store.profiles.update(existing.id, next);
      if (!saved.enabled) { this.fusion.forget(saved.id); this.cache.delete(saved.id); this.pendingVoice.delete(saved.id); }
    } else {
      if (store.profiles.list().length >= MAX_PROFILES) return fail('too_many');
      // The person and their sealed PIN in one step: a PIN that cannot be sealed (no protected
      // secret store) leaves no person without a PIN behind.
      const id = store.newId();
      try {
        saved = store.transaction(() => {
          const made = store.profiles.insert({ ...next, id, account: this._account() });
          if (newPin !== null) this._writePin(id, newPin);
          return made;
        });
      } catch (err) {
        try { this.vault.dropKey(id); } catch { /* no key was made, or the file is not written over */ }
        return fail(err?.code === 'secure_storage_unavailable' ? 'unsupported' : 'not_saved');
      }
    }
    const done = () => {
      this.audit('identity_change', { what: existing ? 'profile_changed' : 'profile_created', profile: saved.id, role: saved.role, by: this._managerId() });
      if ((existing?.privateWithOthers === true) !== (saved.privateWithOthers === true)) {
        this.audit('identity_change', { what: saved.privateWithOthers ? 'memory_with_others_on' : 'memory_with_others_off', profile: saved.id, by: this._managerId() });
      }
      this._emit('changed');
      return { ok: true, profile: this._profileView(saved) };
    };
    // A new person with a PIN got a new key. Where the key file is written in the background (the
    // app's key store), the answer waits for that write, as the first switch-on does; a failed
    // write takes the person away again, so no PIN is left that no key opens.
    if (existing || newPin === null || typeof this.keyStore?.flush !== 'function') return done();
    return this._afterKeyWrite(done, () => {
      if (this.store !== store) return;
      store.profiles.remove(saved.id);
      try { this.vault.dropKey(saved.id); } catch { /* nothing more can be done */ }
    }, store);
  }

  /**
   * Waits for the newest key file write (vault.written()): `done()` when it reached the disk,
   * else `undo()` and not_saved. For a change that just made a person's key.
   */
  _afterKeyWrite(done, undo, store = this.store) {
    return Promise.resolve(this.vault.written())
      .then((ok) => {
        if (this.store !== store) return fail('interrupted');
        if (ok) return done();
        undo();
        return fail('not_saved');
      }, () => { undo(); return fail('not_saved'); });
  }

  /** Removes the person and everything kept for them: templates, PIN, rules, consent, memory. */
  deleteProfile({ id } = {}) {
    if (!this.isEnabled()) return fail('disabled');
    const who = this._who();
    if (!who.manager) return this._refuse(who);
    const profile = this.store.profiles.get(String(id || ''));
    if (!profile) return fail('not_found');
    if (profile.role === 'owner') return fail('owner_stays');
    if (profile.role === 'admin' && !who.owner) return fail('owner_only');
    this.store.profiles.remove(profile.id);
    // Without its key, sealed rows in any old copy of the database cannot be opened either.
    try { this.vault.dropKey(profile.id); } catch (err) { this.log.warn?.('[Identity] key not removed:', err?.message || err); }
    this.cache.delete(profile.id);
    this.pendingVoice.delete(profile.id);
    this.fusion.forget(profile.id);
    for (const hook of this.deleteHooks) { try { hook(profile.id); } catch (err) { this.log.warn?.('[Identity] delete hook:', err?.message || err); } }
    this.audit('identity_change', { what: 'profile_deleted', profile: profile.id, by: this._managerId() });
    this._emit('changed');
    return { ok: true };
  }

  /**
   * One override on top of a person's role (D8): only by a proven person who may change
   * permissions; on an Owner or an Admin only by the Owner; on a sensitive kind only by the Owner;
   * never looser than what the giver gets themselves; and nobody takes changing permissions or
   * managing people from the Owner. Clearing an override (back to the role) follows the same
   * rules: a sensitive kind's only by the Owner, and not when the role's own answer would be
   * looser than the giver's. Looser is compared as a proven person gets it (`prove` is `allow`
   * once proven), so `prove` is never a way round `confirm`.
   */
  setPermission({ profileId, action, effect } = {}) {
    if (!this.isEnabled()) return fail('disabled');
    const who = this._who();
    if (!who.proven || policy.decide(this.actor('typed'), 'change_permissions').effect !== 'allow') return this._refuse(who);
    const profile = this.store.profiles.get(String(profileId || ''));
    if (!profile) return fail('not_found');
    if (!roles.isAction(action)) return fail('bad_action');
    if (effect != null && effect !== '' && !roles.isEffect(effect)) return fail('bad_effect');
    if ((profile.role === 'owner' || profile.role === 'admin') && !who.owner) return fail('owner_only');
    if (effect && profile.role === 'owner' && roles.OWNER_KEEPS.includes(action)) return fail('owner_keeps');
    // Set or cleared, an override on a sensitive kind is the Owner's alone (D8).
    if (roles.isSensitive(action) && !who.owner) return fail('owner_only');
    if (!(profile.role === 'owner' && roles.OWNER_KEEPS.includes(action))) {
      // The Owner is measured by the Owner's role (an override the Owner put on themselves does not
      // stop them taking it off again); anyone else by what they get themselves.
      const giver = this.store.profiles.get(who.id);
      const own = roles.provenEffect(giver.role, action, who.owner ? {} : this.store.permissions.of(giver.id));
      const after = { ...this.store.permissions.of(profile.id) };
      if (effect) after[action] = effect; else delete after[action];
      if (roles.looser(roles.provenEffect(profile.role, action, after), own)) return fail('not_allowed');
    }
    this.store.permissions.set(profile.id, action, effect || null);
    this.audit('identity_change', { what: 'permission', profile: profile.id, action, effect: effect || 'role_default', by: this._managerId() });
    this._emit('changed');
    return { ok: true, profile: this._profileView(profile) };
  }

  // ── each person's own memory (memory-scope.js) ─────────────────────────────

  /** The folder of the local account's identity data (D9); each person's memory folder is under it. */
  accountDir() { return path.join(this.rootDir, this._account()); }

  /** main.js hands the memory scope in; until then the memory controls below answer "unavailable". */
  attachMemoryScope(scope) { this.memoryScope = scope || null; }

  /** "Each person has their own memory" is on (and People is on). Off: memory is the account's, as before. */
  personMemory() { try { return memoryRules.personMemoryOn(this); } catch { return false; } }

  /** The switch. One of the Owner's master switches, as the rules stage is (D8). */
  setPersonMemory({ on } = {}) {
    if (!this.isEnabled()) return fail('disabled');
    if (typeof on !== 'boolean') return fail('bad_input');
    const refused = this._ownerOnly();
    if (refused) return refused;
    this.store.meta.set(memoryRules.META_KEY, on ? '1' : '0');
    this.audit('identity_change', { what: on ? 'person_memory_on' : 'person_memory_off', by: this._managerId() });
    this._emit('changed');
    return { ok: true, status: this.status() };
  }

  /** Who the engine is talking to (POST /beta/identity/speaker): names and preferences, no id. Changes nothing. */
  speakerState() { return this.memoryScope ? this.memoryScope.speakerState() : memoryRules.speakerState(this); }

  // A person's own memory controls. Who may do what is decided in memory-scope.js, from the person at the screen.
  memoryInfo(args) { return this.memoryScope ? this.memoryScope.info(args) : fail('unavailable'); }
  mayExportMemory(args) { return this.memoryScope ? this.memoryScope.mayExport(args) : fail('unavailable'); }
  /** `file` is chosen in the main process's own save dialog (identity-handlers.js), never by the page. */
  exportMemory(args, file) { return this.memoryScope ? this.memoryScope.exportTo(args, file) : fail('unavailable'); }
  pauseMemory(args) { return this.memoryScope ? this.memoryScope.pause(args) : fail('unavailable'); }
  deleteMemory(args) { return this.memoryScope ? this.memoryScope.remove(args) : fail('unavailable'); }

  // ── consent ────────────────────────────────────────────────────────────────

  /**
   * The person's own yes or no to one kind of data. A no removes what was kept of that kind at
   * once, and the person's key is replaced (`_rotateKey`), so a copy of the removed rows cannot be
   * opened with the key that stays.
   *
   * Giving it: for an Owner or an Admin the Owner, or that person proven; for anyone else a
   * proven manager (they vouch that the person is there and agreed).
   * Taking it back: the person proven, a proven manager (within D8), or anyone at all when the
   * profile has no PIN (there is nobody to prove then).
   * `recorded_by` is the proven person's id, else 'unproven'.
   */
  setConsent({ profileId, modality, granted, textVersion } = {}) {
    if (!this.isEnabled()) return fail('disabled');
    const profile = this.store.profiles.get(String(profileId || ''));
    if (!profile) return fail('not_found');
    if (!MODALITIES.includes(modality)) return fail('bad_modality');
    if (granted) {
      const refused = this._mayTouchBiometrics(profile);
      if (refused) return refused;
      if (textVersion !== CONSENT_TEXT_VERSION) return fail('old_consent_text');
    } else if (this.store.credentials.get(profile.id, 'pin')) {
      const refused = this._mayTouchBiometrics(profile, { self: true });
      if (refused) return refused;
    }
    const who = this._who();
    const by = who.proven ? who.id : 'unproven';
    this.store.consents.record(profile.id, modality, Boolean(granted), CONSENT_TEXT_VERSION, by);
    let removed = 0;
    if (!granted && (modality === 'face' || modality === 'voice')) {
      removed = this.store.templates.clear(profile.id, modality);
      this.cache.delete(profile.id);
      if (modality === 'voice') this.pendingVoice.delete(profile.id);
      // Only that kind of evidence goes: a PIN proof did not come from it and stays (D4).
      this.fusion.forget(profile.id, { modality });
      if (removed) this._rotateKey(profile.id);
    }
    this.audit('identity_change', { what: granted ? 'consent_given' : 'consent_withdrawn', profile: profile.id, modality, removed, by });
    this._emit('changed');
    return { ok: true, profile: this._profileView(profile) };
  }

  /**
   * A new key for a person whose samples were removed: what stays (the PIN record, the other
   * kind's samples) is sealed again under it and the old key goes. Safe against a stop half-way:
   *   1. the new key is written beside the old one (and must reach the disk);
   *   2. every row is sealed again under the new key, in one transaction;
   *   3. the old key goes.
   * A stop after 1 or 2 leaves both keys, and every row opens with one of them. Runs in the
   * background, one at a time; `this.rotation` is the newest run (true when it finished).
   */
  _rotateKey(profileId) {
    const store = this.store;
    const vault = this.vault;
    const run = async () => {
      if (!store || !vault || this.store !== store || !vault.hasKey(profileId)) return false;
      if (!(await vault.beginRotation(profileId) ?? true)) { this.log.warn?.('[Identity] new key not written; the old one stays'); return false; }
      if (this.store !== store) return false;
      try {
        store.transaction(() => {
          const rows = store.sealedRows.of(profileId);
          store.sealedRows.put({
            templates: rows.templates.map((r) => ({ id: r.id, sealed: vault.seal(profileId, r.modality, vault.open(profileId, r.modality, r.sealed)) })),
            credentials: rows.credentials.map((r) => ({ kind: r.kind, sealed: vault.seal(profileId, r.kind, vault.open(profileId, r.kind, r.sealed)) })),
          }, profileId);
        });
      } catch (err) {
        // A row that does not open is left as it was, and so is the old key.
        this.log.warn?.('[Identity] rows not sealed again; the old key stays:', err?.message || err);
        return false;
      }
      store.scrub();
      return (await vault.finishRotation(profileId) ?? true) !== false;
    };
    this.rotation = (this.rotation || Promise.resolve()).catch(() => false).then(run).catch((err) => {
      this.log.warn?.('[Identity] key not replaced:', err?.message || err);
      return false;
    });
    return this.rotation;
  }

  // ── enrolment ──────────────────────────────────────────────────────────────

  _templates(profileId, modality) {
    let entry = this.cache.get(profileId);
    if (!entry) { entry = {}; this.cache.set(profileId, entry); }
    if (!entry[modality]) {
      const out = [];
      let failed = 0;
      for (const row of this.store.templates.rows(profileId, modality)) {
        try { out.push(bytesToVector(this.vault.open(profileId, modality, row.sealed))); } catch { failed += 1; /* a row that does not open is no template */ }
      }
      // Rows that did not open now (the key file not readable yet, the secret store not ready)
      // are tried again next time: only a list that opened whole is kept.
      if (failed) return out;
      entry[modality] = out;
    }
    return entry[modality];
  }

  /**
   * The person's prints were made by this model: name and, when it is known, version. Prints of
   * another model, or another version of it, are not comparable: they are never matched across,
   * and the person enrols again.
   */
  _sameModel(profileId, modality, model) {
    const wanted = clip(model?.name, 60);
    if (!wanted) return true;
    const row = this.store.templates.rows(profileId, modality)[0];
    if (!row) return true;
    if (row.model !== wanted) return false;
    const version = clip(model?.version, 40);
    return !version || String(row.model_version || '') === version;
  }

  /**
   * Enabled people who agreed to this kind of matching and have samples. With `model`: only
   * samples made by exactly that model, name and version (match.sameModel); `anyVersion`: the
   * name alone (a meeting's speakers, which name no version). Without `model`: any.
   */
  _enrolled(modality, exceptId = null, model = null, { anyVersion = false } = {}) {
    return this.store.profiles.list()
      .filter((p) => p.enabled && p.id !== exceptId && this.store.consents.granted(p.id, modality))
      .filter((p) => !model || this._modelMatches(p.id, modality, anyVersion ? { name: model.name, version: this._storedVersion(p.id, modality) } : model))
      .map((p) => ({ id: p.id, templates: this._templates(p.id, modality) }))
      .filter((p) => p.templates.length);
  }

  _enrol(modality, { profileId, templates, model, condition }, prepare) {
    if (!this._biometricsOn()) return fail('disabled');
    if (!this.isSupported()) return fail('unsupported');
    const profile = this.store.profiles.get(String(profileId || ''));
    if (!profile) return fail(this._who().manager ? 'not_found' : 'prove_first');
    const refused = this._mayTouchBiometrics(profile);
    if (refused) return refused;
    if (!this.store.consents.granted(profile.id, modality)) return fail('consent_needed');
    const prepared = prepare(templates);
    if (!prepared.ok) return fail(prepared.reason);

    // The same face or voice under two names would make every later answer ambiguous. Every new
    // sample is compared, in groups of what one look may hold, with every person who holds
    // samples of this model: disabled people and people whose rows were not matched lately too.
    const lines = this.lines[modality];
    const others = this._everyoneWithSamples(modality, profile.id, model);
    const step = Math.max(1, Number(lines.maxProbes) || 1);
    for (let i = 0; i < prepared.templates.length; i += step) {
      const other = match.identify(prepared.templates.slice(i, i + step), others, { ...lines, minProbes: 1, coherence: 0 });
      if (other.verdict === 'recognized' || other.verdict === 'ambiguous') return fail('already_enrolled');
    }

    try {
      this.store.templates.replace(profile.id, modality, prepared.templates.map((vector) => ({
        sealed: this.vault.seal(profile.id, modality, vectorToBytes(vector)),
        model: model.name,
        modelVersion: model.version,
        condition: clip(condition, 40),
      })));
    } catch (err) {
      return fail(err?.code === 'secure_storage_unavailable' ? 'unsupported' : 'not_saved');
    }
    this.cache.delete(profile.id);
    this.audit('identity_change', { what: 'enrolled', profile: profile.id, modality, samples: prepared.templates.length, model: `${model.name}/${model.version}`, by: this._managerId() });
    this._emit('changed');
    return { ok: true, profile: this._profileView(profile) };
  }

  /**
   * For the duplicate check: every other person who holds samples of this kind made by this
   * model, enabled or not. Their samples are opened here only to compare; nothing is cached for
   * someone whose rows did not open (`_templates`).
   */
  _everyoneWithSamples(modality, exceptId, model) {
    return this.store.profiles.list()
      .filter((p) => p.id !== exceptId && this.store.templates.count(p.id, modality) > 0)
      .filter((p) => this._sameModel(p.id, modality, model))
      .map((p) => ({ id: p.id, templates: this._templates(p.id, modality) }))
      .filter((p) => p.templates.length);
  }

  /** Face prints from the guided scan (the page's camera reading; no picture reaches here). */
  enrollFace({ profileId, templates, condition } = {}) {
    return this._enrol('face', { profileId, templates, model: FACE_MODEL, condition },
      (raw) => match.prepareTemplates(raw, { min: faceCore.MIN_TEMPLATES, max: faceCore.MAX_TEMPLATES, dim: this.lines.face.dim, coherence: faceCore.TEMPLATE_COHERENCE_MIN }));
  }

  /** Speaker prints from the engine's guided recording. `model` names the speaker model used. */
  enrollVoice({ profileId, templates, model, condition } = {}) {
    const name = clip(model?.name, 60);
    const version = clip(model?.version, 40);
    if (!name) return fail('bad_input');
    return this._enrol('voice', { profileId, templates, model: { name, version }, condition },
      (raw) => match.prepareTemplates(raw, { min: 3, max: 12, coherence: this.lines.voice.candidate }));
  }

  // Voice enrolment is several recordings, one at a time. Their prints wait here, in memory only,
  // until the person finishes; nothing is stored before that and the page never sees a print.

  /** True when a recording for this person may be taken now (the handler asks before using the microphone's sound). */
  mayRecordVoice({ profileId } = {}) {
    this._dropExpiredVoice();
    if (!this._biometricsOn()) { this.pendingVoice.clear(); return fail('disabled'); }
    if (!this.isSupported()) return fail('unsupported');
    const profile = this.store.profiles.get(String(profileId || ''));
    if (!profile) { this.pendingVoice.delete(profileId); return fail(this._who().manager ? 'not_found' : 'prove_first'); }
    const refused = this._mayTouchBiometrics(profile);
    if (refused) return refused;
    if (!this.store.consents.granted(profile.id, 'voice')) { this.pendingVoice.delete(profile.id); return fail('consent_needed'); }
    return { ok: true };
  }

  /** One recording's print, from the engine. Refused when it does not sound like the earlier ones. */
  addVoiceSample({ profileId, probes, model } = {}) {
    const may = this.mayRecordVoice({ profileId });
    if (!may.ok) return may;
    const name = clip(model?.name, 60);
    const vector = match.unit(Array.isArray(probes) ? probes[0] : null);
    if (!name || !vector) return fail('bad_input');
    let pending = this.pendingVoice.get(profileId);
    if (!pending || pending.model.name !== name || this.now() - pending.at > VOICE_PENDING_MS) pending = { model: { name, version: clip(model?.version, 40) }, vectors: [], at: this.now() };
    if (pending.vectors.length >= VOICE_SAMPLES_MAX) return fail('enough_samples', { samples: pending.vectors.length, needed: VOICE_SAMPLES_MIN });
    if (pending.vectors.length && match.cosine(pending.vectors[0], vector) < this.lines.voice.candidate) return fail('incoherent', { samples: pending.vectors.length, needed: VOICE_SAMPLES_MIN });
    pending.vectors.push(vector);
    pending.at = this.now();
    this.pendingVoice.set(profileId, pending);
    return { ok: true, samples: pending.vectors.length, needed: VOICE_SAMPLES_MIN };
  }

  /** Stores the waiting recordings' prints as this person's voice. */
  finishVoice({ profileId } = {}) {
    this._dropExpiredVoice();
    const pending = this.pendingVoice.get(profileId);
    if (!pending) return fail('no_samples');
    if (pending.vectors.length < VOICE_SAMPLES_MIN) return fail('more_samples', { samples: pending.vectors.length, needed: VOICE_SAMPLES_MIN });
    const result = this.enrollVoice({ profileId, templates: pending.vectors, model: pending.model });
    // Stored or refused, this enrolment is over: its prints are not kept for another try.
    this.pendingVoice.delete(profileId);
    return result;
  }

  cancelVoice({ profileId } = {}) {
    this._dropExpiredVoice();
    this.pendingVoice.delete(profileId);
    return { ok: true };
  }

  /**
   * The engine should make speaker prints only while this is true: People and recognition on,
   * and an enabled person who agreed to voice matching has stored voice samples. Consent alone
   * is not enough: with nobody to match, every print would only say "unknown" (voice-09).
   * The same answer decides how speech is judged: D1 while true, D2 (plan 3.2) while false.
   */
  wantsSpeakerPrints() {
    try { return this._printsWanted(); } catch { return false; }
  }

  _printsWanted() {
    if (!this._biometricsOn()) return false;
    return this.store.profiles.list().some((p) => p.enabled && this.store.consents.granted(p.id, 'voice') && this.store.templates.count(p.id, 'voice') > 0);
  }

  /** Tells fusion how speech is judged now (D1 or D2). */
  _refreshPrints() {
    let on = false;
    try { on = this._printsWanted(); } catch { on = false; }
    this.fusion.setPrintsInUse(on);
  }

  /** Removes the samples of one kind; consent stays as it is. */
  clearBiometric({ profileId, modality } = {}) {
    if (!this.isEnabled()) return fail('disabled');
    if (modality !== 'face' && modality !== 'voice') return fail('bad_modality');
    const profile = this.store.profiles.get(String(profileId || ''));
    if (!profile) return fail('not_found');
    // A person proven may always remove their own; an Owner's or an Admin's otherwise only the
    // Owner; anyone else's a proven manager.
    const refused = this._mayTouchBiometrics(profile, { self: true });
    if (refused) return refused;
    const removed = this.store.templates.clear(profile.id, modality);
    this.cache.delete(profile.id);
    if (modality === 'voice') this.pendingVoice.delete(profile.id);
    this.fusion.forget(profile.id, { modality });
    if (removed) this._rotateKey(profile.id);
    this.audit('identity_change', { what: 'samples_removed', profile: profile.id, modality, removed, by: this._who().id || 'unproven' });
    this._emit('changed');
    return { ok: true, profile: this._profileView(profile) };
  }

  // ── recognition ────────────────────────────────────────────────────────────

  /**
   * What the camera sees now: one list of face prints per face in the picture (an empty list
   * means nobody). Matching is against enrolled, consenting, enabled people only; anyone else is
   * "unknown" and nothing about them is kept.
   */
  observeFaces({ faces } = {}) {
    if (!this._biometricsOn()) return { ok: false, reason: 'disabled', state: this._publicState('typed') };
    // At most one look every LOOK_MIN_GAP_MS, and a pause after many looks in a row that show
    // faces and recognise nobody (made-up prints tried one after another): nothing changes then.
    const at = this.now();
    const looks = this._looks;
    if (at < looks.pausedUntil || at - looks.last < LOOK_MIN_GAP_MS) return { ok: false, reason: 'too_often' };
    looks.last = at;
    const people = this._enrolled('face', null, FACE_MODEL);
    const verdicts = (Array.isArray(faces) ? faces : []).slice(0, 8).map((probes) => {
      const r = match.identify(probes, people, this.lines.face);
      return { verdict: r.verdict, profileId: r.profileId };
    });
    if (verdicts.some((v) => v.verdict === 'recognized')) looks.misses = 0;
    else if (verdicts.length) looks.misses += 1;
    // Every face not recognised counts, in a window of time: a recognised face beside it does not
    // set this count back (made-up prints sent next to a real face). At most one entry per look,
    // looks are 2 s apart: bounded.
    const unknownFaces = verdicts.filter((v) => v.verdict !== 'recognized').length;
    if (unknownFaces) looks.unknown.push({ at, n: unknownFaces });
    while (looks.unknown.length && at - looks.unknown[0].at > LOOK_FACES_WINDOW_MS) looks.unknown.shift();
    const unknownInWindow = looks.unknown.reduce((sum, e) => sum + e.n, 0);
    if (looks.misses >= LOOK_MISSES_BEFORE_PAUSE || unknownInWindow >= LOOK_UNKNOWN_FACES_MAX) {
      this.audit('identity_state', { what: 'looks_paused', misses: looks.misses, unknownFaces: unknownInWindow });
      looks.misses = 0;
      looks.unknown = [];
      looks.pausedUntil = at + LOOK_PAUSE_MS;
    }
    this.fusion.observeFace(verdicts);
    return { ok: true, state: this._publicState('typed') };
  }

  /**
   * One finished stretch of speech from the engine:
   *   { seq, probes, model: { name, version }, overJarvis, printed, reason, mixed }
   * Each stretch's verdict is kept by its number (`seq`) for the request behind it (D1).
   * `printed` false (too short, too quiet): no print, it names nobody. `mixed`: the end does not
   * sound like the rest: nobody. `overJarvis`: heard while Jarvis talked; it names somebody only
   * when it is clearly an enrolled person, and does not keep the earlier speaker either way.
   * A print is matched only against samples of the same model name and version.
   */
  observeVoice(event = {}) {
    if (!this._biometricsOn()) return { ok: false, reason: 'disabled', state: this._publicState('voice') };
    const e = event && typeof event === 'object' ? event : {};
    const overJarvis = e.overJarvis === true || e.over_jarvis === true;
    const mixed = e.mixed === true;
    const printed = e.printed !== false && Array.isArray(e.probes) && e.probes.length > 0;
    const model = this._voiceModel(e.model);
    let verdict = 'unknown';
    let profileId = null;
    if (printed && model) {
      this.engineVoiceModel = model;
      const r = match.identify(e.probes, this._enrolled('voice', null, model), this.lines.voice);
      verdict = r.verdict;
      profileId = r.profileId;
    }
    const seq = Number.isInteger(e.seq) && e.seq >= 0 ? e.seq : null;
    this.fusion.observeVoice({ seq, verdict, profileId, printed, mixed, overJarvis });
    const named = verdict === 'recognized' && !mixed;
    return { ok: true, verdict: mixed && printed ? 'ambiguous' : verdict, profileId: named ? profileId : null, state: this._publicState('voice') };
  }

  /** { name, version } of a speaker model as the engine names it, or null without a name. */
  _voiceModel(model) {
    const name = clip(model?.name, 60);
    return name ? { name, version: clip(model?.version, 40) } : null;
  }

  /**
   * Whose voices are these: one print per speaker of a recorded meeting (meeting-speakers.js).
   * The same people, rule and lines as live speech, but nothing is observed: the live state (who
   * is talking to Jarvis now) is not touched and no proof ends. Needs People and recognition on;
   * only enabled people who agreed to voice matching can be the answer. A name comes back only
   * for `recognized`, never a score. `known[i]` is the person print i was named as before: a new
   * naming is written to the audit log once. With no prints it only says whether it may be asked.
   */
  nameVoices({ prints, model, known } = {}) {
    if (!this._biometricsOn()) return { ok: false, reason: 'disabled', voices: [] };
    // Only samples of the model that made these prints can be compared: its name and, when the
    // meeting names one (meeting-speakers.js passes the name alone), its version.
    const named = this._voiceModel(model);
    const people = named ? this._enrolled('voice', null, named, { anyVersion: !named.version }) : [];
    const voices = (Array.isArray(prints) ? prints : []).slice(0, 16).map((print, i) => {
      const r = match.identify([print], people, this.lines.voice);
      const profile = r.verdict === 'recognized' ? this.store.profiles.get(r.profileId) : null;
      if (!profile) return { verdict: r.verdict === 'recognized' ? 'unknown' : r.verdict, profileId: null, name: '' };
      if (!Array.isArray(known) || known[i] !== profile.id) this.audit('identity_state', { what: 'meeting_speaker_named', profile: profile.id });
      return { verdict: 'recognized', profileId: profile.id, name: profile.nickname || profile.name };
    });
    return { ok: true, voices };
  }

  /** The camera was switched off: what it saw is no evidence any more, at once (D3). */
  cameraOff() { this.fusion.clearFaces(); }

  // ── proof ──────────────────────────────────────────────────────────────────

  _readPin(profileId) { return this._pinState(profileId).record; }

  /** The person's PIN record: `none` (never set), `ok`, or `unreadable` (there, and did not open). */
  _pinState(profileId) {
    const sealed = this.store.credentials.get(profileId, 'pin');
    if (!sealed) return { state: 'none', record: null };
    try {
      const record = JSON.parse(this.vault.open(profileId, 'pin', sealed).toString('utf8'));
      if (record && typeof record === 'object') return { state: 'ok', record };
    } catch { /* below */ }
    return { state: 'unreadable', record: null };
  }

  /**
   * A clock that only goes forward, for the PIN wait: `this.tick()` when the service has one,
   * else `this.now()` (kept forward-only and on the process's steady clock in the constructor).
   * A wall clock set forward or back while the app runs neither ends nor stretches a wait. The
   * wait is also kept in memory here, so a PIN record that could not be saved still waits.
   */
  _steadyNow() {
    if (typeof this.tick === 'function') {
      try { const v = Number(this.tick()); if (Number.isFinite(v)) return v; } catch { /* the service clock below */ }
    }
    return this.now();
  }

  /**
   * The keys are lost for good while PIN records exist: the key file is gone, or it was read and
   * the Owner's PIN has no key in it, or it is there and went on failing to open over time
   * (vault.js DEFINITE_AFTER_FAILED_READS and DEFINITE_AFTER_MS). One failed read, or several
   * inside one call, never counts. One other person's missing key is not a loss of the keys: only
   * that person's PIN is lost (`_checkPin` says `no_pin`, lost: true), and a manager sets a new one.
   */
  keysLost() {
    try {
      if (!this.store || !this.vault) { if (!this._open()) return false; }
      const holders = this.store.credentials.holders('pin');
      if (!holders.length) return false;
      const key = this.vault.state();
      if (key.status === 'missing') return true;
      if (key.status === 'unreadable') return key.definiteFailure === true;
      if (key.status === 'ok') {
        const owner = this.store.profiles.owner();
        return Boolean(owner) && holders.includes(owner.id) && !this.vault.hasKey(owner.id);
      }
      return false;
    } catch { return false; }
  }

  /**
   * Start again after the keys were lost (`keysLost()`), and only then: every person, sample,
   * PIN, rule, consent, waiting recording and key is removed, each person's own memory goes (the
   * delete hooks; the account's own memory stays), and People is off. One audit entry.
   */
  resetAll({ confirm } = {}) {
    if (confirm !== true) return fail('bad_input');
    if (!this._open()) return fail('unavailable');
    if (!this.keysLost()) return fail('not_allowed');
    const ids = this.store.profiles.list().map((p) => p.id);
    this.store.wipe();
    try { this.vault.destroy(); } catch (err) { this.log.warn?.('[Identity] key file not replaced:', err?.message || err); }
    this.cache.clear();
    this.pendingVoice.clear();
    this._pinWaits?.clear();
    this.fusion.reset('disabled');
    for (const id of ids) {
      for (const hook of this.deleteHooks) { try { hook(id); } catch (err) { this.log.warn?.('[Identity] delete hook:', err?.message || err); } }
    }
    this.audit('identity_change', { what: 'people_reset', reason: 'keys_lost', removed: ids.length });
    this._emit('changed');
    return { ok: true, removed: ids.length, status: this.status() };
  }

  _savePin(profileId, record) {
    this.store.credentials.set(profileId, 'pin', this.vault.seal(profileId, 'pin', Buffer.from(JSON.stringify(record), 'utf8')));
  }

  _writePin(profileId, pin) {
    this._savePin(profileId, { ...faceCore.hashPin(pin), failCount: 0, lockoutUntil: 0 });
  }

  /** Checks a PIN with Face Lock's own counting: 5 free tries, then a growing wait. */
  _checkPin(profileId, pin) {
    const pinState = this._pinState(profileId);
    if (pinState.state === 'none') return fail('no_pin');
    // There, and it did not open: not "no PIN". Lost keys are said as such (resetAll is the way back).
    // This one person's key is not in a key file that opened: their PIN is gone for good, and a
    // manager sets a new one (setPin) as for someone who has none.
    if (pinState.state !== 'ok') {
      if (this.keysLost()) return fail('keys_lost');
      let own = true;
      try { own = this.vault.state().status !== 'ok' || this.vault.hasKey(profileId); } catch { own = true; }
      return own ? fail('store_fault') : fail('no_pin', { lost: true });
    }
    const record = pinState.record;
    // The wait is the longer of the stored one (wall clock; Face Lock caps it when the clock went
    // back) and the one counted on the steady clock in this run (a clock set forward).
    const waits = this._pinWaits || (this._pinWaits = new Map());
    const steady = waits.has(profileId) ? Math.max(0, waits.get(profileId) - this._steadyNow()) : 0;
    const wait = Math.max(faceCore.lockoutRemaining(record, this.now()), steady);
    if (wait > 0) return fail('locked_out', { lockoutMs: Math.ceil(wait) });
    if (faceCore.verifyPin(pin, record)) {
      waits.delete(profileId);
      if (record.failCount || record.lockoutUntil) this._savePin(profileId, { ...record, ...faceCore.CLEAN_ATTEMPTS });
      return { ok: true };
    }
    const attempts = faceCore.registerFailure(record, this.now());
    this._savePin(profileId, { ...record, ...attempts });
    const lockoutMs = faceCore.lockoutRemaining(attempts, this.now());
    if (lockoutMs > 0) waits.set(profileId, this._steadyNow() + lockoutMs);
    this.audit('identity_auth', { ok: false, profile: profileId, method: 'pin' });
    return fail('wrong_pin', { attemptsLeft: faceCore.attemptsLeft(attempts), lockoutMs });
  }

  /** Proves a person by their PIN. The proof lasts a few minutes and ends when someone else speaks. */
  authenticate({ profileId, pin } = {}) {
    if (!this.isEnabled()) return fail('disabled');
    const profile = this.store.profiles.get(String(profileId || ''));
    if (!profile) return fail('not_found');
    if (!profile.enabled) return fail('profile_disabled');
    const checked = this._checkPin(profile.id, String(pin ?? ''));
    if (!checked.ok) return checked;
    this.fusion.prove(profile.id, 'pin');
    this.audit('identity_auth', { ok: true, profile: profile.id, method: 'pin' });
    return { ok: true, status: this.status() };
  }

  /** A proof from outside this file (the system's own sign-in prompt), already checked by the caller. */
  proveBy({ profileId, method } = {}) {
    if (!this.isEnabled()) return fail('disabled');
    const profile = this.store.profiles.get(String(profileId || ''));
    if (!profile || !profile.enabled) return fail('not_found');
    this.fusion.prove(profile.id, clip(method, 20) || 'system');
    this.audit('identity_auth', { ok: true, profile: profile.id, method: clip(method, 20) || 'system' });
    return { ok: true, status: this.status() };
  }

  endProof() {
    const had = this.fusion.unprove('ended_by_user');
    if (had) this.audit('identity_auth', { ok: true, method: 'ended' });
    return { ok: true, status: this.status() };
  }

  // Proof by the system's own prompt (Windows Hello, a Linux fingerprint): os-proof.js. Off by default.
  // None of these lets the caller say who is proved: it is the Owner or nobody.

  /** Asks the system whether its prompt can be used; `status().osProof` then says so too. */
  osProofStatus() { return this.osProof.status(); }
  /** The switch: the Owner's alone, after the Owner's PIN. */
  setOsProof({ on } = {}) { return this.osProof.set({ on }); }
  /** Shows the prompt and, on the system's yes, proves the Owner as a PIN would. */
  proveByOs() { return this.osProof.prove(); }

  /**
   * A new PIN. One's own: proven, and the current PIN typed again (`currentPin`), so that someone
   * using another person's open proof cannot make it last. Someone else's: a proven manager, and
   * for an Owner or an Admin only the Owner; never on someone who gets more than the manager does
   * (D8: whoever knows the PIN can prove as that person).
   */
  setPin({ profileId, pin, currentPin } = {}) {
    if (!this.isEnabled()) return fail('disabled');
    const store = this.store;
    const profile = store.profiles.get(String(profileId || ''));
    if (!profile) return fail('not_found');
    const who = this._who();
    const own = who.proven && who.id === profile.id;
    if (!own) {
      if (!who.manager) return this._refuse(who);
      if ((profile.role === 'owner' || profile.role === 'admin') && !who.owner) return fail('owner_only');
      if (this._givesMore(who, profile.role, store.permissions.of(profile.id))) return fail('not_allowed');
    }
    if (!faceCore.isValidPin(String(pin ?? ''))) return fail('weak_pin');
    if (own) {
      if (currentPin == null || currentPin === '') return fail('pin_needed');
      const checked = this._checkPin(profile.id, String(currentPin));
      if (!checked.ok) return checked;
    }
    let hadKey = true;
    try { hadKey = this.vault.hasKey(profile.id); } catch { hadKey = true; }
    const before = store.credentials.get(profile.id, 'pin');
    try { this._writePin(profile.id, String(pin)); } catch { return fail('not_saved'); }
    const done = () => {
      this.audit('identity_change', { what: 'pin_set', profile: profile.id, by: who.id || 'unproven' });
      this._emit('changed');
      return { ok: true, profile: this._profileView(profile) };
    };
    // A new key was made for this PIN: with a key file written in the background, wait for it.
    if (hadKey || typeof this.keyStore?.flush !== 'function') return done();
    return this._afterKeyWrite(done, () => {
      if (this.store !== store) return;
      if (before) store.credentials.set(profile.id, 'pin', before); else store.credentials.remove(profile.id, 'pin');
    }, store);
  }
}

module.exports = { IdentityService, CONSENT_TEXT_VERSION, FACE_MODEL, DB_NAME, KEYS_NAME };
