'use strict';
// Ported from the owner's Zoya repo (backend/zoya_open_loops.py: OpenLoopTrigger / propose_due_followups).
/**
 * Automatic follow-ups: "How did the interview go?"
 *
 * The user mentions a future event ("interview tomorrow at 3", "dentist on Friday"). The memory
 * digest picks it up after the conversation (memory/digest.js, `events`), or the brain's
 * `follow_up` tool saves it with `event: true` — both are the same memory follow-ups (intentions,
 * cue_type 'event'), due about 45 minutes AFTER the event. This watch asks ONCE when one is due:
 *
 *   - one question per check, and at least `gapMs` (10 min) between two, so it never fires a burst;
 *   - never while Jarvis is locked (the question names the event), never while Jarvis is told to be
 *     quiet ("be quiet" / quiet hours), never when the user silenced follow-ups (nudge learning);
 *     it simply waits and asks when that is over;
 *   - asked = marked, never asked again; it stays open so the next digest closes it when the user
 *     answers (or already had said how it went — then it is closed without asking);
 *   - 7 days after it was due, a follow-up nobody could ask about is dropped silently.
 *
 * The question goes out through the notification centre (desktop, and the phone when phone alerts
 * are on). The memory card that words it for the brain ("event is over: ask once how it went",
 * memory/context.js) is not sent to the brain today: nothing in main or the page builds it.
 *
 * Setting: <userData>/follow-ups.json { enabled: true }. Off = no new events are picked up and
 * nothing is asked; follow-ups the user asked for by name still work.
 */
const fs = require('fs');
const path = require('path');

const FILE_NAME = 'follow-ups.json';
const MINUTE_MS = 60 * 1000;
const KIND = 'follow_up';

const clip = (text, limit) => {
  const flat = String(text ?? '').replace(/\s+/g, ' ').trim();
  return flat.length <= limit ? flat : `${flat.slice(0, limit - 1).trimEnd()}…`;
};

function createFollowUps({
  userDataDir,
  memory,
  notify,
  isLocked = () => false,
  isQuiet = () => false,
  isSuppressed = () => false,
  onAsked = () => {},
  now = () => Date.now(),
  log = console,
  intervalMs = MINUTE_MS,
  gapMs = 10 * MINUTE_MS,
  timers = { setInterval, clearInterval },
} = {}) {
  if (!userDataDir) throw new Error('follow-ups: userDataDir is required');
  if (typeof notify !== 'function') throw new Error('follow-ups: notify is required');
  const file = path.join(userDataDir, FILE_NAME);
  let settings = load();
  let lastAskAt = 0;
  let timer = null;
  let ticking = false;

  function warn(msg) {
    try { (log.warn || log.log).call(log, `[FollowUps] ${msg}`); } catch { /* ignore */ }
  }

  function load() {
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      return { enabled: raw?.enabled !== false };
    } catch {
      return { enabled: true };
    }
  }

  function save() {
    try {
      fs.mkdirSync(userDataDir, { recursive: true });
      const tmp = `${file}.tmp-${process.pid}`;
      fs.writeFileSync(tmp, JSON.stringify(settings), 'utf8');
      fs.renameSync(tmp, file);
      return true;
    } catch (err) {
      warn(`could not save: ${err?.message || err}`);
      return false;
    }
  }

  const safe = (fn, fallback) => { try { return fn(); } catch { return fallback; } };

  function getSettings() {
    return { enabled: settings.enabled };
  }

  function setSettings(raw) {
    if (!raw || typeof raw !== 'object' || typeof raw.enabled !== 'boolean') return { ok: false, code: 'bad_request' };
    const before = settings.enabled;
    settings = { enabled: raw.enabled };
    if (!save()) {
      settings = { enabled: before };
      return { ok: false, code: 'not_saved' };
    }
    return { ok: true, settings: getSettings() };
  }

  /** Why nothing is asked right now ('' = free to ask). */
  function holdReason() {
    if (!settings.enabled) return 'off';
    if (safe(isLocked, true)) return 'locked';
    if (safe(isQuiet, false)) return 'quiet';
    if (safe(() => isSuppressed(KIND), false)) return 'silenced';
    if (lastAskAt && now() - lastAskAt < gapMs) return 'gap';
    return '';
  }

  /** One check: ask about the oldest due event follow-up, if anything allows it. */
  async function tick() {
    if (ticking) return { asked: null, held: 'busy' };
    ticking = true;
    try {
      const held = holdReason();
      if (held) return { asked: null, held };
      if (!memory || typeof memory.dueEventFollowUp !== 'function') return { asked: null, held: 'no_memory' };
      const row = safe(() => memory.dueEventFollowUp(), null);
      if (!row) return { asked: null, held: '' };
      // The lock may have come up while memory was read.
      if (safe(isLocked, true)) return { asked: null, held: 'locked' };
      const what = clip(row.what, 160);
      let sent;
      try {
        sent = await notify({
          key: `followup:${row.id}`,
          title: require('./notice-strings').notice('followup.title'),
          body: require('./notice-strings').notice('followup.body', { what }),
          priority: 'normal',
          phone: true,
        });
      } catch (err) {
        warn(`notify failed: ${err?.message || err}`);
        return { asked: null, held: 'notify_failed' };
      }
      if (sent && sent.ok === false) return { asked: null, held: 'notify_failed' };
      safe(() => memory.markFollowUpAsked(row.id), false);
      lastAskAt = now();
      safe(() => onAsked({ id: Number(row.id), what, kind: KIND }), null);
      log.log?.(`[FollowUps] asked about follow-up #${row.id}`);
      return { asked: Number(row.id), held: '' };
    } finally {
      ticking = false;
    }
  }

  // The digest reads the switch at every run: off = no new events are picked up.
  if (memory && typeof memory.setEventFollowUpsGate === 'function') memory.setEventFollowUpsGate(() => settings.enabled);

  function start() {
    if (timer) return;
    timer = timers.setInterval(() => { tick().catch(() => {}); }, intervalMs);
    try { timer?.unref?.(); } catch { /* ignore */ }
  }

  function stop() {
    if (timer) { try { timers.clearInterval(timer); } catch { /* ignore */ } timer = null; }
  }

  /** Face Lock was lifted, or quiet ended: a due question need not wait for the next minute. */
  function poke() {
    tick().catch(() => {});
  }

  return { getSettings, setSettings, tick, start, stop, poke, holdReason, enabled: () => settings.enabled, KIND };
}

module.exports = { createFollowUps, FILE_NAME, KIND };
