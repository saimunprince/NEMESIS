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

class IdentityService {
  /**
   * @param {object} o
   * @param {string} o.rootDir                       <userData>/identity
   * @param {() => string} [o.ownerProvider]         the signed-in account's id ('' when none)
   * @param {() => any} o.loadDriver                 gives the better-sqlite3 constructor, or null
   * @param {object} o.keyStore                      key-store.js or a fake (readObject, writeObject)
   * @param {() => boolean} o.isProtected            true only when the secret store really protects
   * @param {(kind: string, fields: object) => void} [o.audit]
   * @param {(event: object) => void} [o.send]       state changes for the page
   * @param {() => number} [o.now]
   * @param {object} [o.lines]                       match lines; match.DEFAULTS when absent
   * @param {object} [o.log]
   * @param {object} [o.osAuth]                      the system's own prompt (platform/os-auth.js) or a fake; none means it is not offered
   */
  constructor({ rootDir, ownerProvider = () => '', loadDriver, keyStore, isProtected, audit = () => {}, send = () => {}, now = Date.now, lines = match.DEFAULTS, times, log = console, osAuth = null }) {
    this.rootDir = rootDir;
    this.ownerProvider = ownerProvider;
    this.loadDriver = loadDriver;
    this.keyStore = keyStore;
    this.isProtected = isProtected;
    this.audit = (kind, fields) => { try { audit(kind, fields); } catch { /* a log must not break this */ } };
    this.send = send;
    this.now = now;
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
      now,
      times,
      onChange: (view) => {
        this.audit('identity_state', { state: view.state, profile: view.profileId || '', proved: view.authenticated, conflict: view.conflict });
        this._emit('state');
      },
    });
    // Proof by the system's own prompt (os-proof.js): off by default, and only ever the Owner.
    this.osProof = createOsProof(this, { osAuth });
  }

  // ── opening ────────────────────────────────────────────────────────────────

  _account() {
    try {
      // A folder name from the account (an email address in the app): nothing that can leave the folder.
      const name = String(this.ownerProvider() || '').toLowerCase().replace(/[^a-z0-9._@-]/g, '_').replace(/\.{2,}/g, '_').replace(/^\.+/, '').slice(0, 120);
      return name || 'local';
    } catch { return 'local'; }
  }

  /** Opens the signed-in account's database on first use; a different account gets its own. */
  _open() {
    const account = this._account();
    if (this.store && this.openedFor === account) return true;
    this.close();
    const Driver = this.loadDriver();
    if (!Driver) { this.openError = 'no_database_driver'; return false; }
    try {
      const dir = path.join(this.rootDir, account);
      fs.mkdirSync(dir, { recursive: true });
      this.db = new Driver(path.join(dir, DB_NAME));
      this.store = createStore(this.db, { now: this.now });
      this.vault = createVault({ filePath: path.join(dir, KEYS_NAME), store: this.keyStore, isProtected: this.isProtected });
      this.openedFor = account;
      this.openError = '';
      return true;
    } catch (err) {
      this.openError = err?.code || 'open_failed';
      this.log.warn?.('[Identity] could not open:', err?.message || err);
      this.close();
      return false;
    }
  }

  close() {
    try { this.db?.close?.(); } catch { /* already closed */ }
    this.db = null; this.store = null; this.vault = null; this.openedFor = null;
    this.cache.clear();
    this.pendingVoice?.clear();
  }

  /** The signed-in account changed, or the app locked or slept. */
  accountChanged() { this.fusion.reset('account'); this.close(); this._emit('state'); }
  reset(reason = 'reset') { this.fusion.reset(reason); }

  onProfileDeleted(hook) { this.deleteHooks.add(hook); return () => this.deleteHooks.delete(hook); }

  // ── what the page sees ─────────────────────────────────────────────────────

  isSupported() { try { return this.isProtected() === true; } catch { return false; } }
  isEnabled() { return this._open() && this.store.meta.get('enabled', '0') === '1'; }

  _profileView(profile) {
    const consent = this.store.consents.of(profile.id);
    return {
      ...profile,
      consent,
      faceSamples: this.store.templates.count(profile.id, 'face'),
      voiceSamples: this.store.templates.count(profile.id, 'voice'),
      hasPin: Boolean(this.store.credentials.get(profile.id, 'pin')),
      overrides: this.store.permissions.of(profile.id),
      permissions: roles.matrix(profile.role, this.store.permissions.of(profile.id)),
    };
  }

  status() {
    const opened = this._open();
    const enabled = opened && this.store.meta.get('enabled', '0') === '1';
    return {
      supported: this.isSupported(),
      available: opened,
      reason: opened ? '' : this.openError,
      enabled,
      hasOwner: opened ? Boolean(this.store.profiles.owner()) : false,
      biometrics: opened ? this.store.meta.get('biometrics', '1') === '1' : false,
      policyMode: enabled && this.store.meta.get('policy_mode', 'log') === 'enforce' ? 'enforce' : 'log',
      // "Each person has their own memory" (memory-scope.js): off at first.
      personMemory: enabled && this.store.meta.get(memoryRules.META_KEY, '0') === '1',
      consentTextVersion: CONSENT_TEXT_VERSION,
      pinLength: faceCore.PIN_LENGTH,
      osProof: this.osProof.info(),
      state: this._publicState('typed'),
    };
  }

  /** The state for the page: ids and words, never a score. */
  _publicState(channel) {
    const view = this.fusion.snapshot(channel);
    // The face at the screen and the voice that is speaking are two different people: the page
    // is told, even when it asks about the person at the keyboard (the identity chip).
    if (!view.conflict && channel !== 'voice' && this.fusion.snapshot('voice').conflict) view.conflict = true;
    const profile = view.profileId && this.store ? this.store.profiles.get(view.profileId) : null;
    return { ...view, name: profile ? (profile.nickname || profile.name) : '', role: profile ? profile.role : (this.isEnabled() ? 'guest' : '') };
  }

  listProfiles() {
    if (!this._open()) return fail('unavailable', { profiles: [] });
    return { ok: true, profiles: this.store.profiles.list().map((p) => this._profileView(p)), roles: roles.ROLES, actions: roles.ACTIONS, effects: roles.EFFECTS };
  }

  _emit(type) {
    try { this.send({ type, status: this.status() }); } catch { /* window gone */ }
  }

  // ── who is asking ──────────────────────────────────────────────────────────

  /** The actor for policy.js, built from the fusion state. */
  actor(channel = 'voice') {
    const enabled = this.isEnabled();
    if (!enabled) return { enabled: false, state: 'unknown', profile: null, authenticated: false };
    const view = this.fusion.snapshot(channel);
    const profile = view.profileId ? this.store.profiles.get(view.profileId) : null;
    return {
      enabled: true,
      state: view.state,
      authenticated: view.authenticated,
      profile: profile ? { id: profile.id, role: profile.role, enabled: profile.enabled, overrides: this.store.permissions.of(profile.id) } : null,
    };
  }

  /** "May the person Jarvis is dealing with do this?" Written to the audit log when not a plain allow. */
  decide(action, { channel = 'voice', quiet = false } = {}) {
    const actor = this.actor(channel);
    const verdict = policy.decide(actor, action);
    if (!quiet && actor.enabled && verdict.effect !== 'allow') {
      this.audit('identity_policy', { action, effect: verdict.effect, reason: verdict.reason, role: verdict.role || '', profile: actor.profile?.id || '', channel });
    }
    return { ...verdict, state: actor.state, profileId: actor.profile?.id || null };
  }

  /**
   * Whether the answers above are followed at a tool call (`enforce`) or only recorded (`log`).
   * It starts as `log`: a rule that would block is written down and the action goes on, so wrong
   * blocks show up before anyone is stopped by one.
   */
  policyMode() {
    return this.isEnabled() && this.store.meta.get('policy_mode', 'log') === 'enforce' ? 'enforce' : 'log';
  }

  setPolicyMode({ mode } = {}) {
    if (!this.isEnabled()) return fail('disabled');
    if (mode !== 'log' && mode !== 'enforce') return fail('bad_input');
    if (policy.decide(this.actor('typed'), 'change_permissions').effect !== 'allow') return fail('prove_first');
    this.store.meta.set('policy_mode', mode);
    this.audit('identity_change', { what: mode === 'enforce' ? 'rules_enforced' : 'rules_log_only', by: this._managerId() });
    this._emit('changed');
    return { ok: true, status: this.status() };
  }

  /** The answer for the engine's question before a tool call, with the stage it is in. */
  answerTool({ action, channel, tool } = {}) {
    const mode = this.policyMode();
    const actor = this.actor(channel === 'typed' ? 'typed' : 'voice');
    const verdict = policy.decide(actor, action);
    if (actor.enabled && verdict.effect !== 'allow') {
      this.audit('identity_policy', { action: clip(action, 40), effect: verdict.effect, reason: verdict.reason, role: verdict.role || '', profile: actor.profile?.id || '', channel: channel === 'typed' ? 'typed' : 'voice', tool: clip(tool, 80), mode });
    }
    return { effect: verdict.effect, mode };
  }

  /** People pages are worked by hand, so the channel is `typed`. */
  _mayManage() { return policy.decide(this.actor('typed'), 'manage_people').effect === 'allow'; }
  _managerId() { return this.fusion.snapshot('typed').profileId || ''; }
  _actingRole() { return this.actor('typed').profile?.role || 'guest'; }

  // ── switching on ───────────────────────────────────────────────────────────

  /**
   * First time: makes the Owner profile (the signed-in account's person) with a PIN, and proves
   * them. Later: needs a proven Owner or Admin. Switching off keeps everything stored.
   */
  setEnabled({ enabled, ownerName, pin } = {}) {
    if (!this._open()) return fail('unavailable');
    const store = this.store;
    if (!enabled) {
      if (store.meta.get('enabled', '0') !== '1') return { ok: true, status: this.status() };
      if (!this._mayManage()) return fail('prove_first');
      store.meta.set('enabled', '0');
      this.fusion.reset('disabled');
      this.cache.clear();
      this.audit('identity_change', { what: 'disabled', by: this._managerId() });
      this._emit('changed');
      return { ok: true, status: this.status() };
    }
    if (!this.isSupported()) return fail('unsupported');
    let owner = store.profiles.owner();
    if (!owner) {
      const name = clip(ownerName, LIMITS.name);
      if (!name) return fail('name_needed');
      if (!faceCore.isValidPin(String(pin ?? ''))) return fail('weak_pin');
      owner = store.profiles.insert({ name, role: 'owner', relationship: 'self', account: this._account() });
      this._writePin(owner.id, String(pin));
      this.audit('identity_change', { what: 'owner_created', profile: owner.id });
    } else {
      // Switching back on: the Owner's PIN, so that whoever sits at the open app cannot do it.
      const proof = this._checkPin(owner.id, String(pin ?? ''));
      if (!proof.ok) return proof;
    }
    store.meta.set('enabled', '1');
    this.fusion.prove(owner.id, 'pin');
    this.audit('identity_change', { what: 'enabled', by: owner.id });
    this._emit('changed');
    return { ok: true, status: this.status() };
  }

  /** The one switch that stops face and voice matching at once; profiles and rules stay. */
  setBiometrics({ on } = {}) {
    if (!this._open()) return fail('unavailable');
    // Switching OFF is always allowed, to anyone at the app: stopping the camera needs no proof.
    if (on && !this._mayManage()) return fail('prove_first');
    this.store.meta.set('biometrics', on ? '1' : '0');
    if (!on) { this.fusion.reset('biometrics_off'); this.cache.clear(); }
    this.audit('identity_change', { what: on ? 'biometrics_on' : 'biometrics_off', by: this._managerId() });
    this._emit('changed');
    return { ok: true, status: this.status() };
  }

  _biometricsOn() { return this.isEnabled() && this.store.meta.get('biometrics', '1') === '1'; }

  // ── people ─────────────────────────────────────────────────────────────────

  saveProfile(input = {}) {
    if (!this.isEnabled()) return fail('disabled');
    if (!this._mayManage()) return fail('prove_first');
    const store = this.store;
    const existing = input.id ? store.profiles.get(String(input.id)) : null;
    if (input.id && !existing) return fail('not_found');

    const name = clip(input.name, LIMITS.name);
    if (!name) return fail('name_needed');
    const role = existing?.role === 'owner' ? 'owner' : String(input.role || existing?.role || 'family');
    if (!roles.isRole(role)) return fail('bad_role');
    // There is one Owner, made when the feature was switched on.
    if (role === 'owner' && existing?.role !== 'owner') return fail('one_owner');
    // Only the Owner makes, changes or unmakes an Admin, and only the Owner changes the Owner.
    const actingRole = this._actingRole();
    const touchesAdmin = role === 'admin' || existing?.role === 'admin' || existing?.role === 'owner';
    if (touchesAdmin && actingRole !== 'owner') return fail('owner_only');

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
      if (!saved.enabled) { this.fusion.forget(saved.id); this.cache.delete(saved.id); }
    } else {
      if (store.profiles.list().length >= MAX_PROFILES) return fail('too_many');
      saved = store.profiles.insert({ ...next, account: this._account() });
      if (input.pin != null && input.pin !== '') {
        if (!faceCore.isValidPin(String(input.pin))) { store.profiles.remove(saved.id); return fail('weak_pin'); }
        this._writePin(saved.id, String(input.pin));
      }
    }
    this.audit('identity_change', { what: existing ? 'profile_changed' : 'profile_created', profile: saved.id, role: saved.role, by: this._managerId() });
    if ((existing?.privateWithOthers === true) !== (saved.privateWithOthers === true)) {
      this.audit('identity_change', { what: saved.privateWithOthers ? 'memory_with_others_on' : 'memory_with_others_off', profile: saved.id, by: this._managerId() });
    }
    this._emit('changed');
    return { ok: true, profile: this._profileView(saved) };
  }

  /** Removes the person and everything kept for them: templates, PIN, rules, consent, memory. */
  deleteProfile({ id } = {}) {
    if (!this.isEnabled()) return fail('disabled');
    if (!this._mayManage()) return fail('prove_first');
    const profile = this.store.profiles.get(String(id || ''));
    if (!profile) return fail('not_found');
    if (profile.role === 'owner') return fail('owner_stays');
    if (profile.role === 'admin' && this._actingRole() !== 'owner') return fail('owner_only');
    this.store.profiles.remove(profile.id);
    // Without its key, sealed rows in any old copy of the database cannot be opened either.
    try { this.vault.dropKey(profile.id); } catch (err) { this.log.warn?.('[Identity] key not removed:', err?.message || err); }
    this.cache.delete(profile.id);
    this.fusion.forget(profile.id);
    for (const hook of this.deleteHooks) { try { hook(profile.id); } catch (err) { this.log.warn?.('[Identity] delete hook:', err?.message || err); } }
    this.audit('identity_change', { what: 'profile_deleted', profile: profile.id, by: this._managerId() });
    this._emit('changed');
    return { ok: true };
  }

  setPermission({ profileId, action, effect } = {}) {
    if (!this.isEnabled()) return fail('disabled');
    if (policy.decide(this.actor('typed'), 'change_permissions').effect !== 'allow') return fail('prove_first');
    const profile = this.store.profiles.get(String(profileId || ''));
    if (!profile) return fail('not_found');
    if (!roles.isAction(action)) return fail('bad_action');
    if (effect != null && effect !== '' && !roles.isEffect(effect)) return fail('bad_effect');
    if ((profile.role === 'owner' || profile.role === 'admin') && this._actingRole() !== 'owner') return fail('owner_only');
    this.store.permissions.set(profile.id, action, effect || null);
    this.audit('identity_change', { what: 'permission', profile: profile.id, action, effect: effect || 'role_default', by: this._managerId() });
    this._emit('changed');
    return { ok: true, profile: this._profileView(profile) };
  }

  // ── each person's own memory (memory-scope.js) ─────────────────────────────

  /** The folder of the signed-in account's identity data; each person's memory folder is under it. */
  accountDir() { return path.join(this.rootDir, this._account()); }

  /** main.js hands the memory scope in; until then the memory controls below answer "unavailable". */
  attachMemoryScope(scope) { this.memoryScope = scope || null; }

  /** "Each person has their own memory" is on (and People is on). Off: memory is the account's, as before. */
  personMemory() { try { return memoryRules.personMemoryOn(this); } catch { return false; } }

  /** The switch. The same rule as the rules switch: a proven Owner or Admin at the app. */
  setPersonMemory({ on } = {}) {
    if (!this.isEnabled()) return fail('disabled');
    if (typeof on !== 'boolean') return fail('bad_input');
    if (policy.decide(this.actor('typed'), 'change_permissions').effect !== 'allow') return fail('prove_first');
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
   * once. Giving it needs a proven Owner or Admin at the app (they vouch that the person is
   * there and agreed); taking it back needs nobody's proof.
   */
  setConsent({ profileId, modality, granted, textVersion } = {}) {
    if (!this.isEnabled()) return fail('disabled');
    const profile = this.store.profiles.get(String(profileId || ''));
    if (!profile) return fail('not_found');
    if (!MODALITIES.includes(modality)) return fail('bad_modality');
    if (granted) {
      if (!this._mayManage()) return fail('prove_first');
      if (textVersion !== CONSENT_TEXT_VERSION) return fail('old_consent_text');
    }
    this.store.consents.record(profile.id, modality, Boolean(granted), CONSENT_TEXT_VERSION, this._managerId() || 'self');
    let removed = 0;
    if (!granted && (modality === 'face' || modality === 'voice')) {
      removed = this.store.templates.clear(profile.id, modality);
      this.cache.delete(profile.id);
      this.fusion.forget(profile.id);
    }
    this.audit('identity_change', { what: granted ? 'consent_given' : 'consent_withdrawn', profile: profile.id, modality, removed, by: this._managerId() });
    this._emit('changed');
    return { ok: true, profile: this._profileView(profile) };
  }

  // ── enrolment ──────────────────────────────────────────────────────────────

  _templates(profileId, modality) {
    let entry = this.cache.get(profileId);
    if (!entry) { entry = {}; this.cache.set(profileId, entry); }
    if (!entry[modality]) {
      const out = [];
      for (const row of this.store.templates.rows(profileId, modality)) {
        try { out.push(bytesToVector(this.vault.open(profileId, modality, row.sealed))); } catch { /* a row that does not open is no template */ }
      }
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

  /** Enabled people who agreed to this kind of matching and have samples (of `model`, when given). */
  _enrolled(modality, exceptId = null, model = null) {
    return this.store.profiles.list()
      .filter((p) => p.enabled && p.id !== exceptId && this.store.consents.granted(p.id, modality))
      .filter((p) => this._sameModel(p.id, modality, model))
      .map((p) => ({ id: p.id, templates: this._templates(p.id, modality) }))
      .filter((p) => p.templates.length);
  }

  _enrol(modality, { profileId, templates, model, condition }, prepare) {
    if (!this._biometricsOn()) return fail('disabled');
    if (!this.isSupported()) return fail('unsupported');
    if (!this._mayManage()) return fail('prove_first');
    const profile = this.store.profiles.get(String(profileId || ''));
    if (!profile) return fail('not_found');
    if (!this.store.consents.granted(profile.id, modality)) return fail('consent_needed');
    const prepared = prepare(templates);
    if (!prepared.ok) return fail(prepared.reason);

    // The same face or voice under two names would make every later answer ambiguous.
    const lines = this.lines[modality];
    const probe = prepared.templates.slice(0, lines.maxProbes);
    const other = match.identify(probe, this._enrolled(modality, profile.id), { ...lines, minProbes: 1, coherence: 0 });
    if (other.verdict === 'recognized' || other.verdict === 'ambiguous') return fail('already_enrolled');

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
    if (!this._biometricsOn()) return fail('disabled');
    if (!this.isSupported()) return fail('unsupported');
    if (!this._mayManage()) return fail('prove_first');
    const profile = this.store.profiles.get(String(profileId || ''));
    if (!profile) return fail('not_found');
    if (!this.store.consents.granted(profile.id, 'voice')) return fail('consent_needed');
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
    const pending = this.pendingVoice.get(profileId);
    if (!pending || this.now() - pending.at > VOICE_PENDING_MS) { this.pendingVoice.delete(profileId); return fail('no_samples'); }
    if (pending.vectors.length < VOICE_SAMPLES_MIN) return fail('more_samples', { samples: pending.vectors.length, needed: VOICE_SAMPLES_MIN });
    const result = this.enrollVoice({ profileId, templates: pending.vectors, model: pending.model });
    if (result.ok) this.pendingVoice.delete(profileId);
    return result;
  }

  cancelVoice({ profileId } = {}) {
    this.pendingVoice.delete(profileId);
    return { ok: true };
  }

  /** The engine should make speaker prints only while this is true. */
  wantsSpeakerPrints() {
    try {
      if (!this._biometricsOn()) return false;
      return this.store.profiles.list().some((p) => p.enabled && this.store.consents.granted(p.id, 'voice'));
    } catch { return false; }
  }

  /** Removes the samples of one kind; consent stays as it is. */
  clearBiometric({ profileId, modality } = {}) {
    if (!this.isEnabled()) return fail('disabled');
    if (modality !== 'face' && modality !== 'voice') return fail('bad_modality');
    const profile = this.store.profiles.get(String(profileId || ''));
    if (!profile) return fail('not_found');
    // A person may always remove their own; anyone else's needs a proven manager.
    const self = this.fusion.snapshot('typed');
    if (!(self.authenticated && self.profileId === profile.id) && !this._mayManage()) return fail('prove_first');
    const removed = this.store.templates.clear(profile.id, modality);
    this.cache.delete(profile.id);
    this.fusion.forget(profile.id);
    this.audit('identity_change', { what: 'samples_removed', profile: profile.id, modality, removed, by: this._managerId() });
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
    const people = this._enrolled('face', null, FACE_MODEL);
    const verdicts = (Array.isArray(faces) ? faces : []).slice(0, 8).map((probes) => {
      const r = match.identify(probes, people, this.lines.face);
      return { verdict: r.verdict, profileId: r.profileId };
    });
    this.fusion.observeFace(verdicts);
    return { ok: true, state: this._publicState('typed') };
  }

  /**
   * One stretch of speech, as speaker prints from the engine.
   * `overJarvis`: heard while Jarvis was talking, so it may be Jarvis's own voice from the
   * speakers. Such a stretch counts only when it is clearly an enrolled person cutting in; an
   * unknown one changes nothing, or Jarvis would unseat the speaker by talking.
   */
  observeVoice({ probes, model, overJarvis = false } = {}) {
    if (!this._biometricsOn()) return { ok: false, reason: 'disabled', state: this._publicState('voice') };
    const people = this._enrolled('voice', null, model);
    const r = match.identify(probes, people, this.lines.voice);
    if (overJarvis && r.verdict !== 'recognized') return { ok: true, ignored: true, verdict: r.verdict, profileId: null, state: this._publicState('voice') };
    this.fusion.observeVoice({ verdict: r.verdict, profileId: r.profileId });
    return { ok: true, verdict: r.verdict, profileId: r.verdict === 'recognized' ? r.profileId : null, state: this._publicState('voice') };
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
    const people = this._enrolled('voice', null, model);
    const voices = (Array.isArray(prints) ? prints : []).slice(0, 16).map((print, i) => {
      const r = match.identify([print], people, this.lines.voice);
      const profile = r.verdict === 'recognized' ? this.store.profiles.get(r.profileId) : null;
      if (!profile) return { verdict: r.verdict === 'recognized' ? 'unknown' : r.verdict, profileId: null, name: '' };
      if (!Array.isArray(known) || known[i] !== profile.id) this.audit('identity_state', { what: 'meeting_speaker_named', profile: profile.id });
      return { verdict: 'recognized', profileId: profile.id, name: profile.nickname || profile.name };
    });
    return { ok: true, voices };
  }

  /** The camera or the microphone was switched off: old evidence is no evidence. */
  cameraOff() { if (this.store) this.fusion.observeFace([]); }

  // ── proof ──────────────────────────────────────────────────────────────────

  _readPin(profileId) {
    const sealed = this.store.credentials.get(profileId, 'pin');
    if (!sealed) return null;
    try { return JSON.parse(this.vault.open(profileId, 'pin', sealed).toString('utf8')); } catch { return null; }
  }

  _savePin(profileId, record) {
    this.store.credentials.set(profileId, 'pin', this.vault.seal(profileId, 'pin', Buffer.from(JSON.stringify(record), 'utf8')));
  }

  _writePin(profileId, pin) {
    this._savePin(profileId, { ...faceCore.hashPin(pin), failCount: 0, lockoutUntil: 0 });
  }

  /** Checks a PIN with Face Lock's own counting: 5 free tries, then a growing wait. */
  _checkPin(profileId, pin) {
    const record = this._readPin(profileId);
    if (!record) return fail('no_pin');
    const wait = faceCore.lockoutRemaining(record, this.now());
    if (wait > 0) return fail('locked_out', { lockoutMs: wait });
    if (faceCore.verifyPin(pin, record)) {
      if (record.failCount || record.lockoutUntil) this._savePin(profileId, { ...record, ...faceCore.CLEAN_ATTEMPTS });
      return { ok: true };
    }
    const attempts = faceCore.registerFailure(record, this.now());
    this._savePin(profileId, { ...record, ...attempts });
    this.audit('identity_auth', { ok: false, profile: profileId, method: 'pin' });
    return fail('wrong_pin', { attemptsLeft: faceCore.attemptsLeft(attempts), lockoutMs: faceCore.lockoutRemaining(attempts, this.now()) });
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

  // Proof by the system's own prompt (Windows Hello, Touch ID): os-proof.js. Off by default.
  // None of these lets the caller say who is proved: it is the Owner or nobody.

  /** Asks the system whether its prompt can be used; `status().osProof` then says so too. */
  osProofStatus() { return this.osProof.status(); }
  /** The switch: the Owner's alone, after the Owner's PIN. */
  setOsProof({ on } = {}) { return this.osProof.set({ on }); }
  /** Shows the prompt and, on the system's yes, proves the Owner as a PIN would. */
  proveByOs() { return this.osProof.prove(); }

  /** A new PIN: the person's own (proved with the old one), or set by a proven Owner or Admin. */
  setPin({ profileId, pin } = {}) {
    if (!this.isEnabled()) return fail('disabled');
    const profile = this.store.profiles.get(String(profileId || ''));
    if (!profile) return fail('not_found');
    const self = this.fusion.snapshot('typed');
    const own = self.authenticated && self.profileId === profile.id;
    if (!own) {
      if (!this._mayManage()) return fail('prove_first');
      if ((profile.role === 'owner' || profile.role === 'admin') && this._actingRole() !== 'owner') return fail('owner_only');
    }
    if (!faceCore.isValidPin(String(pin ?? ''))) return fail('weak_pin');
    try { this._writePin(profile.id, String(pin)); } catch { return fail('not_saved'); }
    this.audit('identity_change', { what: 'pin_set', profile: profile.id, by: this._managerId() });
    this._emit('changed');
    return { ok: true, profile: this._profileView(profile) };
  }
}

module.exports = { IdentityService, CONSENT_TEXT_VERSION, FACE_MODEL, DB_NAME, KEYS_NAME };
