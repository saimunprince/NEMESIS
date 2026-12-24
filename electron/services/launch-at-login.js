'use strict';
// Written from docs/cleanroom/services-b.md (clean-room, 24 Dec 2026).
//
// "Start at sign-in" (default off) and the quiet start that follows it. The system's own record
// is the truth: the Windows startup entry, the Linux autostart file, the macOS login item. Jarvis
// never turns itself back on. From source, the switch only lives in a small file.
// Also the wait for a calm moment (CPU settled, online) before a quiet start loads the page.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { osName } = require('../platform');
const { loginItemAdapter } = require('../platform/login-item');

const QUIET_LAUNCH_ARG = '--jarvis-startup';

// The quiet-start wait. "Fresh" = the machine booted moments ago (uptime under freshBootUptimeS);
// "late" = the user signed in on a machine that was already running.
const QUIET_DEFAULTS = Object.freeze({
  sampleMs: 2000,       // one CPU sample every 2 s
  calmBusy: 0.5,        // a sample at or under 50 % busy is calm
  calmSamples: 2,       // two calm samples in a row are enough
  freshBootUptimeS: 180,
  minFreshMs: 15000,
  maxFreshMs: 90000,
  minLateMs: 4000,
  maxLateMs: 30000,
});

function isQuietLaunch(argv, hints = {}) {
  const fromArgs = Array.isArray(argv) && argv.indexOf(QUIET_LAUNCH_ARG) !== -1;
  return fromArgs || hints.openedAtLogin === true || hints.simulate === '1';
}

/** Write `text` to `file`, creating its folder first. */
function writeWithFolder(file, text) {
  const folder = path.dirname(file);
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(file, text);
}

/** The shape getState() answers with. */
function stateOf(supported, enabled, blockedBySystem, dev) {
  return { supported, enabled, blockedBySystem, dev };
}

const onOff = (v) => (v ? 'ON' : 'OFF');

/** Quote a value for the Exec= line of a .desktop file. */
function execQuoted(value) {
  return `"${String(value).replace(/["`$\\]/g, (c) => `\\${c}`)}"`;
}

class LaunchAtLogin {
  constructor(opts = {}) {
    const env = opts.env || process.env;
    this.platform = opts.platform || process.platform;
    this.execPath = opts.execPath || process.execPath;
    this.isPackaged = opts.isPackaged === true;
    this.log = opts.log || console;
    this.app = opts.app;
    this.ipcRegistered = false;
    this.devFile = path.join(opts.userDataDir || '.', 'launch-at-login.dev.json');
    const configHome = env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
    this.autostartFile = path.join(opts.autostartDir || path.join(configHome, 'autostart'), 'jarvis.desktop');
    this.linuxTarget = env.APPIMAGE || this.execPath;
    this.loginItem = loginItemAdapter({ app: this.app, desc: { os: osName(this.platform) } });
  }

  _info(msg) { if (this.log && this.log.log) this.log.log(msg); }

  _warn(...args) { if (this.log && this.log.warn) this.log.warn(...args); }

  supported() {
    return this.platform === 'win32' || this.platform === 'linux' || Boolean(this.loginItem);
  }

  itemOptions() {
    return { path: `"${this.execPath}"`, args: [QUIET_LAUNCH_ARG] };
  }

  autostartEntry() {
    return [
      '[Desktop Entry]',
      'Type=Application',
      'Name=Jarvis',
      'Comment=Jarvis desktop assistant',
      `Exec=${execQuoted(this.linuxTarget)} ${QUIET_LAUNCH_ARG}`,
      'Icon=jarvis',
      'Terminal=false',
      'X-GNOME-Autostart-enabled=true',
      '',
    ].join('\n');
  }

  _devEnabled() {
    try {
      return JSON.parse(fs.readFileSync(this.devFile, 'utf8')).enabled === true;
    } catch {
      return false;
    }
  }

  /** `{ registered, willLaunch }` from the system, or null when it cannot be read. */
  _readSystem() {
    if (this.platform === 'win32') {
      try {
        // Ask with the very same options used to write it, or Electron cannot match the entry.
        const entry = this.app.getLoginItemSettings(this.itemOptions()) || {};
        const willLaunch = entry.executableWillLaunchAtLogin === true;
        return { willLaunch, registered: entry.openAtLogin === true };
      } catch (err) {
        this._warn('[Startup] Windows startup entry could not be read:', err);
        return null;
      }
    }
    if (this.platform === 'linux') {
      let text;
      try {
        text = fs.readFileSync(this.autostartFile, 'utf8');
      } catch (err) {
        return err && err.code === 'ENOENT' ? { registered: false, willLaunch: false } : null;
      }
      const switchedOff = /^\s*(hidden\s*=\s*true|x-gnome-autostart-enabled\s*=\s*false)\s*$/im.test(text);
      return { registered: true, willLaunch: !switchedOff };
    }
    if (this.loginItem) return this.loginItem.read();
    return null;
  }

  getState() {
    if (!this.supported()) return stateOf(false, false, false, false);
    if (!this.isPackaged) return stateOf(true, this._devEnabled(), false, true);
    const sys = this._readSystem();
    if (!sys) return { ...stateOf(true, false, false, false), error: 'read' };
    const listed = Boolean(sys.registered);
    return stateOf(true, listed && Boolean(sys.willLaunch), listed && !sys.willLaunch, false);
  }

  _refuse(code) {
    return { ok: false, code, state: this.getState() };
  }

  setEnabled(on) {
    if (typeof on !== 'boolean') return this._refuse('invalid');
    if (!this.supported()) return this._refuse('unsupported');

    if (!this.isPackaged) {
      try {
        writeWithFolder(this.devFile, JSON.stringify({ enabled: on }, null, 2));
      } catch (err) {
        this._warn('[Startup] (dev) preference was not saved:', err);
      }
      this._info(`[Startup] (dev) Start at sign-in ${onOff(on)} — nothing was written to the system.`);
      return { ok: true, state: this.getState() };
    }

    if (this.platform === 'linux') return this._setLinux(on);
    if (this.platform === 'win32') return this._setWindows(on);
    return this._setLoginItem(on);
  }

  _setLinux(on) {
    try {
      if (!on) fs.rmSync(this.autostartFile, { force: true });
      else writeWithFolder(this.autostartFile, this.autostartEntry());
    } catch (err) {
      this._warn('[Startup] autostart entry not written:', err);
      return this._refuse('system');
    }
    this._info(`[Startup] Start at sign-in ${onOff(on)} (${this.autostartFile}).`);
    return { ok: true, state: this.getState() };
  }

  _setLoginItem(on) {
    try {
      this.loginItem.write(on);
    } catch (err) {
      this._warn('[Startup] login item was not written:', err);
      return this._refuse('system');
    }
    const state = this.getState();
    const awaitingApproval = on && state.blockedBySystem;
    if (state.enabled !== on && !awaitingApproval) {
      this._warn(`[Startup] Login item is still ${onOff(state.enabled)} after writing (asked for ${onOff(on)}).`);
      return { ok: false, code: 'system', state };
    }
    const tail = awaitingApproval ? ' (waiting for approval in System Settings > General > Login Items)' : '';
    this._info(`[Startup] Start at sign-in ${onOff(on)}${tail}`);
    return { ok: true, state };
  }

  _setWindows(on) {
    try {
      // Turning it on here also clears a "disabled in Task Manager" mark: the user asked for it.
      this.app.setLoginItemSettings({ openAtLogin: on, ...this.itemOptions() });
    } catch (err) {
      this._warn('[Startup] Windows startup entry was not written:', err);
      return this._refuse('system');
    }
    const state = this.getState();
    if (state.enabled !== on) {
      this._warn(`[Startup] State is still ${onOff(state.enabled)} after writing (asked for ${onOff(on)}).`);
      return { ok: false, code: 'system', state };
    }
    this._info(`[Startup] Start with Windows ${onOff(on)}.`);
    return { ok: true, state };
  }

  /** The Settings > Startup switch. Registered at most once per instance. */
  registerIpc(ipcMain) {
    if (!this.ipcRegistered) {
      ipcMain.handle('startup:set-enabled', (_e, wanted) => this.setEnabled(wanted));
      ipcMain.handle('startup:get-state', () => this.getState());
      this.ipcRegistered = true;
    }
  }
}

/** Share of CPU time spent busy between two os.cpus() samples, 0..1. */
function cpuBusy(before, after) {
  if (!Array.isArray(before) || !Array.isArray(after)) return 0;
  let spent = 0;
  let resting = 0;
  before.slice(0, after.length).forEach((earlier, core) => {
    const t0 = (earlier && earlier.times) || {};
    const t1 = (after[core] && after[core].times) || {};
    const grew = (field) => (Number(t1[field]) || 0) - (Number(t0[field]) || 0);
    const rest = grew('idle');
    const sum = ['user', 'nice', 'sys', 'irq'].reduce((acc, f) => acc + grew(f), rest);
    if (sum > 0) {
      spent += sum;
      resting += rest;
    }
  });
  if (!(spent > 0)) return 0;
  const share = (spent - resting) / spent;
  return share < 0 ? 0 : share > 1 ? 1 : share;
}

/**
 * Wait until the machine settles after sign-in (or the user opens Jarvis).
 * Returns `{ promise, release }`; the promise resolves `{ reason, waitedMs, busy, online }`.
 */
function waitForQuietMoment(deps = {}) {
  const sampler = deps.cpus || os.cpus;
  const readUptime = deps.uptimeS || os.uptime;
  const isOnline = deps.isOnline || (() => true);
  const now = deps.now || Date.now;
  const setTimer = deps.setTimer || setTimeout;
  const clearTimer = deps.clearTimer || clearTimeout;
  const options = deps.options;
  const cfg = { ...QUIET_DEFAULTS, ...(options || {}) };
  let fresh = true;
  try { fresh = readUptime() < cfg.freshBootUptimeS; } catch { fresh = true; }
  const minMs = fresh ? cfg.minFreshMs : cfg.minLateMs;
  const maxMs = fresh ? cfg.maxFreshMs : cfg.maxLateMs;

  const sampleCpus = () => {
    try { return sampler() || null; } catch { return null; }
  };

  const started = now();
  let previous = sampleCpus();
  let lastBusy = null;
  let lastOnline = null;
  let calmCount = 0;
  let handle = null;
  let done = false;
  let resolveWait;
  const promise = new Promise((resolve) => { resolveWait = resolve; });

  function finish(reason) {
    if (done) return;
    done = true;
    if (handle !== null) { clearTimer(handle); handle = null; }
    resolveWait({ reason, waitedMs: now() - started, busy: lastBusy, online: lastOnline });
  }

  function tick() {
    handle = null;
    if (done) return;
    const sample = sampleCpus();
    lastBusy = previous && sample ? cpuBusy(previous, sample) : null;
    previous = sample;
    try { lastOnline = Boolean(isOnline()); } catch { lastOnline = true; }
    calmCount = (lastBusy === null || lastBusy <= cfg.calmBusy) ? calmCount + 1 : 0;

    const waited = now() - started;
    if (waited >= minMs && calmCount >= cfg.calmSamples && lastOnline) finish('calm');
    else if (waited >= maxMs) finish('max-wait');
    else handle = setTimer(tick, cfg.sampleMs);
  }

  handle = setTimer(tick, cfg.sampleMs);
  return { promise, release: () => finish('released') };
}

module.exports = {
  LaunchAtLogin,
  isQuietLaunch,
  waitForQuietMoment,
  cpuBusy,
  QUIET_DEFAULTS,
  QUIET_LAUNCH_ARG,
};
