'use strict';
/**
 * Notifications on Linux, for "what did I miss?" (notification-reader.js).
 *
 * Linux desktops keep no list of past notifications that another program can read. What can be
 * seen is the notification as it is sent: every app hands it to the desktop over the session bus.
 * `busctl --user monitor` (part of systemd) prints those calls as JSON, one per line. This service
 * runs it only while the user has switched the reader on, and keeps what it saw in memory:
 * nothing is written to disk, and switching the reader off (or quitting) forgets it all.
 *
 * So on Linux the summary covers what arrived while Jarvis was running with the reader on, whether
 * or not the user cleared it since. (On Windows it is what is still in the notification centre.)
 *
 * Three ways apps send a notification are watched:
 *   org.freedesktop.Notifications.Notify              (most apps, notify-send, browsers)
 *   org.gtk.Notifications.AddNotification             (GNOME apps)
 *   org.freedesktop.impl.portal.Notification.AddNotification   (Flatpak and Snap apps)
 */
const { spawn } = require('child_process');
const { line } = require('./mail-calendar/text');
const { current } = require('../platform');
const { which: findTool } = require('../platform/probes/tools');

const MAX_KEPT = 500;
const KEEP_MS = 72 * 3600 * 1000;
const SAME_WITHIN_MS = 3000;
const MAX_LINE = 256 * 1024;

const MATCHES = [
  "type='method_call',interface='org.freedesktop.Notifications',member='Notify'",
  "type='method_call',interface='org.gtk.Notifications',member='AddNotification'",
  "type='method_call',interface='org.freedesktop.impl.portal.Notification',member='AddNotification'",
];

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
/** Notification bodies may carry simple markup (<b>, <a href>): tags out, entities decoded. */
const plain = (s, max) => line(String(s ?? '').replace(/<[^>]*>/g, ' ').replace(/&(amp|lt|gt|quot|apos);/gi, (_w, n) => ENTITIES[n.toLowerCase()]), max);

/** The value of one a{sv} entry as busctl prints it ({ type, data }). */
const variant = (dict, key) => (dict && typeof dict === 'object' && dict[key] && typeof dict[key] === 'object' ? dict[key].data : undefined);
const text = (v) => (typeof v === 'string' ? v : '');

/**
 * One line of `busctl monitor --json=short` → { appId, appName, title, body } or null.
 * Never throws: the line is other programs' data.
 */
function parseMessage(raw) {
  let msg;
  try { msg = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch { return null; }
  if (!msg || msg.type !== 'method_call') return null;
  const data = msg.payload && Array.isArray(msg.payload.data) ? msg.payload.data : null;
  if (!data) return null;
  let appId = '';
  let appName = '';
  let title = '';
  let body = '';
  if (msg.interface === 'org.freedesktop.Notifications' && msg.member === 'Notify') {
    const hints = data[6];
    // GNOME Shell passes each notification on a second time, marked with the first sender.
    if (variant(hints, 'x-shell-sender') !== undefined) return null;
    // "transient" means the app asked for it not to be kept: Jarvis does not keep it either.
    if (variant(hints, 'transient') === true) return null;
    appName = text(data[0]);
    appId = text(variant(hints, 'desktop-entry')) || appName;
    title = text(data[3]);
    body = text(data[4]);
  } else if (msg.interface === 'org.gtk.Notifications' || msg.interface === 'org.freedesktop.impl.portal.Notification') {
    if (msg.member !== 'AddNotification') return null;
    appId = text(data[0]);
    title = text(variant(data[2], 'title'));
    body = text(variant(data[2], 'body'));
  } else return null;
  title = plain(title, 140);
  body = plain(body, 300);
  if (!title && !body) return null;
  appId = line(appId, 200) || 'unknown';
  return { appId, appName: line(appName, 60), title, body };
}

/**
 * @param {object} [o]
 * @param {string} [o.os]            tests: 'linux' | 'windows' | ...
 * @param {(cmd, args, opts) => any} [o.start]   tests: a stand-in for spawn
 * @param {(name:string) => string} [o.which]    tests: "is this tool on PATH?"
 */
function createNotificationWatch({ os = current().os, start = spawn, which = findTool, now = () => Date.now(), log = console } = {}) {
  let child = null;
  let kept = [];
  let pending = '';

  function add(item) {
    const at = now();
    const same = kept.find((k) => at - k.at <= SAME_WITHIN_MS && k.title === item.title && k.body === item.body && (k.appId === item.appId || !k.appName || !item.appName || k.appName === item.appName));
    if (same) return;
    kept.push({ ...item, at });
    const oldest = at - KEEP_MS;
    if (kept.length > MAX_KEPT || kept[0].at < oldest) kept = kept.filter((k) => k.at >= oldest).slice(-MAX_KEPT);
  }

  function feed(chunk) {
    pending += String(chunk);
    let nl;
    while ((nl = pending.indexOf('\n')) >= 0) {
      const one = pending.slice(0, nl);
      pending = pending.slice(nl + 1);
      const item = one.trim() ? parseMessage(one) : null;
      if (item) add(item);
    }
    if (pending.length > MAX_LINE) pending = '';
  }

  return {
    /** Can notifications be watched on this machine at all? */
    available() { return os === 'linux' && Boolean(which('busctl')); },
    /** True when the watch runs (or already ran). Never throws. */
    start() {
      if (os !== 'linux') return false;
      if (child) return true;
      try {
        child = start('busctl', ['--user', 'monitor', '--json=short', ...MATCHES.flatMap((m) => ['--match', m])], { stdio: ['ignore', 'pipe', 'ignore'] });
      } catch (err) {
        log.warn('[Notifications] the watch did not start:', err.message);
        child = null;
        return false;
      }
      const mine = child;
      child.stdout?.on('data', feed);
      child.on('error', (err) => { log.warn('[Notifications] busctl is not available:', err.message); if (child === mine) child = null; });
      child.on('exit', () => { if (child === mine) child = null; });
      return true;
    },
    /** Stops watching and forgets everything seen. */
    stop() {
      const c = child;
      child = null;
      kept = [];
      pending = '';
      if (c) { try { c.kill(); } catch { /* already gone */ } }
    },
    /** What was seen since `since` (Unix ms), newest first. */
    items(since = 0) { return kept.filter((k) => k.at >= since).sort((a, b) => b.at - a.at).map((k) => ({ ...k })); },
    get running() { return Boolean(child); },
  };
}

module.exports = { createNotificationWatch, parseMessage, MATCHES };
