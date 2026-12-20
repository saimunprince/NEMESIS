'use strict';
/**
 * Self-awareness SW-02 (docs/SELF_AWARENESS_PLAN.md): who the assistant is, as one record in three
 * parts that are never mixed.
 *
 *   configured  what the user chose: the assistant's name, the character, the language, and the
 *               rules that are on (local-only, rule table mode, People)
 *   actual      what is really running: app version, operating system, the brain and model in use,
 *               the voice lane, the engine processes
 *   persona     the chosen character's description, marked as a role the assistant plays. It is a
 *               manner of speaking, not a fact about the system, and nothing from it is copied
 *               into the other two parts.
 *
 * Every source is injected (the same getters main.js already has), so this file reads no file,
 * no service and no operating system by itself. A field that was not read is null, and the part's
 * `unread` says why: "not_measured" (no source, or the source had no answer) or "error" (the
 * source threw). A field inside a record that was read (the model of a brain whose provider is
 * known, the name of a character known only by its id) is named with a dot: `unread['brain.model']`.
 * No null is left without a reason, and nothing is filled in with a default.
 *
 * Off unless app config "self.enabled" and "self.identity.enabled" are both true: then no source is
 * called at all. With People on, only the Owner and Admins get an answer (read-guard.js).
 * Read-only: nothing here changes a setting, a rule, a key or a file.
 */

const { gate, notRead, cleanText, redactor, warn } = require('./read-guard');

const SWITCH = 'self.identity.enabled';
const NAME_MAX = 80;
const DESCRIPTION_MAX = 600;
const ENGINE_STATES = ['running', 'stopped', 'restarting', 'backoff', 'failed'];
const BRAIN_BASIS = ['engine', 'config'];
const ROLE_NOTE = 'A role the assistant plays: a manner of speaking, not facts about the system.';

/**
 * @param {object} deps  every getter is optional; a missing one makes its field "not_measured"
 * @param {(key: string) => unknown} deps.getConfig   app config; "self.enabled", "self.identity.enabled"
 * @param {() => { enabled: boolean } | null} deps.people  the identity service's status()
 * @param {() => string} [deps.assistantName]   assistant-name.js `get()`
 * @param {() => string} [deps.purpose]         what the product is for, in the product's own words
 *        (the app's package description). It is the maker's sentence, not a goal the assistant set.
 * @param {() => { id?: string, name?: string, description?: string } | null | undefined} [deps.character]
 *        the chosen character; null ONLY when the setting was read and holds none. undefined when
 *        the setting could not be read: that is "not_measured", never "no character chosen".
 * @param {() => string} [deps.language]        the interface / speech language code
 * @param {() => boolean} [deps.localOnly]      local-only.js `enabled()`
 * @param {() => string} [deps.rulesMode]       safety/index.js `mode()`: 'log' | 'enforce'
 * @param {() => string} [deps.appVersion]      Electron `app.getVersion()`
 * @param {() => { os?: string, arch?: string, sessionType?: string, release?: string }} [deps.platform]
 *        electron/platform `current()`, with `release` added by the caller (`os.release()`)
 * @param {() => { provider?: string, model?: string, basis?: 'engine' | 'config', configuredModel?: string } | null} [deps.brain]
 *        the brain in use now; `basis` says whether the running engine reported it ('engine') or
 *        it is the saved setting ('config': the model that answers can differ, for example after a
 *        fallback). `configuredModel`: the saved model, when the engine reported another one.
 * @param {() => string} [deps.voiceLane]
 * @param {() => object[]} [deps.engines]       supervisor `status()` of each engine process
 * @param {(text: string) => string} [deps.redact]  default: ./redact.js
 * @param {() => number} [deps.now]
 * @param {{ warn?: Function }} [deps.log]
 */
function createIdentity(deps = {}) {
  const now = typeof deps.now === 'function' ? deps.now : Date.now;
  const redact = redactor(deps.redact);
  const text = (value, max = NAME_MAX) => cleanText(redact, value, max);

  /** Reads one field; the reason it is missing goes to `unread`. */
  function field(out, name, source, shape) {
    out[name] = null;
    if (typeof source !== 'function') { out.unread[name] = 'not_measured'; return; }
    try {
      const value = shape(source());
      if (value == null) out.unread[name] = 'not_measured';
      else out[name] = value;
    } catch (err) {
      out.unread[name] = 'error';
      warn(deps.log, `[Self] identity: ${name} could not be read (${String(err && err.message).slice(0, 120)})`);
    }
  }

  /** ok when at least one field was read; else the part itself is "not read". */
  function finish(out, names) {
    if (names.some((name) => out[name] != null)) return out;
    const reason = names.some((name) => out.unread[name] === 'error') ? 'error' : 'not_measured';
    return { ...out, ok: false, reason };
  }

  const blocked = (role) => gate({ getConfig: deps.getConfig, people: deps.people, switchKey: SWITCH, role });

  /** A field inside a record: its text, or null with the reason written to `unread[path]`. */
  function inner(out, path, value, max) {
    const read = text(value, max);
    if (read == null) out.unread[path] = 'not_measured';
    return read;
  }

  function readConfigured() {
    const out = { at: now(), ok: true, kind: 'configured', unread: {} };
    field(out, 'assistantName', deps.assistantName, (v) => text(v));
    // What the product is for, as its maker wrote it. Marked so: it is not a goal of its own.
    field(out, 'purpose', deps.purpose, (v) => { const said = text(v, 200); return said ? { text: said, basis: 'product_description' } : null; });
    // The chosen character as a setting: which one. Its description is the persona's, below.
    field(out, 'character', deps.character, (c) => {
      // null: the setting was read and no character is chosen. Anything else that is not a
      // record (undefined: the setting could not be read) is "not_measured".
      if (c === null) return { chosen: false };
      if (!c || typeof c !== 'object') return null;
      return { chosen: true, id: inner(out, 'character.id', c.id), name: inner(out, 'character.name', c.name) };
    });
    field(out, 'language', deps.language, (v) => text(v, 40));
    field(out, 'localOnly', deps.localOnly, (v) => (typeof v === 'boolean' ? v : null));
    field(out, 'rulesMode', deps.rulesMode, (v) => (v === 'log' || v === 'enforce' ? v : null));
    field(out, 'peopleEnabled', deps.people, (s) => (s && typeof s.enabled === 'boolean' ? s.enabled : null));
    return finish(out, ['assistantName', 'purpose', 'character', 'language', 'localOnly', 'rulesMode', 'peopleEnabled']);
  }

  function readActual() {
    const out = { at: now(), ok: true, kind: 'actual', unread: {} };
    field(out, 'appVersion', deps.appVersion, (v) => text(v, 40));
    field(out, 'os', deps.platform, (p) => {
      if (!p || typeof p !== 'object') return null;
      const name = text(p.os, 40);
      if (!name) return null;
      return { name, arch: inner(out, 'os.arch', p.arch, 40), release: inner(out, 'os.release', p.release, 80), sessionType: inner(out, 'os.sessionType', p.sessionType, 40) };
    });
    field(out, 'brain', deps.brain, (b) => {
      if (!b || typeof b !== 'object') return null;
      if (!text(b.provider) && !text(b.model, 120)) return null;
      const basis = BRAIN_BASIS.includes(b.basis) ? b.basis : null;
      if (basis == null) out.unread['brain.basis'] = 'not_measured';
      const brain = { provider: inner(out, 'brain.provider', b.provider), model: inner(out, 'brain.model', b.model, 120), basis };
      // The saved model, when the running engine said it uses another one (a retired model swapped).
      const configured = text(b.configuredModel, 120);
      if (configured && configured !== brain.model) brain.configuredModel = configured;
      return brain;
    });
    field(out, 'voiceLane', deps.voiceLane, (v) => text(v, 40));
    field(out, 'engines', deps.engines, (list) => {
      if (!Array.isArray(list)) return null;
      const items = list.filter((s) => s && typeof s === 'object' && typeof s.name === 'string').map((s) => {
        const state = ENGINE_STATES.includes(s.state) ? s.state : null;
        return { name: text(s.name), state, running: state == null ? null : state === 'running' };
      });
      return items.length ? items : null;
    });
    return finish(out, ['appVersion', 'os', 'brain', 'voiceLane', 'engines']);
  }

  function readPersona() {
    const at = now();
    if (typeof deps.character !== 'function') return { ...notRead(at, 'not_measured'), kind: 'persona', isRole: true };
    let c;
    try { c = deps.character(); } catch (err) {
      warn(deps.log, `[Self] identity: the character could not be read (${String(err && err.message).slice(0, 120)})`);
      return { ...notRead(at, 'error'), kind: 'persona', isRole: true };
    }
    // Read, and no character is chosen: there is no name or description to give.
    if (c === null) return { at, ok: true, kind: 'persona', isRole: true, chosen: false, note: ROLE_NOTE };
    if (!c || typeof c !== 'object') return { ...notRead(at, 'not_measured'), kind: 'persona', isRole: true };
    const out = { at, ok: true, kind: 'persona', isRole: true, chosen: true, unread: {} };
    out.characterId = inner(out, 'characterId', c.id);
    // Before the first conversation only the saved id is known: the name and the description are
    // then "not_measured", not empty.
    out.name = inner(out, 'name', c.name);
    out.description = inner(out, 'description', c.description, DESCRIPTION_MAX);
    out.note = ROLE_NOTE;
    return out;
  }

  const guarded = (reader) => (opts = {}) => {
    const reason = blocked(opts && opts.role);
    return reason ? notRead(now(), reason) : reader();
  };

  /**
   * The whole record. `role`: the asking person's People role ('owner', 'admin', ...); only
   * looked at when People is on.
   * @param {{ role?: string }} [opts]
   */
  function read(opts = {}) {
    const at = now();
    const reason = blocked(opts && opts.role);
    if (reason) return { ...notRead(at, reason), configured: notRead(at, reason), actual: notRead(at, reason), persona: notRead(at, reason) };
    return { at, ok: true, configured: readConfigured(), actual: readActual(), persona: readPersona() };
  }

  return { read, configured: guarded(readConfigured), actual: guarded(readActual), persona: guarded(readPersona) };
}

module.exports = { createIdentity, SWITCH, ROLE_NOTE };
