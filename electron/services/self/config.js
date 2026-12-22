'use strict';
/**
 * Self-awareness (docs/SELF_AWARENESS_PLAN.md): the switches, in one file on this PC.
 *
 * `<userData>/self-awareness.json` holds `{ "self.enabled": true, ... }` (not a secret). It is the
 * "app config" every module in this folder asks through `getConfig(key)`.
 *
 *   self.enabled              the master switch. OFF unless the file says exactly `true`.
 *   self.<part>               one switch per part (SUB_SWITCHES). A part runs only while the master
 *                             AND its own switch are true. A part's switch that was never set
 *                             counts as on, so the one switch in Settings is enough; the file can
 *                             turn a single part off with `false`.
 *
 * Nothing is written until somebody changes a switch: a fresh install has no file and everything
 * is off. Only the keys listed here are read or written, and only booleans. A file that cannot be
 * read is "everything off".
 *
 * The parts' own names differ a little (`self.capabilities`, `self.memoryReport`, the others end in
 * `.enabled`): they are the names each module was built and tested with, listed here once.
 */

const fs = require('fs');
const path = require('path');

const FILE_NAME = 'self-awareness.json';
const MASTER = 'self.enabled';
const SUB_SWITCHES = Object.freeze({
  identity: 'self.identity.enabled',
  environment: 'self.environment.enabled',
  capabilities: 'self.capabilities',
  memory: 'self.memoryReport',
  behaviour: 'self.behaviour.enabled',
  goals: 'self.goals.enabled',
  // The six self_* tables (store.js): the daily roll-up and the retention job write only while this is on.
  storage: 'self.storage.enabled',
  // Decision records (decisions.js, SW-06) and reflections (reflection.js, SW-07): written from engine and app events.
  decisions: 'self.decisions.enabled',
  reflection: 'self.reflection.enabled',
  // Improvement proposals (proposals.js, SW-10) and the whole-state snapshot with its loop (snapshot.js, SW-11).
  proposals: 'self.proposals.enabled',
  snapshot: 'self.snapshot.enabled',
});
const KEYS = Object.freeze([MASTER, ...Object.values(SUB_SWITCHES)]);

/**
 * @param {object} o
 * @param {string} o.file             the settings file
 * @param {{ warn?: Function }} [o.log]
 * @param {object} [o.fsImpl]         for tests
 */
function createSelfConfig({ file, log = console, fsImpl = fs } = {}) {
  let cache = null; // the values read from the file, kept until the next set()

  function load() {
    if (cache) return cache;
    const values = {};
    if (file) {
      try {
        const raw = JSON.parse(String(fsImpl.readFileSync(file, 'utf8')).replace(/^\uFEFF/, ''));
        if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
          for (const key of KEYS) if (typeof raw[key] === 'boolean') values[key] = raw[key];
        }
      } catch (err) {
        if (!err || err.code !== 'ENOENT') { try { log.warn?.('[Self] the settings file could not be read, so everything is off:', err?.code || err?.name || 'error'); } catch { /* */ } }
      }
    }
    cache = values;
    return cache;
  }

  /** The value of one switch. Unknown keys answer undefined (never true). */
  function get(key) {
    if (!KEYS.includes(key)) return undefined;
    const values = load();
    if (key === MASTER) return values[MASTER] === true;
    return values[key] !== false;
  }

  /** Master and the part's own switch. */
  const partOn = (part) => Object.prototype.hasOwnProperty.call(SUB_SWITCHES, part) && get(MASTER) === true && get(SUB_SWITCHES[part]) === true;

  /** Saves one switch. Only a known key and a boolean; the file is written whole, through a temp file. */
  function set(key, value) {
    if (!KEYS.includes(key) || typeof value !== 'boolean') return { ok: false, code: 'bad_request' };
    if (!file) return { ok: false, code: 'failed' };
    const next = { ...load(), [key]: value };
    try {
      fsImpl.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.tmp`;
      fsImpl.writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
      fsImpl.renameSync(tmp, file);
    } catch (err) {
      try { log.warn?.('[Self] the settings file could not be written:', err?.code || err?.name || 'error'); } catch { /* */ }
      return { ok: false, code: 'failed' };
    }
    cache = next;
    return { ok: true };
  }

  /** Every switch as it counts now. */
  function all() {
    return { enabled: get(MASTER) === true, parts: Object.fromEntries(Object.keys(SUB_SWITCHES).map((part) => [part, get(SUB_SWITCHES[part]) === true])) };
  }

  return { get, set, all, partOn, reload: () => { cache = null; } };
}

module.exports = { createSelfConfig, FILE_NAME, MASTER, SUB_SWITCHES, KEYS };
