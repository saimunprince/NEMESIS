'use strict';
// ═══════════════════════════════════════════════════════════════
//  Reminders for a situation instead of a time (A3).
//
//    "remind me to send the invoice when I open Excel"     kind 'app'
//    "remind me to stretch when I'm back at the PC"        kind 'back'
//    "remind me to call Rahim when my call ends"           kind 'call_end'
//
//  Made by the brain's `context_reminder` tool (src/renderer/services/tools/contextReminder.ts) and
//  listed / deleted in Settings next to the time reminders. Each fires once, as a notification
//  (desktop + phone, through the notification centre like time reminders), then is gone.
//
//  Signals — only what the app already reads in this process, never a screenshot:
//    app        the window in front, from Awareness's window watcher (awareness-manager.js
//               `currentFocus`). Only while Awareness is on: this file never switches it on;
//               the reminder waits and the list says so.
//    call_end   the call app using the microphone (Awareness `micInCall`), same rule.
//    back       idle time, screen lock and sleep from Electron's powerMonitor — free and works
//               with Awareness off: away = no input for 3 minutes, a lock, or sleep; back = input
//               again, an unlock, or a wake.
//
//  Only while Jarvis runs: nothing is registered with Windows. The poll runs only while there is
//  a reminder to watch for.
//
//  Face Lock: a reminder that comes due while Jarvis is locked is held and shown after unlock,
//  so its text is not put on screen for whoever is at a locked PC.
//
//  "When it is armed": a reminder fires on a CHANGE that happens after it was made — the app
//  opened (it was not in front at some point since), the user came back (was away since), the
//  call ended (a call was seen since). Saying "when I open Excel" with Excel in front does not
//  fire it at once.
//
//  Loop safety (ported from the owner's ai-os repo, src/domain/trigger/trigger.ts: a trigger never
//  reacts to the system's own events, and each trigger has a cooldown):
//    - Jarvis's own doings never fire a reminder: its own windows never count as "the app"; while
//      Jarvis drives the PC (computer control / a screen job, `ownActivity`) and for 15 s after,
//      an app coming to the front does not fire (it must leave and come back by the user's hand)
//      and input does not count as "back"; a reminder about Jarvis itself is refused ('own_app').
//    - per reminder: the same reminder (kind + app + text) fires at most once in 10 minutes, even
//      when it is made again; a failed delivery is retried after 30 s, then 1, 2, 4 ... up to 10 min,
//      not on every poll.
// ═══════════════════════════════════════════════════════════════

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const KINDS = Object.freeze(['app', 'back', 'call_end']);
const MAX_ITEMS = 50;
const MAX_TEXT = 300;
const MAX_APP = 60;
const AWAY_AFTER_S = 180;
const BACK_BELOW_S = 10;
// The microphone list can blink between two reads: a call counts as over after this long.
const CALL_GONE_MS = 15 * 1000;
const POLL_MS = 3000;
const OWN_GRACE_MS = 15 * 1000;
const SAME_COOLDOWN_MS = 10 * 60 * 1000;
const RETRY_BASE_MS = 30 * 1000;
const RETRY_MAX_MS = 10 * 60 * 1000;
// Jarvis's own process names: a reminder "when I open Jarvis" could only be set off by Jarvis.
const OWN_APPS = new Set(['jarvis', 'electron', 'nemesis', 'axe']);

// What people say → the process name Windows reports for it (the rest match by name).
const ALIASES = Object.freeze({
  word: 'winword',
  msword: 'winword',
  powerpoint: 'powerpnt',
  vscode: 'code',
  visualstudiocode: 'code',
  fileexplorer: 'explorer',
  explorer: 'explorer',
  edge: 'msedge',
  microsoftedge: 'msedge',
  googlechrome: 'chrome',
  onenote: 'onenote',
});

const clip = (text, limit) => {
  const flat = String(text ?? '').replace(/\s+/g, ' ').trim();
  return flat.length <= limit ? flat : `${flat.slice(0, limit - 1).trimEnd()}…`;
};

/** "Microsoft Excel" → "excel", "VS Code" → "code" (letters and digits only, lower case). */
function appKey(name) {
  let key = String(name ?? '').toLowerCase().replace(/\.exe$/, '').replace(/[^a-z0-9ঀ-৿]+/g, '');
  key = key.replace(/^microsoft(?=.)/, '');
  return ALIASES[key] || key;
}

/** Is the window in front `focus` ({ app, title, own }) the app `wanted`? */
function appMatches(wanted, focus) {
  if (!focus || focus.own) return false;
  const key = appKey(wanted);
  if (!key || key.length < 2) return false;
  const proc = appKey(focus.app);
  if (proc && (proc === key || (key.length >= 3 && proc.includes(key)))) return true;
  // Window titles end with the app's name: "Book1 - Excel", "Inbox - Outlook".
  const title = String(focus.title || '').toLowerCase().replace(/\s+/g, ' ').trim();
  if (!title || focus.private) return false;
  const spoken = String(wanted).toLowerCase().replace(/\s+/g, ' ').trim();
  return title.endsWith(` - ${spoken}`) || title.endsWith(` — ${spoken}`);
}

/** Checks what the renderer (or the brain's tool) sends to add one. */
function validateAdd(input) {
  if (!input || typeof input !== 'object') return { ok: false, code: 'bad_input' };
  const kind = String(input.kind || '');
  if (!KINDS.includes(kind)) return { ok: false, code: 'bad_kind' };
  const text = clip(input.text, MAX_TEXT);
  if (!text) return { ok: false, code: 'no_text' };
  let app = '';
  if (kind === 'app') {
    app = clip(input.app, MAX_APP);
    if (!app || appKey(app).length < 2) return { ok: false, code: 'no_app' };
    if (OWN_APPS.has(appKey(app))) return { ok: false, code: 'own_app' };
  }
  return { ok: true, kind, text, app };
}

function publicItem(item) {
  return { id: item.id, kind: item.kind, text: item.text, ...(item.app ? { app: item.app } : null), createdAt: item.createdAt, ...(item.due ? { due: true } : null) };
}

function createContextReminders({
  file,
  getAwareness = () => null,
  powerMonitor = null,
  notify,
  isLocked = () => false,
  ownActivity = () => false,
  now = () => Date.now(),
  log = console,
  pollMs = POLL_MS,
} = {}) {
  if (!file) throw new TypeError('file is required');
  if (typeof notify !== 'function') throw new TypeError('notify is required');

  let items = null;
  let timer = null;
  let power = null;
  // Presence, for 'back': away from the last poll / power event, and when that began.
  let away = false;
  let lastCallBy = null;
  let callGoneSince = 0;
  let ticking = false;
  // The PC's own lock (powerMonitor): no "back" while the lock screen is up.
  let powerLocked = false;
  // When Jarvis last drove the PC itself (0 = never): its input and the apps it opens are not the user's.
  let lastOwnAt = 0;
  // The same reminder (kind + app + text) → when it last fired: at most once in SAME_COOLDOWN_MS.
  const firedAt = new Map();
  // Failed deliveries: item id → { failures, retryAt }. Not kept across a restart.
  const retry = new Map();

  const signature = (item) => `${item.kind}|${appKey(item.app)}|${String(item.text).toLowerCase()}`;

  /** Jarvis is driving the PC now, or did within the last 15 s. Unknown counts as yes. */
  function ownRecently() {
    let own;
    try { own = Boolean(ownActivity()); } catch { own = true; }
    const t = now();
    if (own) lastOwnAt = t;
    return own || (lastOwnAt > 0 && t - lastOwnAt < OWN_GRACE_MS);
  }

  function load() {
    if (items) return items;
    try {
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      // Not this store's shape: kept aside, so the next save does not replace it.
      if (!Array.isArray(data?.items)) require('./set-aside').setAsideDamaged(file, { log, label: 'ContextReminders', now });
      items = (Array.isArray(data?.items) ? data.items : [])
        .filter((i) => i && typeof i.id === 'string' && KINDS.includes(i.kind) && typeof i.text === 'string' && i.text.trim())
        .slice(0, MAX_ITEMS)
        .map((i) => ({ id: i.id, kind: i.kind, text: clip(i.text, MAX_TEXT), app: i.kind === 'app' ? clip(i.app, MAX_APP) : '', createdAt: Number(i.createdAt) || 0, armed: false, due: i.due === true }));
    } catch (err) {
      // No file yet: nothing saved. A file that cannot be read is kept aside before the list starts empty.
      if (!err || err.code !== 'ENOENT') require('./set-aside').setAsideDamaged(file, { log, label: 'ContextReminders', now });
      items = [];
    }
    return items;
  }

  function save() {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      // `armed` is not kept: after a restart a reminder waits for a fresh change.
      fs.writeFileSync(tmp, JSON.stringify({ version: 1, items: items.map((i) => ({ id: i.id, kind: i.kind, text: i.text, app: i.app || undefined, createdAt: i.createdAt, due: i.due || undefined })) }), 'utf8');
      fs.renameSync(tmp, file);
      return true;
    } catch (err) {
      log?.warn?.('[ContextReminders] could not save:', err?.message || err);
      return false;
    }
  }

  function awarenessOn() {
    const awareness = getAwareness();
    return Boolean(awareness && awareness.running);
  }

  function list() {
    return { ok: true, items: load().map(publicItem), awareness: awarenessOn() };
  }

  function add(input) {
    const checked = validateAdd(input);
    if (!checked.ok) return checked;
    load();
    if (items.length >= MAX_ITEMS) return { ok: false, code: 'too_many' };
    const item = { id: `ctx-${crypto.randomBytes(6).toString('hex')}`, kind: checked.kind, text: checked.text, app: checked.app, createdAt: now(), armed: false, due: false };
    items.push(item);
    if (!save()) {
      items.pop();
      return { ok: false, code: 'not_saved' };
    }
    sync();
    return { ok: true, item: publicItem(item), awareness: awarenessOn() };
  }

  function remove(input) {
    const id = String(input?.id || '');
    load();
    const index = items.findIndex((i) => i.id === id);
    if (index < 0) return { ok: false, code: 'not_found' };
    const [gone] = items.splice(index, 1);
    if (!save()) {
      items.splice(index, 0, gone);
      return { ok: false, code: 'not_saved' };
    }
    retry.delete(gone.id);
    sync();
    return { ok: true };
  }

  function lineFor(item) {
    if (item.kind === 'app') return `${item.text} (you opened ${item.app})`;
    if (item.kind === 'call_end') return `${item.text} (your call ended)`;
    return `${item.text} (welcome back)`;
  }

  async function fire(item) {
    if (isLocked()) {
      if (!item.due) {
        item.due = true;
        save();
      }
      return false;
    }
    const t = now();
    const r = retry.get(item.id);
    if (r && t < r.retryAt) return false;
    const sig = signature(item);
    const last = firedAt.get(sig);
    if (last != null && t - last < SAME_COOLDOWN_MS) return false; // stays due: fires when the cooldown is over
    try {
      const sent = await notify({ key: `context:${item.id}`, title: require('./notice-strings').notice('reminder.title'), body: clip(lineFor(item), 200), priority: 'urgent', phone: true });
      if (sent && sent.ok === false) throw new Error(sent.error || 'not delivered');
    } catch (err) {
      const failures = (r ? r.failures : 0) + 1;
      retry.set(item.id, { failures, retryAt: now() + Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** (failures - 1)) });
      log?.warn?.('[ContextReminders] notify failed:', err?.message || err);
      return false; // tried again after the back-off
    }
    retry.delete(item.id);
    firedAt.set(sig, now());
    for (const [k, at] of firedAt) if (now() - at >= SAME_COOLDOWN_MS) firedAt.delete(k);
    const index = items.indexOf(item);
    if (index >= 0) items.splice(index, 1);
    save();
    log?.log?.(`[ContextReminders] reminder shown (${item.kind})`);
    return true;
  }

  function idleSeconds() {
    try { return powerMonitor ? powerMonitor.getSystemIdleTime() : 0; } catch { return 0; }
  }

  function markAway() {
    away = true;
    for (const item of load()) if (item.kind === 'back') item.armed = true;
  }

  async function markBack() {
    if (!away) return;
    away = false;
    for (const item of [...load()]) if (item.kind === 'back' && item.armed) item.due = true;
    await tick();
  }

  /** One look at the signals; fires what came due. Overlapping calls share one run. */
  async function tick() {
    if (ticking) return;
    ticking = true;
    try {
      load();
      const awareness = getAwareness();
      const watching = Boolean(awareness && awareness.running);
      const own = ownRecently();
      // 'back' from the idle clock (the power events below cover lock and sleep). Input while Jarvis
      // drives the PC is Jarvis's, not the user coming back.
      if (items.some((i) => i.kind === 'back')) {
        const idle = idleSeconds();
        if (!away && idle >= AWAY_AFTER_S) markAway();
        else if (away && idle < BACK_BELOW_S && !powerLocked && !own) {
          away = false;
          for (const item of items) if (item.kind === 'back' && item.armed) item.due = true;
        }
      }
      const focus = watching && typeof awareness.currentFocus === 'function' ? awareness.currentFocus() : null;
      let callBy = null;
      if (watching && typeof awareness.micInCall === 'function') callBy = awareness.micInCall() || null;
      const t = now();
      let callEnded = false;
      if (callBy) {
        lastCallBy = callBy;
        callGoneSince = 0;
      } else if (lastCallBy) {
        if (!watching) {
          lastCallBy = null; // Awareness went off: what the call did since is unknown
          callGoneSince = 0;
        } else if (!callGoneSince) callGoneSince = t;
        else if (t - callGoneSince >= CALL_GONE_MS) {
          callEnded = true;
          lastCallBy = null;
          callGoneSince = 0;
        }
      }
      for (const item of [...items]) {
        if (item.kind === 'app' && watching) {
          const inFront = appMatches(item.app, focus);
          if (!inFront) item.armed = true;
          // Jarvis brought it to the front: not the user's change. It has to leave and come back.
          else if (own) item.armed = false;
          else if (item.armed) item.due = true;
        } else if (item.kind === 'call_end' && watching) {
          if (callBy) item.armed = true;
          else if (callEnded && item.armed) item.due = true;
        }
        if (item.due) await fire(item);
      }
    } finally {
      ticking = false;
    }
    sync();
  }

  function attachPower() {
    if (power || !powerMonitor || typeof powerMonitor.on !== 'function') return;
    power = {
      'lock-screen': () => { powerLocked = true; markAway(); },
      'unlock-screen': () => { powerLocked = false; void markBack(); },
      suspend: () => markAway(),
      resume: () => { void markBack(); },
    };
    for (const [name, fn] of Object.entries(power)) powerMonitor.on(name, fn);
  }

  function detachPower() {
    if (!power) return;
    for (const [name, fn] of Object.entries(power)) {
      try { powerMonitor.removeListener(name, fn); } catch { /* gone */ }
    }
    power = null;
  }

  /** The poll and power listeners run only while there is something to watch for. */
  function sync() {
    const needed = load().length > 0;
    if (needed && !timer) {
      attachPower();
      timer = setInterval(() => { tick().catch(() => {}); }, pollMs);
      if (typeof timer.unref === 'function') timer.unref();
    } else if (!needed && timer) {
      clearInterval(timer);
      timer = null;
      detachPower();
      away = false;
      lastCallBy = null;
      callGoneSince = 0;
    }
  }

  function start() {
    sync();
  }

  function stop() {
    if (timer) clearInterval(timer);
    timer = null;
    detachPower();
  }

  /** Face Lock was lifted: what came due meanwhile is shown now. */
  function unlocked() {
    if (load().some((i) => i.due)) tick().catch(() => {});
  }

  function registerIpc(ipcMain) {
    ipcMain.handle('context-reminders:list', () => list());
    ipcMain.handle('context-reminders:add', (_event, input) => {
      if (isLocked()) return { ok: false, code: 'locked' };
      return add(input);
    });
    ipcMain.handle('context-reminders:delete', (_event, input) => {
      if (isLocked()) return { ok: false, code: 'locked' };
      return remove(input);
    });
  }

  return { list, add, remove, tick, start, stop, unlocked, registerIpc };
}

module.exports = { createContextReminders, appMatches, appKey, validateAdd, KINDS, OWN_GRACE_MS, SAME_COOLDOWN_MS };
