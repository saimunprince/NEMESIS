// Due reminders when no voice conversation is live.
//
// Reminders belong to the voice brain's harness (Claude Code CronCreate, see
// jarvis-voice/jarvis_voice/schedules.py) and the harness fires them only
// inside a live voice conversation. When the time comes and no conversation is
// live, nobody hears it. This watch reads the same file read-only (through
// voice-reminders.js), works out which slot is due, and shows it as a
// notification (desktop + phone) — once per slot, remembered in a small state
// file of its own.
//
// Rules:
//   - a slot that came due while a conversation was live is the harness's: it is
//     marked handled and never notified;
//   - a slot is notified only after `graceMs`, so the renderer's own "open the
//     conversation for the reminder" has its chance first;
//   - slots missed by more than `staleMs` (2 h) are skipped — except a one-shot
//     reminder (the PC was asleep or off): it is shown once as "Missed reminder",
//     with the time it was due;
//   - recurring reminders: only the latest due slot counts, and the harness ends
//     them 7 days after creation;
//   - plan R5: the watch keeps a copy of every recurring reminder. When the harness
//     ends one at its 7 days (it stops firing it, or drops it from its file), the
//     watch carries on with it as the app's own reminder: shown as a notification
//     at every slot, live conversation or not, until the user removes it in
//     Settings (`forget`). One that leaves the harness file before its 7 days was
//     deleted by the user, and is dropped;
//   - on a first run (no state file) nothing from before the start is notified.
//
// Follow-ups with a time (plan D3 follow-up): the memory's own "remind me" list (the follow_up
// tool, meeting notes' "Remind me"; memory service `dueTimedFollowUps`) is checked on the same
// tick and shown the same way — urgent, so quiet hours do not hold it, and to the phone only on
// the same terms as a reminder (the notification centre's phone switch). Once per follow-up:
//   - one the brain (or anything else) already raised is never shown (the memory's surfaced mark);
//   - once shown it is marked raised in memory and remembered here, so neither path raises it again;
//   - while a voice conversation is live it waits (the brain may bring it up); when it ends, it is
//     shown if it is still open and still not raised;
//   - one whose time passed more than `staleMs` ago (the PC was asleep or off) is shown once as
//     "Missed follow-up" with the time it was due; older than KEEP_MS, or due before this check was
//     first switched on (`followUpBaseline`), is never shown;
//   - behind Face Lock or while signed out (`isFollowUpHeld`) it waits, as the event follow-ups do:
//     unlike a reminder, its text comes from the memory.

const fs = require('fs');
const path = require('path');
const cron = require('./cron');

const MINUTE_MS = 60 * 1000;
const STALE_MS = 2 * 60 * MINUTE_MS;
const RECURRING_LIFE_MS = 7 * 24 * 60 * MINUTE_MS;
const KEEP_MS = 8 * 24 * 60 * MINUTE_MS;
const MAX_BODY_CHARS = 200;
const MAX_SLOTS_SCANNED = 200;
// A reminder that leaves the harness file this close to its 7 days was ended by the harness.
const END_MARGIN_MS = 60 * MINUTE_MS;
const MAX_KEPT = 50;

const clip = (text, limit) => {
  const flat = String(text ?? '').replace(/\s+/g, ' ').trim();
  return flat.length <= limit ? flat : `${flat.slice(0, limit - 1).trimEnd()}…`;
};

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "14:30", or "14:30 on 2 Dec" when the slot was not today (local time). */
function dueLabel(slot, nowMs) {
  const due = new Date(slot);
  const today = new Date(nowMs);
  const time = `${String(due.getHours()).padStart(2, '0')}:${String(due.getMinutes()).padStart(2, '0')}`;
  const sameDay = due.getFullYear() === today.getFullYear() && due.getMonth() === today.getMonth() && due.getDate() === today.getDate();
  return sameDay ? time : `${time} on ${due.getDate()} ${MONTHS[due.getMonth()]}`;
}

/** The latest slot (epoch ms) of `reminder` at or before `nowMs`, or null. */
function latestSlot(reminder, nowMs, staleMs) {
  const createdAt = Number.isFinite(reminder.createdAt) && reminder.createdAt > 0 ? reminder.createdAt : 0;
  if (!reminder.recurring) {
    let at = cron.oneShotTime(reminder.cron, createdAt, nowMs);
    if (at === null && createdAt > 0) at = cron.nextAfter(reminder.cron, new Date(createdAt - MINUTE_MS))?.getTime() ?? null;
    return at !== null && at <= nowMs ? at : null;
  }
  // The app's own (plan R5): no 7-day end.
  const end = createdAt > 0 && !reminder.appOwned ? Math.min(nowMs, createdAt + RECURRING_LIFE_MS) : nowMs;
  const start = Math.max(nowMs - staleMs, createdAt > 0 ? createdAt - MINUTE_MS : 0);
  let last = null;
  let next = cron.nextAfter(reminder.cron, new Date(start - 1));
  for (let i = 0; next && next.getTime() <= end && i < MAX_SLOTS_SCANNED; i += 1) {
    last = next.getTime();
    next = cron.nextAfter(reminder.cron, next);
  }
  return last;
}

function createReminderWatch({
  readReminders,
  isSessionLive,
  notify,
  readFollowUps = null,
  markFollowUpRaised = null,
  isFollowUpHeld = null,
  stateFile,
  now = () => Date.now(),
  log = console,
  intervalMs = 30000,
  graceMs = 90 * 1000,
  staleMs = STALE_MS,
} = {}) {
  if (typeof readReminders !== 'function') throw new TypeError('readReminders is required');
  if (typeof notify !== 'function') throw new TypeError('notify is required');
  if (!stateFile) throw new TypeError('stateFile is required');
  const liveCheck = typeof isSessionLive === 'function' ? isSessionLive : () => false;
  const followUpHeld = typeof isFollowUpHeld === 'function' ? isFollowUpHeld : () => false;

  let state = null;
  let timer = null;
  let running = null;

  function saveState() {
    try {
      fs.mkdirSync(path.dirname(stateFile), { recursive: true });
      const tmp = `${stateFile}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(state), 'utf8');
      fs.renameSync(tmp, stateFile);
    } catch (err) {
      log?.warn?.('[ReminderWatch] could not save state:', err?.message || err);
    }
  }

  function loadState() {
    if (state) return state;
    try {
      const data = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
      if (data && typeof data === 'object' && data.fired && typeof data.fired === 'object') {
        const kept = data.kept && typeof data.kept === 'object' && !Array.isArray(data.kept) ? data.kept : {};
        const gone = data.gone && typeof data.gone === 'object' && !Array.isArray(data.gone) ? data.gone : {};
        // Follow-ups were added later: a state file from before has no baseline for them, and
        // follow-ups that fell due before this check existed are not shown now.
        const fuBase = Number(data.followUpBaseline);
        state = { version: 1, baseline: Number(data.baseline) || 0, followUpBaseline: fuBase > 0 ? fuBase : now(), fired: data.fired, kept, gone };
        if (!(fuBase > 0)) saveState();
        return state;
      }
      // A file that is there but is not this store's shape: kept aside below, not written over.
      require('./set-aside').setAsideDamaged(stateFile, { log, label: 'ReminderWatch', now });
    } catch (err) {
      // No file yet is a fresh start. Anything else (not JSON, cannot be read) is kept aside: the
      // recurring reminders that were kept after they ended live only in this file.
      if (!err || err.code !== 'ENOENT') require('./set-aside').setAsideDamaged(stateFile, { log, label: 'ReminderWatch', now });
    }
    // Fresh (or broken) state: never notify slots from before this moment.
    const start = now();
    state = { version: 1, baseline: start, followUpBaseline: start, fired: {}, kept: {}, gone: {} };
    saveState();
    return state;
  }

  function prune(nowMs) {
    let changed = false;
    for (const [key, entry] of Object.entries(state.fired)) {
      if (!entry || !(Number(entry.slot) > nowMs - KEEP_MS)) {
        delete state.fired[key];
        changed = true;
      }
    }
    return changed;
  }

  /**
   * Plan R5: remember every recurring reminder, and add the ones the harness has ended
   * (its 7 days are up) as the app's own. Returns the list to check and whether `kept` changed.
   */
  function keepUp(items, nowMs) {
    let changed = false;
    const seen = new Set();
    const list = [];
    for (const r of items) {
      if (!r || typeof r.id !== 'string' || typeof r.cron !== 'string') continue;
      seen.add(r.id);
      if (!r.recurring) { list.push(r); continue; }
      const createdAt = Number(r.createdAt) || 0;
      const ended = createdAt > 0 && nowMs - createdAt >= RECURRING_LIFE_MS;
      // Removed in Settings: not carried on, and not counted once the harness ended it.
      if (state.gone[r.id]) { if (!ended) list.push(r); continue; }
      const before = state.kept[r.id];
      if (!before || before.cron !== r.cron || before.prompt !== r.prompt || before.createdAt !== createdAt) {
        if (before || Object.keys(state.kept).length < MAX_KEPT) {
          state.kept[r.id] = { cron: r.cron, prompt: String(r.prompt ?? ''), createdAt, ended: false };
          changed = true;
        }
      }
      // Still in the harness file but past its 7 days: the harness no longer fires it.
      list.push(ended ? { ...r, appOwned: true } : r);
    }
    for (const id of Object.keys(state.gone)) {
      if (!seen.has(id)) { delete state.gone[id]; changed = true; } // the harness dropped it too
    }
    for (const [id, k] of Object.entries(state.kept)) {
      if (seen.has(id)) continue;
      const age = k.createdAt > 0 ? nowMs - k.createdAt : 0;
      if (!k.ended && !(k.createdAt > 0 && age >= RECURRING_LIFE_MS - END_MARGIN_MS)) {
        delete state.kept[id]; // gone before its 7 days: the user deleted it
        changed = true;
        continue;
      }
      if (!k.ended) { k.ended = true; changed = true; }
      list.push({ id, cron: k.cron, prompt: k.prompt, recurring: true, createdAt: k.createdAt, appOwned: true });
    }
    return { list, changed };
  }

  async function runTick({ urgentId = null } = {}) {
    const nowMs = now();
    loadState();
    const result = { notified: [], handledByVoice: [], waiting: [], skipped: [], missed: [] };
    let raw;
    try {
      raw = await readReminders();
    } catch (err) {
      log?.warn?.('[ReminderWatch] could not read reminders:', err?.message || err);
      // The memory's follow-ups do not depend on the harness file.
      if (await followUpTick(nowMs, null, result)) saveState();
      return result;
    }
    if (raw && raw.ok === false) {
      // A failed read is not an empty list: keepUp would drop the kept copies and the removals.
      log?.warn?.('[ReminderWatch] could not read reminders:', raw.code || 'failed');
      if (await followUpTick(nowMs, null, result)) saveState();
      return result;
    }
    const read = Array.isArray(raw) ? raw : Array.isArray(raw?.items) ? raw.items : [];
    const kept = keepUp(read, nowMs);
    const items = kept.list;

    let live = null; // asked only when something is due
    let changed = prune(nowMs) || kept.changed;
    for (const reminder of items) {
      if (!reminder || typeof reminder.id !== 'string' || typeof reminder.cron !== 'string') continue;
      const slot = latestSlot(reminder, nowMs, staleMs);
      if (slot === null) continue;
      const key = `reminder:${reminder.id}:${slot}`;
      if (state.fired[key]) continue;
      // A one-shot whose time passed while the PC was asleep or off is not dropped: it is shown
      // once, as missed. Only inside KEEP_MS, where `fired` still remembers what was handled.
      const missed = !reminder.recurring && slot >= state.baseline && nowMs - slot > staleMs && slot > nowMs - KEEP_MS;
      if (!missed && (nowMs - slot > staleMs || slot < state.baseline)) {
        result.skipped.push(key);
        continue;
      }
      // The app's own reminder: the harness no longer fires it, so it is shown whatever the conversation does.
      if (!missed && !reminder.appOwned) {
        if (live === null) {
          try {
            live = Boolean(await liveCheck());
          } catch (err) {
            // Unknown: try again next tick rather than risk a double reminder.
            log?.warn?.('[ReminderWatch] session state unknown:', err?.message || err);
            break;
          }
        }
        if (live) {
          state.fired[key] = { slot, at: nowMs, by: 'voice' };
          changed = true;
          result.handledByVoice.push(key);
          continue;
        }
        // Started by the Windows task for this reminder (Jarvis was closed): show it now.
        if (nowMs - slot < graceMs && reminder.id !== urgentId) {
          result.waiting.push(key);
          continue;
        }
      }
      try {
        const sent = await notify({
          key,
          title: missed ? 'Missed reminder' : 'Reminder',
          body: clip(missed ? `Was due at ${dueLabel(slot, nowMs)}: ${reminder.prompt ?? ''}` : reminder.prompt, MAX_BODY_CHARS),
          priority: 'urgent',
          phone: true,
        });
        // The notification centre answers { ok: false } when nothing was shown.
        if (sent && sent.ok === false) throw new Error(sent.error || 'not delivered');
      } catch (err) {
        log?.warn?.('[ReminderWatch] notify failed:', err?.message || err);
        continue; // not recorded: tried again next tick
      }
      state.fired[key] = { slot, at: nowMs, by: missed ? 'missed' : 'notify' };
      changed = true;
      result.notified.push(key);
      if (missed) result.missed.push(key);
      log?.log?.(missed
        ? `[ReminderWatch] missed reminder shown (${reminder.id}) — its time passed while Jarvis was not running`
        : `[ReminderWatch] reminder shown (${reminder.id}) — no voice conversation was live`);
    }
    const fu = await followUpTick(nowMs, live, result);
    if (changed || fu) saveState();
    return result;
  }

  /**
   * Due follow-ups with a time (see the header). `live` is what the reminder pass already asked
   * (null = not asked). Adds to `result`; returns true when `state` changed.
   */
  async function followUpTick(nowMs, live, result) {
    if (typeof readFollowUps !== 'function') return false;
    // Face Lock or signed out: a follow-up names what it is about, so it waits (nothing is marked).
    let held = true;
    try { held = Boolean(await followUpHeld()); } catch { /* unknown: wait */ }
    if (held) return false;
    let rows;
    try {
      // Never older than KEEP_MS (what `fired` still remembers) or the follow-ups baseline.
      rows = await readFollowUps({ since: Math.max(nowMs - KEEP_MS, state.followUpBaseline - 1) });
    } catch (err) {
      log?.warn?.('[ReminderWatch] could not read follow-ups:', err?.message || err);
      return false;
    }
    const list = Array.isArray(rows) ? rows : Array.isArray(rows?.items) ? rows.items : [];
    let changed = false;
    for (const row of list) {
      const id = Number(row?.id);
      const dueTs = Number(row?.dueTs);
      if (!Number.isInteger(id) || id <= 0 || !Number.isFinite(dueTs) || dueTs > nowMs) continue;
      if (dueTs < state.followUpBaseline || nowMs - dueTs > KEEP_MS) continue;
      const key = `followup-due:${id}:${dueTs}`;
      if (state.fired[key]) {
        // Shown before but the memory did not take the mark (it was busy): try the mark again.
        if (typeof markFollowUpRaised === 'function') { try { await markFollowUpRaised(id); } catch { /* next tick */ } }
        continue;
      }
      const missed = nowMs - dueTs > staleMs;
      if (!missed) {
        if (live === null) {
          try {
            live = Boolean(await liveCheck());
          } catch (err) {
            log?.warn?.('[ReminderWatch] session state unknown:', err?.message || err);
            break; // unknown: next tick
          }
        }
        // In a live conversation the brain may bring it up itself: wait until the conversation ends.
        if (live) { result.waiting.push(key); continue; }
      }
      try {
        const sent = await notify({
          key,
          title: missed ? 'Missed follow-up' : 'Follow-up',
          body: clip(missed ? `Was due at ${dueLabel(dueTs, nowMs)}: ${row.what ?? ''}` : row.what, MAX_BODY_CHARS),
          priority: 'urgent',
          phone: true,
        });
        if (sent && sent.ok === false) throw new Error(sent.error || 'not delivered');
      } catch (err) {
        log?.warn?.('[ReminderWatch] follow-up notify failed:', err?.message || err);
        continue; // not recorded: tried again next tick
      }
      state.fired[key] = { slot: dueTs, at: nowMs, by: missed ? 'missed' : 'notify' };
      changed = true;
      result.notified.push(key);
      if (missed) result.missed.push(key);
      if (typeof markFollowUpRaised === 'function') {
        try { await markFollowUpRaised(id); } catch (err) { log?.warn?.('[ReminderWatch] could not mark follow-up raised:', err?.message || err); }
      }
      log?.log?.(`[ReminderWatch] ${missed ? 'missed ' : ''}follow-up shown (#${id})`);
    }
    return changed;
  }

  /** One check now. Overlapping calls share the running check. */
  function tick() {
    if (!running) running = runTick().finally(() => { running = null; });
    return running;
  }

  /**
   * Jarvis was started by the Windows task for reminder `id` (os-reminders.js):
   * the same check as a tick, but that reminder skips the grace wait. A slot
   * already handled is never shown again.
   */
  async function fireNow(id) {
    while (running) await running.catch(() => {});
    running = runTick({ urgentId: typeof id === 'string' ? id : null }).finally(() => { running = null; });
    return running;
  }

  function start() {
    if (timer) return;
    timer = setInterval(() => { tick().catch(() => {}); }, intervalMs);
    if (typeof timer.unref === 'function') timer.unref();
    tick().catch(() => {});
  }

  function stop() {
    if (timer) clearInterval(timer);
    timer = null;
  }

  /** Plan R5: the reminders the app carries on with after the harness ended them. */
  function kept() {
    loadState();
    return Object.entries(state.kept)
      .filter(([, k]) => k.ended || (k.createdAt > 0 && now() - k.createdAt >= RECURRING_LIFE_MS))
      .map(([id, k]) => ({ id, cron: k.cron, prompt: k.prompt, recurring: true, createdAt: k.createdAt, kept: true }));
  }

  /** Stop one of them for good (Settings > Reminders > Remove). */
  function forget(id) {
    loadState();
    if (typeof id !== 'string' || !state.kept[id]) return false;
    delete state.kept[id];
    state.gone[id] = true;
    saveState();
    return true;
  }

  return { start, stop, tick, fireNow, kept, forget };
}

module.exports = { createReminderWatch, latestSlot };
