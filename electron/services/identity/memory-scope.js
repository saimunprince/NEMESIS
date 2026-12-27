'use strict';
/**
 * Each person's own memory (docs/MULTI_USER_IDENTITY_PLAN.md 5.5 and 5.6).
 *
 * One switch: "each person has their own memory" (identity meta `person_memory`, off at first).
 * With People off, or with the switch off, this file hands back the app's own memory services
 * untouched and the app behaves as it did before.
 *
 * With People on and the switch on:
 *   - The Owner's memory is the app's existing memory, where it has always been. Nothing is moved.
 *   - Every other person who agreed to "memory" has a database and a notes folder of their own in
 *       <identity>/<account>/people/<profile id>/memory/
 *     opened on first use, kept open, closed on account change and at shutdown.
 *   - Whose memory a read or a write belongs to comes from the identity state only (fusion.js):
 *       recognised as a profile, the profile enabled, "memory" agreed to  ->  that person's
 *       anybody else (unknown, candidate, ambiguous, no consent)          ->  nobody's
 *     No id sent by the page or by the model is ever used for it.
 *   - Not private: a face in the picture that is not theirs, or a voice that was not theirs in
 *     the last minutes. Then memory is not read, spoken or written by a tool, unless the person's
 *     profile allows it (`privateWithOthers`). Their own turns of the conversation are still filed.
 *   - A turn of a conversation is filed under whoever owned the moment it HAPPENED, from a
 *     timeline kept in memory only (never on disk). A turn from before the timeline, and a turn
 *     nobody owned, is stored nowhere.
 *
 * The times below are first values. None of them is measured.
 */
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');

const META_KEY = 'person_memory';
const KNOWN = new Set(['recognized', 'authentication_required', 'authenticated']);
const CHANNELS = ['voice', 'typed'];
const PROFILE_ID = /^[a-f0-9]{8,32}$/;
const NAME_MAX = 60;

const DEFAULT_TIMES = Object.freeze({
  /** A spoken turn waits this long for the speaker print of its own stretch of speech. */
  settleMs: 2000,
  /** "A voice that was not theirs was heard in the last few minutes." */
  othersMs: 3 * 60_000,
  /** How far back the timeline goes. */
  keepMs: 12 * 60 * 60_000,
  /** A turn stamped this far ahead of the clock still counts as now. */
  skewMs: 5000,
});
const TIMELINE_MAX = 2000;
const DECISIONS_MAX = 4000;
/** An export carries at most this much of a notes folder. */
const EXPORT_NOTES_MAX = 2000;
const EXPORT_NOTES_CHARS = 8 * 1024 * 1024;

/** The owner of a moment: nobody, the Owner (the app's existing memory), or one person. */
const NOBODY = '';
const OWNER = 'owner';
const personKey = (id) => `p:${id}`;
const idOf = (key) => key.slice(2);

const fail = (reason, extra) => ({ ok: false, reason, ...extra });
const clip = (value, max) => String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);
const count = (value) => (Number.isFinite(Number(value)) && Number(value) > 0 ? Math.floor(Number(value)) : 0);

const SENTENCES = {
  unknown_person: 'I do not know who is speaking, so I will not use memory.',
  no_consent: 'This person has not agreed to a memory, so I will not use memory.',
  not_private: 'Someone else may be here, so I will not use memory right now.',
  owner_only: 'Reminders to follow up are kept for the Owner only for now, so this was not saved.',
  prove_first: 'Enter your PIN first, then try again.',
  unavailable: 'Memory is not available right now.',
};

/** The one plain sentence a memory tool answers with when it will not use memory. */
function sentence(reason, channel = 'voice') {
  if (reason === 'unknown_person' && channel === 'typed') return 'I do not know who is at the screen, so I will not use memory.';
  return SENTENCES[reason] || SENTENCES.unknown_person;
}

/** "Each person has their own memory" is on, and People is on. */
function personMemoryOn(identity) {
  return identity.isEnabled() && identity.store.meta.get(META_KEY, '0') === '1';
}

/**
 * Somebody else may be here: a face in the picture that is not this person's, or a voice of the
 * last minutes that was not. A "maybe them" (candidate) counts as theirs; "cannot tell" does not.
 */
function othersAround(identity, profileId, at, times) {
  const theirs = (seen) => seen.profileId === profileId && (seen.verdict === 'recognized' || seen.verdict === 'candidate');
  let own = 0;
  for (const face of identity.fusion.faces(at)) {
    if (!theirs(face)) return true;
    own += 1;
  }
  // Two faces that both look like one person: one of them is somebody else.
  if (own > 1) return true;
  const when = at == null ? identity.now() : at;
  for (const voice of identity.fusion.heard(times.othersMs)) {
    if (when - voice.at > times.othersMs) continue;
    if (!theirs(voice)) return true;
  }
  return false;
}

/**
 * Who a moment belongs to. Pure: it reads the identity state and changes nothing.
 *
 * @param {object} identity                 the IdentityService
 * @param {'voice'|'typed'} channel         the person speaking, or the person at the screen
 * @param {{ at?: number|null, times?: object }} [o]  `at`: a time from now on (fusion looks ahead)
 * @returns {{ on: boolean, active: boolean, known: boolean, proved: boolean, profile: object|null,
 *   key: string, reason: string, others: boolean, private: boolean }}
 *   `key`: '' nobody, 'owner', or 'p:<profile id>'. Empty while the switch is off (nothing is routed).
 *   `proved`: this person proved who they are (a PIN or the system's prompt) and the proof still stands.
 */
function look(identity, channel, { at = null, times = DEFAULT_TIMES } = {}) {
  if (!identity.isEnabled()) return { on: false, active: false, known: false, proved: false, profile: null, key: NOBODY, reason: 'off', others: false, private: true };
  const active = identity.store.meta.get(META_KEY, '0') === '1';
  const view = identity.fusion.snapshot(channel === 'typed' ? 'typed' : 'voice', at);
  const found = view.profileId && KNOWN.has(view.state) ? identity.store.profiles.get(view.profileId) : null;
  const profile = found && found.enabled ? found : null;
  const out = { on: true, active, known: Boolean(profile), proved: Boolean(profile) && view.authenticated === true, profile, key: NOBODY, reason: '', others: false, private: true };
  // The switch is off: memory is the account's, for everyone, as before.
  if (!active) return out;
  if (!profile) return { ...out, reason: 'unknown_person', private: false };
  if (!identity.store.consents.granted(profile.id, 'memory')) return { ...out, reason: 'no_consent', private: false };
  const others = othersAround(identity, profile.id, at, times);
  const mayUse = !others || profile.privateWithOthers === true;
  return { ...out, key: profile.role === 'owner' ? OWNER : personKey(profile.id), others, private: mayUse, reason: mayUse ? '' : 'not_private' };
}

/**
 * Who the engine is talking to (POST /beta/identity/speaker). Names and preferences only: no id,
 * no score, no print. While People is off: `{ on: false }`.
 */
function speakerState(identity, { times = DEFAULT_TIMES } = {}) {
  if (!identity.isEnabled()) return { on: false };
  const one = (channel) => {
    const seen = look(identity, channel, { times });
    const p = seen.profile;
    return {
      known: seen.known,
      name: p ? clip(p.nickname || p.name, NAME_MAX) : '',
      language: p ? String(p.language || '') : '',
      style: p ? String(p.style || '') : '',
      // The switch off: private for everyone, as before. On: only while this person's memory may be used.
      private: seen.active ? Boolean(seen.key && seen.private) : true,
    };
  };
  return { on: true, voice: one('voice'), typed: one('typed') };
}

/** People is on but its state could not be read: nobody is known and no memory is used. */
const CLOSED_STATE = Object.freeze({
  on: true,
  voice: Object.freeze({ known: false, name: '', language: '', style: '', private: false }),
  typed: Object.freeze({ known: false, name: '', language: '', style: '', private: false }),
});

/** How a call of the memory service is routed when it comes from the page. */
const TOOL = 'tool';
const byHand = (payload) => (payload && payload.source === 'user' ? 'typed' : TOOL);
const MEMORY_CALLS = {
  // The brain's tools belong to whoever is speaking; the Memory page belongs to whoever is at the screen.
  remember: { channel: byHand },
  followUp: { channel: byHand, ownerOnly: true },
  forgetByQuery: { channel: () => TOOL },
  conversations: { channel: () => TOOL },
  recall: { channel: (payload) => (payload && payload.purpose === 'answer' ? TOOL : 'typed') },
  recallHybrid: { channel: (payload) => (payload && payload.purpose === 'answer' ? TOOL : 'typed') },
  // Pausing shows nothing of the memory: it needs only to be theirs.
  setPaused: { need: 'owner' },
  // A whole memory written to a file: the same rule as the People page's export, a proof first.
  exportTo: { need: 'proved' },
};

/** What a notes call answers when nobody's notes may be used. Anything else: the "off" shape. */
const NOTES_NONE = {
  folder: () => '',
  current: () => null,
  ready: () => Promise.resolve(false),
  whenReady: () => Promise.resolve(false),
  close: () => undefined,
  read: (refused) => ({ ok: false, reason: refused.reason, text: '' }),
  list: (refused) => ({ ok: false, enabled: false, reason: refused.reason, text: refused.message, notes: [] }),
};

/**
 * @param {object} o
 * @param {object} o.identity                      the IdentityService
 * @param {() => object|null} o.ownerMemory        the app's MemoryService (the Owner's)
 * @param {() => object|null} o.ownerNotes         the app's FileMemoryService (the Owner's)
 * @param {(dir: string) => object} o.openMemory   a MemoryService for one person's database folder
 * @param {(dir: string) => object} o.openNotes    a FileMemoryService whose notes live in <dir>/notes
 * @param {() => boolean} [o.talking]              a conversation is open: its tools belong to the speaker
 * @param {(state: object) => void} [o.onSpeakerState]  called when the speaker state changed
 */
function createMemoryScope({
  identity,
  ownerMemory = () => null,
  ownerNotes = () => null,
  openMemory = null,
  openNotes = null,
  talking = () => false,
  onSpeakerState = () => {},
  times = {},
  setTimer = setTimeout,
  clearTimer = clearTimeout,
  log = console,
} = {}) {
  if (!identity || !identity.fusion) throw new Error('the memory scope needs the identity service');
  const t = { ...DEFAULT_TIMES, ...times };
  const now = () => identity.now();
  const warn = (what, err) => { try { log.warn?.(`[MemoryScope] ${what}:`, err?.message || err); } catch { /* a log must not break this */ } };

  /** Open stores: profile id -> { id, dir, memory, notes }. */
  const people = new Map();
  let peopleOf = '';
  /** Folders that could not be deleted yet (a file still held): tried again later. */
  const leftovers = new Set();
  const memoryEvents = new EventEmitter();
  const notesEvents = new EventEmitter();
  memoryEvents.setMaxListeners(0);
  notesEvents.setMaxListeners(0);
  const wiredOwners = new WeakSet();

  /** Who owned each moment, per channel, oldest first: { at, key, cause }. In memory only. */
  const timeline = { voice: [], typed: [] };
  /** Turn reference -> owner, so a turn saved again goes where it went. In memory only. */
  const decisions = new Map();
  /** Owner key -> the time their memory was deleted: nothing from before is filed again. */
  const forgottenAt = new Map();

  let lastActive = false;
  let lastPushed = '';
  let timer = null;
  let stopped = false;

  // ── the switch ─────────────────────────────────────────────────────────────

  /** People is on and each person has their own memory. */
  function active() {
    // A read that fails keeps the last answer: it must not hand the Owner's memory to everybody.
    try { lastActive = personMemoryOn(identity); } catch (err) { warn('switch not read', err); }
    return lastActive;
  }

  // ── the stores ─────────────────────────────────────────────────────────────

  function wireOwner(service, events) {
    if (!service || typeof service.on !== 'function' || wiredOwners.has(service)) return;
    wiredOwners.add(service);
    service.on('changed', (info) => events.emit('changed', info));
  }

  /** The open-stores entry of one person. The id is a real profile of this account, or there is none. */
  function entryFor(profileId) {
    const id = String(profileId || '');
    if (!PROFILE_ID.test(id)) return null;
    if (!identity.store || !identity.store.profiles.get(id)) return null;
    const account = identity.accountDir();
    if (peopleOf && peopleOf !== account) closeAll();
    peopleOf = account;
    let entry = people.get(id);
    if (!entry) {
      entry = { id, dir: path.join(account, 'people', id, 'memory'), memory: null, notes: null };
      people.set(id, entry);
    }
    return entry;
  }

  function personMemory(profileId) {
    const entry = entryFor(profileId);
    if (!entry || typeof openMemory !== 'function') return null;
    if (!entry.memory) {
      try {
        fs.mkdirSync(entry.dir, { recursive: true });
        const service = openMemory(path.join(entry.dir, 'db'));
        if (service && typeof service.on === 'function') service.on('changed', (info) => memoryEvents.emit('changed', info));
        entry.memory = service || null;
      } catch (err) { warn('a memory did not open', err); return null; }
    }
    return entry.memory;
  }

  function personNotes(profileId) {
    const entry = entryFor(profileId);
    if (!entry || typeof openNotes !== 'function') return null;
    if (!entry.notes) {
      try {
        fs.mkdirSync(entry.dir, { recursive: true });
        const service = openNotes(entry.dir);
        if (service && typeof service.on === 'function') service.on('changed', (info) => notesEvents.emit('changed', info || {}));
        entry.notes = service || null;
      } catch (err) { warn('a notes folder did not open', err); return null; }
    }
    return entry.notes;
  }

  function closeEntry(entry) {
    try { entry.memory?.shutdown?.(); } catch { /* closing */ }
    try { entry.notes?.close?.(); } catch { /* closing */ }
    entry.memory = null;
    entry.notes = null;
  }

  function closeAll() {
    for (const entry of people.values()) closeEntry(entry);
    people.clear();
    peopleOf = '';
  }

  function removeFolder(dir) {
    try {
      if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch (err) { warn('a memory folder was not deleted', err); }
    const gone = !fs.existsSync(dir);
    if (gone) leftovers.delete(dir); else leftovers.add(dir);
    return gone;
  }

  /** Closes and deletes everything kept for one person. Also the hook for a deleted profile. */
  function removePerson(profileId) {
    const id = String(profileId || '');
    if (!PROFILE_ID.test(id)) return false;
    const entry = people.get(id);
    if (entry) { closeEntry(entry); people.delete(id); }
    // A chat saved again must not bring back what was just deleted.
    const key = personKey(id);
    forgottenAt.set(key, now());
    for (const [ref, owner] of decisions) if (owner === key) decisions.set(ref, NOBODY);
    const gone = removeFolder(path.join(identity.accountDir(), 'people', id));
    memoryEvents.emit('changed', { kind: 'person_removed', at: now() });
    notesEvents.emit('changed', { op: 'person_removed' });
    return gone;
  }

  // ── whose turn it is ───────────────────────────────────────────────────────

  function refusal(reason, channel) {
    return { ok: false, reason, message: sentence(reason, channel) };
  }

  /**
   * The store a call may use right now.
   * @param {'voice'|'typed'} channel
   * @param {'private'|'owner'|'proved'} [need]  'private': anything that reads or speaks;
   *   'owner': only whose it is; 'proved': private, and the person proved who they are
   */
  function pick(channel, need = 'private') {
    let seen;
    try { seen = look(identity, channel, { times: t }); } catch (err) { warn('state not read', err); return refusal('unknown_person', channel); }
    // The switch is off: memory is the account's, as before.
    if (!seen.active) return { ok: true, key: OWNER, owner: true, profileId: '' };
    if (!seen.key) return refusal(seen.reason === 'no_consent' ? 'no_consent' : 'unknown_person', channel);
    if (need !== 'owner' && !seen.private) return refusal('not_private', channel);
    if (need === 'proved' && !seen.proved) return refusal('prove_first', channel);
    return { ok: true, key: seen.key, owner: seen.key === OWNER, profileId: seen.profile.id };
  }

  const memoryOf = (picked) => (picked.owner ? ownerMemory() : personMemory(picked.profileId));
  const notesOf = (picked) => (picked.owner ? ownerNotes() : personNotes(picked.profileId));
  const toolChannel = () => { try { return talking() ? 'voice' : 'typed'; } catch { return 'voice'; } };

  // ── what the page's handlers get ───────────────────────────────────────────

  const memoryCalls = new Map();
  function memoryCall(name) {
    const rule = MEMORY_CALLS[name] || {};
    return (...args) => {
      const asked = rule.channel ? rule.channel(args[0]) : 'typed';
      const channel = asked === TOOL ? toolChannel() : asked;
      const picked = pick(channel, rule.need || 'private');
      if (!picked.ok) {
        // The Memory page reads "off, and why" from a status in this shape.
        if (name === 'status') return { ok: true, enabled: false, ready: false, reason: picked.reason, message: picked.message };
        return { ok: false, enabled: false, reason: picked.reason, message: picked.message, error: picked.message, status: 'NONE', items: [], text: '' };
      }
      // A reminder of somebody else would never be raised (the reminder watch is the Owner's): say so.
      if (rule.ownerOnly && !picked.owner) return { ok: false, reason: 'owner_only', message: SENTENCES.owner_only, error: SENTENCES.owner_only };
      const store = memoryOf(picked);
      if (!store || typeof store[name] !== 'function') return { ok: false, enabled: false, reason: 'unavailable', message: SENTENCES.unavailable, error: SENTENCES.unavailable };
      return store[name](...args);
    };
  }

  /** Stands in for the MemoryService while the switch is on: every call goes to the store of its moment. */
  const memoryFacade = new Proxy(memoryEvents, {
    get(target, prop) {
      if (prop in target) {
        const value = target[prop];
        return typeof value === 'function' ? value.bind(target) : value;
      }
      if (typeof prop !== 'string' || prop.startsWith('_') || prop === 'then') return undefined;
      const owner = ownerMemory();
      if (!owner || typeof owner[prop] !== 'function') return undefined;
      if (!memoryCalls.has(prop)) memoryCalls.set(prop, memoryCall(prop));
      return memoryCalls.get(prop);
    },
  });

  const notesCalls = new Map();
  function notesCall(name) {
    return (...args) => {
      const picked = pick('typed', 'private');
      if (!picked.ok) {
        const none = NOTES_NONE[name];
        return none ? none(picked) : { ok: false, enabled: false, reason: picked.reason, text: picked.message };
      }
      const store = notesOf(picked);
      if (!store || typeof store[name] !== 'function') {
        const none = NOTES_NONE[name];
        return none ? none({ reason: 'unavailable', message: SENTENCES.unavailable }) : { ok: false, enabled: false, reason: 'unavailable', text: SENTENCES.unavailable };
      }
      return store[name](...args);
    };
  }

  /** Stands in for the FileMemoryService while the switch is on: the notes of the person at the screen. */
  const notesFacade = new Proxy(notesEvents, {
    get(target, prop) {
      if (prop in target) {
        const value = target[prop];
        return typeof value === 'function' ? value.bind(target) : value;
      }
      if (typeof prop !== 'string' || prop.startsWith('_') || prop === 'then') return undefined;
      const owner = ownerNotes();
      if (prop === 'enabled') return Boolean(owner) && owner.enabled !== false;
      if (!owner || typeof owner[prop] !== 'function') return undefined;
      if (!notesCalls.has(prop)) notesCalls.set(prop, notesCall(prop));
      return notesCalls.get(prop);
    },
  });

  /** The memory service for the page's handlers: the app's own object while the switch is off. */
  function memory() {
    const owner = ownerMemory();
    if (!active()) return owner;
    wireOwner(owner, memoryEvents);
    return memoryFacade;
  }

  /** The notes service for the page's handlers: the app's own object while the switch is off. */
  function fileMemory() {
    const owner = ownerNotes();
    if (!active()) return owner;
    wireOwner(owner, notesEvents);
    return notesFacade;
  }

  // ── the voice engine's side (voice-beta-manager.js) ────────────────────────

  /**
   * The work desk's memory tools: the store of the person at the screen, or the sentence.
   * `channel` 'voice': the store of the person speaking instead (self-awareness asks for the
   * person who asked, services/self/wiring.js). Any other value is the screen, as before.
   */
  function workMemory(channel = 'typed') {
    const picked = pick(channel === 'voice' ? 'voice' : 'typed', 'private');
    if (!picked.ok) return { ok: false, code: picked.reason, message: picked.message };
    const store = memoryOf(picked);
    return store ? { ok: true, store } : { ok: false, code: 'unavailable', message: SENTENCES.unavailable };
  }

  /** The notes folder a brain's file tools may work in, ending in a separator; '' when nobody's may be used. */
  function notesDir(channel = 'typed') {
    const picked = pick(channel === 'voice' ? 'voice' : 'typed', 'private');
    if (!picked.ok) return '';
    let dir = '';
    try { dir = String(notesOf(picked)?.folder?.() || ''); } catch { dir = ''; }
    return dir ? `${path.resolve(dir).replace(/[\\/]+$/, '')}${path.sep}` : '';
  }

  /** True while the person at the screen is the Owner and their memory may be used. */
  function ownerAtScreen() {
    const picked = pick('typed', 'private');
    return picked.ok && picked.owner;
  }

  // ── the timeline ───────────────────────────────────────────────────────────

  function clearTimeline() {
    timeline.voice.length = 0;
    timeline.typed.length = 0;
  }

  function keyAt(channel, at) {
    try { return look(identity, channel, { at, times: t }).key; } catch { return NOBODY; }
  }

  function put(line, point) {
    const last = line[line.length - 1];
    if (last && last.key === point.key) return;
    line.push(point);
  }

  /** Writes down who owns this moment, and the moments ahead at which that changes by itself. */
  function mark(cause) {
    const at = now();
    // Off: nothing is routed, so nothing is written down. Switched on later, the timeline starts then.
    if (!active()) { clearTimeline(); return; }
    let ahead = [];
    try { ahead = identity.fusion.deadlines(); } catch { ahead = []; }
    for (const channel of CHANNELS) {
      const line = timeline[channel];
      // What was only foreseen is foreseen again: the evidence just changed.
      while (line.length && line[line.length - 1].at > at) line.pop();
      put(line, { at, key: keyAt(channel, null), cause });
      for (const when of ahead) if (when > at) put(line, { at: when, key: keyAt(channel, when), cause: 'stale' });
      while (line.length > 1 && (line.length > TIMELINE_MAX || at - line[0].at > t.keepMs)) line.shift();
    }
  }

  /** The point in force at `ts`, or null when `ts` is from before the timeline. */
  function pointAt(line, ts) {
    for (let i = line.length - 1; i >= 0; i -= 1) if (line[i].at <= ts) return line[i];
    return null;
  }

  /** The owner a turn was filed under must still be a person who may have a memory. */
  function stillMay(key) {
    if (!key) return NOBODY;
    try {
      if (!active()) return NOBODY;
      const profile = key === OWNER ? identity.store.profiles.owner() : identity.store.profiles.get(idOf(key));
      if (!profile || !profile.enabled) return NOBODY;
      return identity.store.consents.granted(profile.id, 'memory') ? key : NOBODY;
    } catch { return NOBODY; }
  }

  function settle(ref, key) {
    decisions.delete(ref);
    decisions.set(ref, key);
    while (decisions.size > DECISIONS_MAX) decisions.delete(decisions.keys().next().value);
    return { key: stillMay(key) };
  }

  /**
   * Whose turn was it, by the time it happened. `{ key }` once known, `{ waitMs }` while a spoken
   * turn still waits for the print of its own speech.
   *
   * When in doubt the answer is nobody:
   *   - no time on the turn, or a time that has not come yet;
   *   - a time from before the timeline (before this run, before the switch was on, or dropped);
   *   - a spoken turn after which, within `settleMs`, a voice was heard that changed the owner.
   */
  function decide(turn, channel, at) {
    const ref = String(turn.sourceRef || '');
    if (decisions.has(ref)) return { key: stillMay(decisions.get(ref)) };
    const ts = Number(turn.ts);
    if (!(ts > 0) || ts > at + t.skewMs) return settle(ref, NOBODY);
    if (channel === 'voice' && at < ts + t.settleMs) return { waitMs: ts + t.settleMs - at };
    const line = timeline[channel];
    const point = pointAt(line, ts);
    if (!point) return settle(ref, NOBODY);
    let key = point.key;
    if (key && channel === 'voice') {
      for (const later of line) {
        if (later.at > ts && later.at <= ts + t.settleMs && later.cause === 'voice' && later.key !== key) { key = NOBODY; break; }
      }
    }
    if (key && ts <= (forgottenAt.get(key) || 0)) key = NOBODY;
    return settle(ref, key);
  }

  /**
   * Files the turns of one chat, each under whoever owned the moment it happened.
   * An answer of Jarvis goes with the question before it.
   *
   * @param {{ sessionId: string, title?: string, turns: Array<{speaker: string, text: string, ts?: number, sourceRef: string}>,
   *   via?: string[], firstUserRef?: string }} chat  `via[i]`: 'voice' when turn i was spoken
   * @returns {{ stores: number, turns: number, waitMs: number }}
   */
  function fileTurns({ sessionId, title, turns, via = [], firstUserRef = '' } = {}) {
    const out = { stores: 0, turns: 0, waitMs: 0 };
    if (!active() || !Array.isArray(turns)) return out;
    const at = now();
    const byOwner = new Map();
    // The owner of the question before: undefined none yet, null still waiting, else a key.
    let asked;
    for (let i = 0; i < turns.length; i += 1) {
      const turn = turns[i];
      if (!turn || typeof turn.sourceRef !== 'string') continue;
      let key = NOBODY;
      if (turn.speaker === 'user') {
        const decided = decide(turn, via[i] === 'voice' ? 'voice' : 'typed', at);
        if (decided.waitMs) { out.waitMs = Math.max(out.waitMs, decided.waitMs); asked = null; continue; }
        key = decided.key;
        asked = key;
      } else if (decisions.has(turn.sourceRef)) {
        key = stillMay(decisions.get(turn.sourceRef));
      } else {
        if (asked === null) continue;
        key = settle(turn.sourceRef, asked || NOBODY).key;
      }
      if (!key) continue;
      if (!byOwner.has(key)) byOwner.set(key, []);
      byOwner.get(key).push(turn);
    }
    for (const [key, list] of byOwner) {
      const store = key === OWNER ? ownerMemory() : personMemory(idOf(key));
      if (!store || typeof store.appendTurns !== 'function') continue;
      // A chat's title comes from its first words: it goes only to the person who said them.
      const theirs = Boolean(firstUserRef) && decisions.get(firstUserRef) === key;
      try {
        store.appendTurns({ channel: 'voice', sessionId, title: theirs ? title : undefined, turns: list });
        out.stores += 1;
        out.turns += list.length;
      } catch (err) { warn('turns not filed', err); }
    }
    return out;
  }

  /**
   * A finished turn that read outside content (MemoryService.noteOutside): a chat's turns may lie in
   * several people's stores, so the Owner's and every open one is told.
   */
  function noteOutside(run) {
    const stores = [ownerMemory(), ...[...people.values()].map((entry) => entry.memory)];
    let marked = 0;
    for (const store of stores) {
      if (!store || typeof store.noteOutside !== 'function') continue;
      try { if (store.noteOutside(run).marked) marked += 1; } catch (err) { warn('outside content not noted', err); }
    }
    return { marked };
  }

  // ── the speaker state ──────────────────────────────────────────────────────

  function currentSpeakerState() {
    try { return speakerState(identity, { times: t }); } catch (err) {
      warn('speaker state not read', err);
      return lastActive ? CLOSED_STATE : null;
    }
  }

  function push() {
    const state = currentSpeakerState();
    if (!state) return;
    const text = JSON.stringify(state);
    if (text === lastPushed) return;
    lastPushed = text;
    try { onSpeakerState(state); } catch { /* the engine is optional */ }
  }

  function schedule() {
    if (timer) { clearTimer(timer); timer = null; }
    if (stopped) return;
    const at = now();
    let next = Infinity;
    try {
      if (!identity.isEnabled()) return;
      for (const when of identity.fusion.deadlines()) if (when > at) next = Math.min(next, when);
      for (const voice of identity.fusion.heard(t.othersMs)) {
        const when = voice.at + t.othersMs + 1;
        if (when > at) next = Math.min(next, when);
      }
    } catch { return; }
    if (next === Infinity) return;
    timer = setTimer(() => { timer = null; refresh('stale'); }, Math.max(20, next - at + 5));
    if (timer && typeof timer.unref === 'function') timer.unref();
  }

  /** Something about who is here changed (or time passed): the timeline, the engine, the next look. */
  function refresh(cause = 'change') {
    if (stopped) return;
    try { mark(cause); } catch (err) { warn('timeline', err); }
    push();
    schedule();
  }

  /** The identity service's own event for the page (`changed`: people, consent, switches). */
  function identityEvent(event) {
    if (event && event.type === 'changed') refresh('change');
  }

  const unsubscribe = identity.fusion.subscribe((kind, detail) => {
    if (stopped) return;
    if (kind === 'reset' && detail === 'account') {
      // Another account has other people: nothing of this one stays open or remembered.
      closeAll();
      clearTimeline();
      decisions.clear();
      forgottenAt.clear();
      if (lastPushed && lastPushed !== JSON.stringify({ on: false })) {
        lastPushed = JSON.stringify(CLOSED_STATE);
        try { onSpeakerState(CLOSED_STATE); } catch { /* the engine is optional */ }
      }
      lastActive = false;
      // The service closes its database right after this call: look again once it has.
      const again = setTimer(() => refresh('reset'), 0);
      if (again && typeof again.unref === 'function') again.unref();
      return;
    }
    refresh(kind);
  });

  // ── a person's own controls (the main window, by the person at the screen) ──

  const typedActor = () => identity.actor('typed');
  const isKnown = (actor) => Boolean(actor.enabled && actor.profile && actor.profile.enabled && KNOWN.has(actor.state));
  const isSelf = (actor, profileId) => isKnown(actor) && actor.profile.id === profileId;
  const audit = (what, profileId) => identity.audit('identity_change', { what, profile: profileId, by: typedActor().profile?.id || '' });

  function profileOf(profileId) {
    if (!identity.isEnabled()) return { error: fail('disabled') };
    const profile = identity.store.profiles.get(String(profileId || ''));
    return profile ? { profile } : { error: fail('not_found') };
  }

  /** True when something is kept for this person (the Owner: the app's own memory, always there). */
  function hasFolder(profile) {
    if (profile.role === 'owner') return true;
    return PROFILE_ID.test(profile.id) && fs.existsSync(path.join(identity.accountDir(), 'people', profile.id, 'memory'));
  }

  const storesOf = (profile) => (profile.role === 'owner'
    ? { memory: ownerMemory(), notes: ownerNotes() }
    : { memory: personMemory(profile.id), notes: personNotes(profile.id) });

  /** Counts and the paused state, never a word of it. The person themself, or the Owner or an Admin. */
  function info({ profileId } = {}) {
    const { profile, error } = profileOf(profileId);
    if (error) return error;
    const actor = typedActor();
    const manager = isKnown(actor) && (actor.profile.role === 'owner' || actor.profile.role === 'admin');
    if (!isSelf(actor, profile.id) && !manager) return fail('not_yours');
    const out = {
      profileId: profile.id,
      // The Owner's memory is the app's existing one; everybody else's is a folder of their own.
      ownStore: profile.role !== 'owner',
      consent: identity.store.consents.granted(profile.id, 'memory'),
      kept: false,
      paused: false,
      memories: 0,
      conversations: 0,
      turns: 0,
      notes: 0,
    };
    // Nothing kept: nothing is opened and nothing is made.
    if (!hasFolder(profile)) return { ok: true, info: out };
    const stores = storesOf(profile);
    try {
      const status = stores.memory?.status?.();
      if (status && status.ready) {
        out.kept = true;
        out.paused = status.paused === true;
        out.memories = count(status.stats?.memories);
        out.conversations = count(status.stats?.sessions);
        out.turns = count(status.stats?.turns);
      }
    } catch (err) { warn('memory counts', err); }
    try {
      const status = stores.notes?.status?.();
      if (status && status.ok) { out.kept = true; out.notes = count(status.notes); }
    } catch (err) { warn('notes counts', err); }
    return { ok: true, info: out };
  }

  /** Only the person themself, proved. Asked before the save dialog opens, and again at the write. */
  function mayExport({ profileId } = {}) {
    const { profile, error } = profileOf(profileId);
    if (error) return error;
    const actor = typedActor();
    if (!isSelf(actor, profile.id)) return fail('not_yours');
    if (!actor.authenticated) return fail('prove_first');
    if (!hasFolder(profile)) return fail('nothing_kept');
    return { ok: true };
  }

  /** `file` comes from the main process's own save dialog, never from the page. */
  async function exportTo({ profileId } = {}, file) {
    const may = mayExport({ profileId });
    if (!may.ok) return may;
    if (typeof file !== 'string' || !path.isAbsolute(file)) return fail('bad_file');
    const { profile } = profileOf(profileId);
    const stores = storesOf(profile);
    if (!stores.memory || typeof stores.memory.exportTo !== 'function') return fail('unavailable');
    const written = await stores.memory.exportTo(file);
    if (!written || written.ok !== true) return fail('not_saved');
    // The notes go into the same file; a memory import reads its own parts and leaves this one.
    let notes = 0;
    try {
      const listed = stores.notes?.list?.();
      const kept = [];
      let chars = 0;
      for (const note of (listed && listed.ok && Array.isArray(listed.notes) ? listed.notes : []).slice(0, EXPORT_NOTES_MAX)) {
        const read = stores.notes.read(note.path);
        if (!read || read.ok !== true || typeof read.text !== 'string') continue;
        chars += read.text.length;
        if (chars > EXPORT_NOTES_CHARS) break;
        kept.push({ path: String(note.path), name: String(note.name || ''), text: read.text });
      }
      if (kept.length) {
        const data = JSON.parse(fs.readFileSync(file, 'utf8'));
        data.notes = kept;
        fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf8');
        notes = kept.length;
      }
    } catch (err) { warn('notes not exported', err); }
    audit('memory_exported', profile.id);
    return { ok: true, file, notes };
  }

  /** The person themself: nothing new is kept while paused. */
  function pause({ profileId, paused } = {}) {
    const { profile, error } = profileOf(profileId);
    if (error) return error;
    if (!isSelf(typedActor(), profile.id)) return fail('not_yours');
    const store = storesOf(profile).memory;
    if (!store || typeof store.setPaused !== 'function') return fail('unavailable');
    const done = store.setPaused(paused === true);
    if (!done || done.ok !== true) return fail('unavailable');
    audit(paused === true ? 'memory_paused' : 'memory_resumed', profile.id);
    return { ok: true, paused: paused === true };
  }

  /**
   * Deletes a person's memory folder. The person themself, proved, or the Owner, proved.
   * The Owner can delete but never read another person's memory; an Admin can do neither.
   * The Owner's own memory is the app's existing one and is not deleted from here.
   */
  function remove({ profileId } = {}) {
    const { profile, error } = profileOf(profileId);
    if (error) return error;
    if (profile.role === 'owner') return fail('owner_memory');
    const actor = typedActor();
    const self = isSelf(actor, profile.id);
    const owner = isKnown(actor) && actor.profile.role === 'owner';
    if (!self && !owner) return fail('not_yours');
    if (!actor.authenticated) return fail('prove_first');
    const had = hasFolder(profile);
    if (!removePerson(profile.id)) return fail('not_deleted');
    audit('memory_deleted', profile.id);
    return { ok: true, removed: had };
  }

  // ── life ───────────────────────────────────────────────────────────────────

  /** The open stores' own upkeep (health check, backup). No digest: a person's store has no model. */
  async function tick() {
    for (const dir of [...leftovers]) removeFolder(dir);
    for (const entry of [...people.values()]) {
      try { await entry.memory?.tick?.(); } catch (err) { warn('upkeep', err); }
    }
  }

  function shutdown() {
    stopped = true;
    if (timer) { clearTimer(timer); timer = null; }
    try { unsubscribe(); } catch { /* already gone */ }
    closeAll();
    for (const dir of [...leftovers]) removeFolder(dir);
  }

  return {
    active,
    look: (channel) => look(identity, channel, { times: t }),
    pick,
    memory,
    fileMemory,
    workMemory,
    notesDir,
    ownerAtScreen,
    fileTurns,
    noteOutside,
    speakerState: () => speakerState(identity, { times: t }),
    refresh,
    identityEvent,
    removePerson,
    info,
    mayExport,
    exportTo,
    pause,
    remove,
    tick,
    shutdown,
    closeAll,
    /** For tests and the self-check: how many stores are open, how long the timeline is. Never content. */
    stats: () => ({ open: people.size, voice: timeline.voice.length, typed: timeline.typed.length, decisions: decisions.size }),
    times: t,
  };
}

module.exports = { createMemoryScope, look, speakerState, personMemoryOn, sentence, META_KEY, DEFAULT_TIMES };
