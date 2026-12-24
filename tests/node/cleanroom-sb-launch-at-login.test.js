'use strict';
// Clean-room black-box tests for electron/services/launch-at-login.js (docs/cleanroom/services-b.md, section 7).
// A fake Electron `app`, temp folders, and injected clocks; the real registry / autostart folder is never touched.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const lal = require('../../electron/services/launch-at-login');

const { LaunchAtLogin, QUIET_LAUNCH_ARG, QUIET_DEFAULTS, isQuietLaunch, cpuBusy, waitForQuietMoment } = lal;

const dirs = [];
function tmp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-sb-login-'));
  dirs.push(dir);
  return dir;
}
test.after(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });
const silent = { log: () => {}, warn: () => {} };

/** Electron's login item settings for one entry (as Windows keeps it). */
function fakeApp({ disabledInTaskManager = false, failSet = false, failGet = false, ignoreSet = false } = {}) {
  const calls = { set: [], get: [] };
  let registered = false;
  return {
    calls,
    setLoginItemSettings(opts) {
      calls.set.push(opts);
      if (failSet) throw new Error('denied');
      if (!ignoreSet) registered = opts.openAtLogin;
      if (opts.openAtLogin) disabledInTaskManager = false;
    },
    getLoginItemSettings(opts) {
      calls.get.push(opts);
      if (failGet) throw new Error('unreadable');
      return { openAtLogin: registered, executableWillLaunchAtLogin: registered && !disabledInTaskManager };
    },
    disable() { disabledInTaskManager = true; },
    register() { registered = true; },
  };
}

test('isQuietLaunch: the argument, the login-item flag, or the dev simulation', () => {
  assert.equal(QUIET_LAUNCH_ARG, '--jarvis-startup');
  assert.equal(isQuietLaunch(['jarvis.exe', '--jarvis-startup']), true);
  assert.equal(isQuietLaunch(['jarvis.exe']), false);
  assert.equal(isQuietLaunch(['x'], { openedAtLogin: true }), true);
  assert.equal(isQuietLaunch(['x'], { openedAtLogin: 'yes' }), false);
  assert.equal(isQuietLaunch(null, { simulate: '1' }), true);
  assert.equal(isQuietLaunch(undefined, { simulate: 'true' }), false);
});

test('development: only a file remembers the switch; the system is never touched', () => {
  const dir = tmp();
  const app = fakeApp();
  const lines = [];
  const l = new LaunchAtLogin({ app, userDataDir: dir, isPackaged: false, platform: 'win32', log: { log: (m) => lines.push(m), warn: () => {} } });
  assert.deepEqual(l.getState(), { supported: true, enabled: false, blockedBySystem: false, dev: true });
  assert.deepEqual(l.setEnabled(true), { ok: true, state: { supported: true, enabled: true, blockedBySystem: false, dev: true } });
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'launch-at-login.dev.json'), 'utf8')), { enabled: true });
  assert.equal(app.calls.set.length + app.calls.get.length, 0);
  assert.ok(lines.some((m) => m.includes('(dev) Start at sign-in ON — nothing was written to the system.')));
  assert.equal(l.setEnabled('yes').code, 'invalid');
  assert.equal(l.setEnabled(false).state.enabled, false);
});

test('an unsupported system says so and refuses', () => {
  const l = new LaunchAtLogin({ app: fakeApp(), userDataDir: tmp(), isPackaged: true, platform: 'freebsd', log: silent });
  assert.equal(l.supported(), false);
  assert.deepEqual(l.getState(), { supported: false, enabled: false, blockedBySystem: false, dev: false });
  assert.equal(l.setEnabled(true).code, 'unsupported');
});

test('Windows packaged: a quoted path with the argument, read back; Task Manager "disabled" is blockedBySystem', () => {
  const app = fakeApp();
  const l = new LaunchAtLogin({ app, userDataDir: tmp(), isPackaged: true, platform: 'win32', execPath: 'C:\\Program Files\\Jarvis\\Jarvis.exe', log: silent });
  assert.deepEqual(l.itemOptions(), { path: '"C:\\Program Files\\Jarvis\\Jarvis.exe"', args: ['--jarvis-startup'] });
  assert.deepEqual(l.getState(), { supported: true, enabled: false, blockedBySystem: false, dev: false });
  const on = l.setEnabled(true);
  assert.equal(on.ok, true);
  assert.deepEqual(app.calls.set[0], { openAtLogin: true, path: '"C:\\Program Files\\Jarvis\\Jarvis.exe"', args: ['--jarvis-startup'] });
  assert.deepEqual(app.calls.get.at(-1), l.itemOptions(), 'the same shape is used to read it back');
  app.disable();
  assert.deepEqual(l.getState(), { supported: true, enabled: false, blockedBySystem: true, dev: false });
  assert.equal(l.setEnabled(false).ok, true);
  assert.equal(app.calls.set.at(-1).openAtLogin, false);
});

test('Windows packaged failures: a write that throws, a write that did not stick, an unreadable state', () => {
  const thrown = new LaunchAtLogin({ app: fakeApp({ failSet: true }), userDataDir: tmp(), isPackaged: true, platform: 'win32', log: silent });
  assert.equal(thrown.setEnabled(true).code, 'system');
  const ignored = new LaunchAtLogin({ app: fakeApp({ ignoreSet: true }), userDataDir: tmp(), isPackaged: true, platform: 'win32', log: silent });
  const r = ignored.setEnabled(true);
  assert.equal(r.ok, false);
  assert.equal(r.code, 'system');
  assert.equal(r.state.enabled, false);
  const unreadable = new LaunchAtLogin({ app: fakeApp({ failGet: true }), userDataDir: tmp(), isPackaged: true, platform: 'win32', log: silent });
  assert.deepEqual(unreadable.getState(), { supported: true, enabled: false, blockedBySystem: false, dev: false, error: 'read' });
});

test('Linux packaged: the autostart entry (escaped Exec), the desktop\'s own off switch, removal', () => {
  const dir = tmp();
  const autostartDir = path.join(dir, 'autostart');
  const l = new LaunchAtLogin({ app: fakeApp(), userDataDir: dir, isPackaged: true, platform: 'linux', execPath: '/opt/Jar"vis$/jarvis', autostartDir, env: {}, log: silent });
  assert.equal(l.autostartFile, path.join(autostartDir, 'jarvis.desktop'));
  assert.equal(l.autostartEntry(), [
    '[Desktop Entry]', 'Type=Application', 'Name=Jarvis', 'Comment=Jarvis desktop assistant',
    'Exec="/opt/Jar\\"vis\\$/jarvis" --jarvis-startup', 'Icon=jarvis', 'Terminal=false', 'X-GNOME-Autostart-enabled=true', '',
  ].join('\n'));
  assert.equal(l.getState().enabled, false);
  assert.equal(l.setEnabled(true).ok, true);
  assert.deepEqual(l.getState(), { supported: true, enabled: true, blockedBySystem: false, dev: false });
  fs.appendFileSync(l.autostartFile, 'Hidden = TRUE\n');
  assert.deepEqual(l.getState(), { supported: true, enabled: false, blockedBySystem: true, dev: false });
  assert.equal(l.setEnabled(false).ok, true);
  assert.equal(fs.existsSync(l.autostartFile), false);

  const appImage = new LaunchAtLogin({ app: fakeApp(), userDataDir: dir, isPackaged: true, platform: 'linux', execPath: '/tmp/.mount/jarvis', autostartDir, env: { APPIMAGE: '/home/u/Jarvis.AppImage' }, log: silent });
  assert.match(appImage.autostartEntry(), /^Exec="\/home\/u\/Jarvis\.AppImage" --jarvis-startup$/m);
  const xdg = new LaunchAtLogin({ app: fakeApp(), userDataDir: dir, isPackaged: true, platform: 'linux', env: { XDG_CONFIG_HOME: path.join(dir, 'cfg') }, log: silent });
  assert.equal(xdg.autostartFile, path.join(dir, 'cfg', 'autostart', 'jarvis.desktop'));
});

test('registerIpc registers the two channels once', async () => {
  const handlers = new Map();
  const ipcMain = { handle: (c, fn) => { assert.ok(!handlers.has(c), `${c} registered twice`); handlers.set(c, fn); } };
  const l = new LaunchAtLogin({ app: fakeApp(), userDataDir: tmp(), isPackaged: false, platform: 'win32', log: silent });
  l.registerIpc(ipcMain);
  l.registerIpc(ipcMain);
  assert.deepEqual([...handlers.keys()].sort(), ['startup:get-state', 'startup:set-enabled']);
  assert.equal(handlers.get('startup:set-enabled')({}, true).state.enabled, true);
  assert.equal(handlers.get('startup:get-state')().enabled, true);
});

test('cpuBusy and waitForQuietMoment: calm, max-wait and released', async () => {
  const sample = (user, idle) => [{ times: { user, nice: 0, sys: 0, irq: 0, idle } }];
  assert.equal(cpuBusy(sample(0, 0), sample(30, 70)), 0.3);
  assert.equal(cpuBusy(sample(0, 0), sample(0, 0)), 0);
  assert.equal(cpuBusy(sample(5, 5), sample(1, 1)), 0, 'a core that went backwards is skipped');
  assert.deepEqual(Object.keys(QUIET_DEFAULTS).sort(), ['calmBusy', 'calmSamples', 'freshBootUptimeS', 'maxFreshMs', 'maxLateMs', 'minFreshMs', 'minLateMs', 'sampleMs']);
  assert.ok(Object.isFrozen(QUIET_DEFAULTS));

  // A clock driven by the injected timer: each tick advances "now" by the sample time.
  function harness({ uptime, busyEvery = 0, online = true }) {
    let t = 0;
    let cpu = { user: 0, idle: 0 };
    const pending = [];
    return {
      opts: {
        cpus: () => { cpu = { user: cpu.user + busyEvery, idle: cpu.idle + (100 - busyEvery) }; return sample(cpu.user, cpu.idle); },
        uptimeS: () => uptime,
        isOnline: () => online,
        now: () => t,
        setTimer: (fn, ms) => { const h = { fn, ms }; pending.push(h); return h; },
        clearTimer: (h) => { const i = pending.indexOf(h); if (i >= 0) pending.splice(i, 1); },
      },
      runAll() { while (pending.length) { const h = pending.shift(); t += h.ms; h.fn(); } },
    };
  }
  const late = harness({ uptime: 9999, busyEvery: 10 });
  const w1 = waitForQuietMoment(late.opts);
  late.runAll();
  const r1 = await w1.promise;
  assert.equal(r1.reason, 'calm');
  assert.equal(r1.waitedMs, 4000, 'a late sign-in waits at least minLateMs');
  assert.equal(r1.online, true);

  const busyFresh = harness({ uptime: 10, busyEvery: 90 });
  const w2 = waitForQuietMoment(busyFresh.opts);
  busyFresh.runAll();
  const r2 = await w2.promise;
  assert.equal(r2.reason, 'max-wait');
  assert.equal(r2.waitedMs, 90000);
  assert.equal(r2.busy, 0.9);

  const offline = harness({ uptime: 9999, online: false });
  const w3 = waitForQuietMoment(offline.opts);
  offline.runAll();
  assert.equal((await w3.promise).reason, 'max-wait', 'never calm while offline');

  const rel = harness({ uptime: 9999 });
  const w4 = waitForQuietMoment(rel.opts);
  w4.release();
  w4.release();
  const r4 = await w4.promise;
  assert.equal(r4.reason, 'released');
  assert.equal(r4.busy, null);
  assert.equal(r4.online, null);
});

test('development log names no OS: the same words on Linux and macOS (owner finding 5)', () => {
  for (const platform of ['linux', 'darwin', 'win32']) {
    const lines = [];
    const l = new LaunchAtLogin({ app: fakeApp(), userDataDir: tmp(), isPackaged: false, platform, autostartDir: tmp(), env: {}, log: { log: (m) => lines.push(m), warn: () => {} } });
    if (!l.supported()) continue;
    l.setEnabled(false);
    assert.ok(lines.some((m) => m.includes('(dev) Start at sign-in OFF')), `${platform}: ${lines}`);
    assert.ok(!lines.some((m) => /Windows|registry/.test(m)), platform);
  }
});
