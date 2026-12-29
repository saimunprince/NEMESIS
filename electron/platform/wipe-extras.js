'use strict';
// "Delete all my data" (services/data-wipe.js): the two pieces of the app's own data that live in
// OS-specific places. Part of the platform layer, so the wipe itself never asks which OS this is.

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { osName } = require('./index');

/**
 * The Linux screen-hands portal token (jarvis_voice/linux_screen_helper.py default_token_file):
 * $XDG_STATE_HOME/jarvis/screen-hands.token, else ~/.local/state/jarvis/screen-hands.token.
 * '' elsewhere: no other OS keeps one.
 */
function screenHandsTokenFile({ platform = process.platform, env = process.env, homeDir = '' } = {}) {
  if (osName(platform) !== 'linux') return '';
  const state = String(env.XDG_STATE_HOME || '').trim();
  const base = state && path.isAbsolute(state) ? state : homeDir ? path.join(homeDir, '.local', 'state') : '';
  return base ? path.join(base, 'jarvis', 'screen-hands.token') : '';
}

const NAME_OK = /^[A-Za-z0-9 ._-]{1,40}$/;
const TIMEOUT_MS = 4000;

/**
 * Removes the key Chromium's safeStorage keeps for this app in the OS key store, so nothing the
 * erased profile encrypted can be read again. Windows keeps that key inside the profile ("Local
 * State", DPAPI) and it goes with the profile. Only this app's own entry is named. Never throws.
 * @returns {{ ok: boolean, skipped?: string, code?: string }}
 */
function removeSafeStorageKey({ appName, platform = process.platform, spawn = spawnSync } = {}) {
  const name = String(appName || '');
  if (!NAME_OK.test(name)) return { ok: false, code: 'bad_name' };
  const os = osName(platform);
  let cmd;
  let args;
  let notFound = new Set();
  if (os === 'macos') {
    cmd = 'security';
    args = ['delete-generic-password', '-s', `${name} Safe Storage`];
    notFound = new Set([44]); // errSecItemNotFound: nothing was stored
  } else if (os === 'linux') {
    cmd = 'secret-tool';
    args = ['clear', 'xdg:schema', 'chrome_libsecret_os_crypt_password_v2', 'application', name.toLowerCase()];
  } else {
    return { ok: true, skipped: 'in_profile' };
  }
  let res;
  try {
    res = spawn(cmd, args, { timeout: TIMEOUT_MS, windowsHide: true, shell: false, stdio: 'ignore' });
  } catch (err) {
    return { ok: false, code: err?.code === 'ENOENT' ? 'tool_missing' : 'failed' };
  }
  if (res?.error) return { ok: false, code: res.error.code === 'ENOENT' ? 'tool_missing' : res.error.code === 'ETIMEDOUT' ? 'timeout' : 'failed' };
  if (res?.status === 0 || notFound.has(res?.status)) return { ok: true };
  return { ok: false, code: `exit_${res?.status ?? 'unknown'}` };
}

// The reminder timers this app registers with the OS (services/os-reminders.js: systemd user units
// on Linux; adapters/macos/launchd-reminders.js: launch agents on macOS). Only these names are ours.
const SYSTEMD_UNIT = /^jarvis-reminder-[A-Za-z0-9_-]{1,64}\.(?:timer|service)$/;
const LAUNCH_AGENT = /^com\.jarvis\.desktop\.reminder-[A-Za-z0-9_-]{1,64}\.plist$/;

function namesIn(dir, shape) {
  try { return fs.readdirSync(dir).filter((name) => shape.test(name)); } catch { return []; }
}

/**
 * Removes every reminder timer of this app from the OS scheduler's folders. The running app does
 * this before it restarts for the erase (osReminders.removeAll), but that can fail or never run
 * (a crash, a kill, the scheduler not answering); the erase itself must not depend on it. The
 * scheduler is asked to let go first (best effort), then the files are removed either way.
 * Windows keeps its tasks in the Task Scheduler, not in files: nothing to do here. Never throws.
 * @returns {{ ok: boolean, removed: number, left: string[] }}
 */
function removeReminderSchedules({ platform = process.platform, env = process.env, homeDir = '', spawn = spawnSync, uid = typeof process.getuid === 'function' ? process.getuid() : null } = {}) {
  const out = { ok: true, removed: 0, left: [] };
  const os = osName(platform);
  if (!homeDir || (os !== 'linux' && os !== 'macos')) return out;
  const quietly = (cmd, args) => { try { spawn(cmd, args, { timeout: TIMEOUT_MS, windowsHide: true, shell: false, stdio: 'ignore' }); } catch { /* the files are removed anyway */ } };
  const files = [];
  let after = null;
  if (os === 'linux') {
    const config = String(env.XDG_CONFIG_HOME || '').trim();
    const unitDir = path.join(config && path.isAbsolute(config) ? config : path.join(homeDir, '.config'), 'systemd', 'user');
    const units = namesIn(unitDir, SYSTEMD_UNIT);
    const links = namesIn(path.join(unitDir, 'timers.target.wants'), SYSTEMD_UNIT);
    const timers = units.filter((name) => name.endsWith('.timer'));
    if (timers.length) quietly('systemctl', ['--user', 'disable', '--now', ...timers]);
    files.push(...units.map((name) => path.join(unitDir, name)), ...links.map((name) => path.join(unitDir, 'timers.target.wants', name)));
    after = () => quietly('systemctl', ['--user', 'daemon-reload']);
  } else {
    const agentDir = path.join(homeDir, 'Library', 'LaunchAgents');
    for (const name of namesIn(agentDir, LAUNCH_AGENT)) {
      if (Number.isInteger(uid) && uid >= 0) quietly('/bin/launchctl', ['bootout', `gui/${uid}/${name.slice(0, -'.plist'.length)}`]);
      files.push(path.join(agentDir, name));
    }
  }
  for (const file of files) {
    try {
      fs.rmSync(file, { force: true });
      out.removed += 1;
    } catch {
      out.left.push(path.basename(file));
    }
  }
  if (files.length && after) after();
  out.ok = out.left.length === 0;
  return out;
}

module.exports = { screenHandsTokenFile, removeSafeStorageKey, removeReminderSchedules, SYSTEMD_UNIT, LAUNCH_AGENT };
