'use strict';
/**
 * Windows notification reader (B10): "What did I miss?" from the notifications Windows still holds
 * in its notification centre. Off by default; opt-in in Settings → Notifications.
 *
 * How it reads (the honest, working path on Windows 10 / 11, no extra install):
 *   Windows keeps the notification centre in one SQLite file per user,
 *   %LOCALAPPDATA%\Microsoft\Windows\Notifications\wpndatabase.db. This service opens it READ-ONLY
 *   (node:sqlite, built into Electron; no new dependency), reads the toasts still there and closes
 *   it again at once. Nothing is written to it. A notification the user dismissed is already gone
 *   from that file, so what is left is what they have not cleared.
 *   The file's layout is not a published interface: it is checked on every open (tables and
 *   columns), and if a Windows update changes it, the feature says "unsupported" instead of guessing.
 *
 *   The official API (Windows.UI.Notifications.Management.UserNotificationListener) needs the app
 *   to have a package identity (MSIX, or a sparse package with an external location that is signed
 *   by a certificate this PC trusts) plus a native WinRT bridge. This app has neither, so that path
 *   is not used (see the report / Settings text).
 *
 * Rules:
 *   - Opt-in, off by default. While it reads, the window's privacy strip shows "Reading
 *     notifications" (event { type:'busy', reading }).
 *   - The app filter: all apps, only the chosen ones, or all except the chosen ones.
 *   - Refused while Face Lock / the sign-in hold is on (checked before and after each read).
 *   - The summary stays on this PC. It reaches the AI brain only when the user asks it ("what did
 *     I miss?" → the what_did_i_miss tool), and then as other people's (untrusted) words.
 *   - Notification text is someone else's text: cut, stripped of control characters, made plain.
 *   - Linux has no such file. There a watch on the session bus (linux-notification-watch.js) runs
 *     while the reader is on, and the summary is what it saw (kept in memory only): `watch`.
 *   - Settings (on/off, filter, the last "what did I miss" time) are kept in the profile folder;
 *     no notification text is ever stored by Jarvis.
 */
const fs = require('fs');
const path = require('path');
const { line } = require('./mail-calendar/text');
const { supports } = require('../platform/supports');

const FILE = 'notification-reader.json';
const MAX_ITEMS = 60;
const MAX_APPS = 60;
const TITLE_CHARS = 140;
const BODY_CHARS = 300;
const DAY_MS = 24 * 3600 * 1000;
// FILETIME (100 ns since 1601-01-01) → Unix ms, done in SQL so no 64-bit number reaches JS.
const FT_TO_MS = '(CAST((%s) / 10000 AS INTEGER) - 11644473600000)';
const ft = (col) => FT_TO_MS.replace('%s', col);

const REQUIRED = {
  Notification: ['Id', 'HandlerId', 'Type', 'Payload', 'ArrivalTime', 'ExpiryTime'],
  NotificationHandler: ['RecordId', 'PrimaryId'],
};

const MESSAGES = {
  locked: 'Jarvis is locked. Unlock it first.',
  off: 'Reading notifications is switched off. The user can switch it on in Settings → Notifications.',
  no_tool: 'Reading notifications on Linux needs busctl (part of systemd), which was not found.',
  not_windows: 'Reading notifications works on Windows only.',
  no_database: 'Windows has no notification list for this user yet (no notifications were ever shown).',
  unreadable: 'Windows’ notification list could not be opened.',
  unsupported: 'This version of Windows keeps notifications in a way Jarvis does not know, so they were not read.',
  no_sqlite: 'This build of the app cannot open the notification list.',
  bad_mode: 'Unknown filter.',
  failed: 'It did not work.',
};
const fail = (code) => ({ ok: false, code, message: MESSAGES[code] || MESSAGES.failed });

/** The notification centre file of the user running Jarvis. */
function defaultDbPath(env = process.env) {
  const base = env.LOCALAPPDATA || (env.USERPROFILE ? path.join(env.USERPROFILE, 'AppData', 'Local') : '');
  return base ? path.join(base, 'Microsoft', 'Windows', 'Notifications', 'wpndatabase.db') : '';
}

function defaultOpenDb(file) {
  // eslint-disable-next-line global-require
  const { DatabaseSync } = require('node:sqlite');
  return new DatabaseSync(file, { readOnly: true });
}

// ── app names ──

const KNOWN_APPS = [
  [/whatsapp/i, 'WhatsApp'],
  [/^MSTeams|teams/i, 'Microsoft Teams'],
  [/OutlookForWindows|outlook/i, 'Outlook'],
  [/windowscommunicationsapps.*mail|microsoft\.windowslive\.mail/i, 'Mail'],
  [/windowscommunicationsapps.*calendar|microsoft\.windowslive\.calendar/i, 'Calendar'],
  [/^MSEdge|microsoftedge/i, 'Microsoft Edge'],
  [/^Chrome(\.|$)|google\.chrome/i, 'Google Chrome'],
  [/firefox/i, 'Firefox'],
  [/slack/i, 'Slack'],
  [/discord/i, 'Discord'],
  [/telegram/i, 'Telegram'],
  [/signal/i, 'Signal'],
  [/skype/i, 'Skype'],
  [/zoom/i, 'Zoom'],
  [/messenger/i, 'Messenger'],
  [/YourPhone|PhoneLink/i, 'Phone Link'],
  [/WindowsTerminal/i, 'Terminal'],
  [/SkyDrive|OneDrive/i, 'OneDrive'],
  [/SecurityHealth|Windows\.Defender|SecHealthUI/i, 'Windows Security'],
  [/^Windows\.SystemToast\./i, 'Windows'],
  [/^Microsoft\.Windows\./i, 'Windows'],
];

/** A readable name for an app id (AUMID), e.g. "5319275A.WhatsAppDesktop_cv1g1gvanyjgm!App" → "WhatsApp". */
function appName(aumid, displayName = '') {
  const shown = line(displayName, 60);
  if (shown && !/^ms-resource:|^@/i.test(shown)) return shown;
  const id = String(aumid || '');
  for (const [re, name] of KNOWN_APPS) if (re.test(id)) return name;
  let core = id.split('!')[0].split('_')[0];
  if (/\\|\//.test(core)) core = core.split(/[\\/]/).pop().replace(/\.exe$/i, '');
  // "com.vendor.desktop", "Vendor.Product.App": the last part that is not a generic word.
  const GENERIC = /^(com|org|net|io|desktop|app|application|client|exe|squirrel|windows|win32|x64|main)$/i;
  const parts = core.split('.').filter((p) => p && !/^[0-9A-F]{6,}$/i.test(p));
  const named = parts.filter((p) => !GENERIC.test(p));
  const last = named[named.length - 1] || parts[parts.length - 1] || core;
  const name = line(last.replace(/([a-z])([A-Z])/g, '$1 $2'), 60);
  return name ? name[0].toUpperCase() + name.slice(1) : 'An app';
}

// ── toast XML → plain text ──

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decode = (s) => String(s).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, n) => {
  const k = n.toLowerCase();
  if (k.startsWith('#x')) { const c = parseInt(k.slice(2), 16); return c > 0 && c < 0x110000 ? String.fromCodePoint(c) : ' '; }
  if (k.startsWith('#')) { const c = parseInt(k.slice(1), 10); return c > 0 && c < 0x110000 ? String.fromCodePoint(c) : ' '; }
  return ENTITIES[k] ?? whole;
});

/** The text lines of a toast (the first visual binding): [title, ...body]. */
function toastText(xml) {
  const s = String(xml || '');
  const binding = /<binding\b[^>]*>([\s\S]*?)<\/binding>/i.exec(s);
  const scope = binding ? binding[1] : s;
  const texts = [];
  const re = /<text\b([^>]*)>([\s\S]*?)<\/text>/gi;
  let m;
  while ((m = re.exec(scope)) && texts.length < 8) {
    if (/placement\s*=\s*["']attribution["']/i.test(m[1])) continue;
    const t = line(decode(m[2].replace(/<[^>]*>/g, ' ')), BODY_CHARS);
    if (t) texts.push(t);
  }
  return texts;
}

/**
 * @param {object} o
 * @param {string} o.userDataDir
 * @param {() => boolean} [o.isLocked]       Face Lock / sign-in hold (LEAD passes heldOrLocked)
 * @param {(event:object) => any} [o.emit]   → the window ('notif-reader:event')
 * @param {string} [o.dbPath]                tests: a stand-in file
 * @param {(file:string) => any} [o.openDb]  tests: a stand-in database
 * @param {object} [o.watch]                 Linux: createNotificationWatch() (main.js passes it there only)
 */
function createNotificationReader({
  userDataDir,
  isLocked = () => false,
  emit = () => {},
  dbPath = defaultDbPath(),
  openDb = defaultOpenDb,
  platform,
  watch = null,
  now = () => Date.now(),
  fsImpl = fs,
  log = console,
} = {}) {
  if (!userDataDir) throw new Error('notification-reader: userDataDir is required');
  const file = path.join(userDataDir, FILE);
  let reading = 0;
  let lastError = '';
  const locked = () => { try { return Boolean(isLocked()); } catch { return true; } };
  const safeEmit = (e) => { try { emit(e); } catch { /* no window */ } };

  function load() {
    try {
      const raw = JSON.parse(fsImpl.readFileSync(file, 'utf8'));
      return {
        enabled: raw.enabled === true,
        mode: ['all', 'only', 'except'].includes(raw.mode) ? raw.mode : 'all',
        apps: Array.isArray(raw.apps) ? raw.apps.filter((a) => typeof a === 'string' && a.length <= 300).slice(0, MAX_APPS) : [],
        lastSummaryAt: Number(raw.lastSummaryAt) || 0,
      };
    } catch { return { enabled: false, mode: 'all', apps: [], lastSummaryAt: 0 }; }
  }
  function save(next) {
    const tmp = `${file}.tmp`;
    fsImpl.writeFileSync(tmp, JSON.stringify(next, null, 2));
    fsImpl.renameSync(tmp, file);
  }

  /** Linux: the watch runs exactly while the reader is on; off forgets what it saw. */
  function syncWatch(s) {
    if (!watch) return;
    try { if (s.enabled && watch.available()) watch.start(); else watch.stop(); } catch { /* no watch */ }
  }

  /** Linux: what the watch saw, in the shape of the rows read from the Windows file. */
  function watched(since) {
    const avail = availability();
    if (avail !== 'ok') return { error: avail };
    safeEmit({ type: 'busy', reading: true });
    try { return { value: watch.items(since).map((k) => ({ app: k.appId, at: k.at, dn: k.appName, title: k.title, text: k.body })) }; } finally { safeEmit({ type: 'busy', reading: false }); }
  }

  /** Can it read at all on this PC? Looks at the file only (opens nothing) unless `deep`. */
  function availability() {
    if (watch) return watch.available() ? 'ok' : 'no_tool';
    if (!supports('notifications.readMissed', { platform })) return 'not_windows';
    if (!dbPath) return 'no_database';
    try { if (!fsImpl.statSync(dbPath).isFile()) return 'no_database'; } catch { return 'no_database'; }
    return 'ok';
  }

  /** Open read-only, check the layout, run `fn(db)`, close. The privacy flag is on meanwhile. */
  function withDb(fn) {
    const avail = availability();
    if (avail !== 'ok') return { error: avail };
    reading += 1;
    safeEmit({ type: 'busy', reading: true });
    let db = null;
    try {
      try { db = openDb(dbPath); } catch (err) {
        lastError = /node:sqlite|No such built-in module/i.test(String(err?.message)) ? 'no_sqlite' : 'unreadable';
        return { error: lastError };
      }
      try { db.exec('PRAGMA query_only = 1'); } catch { /* read-only already */ }
      for (const [table, cols] of Object.entries(REQUIRED)) {
        let have = [];
        try { have = db.prepare(`SELECT name FROM pragma_table_info('${table}')`).all().map((r) => String(r.name)); } catch { have = []; }
        if (!cols.every((c) => have.includes(c))) { lastError = 'unsupported'; return { error: 'unsupported' }; }
      }
      const value = fn(db);
      lastError = '';
      return { value };
    } catch (err) {
      lastError = 'unreadable';
      try { (log.warn || log.log).call(log, `[Notifications] read failed: ${err?.code || err?.message || err}`); } catch { /* ignore */ }
      return { error: 'unreadable' };
    } finally {
      try { db?.close(); } catch { /* closed */ }
      reading = Math.max(0, reading - 1);
      safeEmit({ type: 'busy', reading: reading > 0 });
    }
  }

  function status() {
    const s = load();
    return {
      ok: true,
      locked: locked(),
      enabled: s.enabled,
      available: availability(),
      lastError: s.enabled ? lastError : '',
      mode: s.mode,
      apps: s.apps,
      lastSummaryAt: s.lastSummaryAt,
      reading: reading > 0,
      method: watch ? 'live' : 'database',
    };
  }

  function setSettings({ enabled, mode, apps } = {}) {
    if (locked()) return fail('locked');
    const s = load();
    if (enabled !== undefined) s.enabled = enabled === true;
    if (mode !== undefined) {
      if (!['all', 'only', 'except'].includes(mode)) return fail('bad_mode');
      s.mode = mode;
    }
    if (apps !== undefined) s.apps = [...new Set((Array.isArray(apps) ? apps : []).map((a) => String(a)).filter((a) => a && a.length <= 300))].slice(0, MAX_APPS);
    // Switched off: forget when the last summary was, and say nothing more.
    if (!s.enabled) s.lastSummaryAt = 0;
    try { save(s); } catch { return fail('failed'); }
    syncWatch(s);
    safeEmit({ type: 'changed' });
    return status();
  }

  const passes = (s, appId) => (s.mode === 'only' ? s.apps.includes(appId) : s.mode === 'except' ? !s.apps.includes(appId) : true);

  /** The apps that have notifications in the list now (for the filter), with counts. */
  function apps() {
    if (locked()) return fail('locked');
    const s = load();
    if (!s.enabled) return fail('off');
    const r = watch ? (() => {
      const live = watched(0);
      if (live.error) return live;
      const counts = new Map();
      for (const row of live.value) counts.set(row.app, { id: row.app, c: (counts.get(row.app)?.c || 0) + 1, dn: counts.get(row.app)?.dn || row.dn });
      return { value: [...counts.values()] };
    })() : withDb((db) => db.prepare(
      `SELECT h.PrimaryId AS id, COUNT(n.Id) AS c,
              (SELECT a.AssetValue FROM HandlerAssets a WHERE a.HandlerId = h.RecordId AND a.AssetKey = 'DisplayName') AS dn
         FROM NotificationHandler h JOIN Notification n ON n.HandlerId = h.RecordId
        WHERE n.Type = 'toast' GROUP BY h.RecordId ORDER BY c DESC LIMIT ${MAX_APPS}`,
    ).all());
    if (locked()) return fail('locked');
    if (r.error) return fail(r.error);
    const seen = new Map();
    for (const row of r.value) {
      const id = String(row.id || '');
      if (!id) continue;
      const prev = seen.get(id);
      seen.set(id, { id, name: appName(id, row.dn ? String(row.dn) : ''), count: (prev?.count || 0) + Number(row.c || 0) });
    }
    // Chosen apps with nothing in the list now stay listed, so they can be un-chosen.
    for (const id of s.apps) if (!seen.has(id)) seen.set(id, { id, name: appName(id), count: 0 });
    return { ok: true, apps: [...seen.values()] };
  }

  /**
   * What is still in the notification centre since `since` (default: the last "what did I miss",
   * if within a day, else the last 24 hours), filtered, newest first.
   */
  function summary({ hours, max = 30, markSeen = false } = {}) {
    if (locked()) return fail('locked');
    const s = load();
    if (!s.enabled) return fail('off');
    const t = now();
    const h = Number(hours);
    const since = Number.isFinite(h) && h > 0
      ? t - Math.min(h, 72) * 3600 * 1000
      : (s.lastSummaryAt && t - s.lastSummaryAt < DAY_MS ? s.lastSummaryAt : t - DAY_MS);
    const limit = Math.min(Math.max(Math.floor(Number(max) || 30), 1), MAX_ITEMS);
    const r = watch ? watched(since) : withDb((db) => db.prepare(
      `SELECT n.Id AS id, h.PrimaryId AS app, ${ft('n.ArrivalTime')} AS at, ${ft('n.ExpiryTime')} AS ex, n.Payload AS payload,
              (SELECT a.AssetValue FROM HandlerAssets a WHERE a.HandlerId = h.RecordId AND a.AssetKey = 'DisplayName') AS dn
         FROM Notification n JOIN NotificationHandler h ON h.RecordId = n.HandlerId
        WHERE n.Type = 'toast' AND n.Payload IS NOT NULL AND ${ft('n.ArrivalTime')} >= ?
        ORDER BY n.ArrivalTime DESC LIMIT 500`,
    ).all(since));
    if (locked()) return fail('locked');
    if (r.error) return fail(r.error);
    let hidden = 0;
    const items = [];
    for (const row of r.value) {
      const appId = String(row.app || '');
      if (!passes(s, appId)) { hidden += 1; continue; }
      const xml = row.payload instanceof Uint8Array ? Buffer.from(row.payload).toString('utf8') : String(row.payload || '');
      const [title = '', ...rest] = watch ? [row.title, row.text].filter(Boolean) : toastText(xml);
      if (!title && !rest.length) continue;
      items.push({ app: appName(appId, row.dn ? String(row.dn) : ''), appId, at: Number(row.at) || 0, title: line(title, TITLE_CHARS), text: line(rest.join(' — '), BODY_CHARS) });
    }
    const byApp = [];
    for (const it of items) {
      const g = byApp.find((x) => x.appId === it.appId);
      if (g) g.count += 1; else byApp.push({ app: it.app, appId: it.appId, count: 1 });
    }
    if (markSeen) {
      try { save({ ...load(), lastSummaryAt: t }); } catch { /* the next summary covers a little more */ }
    }
    return { ok: true, since, until: t, total: items.length, hidden, byApp, items: items.slice(0, limit) };
  }

  syncWatch(load());
  return { status, setSettings, apps, summary, availability, MESSAGES, stop: () => { try { watch?.stop(); } catch { /* no watch */ } } };
}

module.exports = { createNotificationReader, toastText, appName, defaultDbPath, MESSAGES };
