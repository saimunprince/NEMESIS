'use strict';
// "Delete all my data" (services/data-wipe.js): the two pieces of the app's own data that live in
// OS-specific places. Part of the platform layer, so the wipe itself never asks which OS this is.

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

module.exports = { screenHandsTokenFile, removeSafeStorageKey };
