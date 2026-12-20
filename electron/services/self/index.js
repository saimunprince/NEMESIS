'use strict';
/**
 * Self-awareness (docs/SELF_AWARENESS_PLAN.md): the one place the parts are built and asked.
 *
 *   const self = createSelf({ config, identity, sources, getDb, isLocked, onChanged, now, log });
 *
 *   self.enabled()                      the master switch
 *   self.state()                        { ok, enabled, parts, job }: the switches as they count now
 *   self.setEnabled(on)                 the master switch, saved; starts or stops the roll-up job
 *   self.read(part, { channel })        one part: identity | environment | capabilities | memory |
 *                                       behaviour | goals
 *   self.snapshotParts({ channel })     all six, each read on its own (one failing never stops the others)
 *   self.work({ channel })              goals.js brief(): working on, unfinished, blocked
 *   self.forEngine(action, args)        the engine's self_state / my_work tools (voice-beta bridges)
 *   self.notify(event)                  an app event (a run ended, a task changed): the roll-up may run
 *   self.rollUp(cause)                  the daily roll-up and the retention job, now
 *   self.emergencyStop()                the emergency stop was pressed: the roll-up job stops and rests
 *   self.clearRecords(table, { channel })  the user's own "Clear" of one self_* table, or of all
 *   self.stop()                         app is closing: the timer goes
 *
 * Everything is behind `self.enabled` and the part's own switch (config.js). While the master is
 * off: no source is asked, no table is read or written, no timer runs.
 *
 * Nothing pretends: a part that was not read is `{ at, ok: false, reason }`, never an empty list or
 * a zero. This file reads; it runs no command and changes no setting, permission, key, rule or code.
 * The one thing it writes is the daily roll-up (self_metrics) and what the retention job removes,
 * both through store.js, which redacts every text.
 *
 * People: while People is on, self data is for the Owner and Admins. Who is asking is read here
 * for the channel ('typed' = the person at the screen, 'voice' = the person speaking) and handed
 * to each part; People that cannot be read means nobody is allowed. The same channel goes to the
 * memory getter and to every goals reader, so that a memory, a commitment or a follow-up is the
 * asking person's own and never the one of whoever sits at the screen.
 */

const { createSelfConfig, MASTER, SUB_SWITCHES } = require('./config');
const { createSelfStore } = require('./store');
const { createIdentity } = require('./identity');
const { createEnvironment } = require('./environment');
const { createCapabilities } = require('./capabilities');
const { createMemoryReport } = require('./memory-report');
const { createBehaviour } = require('./behaviour');
const { createGoals } = require('./goals');

const PARTS = Object.freeze(['identity', 'environment', 'capabilities', 'memory', 'behaviour', 'goals']);

// First values, not measured (plan SW-11): the roll-up runs at most once in this time, and the
// timer that catches up on missed events ticks this often. Nothing runs when nothing happened.
const ROLLUP_MIN_GAP_MS = 15 * 60 * 1000;
// First value: the retention job (store.prune) runs at most once in this time.
const PRUNE_GAP_MS = 24 * 60 * 60 * 1000;
// First value: how long one capability list is reused for the goals view's "is this missing?" question.
const CAPABILITY_CACHE_MS = 5000;
// First values: how much of each memory list goes to the brain, and the most engine capabilities taken.
const ENGINE_MEMORY_ITEMS = 5;
const ENGINE_CAPS_MAX = 60;
// A size guard only: the text is cut to its shown length after the redaction (capabilities.js clean).
const ENGINE_TEXT_GUARD = 2000;
// First value, not measured: after an emergency stop the roll-up job does nothing for this long.
const STOP_REST_MS = 15 * 60 * 1000;

const notRead = (at, reason) => ({ at, ok: false, reason });

/**
 * @param {object} o
 * @param {ReturnType<typeof createSelfConfig>} o.config   the switches (config.js)
 * @param {() => object | null} [o.identity]   the People identity service, or none
 * @param {(identity: object, channel: string) => { known: boolean, profile: object | null }} [o.look]
 *        identity/memory-scope.js `look`; given by tests
 * @param {object} [o.sources]   the getters of each part, by part name: { identity, environment,
 *        capabilities, memory, behaviour, goals }. See each module's own header for the names.
 * @param {() => object | null} [o.getDb]      the open memory database (for the self_* tables)
 * @param {() => boolean} [o.isLocked]         Face Lock / signed out: the job waits, the engine gets "locked"
 *
 * The memory source's `getMemory(channel)` and each goals reader (`reader({ channel })`) are told
 * the asking channel.
 * @param {(state: object) => void} [o.onChanged]  the master switch changed (the engine is told)
 * @param {(text: string) => string} [o.redact]
 * @param {() => number} [o.now]
 * @param {{ warn?: Function }} [o.log]
 * @param {{ setInterval: Function, clearInterval: Function }} [o.timers]
 */
function createSelf({
  config, identity = () => null, look = null, sources = {}, getDb = null, isLocked = () => false,
  onChanged = null, redact, now = () => Date.now(), log = console, timers = { setInterval, clearInterval },
} = {}) {
  if (!config || typeof config.get !== 'function') throw new Error('createSelf: config is required');
  const src = (name) => (sources && typeof sources[name] === 'object' && sources[name] ? sources[name] : {});
  const warn = (what, err) => {
    try { log.warn?.(`[Self] ${what}: ${String(err && (err.code || err.message) ? err.code || err.message : err || 'failed').slice(0, 160)}`); } catch { /* a broken log changes nothing */ }
  };
  const getConfig = (key) => config.get(key);
  const enabled = () => { try { return config.get(MASTER) === true; } catch { return false; } };
  const lookNow = typeof look === 'function' ? look : (svc, channel) => require('../identity/memory-scope').look(svc, channel);

  // ── People ─────────────────────────────────────────────────────────────────

  const peopleService = () => { try { return identity() || null; } catch { return null; } };

  /** People on or off. Throws when the service cannot say (the parts then refuse). */
  function peopleStatus() {
    const svc = peopleService();
    if (!svc) return { enabled: false };
    return { enabled: svc.isEnabled() === true };
  }

  /**
   * Who is asking on this channel: { peopleOn, role, profileId }, or null when People cannot be
   * read (nobody is allowed then). A person nobody recognises is a guest.
   */
  function viewer(channel) {
    try {
      if (!peopleStatus().enabled) return { peopleOn: false, role: null, profileId: null };
      const seen = lookNow(peopleService(), channel === 'voice' ? 'voice' : 'typed');
      const profile = seen && seen.known && seen.profile ? seen.profile : null;
      return { peopleOn: true, role: profile && typeof profile.role === 'string' ? profile.role : 'guest', profileId: profile && profile.id != null ? String(profile.id) : null };
    } catch (err) {
      warn('People could not be read', err);
      return null;
    }
  }
  const allowed = (who) => Boolean(who) && (!who.peopleOn || who.role === 'owner' || who.role === 'admin');

  // memory-report.js and store.js take their access check as a function without arguments. Both
  // are synchronous, so the asking person (and the channel they ask on) is set here for exactly
  // one call.
  let asking = null;
  function as(who, fn, channel = 'typed') {
    const before = asking;
    asking = who ? { ...who, channel: channel === 'voice' ? 'voice' : 'typed' } : who;
    try { return fn(); } finally { asking = before; }
  }

  // The capability registry asks the People service itself. With no service, People is off.
  const capabilityPeople = {
    isEnabled: () => peopleStatus().enabled,
    policyMode: () => peopleService()?.policyMode?.(),
    actor: (channel) => peopleService()?.actor?.(channel),
    decide: (kind, opts) => peopleService()?.decide?.(kind, opts),
  };

  // ── the parts ──────────────────────────────────────────────────────────────

  const common = { getConfig, people: peopleStatus, redact, now, log };

  const store = createSelfStore({
    getDb: typeof getDb === 'function' ? getDb : () => null,
    isEnabled: () => config.partOn('storage'),
    getViewer: () => asking,
    redact,
    now,
    log,
  });

  let engineCaps = null; // the engine's own list (capabilities.py), as its last tool call sent it

  const parts = {
    identity: createIdentity({ ...common, ...src('identity') }),
    environment: createEnvironment({ ...common, ...src('environment') }),
    capabilities: createCapabilities({
      ...src('capabilities'),
      getConfig,
      people: capabilityPeople,
      engineCapabilities: () => engineCaps,
      redact: typeof redact === 'function' ? redact : require('./redact').redact,
      now,
      log,
    }),
    memory: createMemoryReport({
      ...src('memory'),
      // Whose memory: the asking channel's person, never simply the person at the screen.
      getMemory: typeof src('memory').getMemory === 'function' ? () => src('memory').getMemory(asking && asking.channel === 'voice' ? 'voice' : 'typed') : null,
      getConfig,
      access: () => allowed(asking),
      now,
      log,
    }),
    behaviour: createBehaviour({ ...common, ...src('behaviour') }),
    goals: createGoals({ ...common, isLocked, ...src('goals'), capability: (id) => capabilityOf(id) }),
  };
  // The roll-up is the app's own work, not one person's question: it counts for the whole device
  // and holds nobody's content, so it is not held back by who happens to be at the screen.
  const jobBehaviour = createBehaviour({ ...common, ...src('behaviour'), people: () => ({ enabled: false }), store });

  let capsCache = null; // { at, items: Map }
  function capabilityOf(id) {
    const at = now();
    if (!capsCache || at - capsCache.at > CAPABILITY_CACHE_MS) {
      const list = parts.capabilities.list({ channel: 'typed' });
      capsCache = { at, items: new Map(list.ok ? list.items.map((it) => [it.id, it]) : []) };
    }
    const found = capsCache.items.get(id);
    return found && typeof found.available === 'boolean' ? { available: found.available, reason: found.reason } : null;
  }

  /**
   * One part. `channel`: 'typed' (the person at the screen) or 'voice' (the person speaking).
   * `texts: false` leaves the words of memories out; `limit`: items per memory list.
   * Never throws.
   */
  async function read(part, { channel = 'typed', origin, texts = true, limit } = {}) {
    const at = now();
    if (!PARTS.includes(part)) return notRead(at, 'error');
    if (!enabled()) return notRead(at, 'off'); // nothing is asked, not even who is here
    const who = viewer(channel);
    if (!who) return notRead(at, 'not_allowed');
    const role = who.role || undefined;
    try {
      switch (part) {
        case 'identity': return parts.identity.read({ role });
        case 'environment': return await parts.environment.read({ role });
        case 'capabilities': return parts.capabilities.list({ channel: channel === 'voice' ? 'voice' : 'typed', origin });
        case 'memory': return as(who, () => parts.memory.report({ texts, limit }), channel);
        case 'behaviour': return await parts.behaviour.read({ role });
        default: return await parts.goals.view({ role, profileId: who.profileId || undefined, channel: channel === 'voice' ? 'voice' : 'typed' });
      }
    } catch (err) {
      warn(`${part} could not be read`, err);
      return notRead(now(), 'error');
    }
  }

  /**
   * The six parts for a snapshot, each with the time it was read. The words of memories are left
   * out by default: a snapshot may be stored (SW-11).
   */
  async function snapshotParts({ channel = 'typed', texts = false, limit } = {}) {
    const at = now();
    const out = { at, ok: enabled() };
    if (!out.ok) out.reason = 'off';
    const answers = await Promise.all(PARTS.map((part) => read(part, { channel, texts, limit })));
    PARTS.forEach((part, i) => { out[part] = answers[i]; });
    return out;
  }

  /** What is being worked on, what is unfinished, what stops it (goals.js brief). */
  async function work({ channel = 'typed', limit } = {}) {
    const at = now();
    if (!enabled()) return notRead(at, 'off');
    const who = viewer(channel);
    if (!who) return notRead(at, 'not_allowed');
    try {
      return await parts.goals.brief({ role: who.role || undefined, profileId: who.profileId || undefined, channel: channel === 'voice' ? 'voice' : 'typed', limit });
    } catch (err) {
      warn('the work view could not be read', err);
      return notRead(now(), 'error');
    }
  }

  // ── the engine's tools ─────────────────────────────────────────────────────

  /** The engine's capability list as it sent it: plain fields only, cut to a size. */
  function noteEngineCapabilities(list) {
    if (!Array.isArray(list)) return;
    engineCaps = list.slice(0, ENGINE_CAPS_MAX).filter((c) => c && typeof c === 'object' && typeof c.id === 'string').map((c) => ({
      id: c.id.slice(0, 80),
      text: typeof c.text === 'string' ? c.text.slice(0, ENGINE_TEXT_GUARD) : '',
      available: c.available === true ? true : c.available === false ? false : null,
      reason: typeof c.reason === 'string' ? c.reason.slice(0, ENGINE_TEXT_GUARD) : '',
    }));
    capsCache = null;
  }

  /**
   * The engine's `self` event (jarvis_voice/self_state.py):
   *   state  { part: one of PARTS | 'all', channel, engine?: capability list }
   *   work   { channel }
   * Read-only. While the app is locked nothing is read.
   */
  async function forEngine(action, rawArgs) {
    const at = now();
    const args = rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? rawArgs : {};
    if (!enabled()) return notRead(at, 'off');
    let locked = true;
    try { locked = Boolean(isLocked()); } catch { locked = true; }
    if (locked) return notRead(at, 'locked');
    const channel = args.channel === 'typed' ? 'typed' : 'voice';
    if (action === 'work') return work({ channel });
    if (action !== 'state') return notRead(at, 'error');
    if (Array.isArray(args.engine)) noteEngineCapabilities(args.engine);
    const part = typeof args.part === 'string' ? args.part : '';
    const opts = { channel, texts: true, limit: ENGINE_MEMORY_ITEMS };
    if (part === 'all') return snapshotParts(opts);
    if (!PARTS.includes(part)) return notRead(at, 'error');
    return read(part, opts);
  }

  // ── the daily roll-up and the retention job ────────────────────────────────

  const job = { timer: null, dirty: false, running: false, lastAttemptAt: null, lastRollUpAt: null, lastPruneAt: null, lastResult: null, stoppedAt: null };

  /** The emergency stop was pressed less than STOP_REST_MS ago. */
  const resting = () => job.stoppedAt != null && now() - job.stoppedAt < STOP_REST_MS;

  /**
   * Today's numbers into self_metrics, and (at most once a day) the rows past their keeping time
   * out. Runs only while the master and the storage switch are on, the app is not locked and no
   * emergency stop was pressed in the last STOP_REST_MS. Never throws.
   */
  async function rollUp(cause = 'manual') {
    const at = now();
    if (!config.partOn('storage')) return notRead(at, 'off');
    let locked = true;
    try { locked = Boolean(isLocked()); } catch { locked = true; }
    if (locked) return notRead(at, 'locked');
    if (resting()) return notRead(at, 'stopped');
    if (job.running) return notRead(at, 'busy');
    job.running = true;
    job.dirty = false;
    try {
      const written = config.partOn('behaviour') ? await jobBehaviour.writeDaily() : notRead(at, 'off');
      let pruned = null;
      // An emergency stop that came while the numbers were read: nothing more is done in this run.
      if (resting()) pruned = notRead(now(), 'stopped');
      else if (job.lastPruneAt == null || now() - job.lastPruneAt >= PRUNE_GAP_MS) {
        pruned = store.prune();
        if (pruned.ok) job.lastPruneAt = now();
      }
      const done = now();
      // "Rolled up" is said only when every row was written; a failed write is not a roll-up.
      const ok = written.ok === true;
      if (ok) job.lastRollUpAt = done;
      job.lastResult = { at: done, cause: String(cause).slice(0, 40), written, pruned };
      return { at: done, ok, ...(ok ? null : { reason: written.reason || 'error' }), written, pruned };
    } catch (err) {
      warn('the roll-up failed', err);
      return notRead(now(), 'error');
    } finally {
      job.lastAttemptAt = now();
      job.running = false;
    }
  }

  /** The timer: only while the master is on, and it does work only when an event came since the last run. */
  function tick() {
    if (!enabled()) { stopTimer(); return; }
    if (job.dirty && !resting()) void rollUp('scheduled');
  }
  function startTimer() {
    if (job.timer || !enabled()) return;
    job.timer = timers.setInterval(tick, ROLLUP_MIN_GAP_MS);
    if (job.timer && typeof job.timer.unref === 'function') job.timer.unref();
  }
  function stopTimer() {
    if (!job.timer) return;
    timers.clearInterval(job.timer);
    job.timer = null;
  }

  /**
   * An app event that changes the numbers (a run ended, a task changed state). The roll-up runs at
   * once when the last one is old enough; otherwise the timer picks it up. Off: nothing happens.
   * Numbers of the last minutes before midnight can miss that day's row: the next roll-up writes
   * the new day.
   */
  function notify(event = 'event') {
    if (!enabled()) return false;
    job.dirty = true;
    startTimer();
    // Counted from the last attempt, so a roll-up that fails is not tried again on every event.
    // After an emergency stop the event is only noted: the timer picks it up when the rest is over.
    if (!resting() && (job.lastAttemptAt == null || now() - job.lastAttemptAt >= ROLLUP_MIN_GAP_MS)) void rollUp(String(event));
    return true;
  }

  /**
   * The app's emergency stop (services/emergency-stop.js stopAll) was pressed: the loop stops with
   * it (plan SW-11). Work that waits is dropped and no roll-up starts for STOP_REST_MS; one that
   * is already reading finishes its read and does nothing after it. Off: nothing happens.
   */
  function emergencyStop() {
    if (!enabled()) return false;
    job.stoppedAt = now();
    job.dirty = false;
    return true;
  }

  // ── the user's own "Clear" ─────────────────────────────────────────────────

  /**
   * Deletes every row of one self_* table, or of all six with 'all' (plan SW-01: each table has
   * its own Clear in Settings). The person on `channel` must be the Owner or an Admin while People
   * is on. Works while the feature is off, so records can be removed after it was switched off;
   * it then creates nothing and writes no audit row (store.js clear). Never throws.
   */
  function clearRecords(table = 'all', { channel = 'typed' } = {}) {
    const at = now();
    const who = viewer(channel);
    if (!who || !allowed(who)) return notRead(at, 'not_allowed');
    try {
      return as(who, () => store.clear(table, { actor: 'user' }), channel);
    } catch (err) {
      warn('the records could not be cleared', err);
      return notRead(now(), 'error');
    }
  }

  // ── the switch ─────────────────────────────────────────────────────────────

  function state() {
    const all = config.all();
    return {
      ok: true,
      enabled: all.enabled,
      parts: all.parts,
      // null = no roll-up was written in this app run (not "never"): the page says "No record yet".
      job: { lastRollUpAt: job.lastRollUpAt, lastPruneAt: job.lastPruneAt },
    };
  }

  /** The master switch. Saved to the settings file; the engine is told through `onChanged`. */
  function setEnabled(on) {
    if (typeof on !== 'boolean') return { ok: false, code: 'bad_request' };
    const before = enabled();
    // Switching off is written down while the tables may still be written.
    if (before && !on) { try { store.recordEvent({ kind: 'switched_off', actor: 'user' }); } catch { /* the record is optional */ } }
    const saved = config.set(MASTER, on);
    if (!saved.ok) return saved;
    if (on) {
      startTimer();
      if (!before) { try { store.recordEvent({ kind: 'switched_on', actor: 'user' }); } catch { /* the record is optional */ } }
    } else {
      stopTimer();
      job.dirty = false;
      engineCaps = null;
      capsCache = null;
    }
    if (before !== on && typeof onChanged === 'function') { try { onChanged(state()); } catch (err) { warn('the switch was not passed on', err); } }
    return state();
  }

  startTimer(); // a no-op while the master is off

  return {
    PARTS,
    enabled,
    state,
    setEnabled,
    read,
    snapshotParts,
    work,
    forEngine,
    noteEngineCapabilities,
    notify,
    rollUp,
    emergencyStop,
    clearRecords,
    viewer,
    allowed,
    stop: stopTimer,
    store,
    parts,
  };
}

module.exports = { createSelf, createSelfConfig, PARTS, MASTER, SUB_SWITCHES, ROLLUP_MIN_GAP_MS, PRUNE_GAP_MS, STOP_REST_MS };
