'use strict';
/**
 * Screen lock and unlock on Linux.
 *
 * Electron's powerMonitor sends 'lock-screen' / 'unlock-screen' on Windows but not on Linux, so on
 * Linux nothing that listens for them (Awareness, presence, reminders, Face Lock, Gesture Control)
 * ever heard a lock. This watches the desktop's screen saver over D-Bus with `gdbus monitor`
 * (part of glib, present on every desktop) and re-sends the two events on powerMonitor itself,
 * so the existing listeners work unchanged.
 *
 *   GNOME            org.gnome.ScreenSaver          ActiveChanged (true|false)
 *   KDE and others   org.freedesktop.ScreenSaver    ActiveChanged (true|false)
 *
 * A locker that announces itself on neither name (swaylock, hyprlock started by hand) is not seen.
 */
const { spawn } = require('child_process');

const SOURCES = [
  { dest: 'org.gnome.ScreenSaver', path: '/org/gnome/ScreenSaver' },
  { dest: 'org.freedesktop.ScreenSaver', path: '/org/freedesktop/ScreenSaver' },
];
const LINE = /\.ScreenSaver\.ActiveChanged \((true|false),?\)/;

/** One line of `gdbus monitor` output: true = locked, false = unlocked, null = something else. */
function parseLine(line) {
  const m = LINE.exec(String(line || ''));
  return m ? m[1] === 'true' : null;
}

/**
 * Start watching. `emit(name)` gets 'lock-screen' or 'unlock-screen', once per change.
 * Returns a stop function. Does nothing off Linux.
 */
function watchSessionLock(emit, { platform = process.platform, start = spawn, log = console } = {}) {
  if (platform !== 'linux') return () => {};
  let locked = null;
  const children = [];
  const onLine = (line) => {
    const now = parseLine(line);
    if (now === null || now === locked) return;
    locked = now;
    try { emit(now ? 'lock-screen' : 'unlock-screen'); } catch (err) { log.warn('[SessionLock] listener failed:', err.message); }
  };
  for (const src of SOURCES) {
    let child;
    try {
      child = start('gdbus', ['monitor', '--session', '--dest', src.dest, '--object-path', src.path], { stdio: ['ignore', 'pipe', 'ignore'] });
    } catch (err) {
      log.warn('[SessionLock] gdbus did not start:', err.message);
      continue;
    }
    let rest = '';
    child.stdout.on('data', (chunk) => {
      const parts = (rest + chunk).split('\n');
      rest = parts.pop();
      parts.forEach(onLine);
    });
    child.on('error', (err) => log.warn('[SessionLock] gdbus not available, screen lock will not be seen:', err.message));
    child.unref?.();
    children.push(child);
  }
  return () => { for (const c of children) { try { c.kill(); } catch { /* already gone */ } } };
}

module.exports = { watchSessionLock, parseLine };
