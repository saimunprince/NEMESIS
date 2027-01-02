'use strict';
// macOS desktop integration (MACOS_SUPPORT.md section 7, step 8) and the bundle-safe Python launch
// (step 9, PKG-03), tested on any machine with fakes: window chrome, menu-bar icon, Start at
// sign-in, reminders through launchd, meeting system sound, Python write locations, the macOS 13
// voice engine refusal. Nothing here ran on a Mac.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { describe } = require('../../electron/platform');
const mac = { os: 'macos' };
const win = { os: 'windows' };
const linux = { os: 'linux' };

// ── window chrome (UI-10) ────────────────────────────────────────────────────

test('window chrome: Windows and Linux keep the hidden title bar and overlay exactly as before; macOS gets hiddenInset with the lights on the left', () => {
  const { windowChrome } = require('../../electron/platform/window-chrome');
  const before = { titleBarStyle: 'hidden', titleBarOverlay: { color: '#00000000', symbolColor: '#8c8c8c', height: 32 } };
  assert.deepEqual(windowChrome(win), { windowOptions: before, controls: 'right' });
  assert.deepEqual(windowChrome(linux), { windowOptions: before, controls: 'right' });
  assert.deepEqual(windowChrome({ os: 'linux', desktop: 'COSMIC' }).windowOptions, { ...before, hasShadow: false }, 'the shadow would count as part of the window there');
  const m = windowChrome(mac);
  assert.equal(m.windowOptions.titleBarStyle, 'hiddenInset');
  assert.equal(m.windowOptions.titleBarOverlay, undefined);
  assert.ok(m.windowOptions.trafficLightPosition.x > 0);
  assert.equal(m.controls, 'left');
  assert.deepEqual(windowChrome({ os: 'unknown' }), { windowOptions: { titleBarStyle: 'default' }, controls: 'system' });
});

test('main.js takes the frame from the platform layer and hands the page its side', () => {
  const main = fs.readFileSync(path.join(__dirname, '..', '..', 'electron', 'main.js'), 'utf8');
  assert.match(main, /\.\.\.WINDOW_CHROME\.windowOptions/);
  assert.match(main, /windowControls: WINDOW_CHROME\.controls/);
  assert.doesNotMatch(main, /HIDE_TITLE_BAR/);
});

// ── tray / menu-bar icon ─────────────────────────────────────────────────────

test('tray: Linux as before (app icon, 22 px, host probe); macOS a template image that ships; none on Windows', () => {
  const { trayPlan, TEMPLATE_IMAGE } = require('../../electron/platform/tray');
  assert.deepEqual(trayPlan(linux), { image: 'app', file: null, size: 22, template: false, probeHost: true });
  assert.equal(trayPlan(win), null);
  const m = trayPlan(mac);
  assert.equal(m.template, true);
  assert.equal(m.probeHost, false);
  assert.match(path.basename(m.file), /Template\.png$/, 'macOS treats a file named *Template as a template image');
  assert.ok(fs.existsSync(TEMPLATE_IMAGE), 'electron/assets/trayTemplate.png (tools/make-logo.py --mac)');
  assert.ok(fs.existsSync(TEMPLATE_IMAGE.replace(/\.png$/, '@2x.png')), 'the Retina size');
});

test('capabilities: macOS tray and closed-app reminders answer "Implemented but not manually verified", never Verified', () => {
  const { RULES } = require('../../electron/platform/capabilities');
  const desc = describe({ platform: 'darwin', arch: 'arm64', env: {} });
  assert.equal(RULES.tray({ desc }).status, 'Implemented but not manually verified');
  assert.match(RULES.tray({ desc }).reason, /never run on a Mac/);
  assert.equal(RULES['reminders.closed']({ desc, which: () => '', packaged: true }).status, 'Implemented but not manually verified');
  assert.equal(RULES['reminders.closed']({ desc, which: () => '', packaged: false }).status, 'Partially supported');
  assert.equal(RULES.tray({ desc: describe({ platform: 'win32', env: {} }) }).status, 'Pending', 'Windows unchanged');
});

// ── Start at sign-in (PKG-08, EL-22) ─────────────────────────────────────────

function fakeLoginApp(initial = 'not-registered', { approve = true, throwOnSet = false } = {}) {
  const calls = [];
  let status = initial;
  return {
    calls,
    set status(v) { status = v; },
    getLoginItemSettings(opts) { calls.push(['get', opts]); return { openAtLogin: status === 'enabled', wasOpenedAtLogin: false, status }; },
    setLoginItemSettings(opts) {
      calls.push(['set', opts]);
      if (throwOnSet) throw new Error('SMAppService refused');
      status = opts.openAtLogin ? (approve ? 'enabled' : 'requires-approval') : 'not-registered';
    },
  };
}

test('macOS login item adapter: statuses map to registered / will launch; not-found is unreadable', () => {
  const { createLoginItem } = require('../../electron/platform/adapters/macos/login-item');
  const app = fakeLoginApp('enabled');
  const item = createLoginItem({ app });
  assert.deepEqual(item.read(), { registered: true, willLaunch: true, status: 'enabled' });
  app.status = 'requires-approval';
  assert.deepEqual(item.read(), { registered: true, willLaunch: false, status: 'requires-approval' });
  app.status = 'not-registered';
  assert.deepEqual(item.read(), { registered: false, willLaunch: false, status: 'not-registered' });
  app.status = 'not-found';
  assert.equal(item.read(), null);
  item.write(true);
  assert.deepEqual(app.calls.at(-1), ['set', { openAtLogin: true }], 'no path or args: macOS passes none to a login item');
});

test('the resolver gives an adapter on macOS only; Windows and Linux keep launch-at-login.js\'s own code', () => {
  const { loginItemAdapter, openedAtLogin } = require('../../electron/platform/login-item');
  const app = { getLoginItemSettings: () => ({ wasOpenedAtLogin: true }), setLoginItemSettings() {} };
  assert.equal(loginItemAdapter({ app, desc: win }), null);
  assert.equal(loginItemAdapter({ app, desc: linux }), null);
  assert.ok(loginItemAdapter({ app, desc: mac }));
  assert.equal(openedAtLogin({ app, desc: mac }), true);
  assert.equal(openedAtLogin({ app, desc: win }), false, 'Windows uses the --jarvis-startup argument');
});

test('LaunchAtLogin on macOS (packaged): on, approval pending, off, refused, unreadable', () => {
  const { LaunchAtLogin } = require('../../electron/services/launch-at-login');
  const log = { warn() {}, log() {} };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-login-'));
  const app = fakeLoginApp();
  const svc = new LaunchAtLogin({ app, userDataDir: dir, isPackaged: true, platform: 'darwin', log });
  assert.equal(svc.supported(), true);
  assert.deepEqual(svc.getState(), { supported: true, enabled: false, blockedBySystem: false, dev: false });
  assert.deepEqual(svc.setEnabled(true), { ok: true, state: { supported: true, enabled: true, blockedBySystem: false, dev: false } });
  assert.equal(svc.setEnabled(false).state.enabled, false);

  // macOS asks the user to allow it in System Settings: switched on, not yet launching.
  const pending = new LaunchAtLogin({ app: fakeLoginApp('not-registered', { approve: false }), userDataDir: dir, isPackaged: true, platform: 'darwin', log });
  const r = pending.setEnabled(true);
  assert.equal(r.ok, true);
  assert.equal(r.state.enabled, false);
  assert.equal(r.state.blockedBySystem, true);

  const refused = new LaunchAtLogin({ app: fakeLoginApp('not-registered', { throwOnSet: true }), userDataDir: dir, isPackaged: true, platform: 'darwin', log });
  assert.equal(refused.setEnabled(true).code, 'system');

  const lost = new LaunchAtLogin({ app: fakeLoginApp('not-found'), userDataDir: dir, isPackaged: true, platform: 'darwin', log });
  assert.equal(lost.getState().error, 'read');
});

test('LaunchAtLogin on macOS from source only remembers the switch (the system is not touched)', () => {
  const { LaunchAtLogin } = require('../../electron/services/launch-at-login');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-login-'));
  const app = fakeLoginApp();
  const svc = new LaunchAtLogin({ app, userDataDir: dir, isPackaged: false, platform: 'darwin', log: { warn() {}, log() {} } });
  assert.equal(svc.setEnabled(true).state.dev, true);
  assert.equal(app.calls.filter((c) => c[0] === 'set').length, 0);
});

test('a macOS login-item start is a quiet start; Windows still goes by its argument', () => {
  const { isQuietLaunch } = require('../../electron/services/launch-at-login');
  assert.equal(isQuietLaunch([], { openedAtLogin: true }), true);
  assert.equal(isQuietLaunch([], { openedAtLogin: false }), false);
  assert.equal(isQuietLaunch(['x', '--jarvis-startup']), true);
});

// ── reminders while closed: launchd (EL-21) ──────────────────────────────────

test('schedulerKind: one scheduler per system', () => {
  const { schedulerKind } = require('../../electron/platform/reminders');
  assert.equal(schedulerKind(win), 'task-scheduler');
  assert.equal(schedulerKind(linux), 'systemd-user');
  assert.equal(schedulerKind(mac), 'launchd');
  assert.equal(schedulerKind({ os: 'unknown' }), null);
});

test('launchd agent: argument array (no shell), escaped, the slot\'s month/day/hour/minute, never at load', () => {
  const { agentPlist, labelOf } = require('../../electron/platform/adapters/macos/launchd-reminders');
  const slot = new Date(2026, 11, 24, 9, 5).getTime();
  const text = agentPlist({ id: 'r1', slot, launch: { command: '/Applications/Jarvis & Co.app/Contents/MacOS/Jarvis', args: [] } });
  assert.match(text, /<string>com\.jarvis\.desktop\.reminder-r1<\/string>/);
  assert.equal(labelOf('r1'), 'com.jarvis.desktop.reminder-r1');
  assert.match(text, /<string>\/Applications\/Jarvis &amp; Co\.app\/Contents\/MacOS\/Jarvis<\/string>\n {4}<string>--reminder=r1<\/string>/);
  assert.match(text, /<key>Month<\/key>\n {4}<integer>12<\/integer>\n {4}<key>Day<\/key>\n {4}<integer>24<\/integer>\n {4}<key>Hour<\/key>\n {4}<integer>9<\/integer>\n {4}<key>Minute<\/key>\n {4}<integer>5<\/integer>/);
  assert.match(text, /<key>RunAtLoad<\/key>\n {2}<false\/>/);
  assert.doesNotMatch(text, /sh -c|\/bin\/sh/);
  assert.throws(() => agentPlist({ id: 'a b; rm', slot, launch: { command: '/x' } }), /bad reminder id/);
});

test('launchd backend: writes only its own agents, bootstraps into gui/<uid>, boots out before rewriting and on removal', async () => {
  const { createBackend } = require('../../electron/platform/adapters/macos/launchd-reminders');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-launchd-'));
  fs.writeFileSync(path.join(dir, 'com.other.app.plist'), 'x');
  const calls = [];
  const launchctl = async (args) => { calls.push(args); return { code: args[0] === 'bootout' ? 3 : 0, stdout: '', stderr: args[0] === 'bootout' ? 'not loaded' : '' }; };
  const b = createBackend({ launch: { command: '/A.app/Contents/MacOS/Jarvis' }, agentDir: dir, launchctl, uid: 501 });
  await b.create('r1', Date.now() + 3600e3);
  assert.deepEqual(calls, [['bootout', 'gui/501/com.jarvis.desktop.reminder-r1'], ['bootstrap', 'gui/501', path.join(dir, 'com.jarvis.desktop.reminder-r1.plist')]]);
  assert.deepEqual(await b.list(), ['r1'], 'other apps\' agents are not ours');
  await b.remove('r1');
  assert.equal(fs.existsSync(path.join(dir, 'com.jarvis.desktop.reminder-r1.plist')), false);
  assert.ok(fs.existsSync(path.join(dir, 'com.other.app.plist')));
  await b.remove('../../evil');
  assert.equal(calls.filter((c) => c[1] && c[1].includes('evil')).length, 0);
  const nouid = createBackend({ launch: { command: '/x' }, agentDir: dir, launchctl, uid: null });
  await assert.rejects(nouid.create('r2', Date.now() + 3600e3), /user id is unknown/);
});

test('os-reminders on macOS: a sync makes and removes launchd agents', async () => {
  const { createOsReminders } = require('../../electron/services/os-reminders');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-osrem-mac-'));
  const NOW = new Date(2026, 11, 3, 10, 0).getTime();
  let items = [{ id: 'a1', cron: '30 14 3 12 *', prompt: 'Call', recurring: false, createdAt: NOW - 60e3 }];
  const calls = [];
  const svc = createOsReminders({
    readReminders: async () => items,
    launch: { command: '/Applications/Jarvis.app/Contents/MacOS/Jarvis', args: [] },
    stateFile: path.join(dir, 'state.json'),
    platform: 'darwin',
    agentDir: path.join(dir, 'LaunchAgents'),
    launchctl: async (args) => { calls.push(args); return { code: 0, stdout: '', stderr: '' }; },
    uid: 501,
    now: () => NOW,
    log: { log() {}, warn() {} },
  });
  assert.equal(svc.supported, true);
  const first = await svc.sync();
  assert.deepEqual(first.created, ['a1']);
  assert.ok(fs.existsSync(path.join(dir, 'LaunchAgents', 'com.jarvis.desktop.reminder-a1.plist')));
  assert.ok(calls.some((c) => c[0] === 'bootstrap'));
  items = [];
  const second = await svc.sync();
  assert.deepEqual(second.removed, ['a1']);
  assert.equal(fs.existsSync(path.join(dir, 'LaunchAgents', 'com.jarvis.desktop.reminder-a1.plist')), false);
});

// ── meeting notes, system sound (EL-07, UI-08) ───────────────────────────────

test('system sound route: loopback on Windows, the monitor source on Linux, none on macOS with the reason', () => {
  const { systemSoundRoute } = require('../../electron/platform/system-sound');
  assert.equal(systemSoundRoute(win).route, 'loopback');
  assert.equal(systemSoundRoute(linux).route, 'monitor-source');
  const m = systemSoundRoute(mac);
  assert.equal(m.route, 'none');
  assert.match(m.reason, /ScreenCaptureKit/);
  assert.match(m.reason, /microphone only/);
});

// ── Python never writes into the bundle (PKG-03) ─────────────────────────────

test('Python write locations: macOS under ~/Library, Linux and Windows unchanged', () => {
  const { pythonStateDirs, insideAppBundle } = require('../../electron/platform/python-dirs');
  const home = path.join('h', 'me');
  assert.deepEqual(pythonStateDirs({ desc: mac, env: {}, home }), {
    venvs: path.join(home, 'Library', 'Application Support', 'jarvis', 'runtimes'),
    pycache: path.join(home, 'Library', 'Caches', 'jarvis', 'pycache'),
  });
  assert.deepEqual(pythonStateDirs({ desc: linux, env: { XDG_STATE_HOME: path.join('x', 's') }, home }), { venvs: path.join('x', 's', 'jarvis', 'venvs'), pycache: null });
  assert.equal(pythonStateDirs({ desc: win, env: {}, home }).pycache, null);
  assert.equal(insideAppBundle('/Applications/Jarvis.app/Contents/Resources/voice-runtime', { desc: mac }), true);
  assert.equal(insideAppBundle('/Users/me/src/jarvis/voice-runtime', { desc: mac }), false);
  assert.equal(insideAppBundle('/Applications/Jarvis.app/Contents/Resources/voice-runtime', { desc: linux }), false);
});

test('pythonSpawnEnv: macOS sends bytecode to the cache folder; Windows gets exactly what it got before', () => {
  const { pythonSpawnEnv, standInBase } = require('../../electron/services/python-runtime');
  const base = { PATH: '/usr/bin', __PYVENV_LAUNCHER__: 'old' };
  assert.deepEqual(pythonSpawnEnv(base, { env: { A: '1' } }, { desc: win }), { PATH: '/usr/bin', A: '1' });
  assert.deepEqual(pythonSpawnEnv(base, null, { desc: linux }), { PATH: '/usr/bin' });
  const m = pythonSpawnEnv(base, null, { desc: mac });
  assert.equal(m.PYTHONPYCACHEPREFIX, path.join(os.homedir(), 'Library', 'Caches', 'jarvis', 'pycache'));
  assert.equal(pythonSpawnEnv({ PYTHONPYCACHEPREFIX: '/mine' }, null, { desc: mac }).PYTHONPYCACHEPREFIX, '/mine', 'the user\'s own prefix wins');
  assert.equal(standInBase({}, mac), path.join(os.homedir(), 'Library', 'Application Support', 'jarvis', 'runtimes'));
});

// ── the voice engine on macOS 13 ─────────────────────────────────────────────

test('voice engine: refused on macOS 13 with the reason, allowed on 14 and later and on other systems', () => {
  const { voiceEngineBlock, macosMajor } = require('../../electron/platform/engine-support');
  assert.equal(macosMajor('22.6.0'), 13);
  assert.equal(macosMajor('23.1.0'), 14);
  assert.equal(macosMajor('24.0.0'), 15);
  assert.equal(macosMajor('25.0.0'), 26);
  assert.equal(macosMajor('junk'), null);
  assert.match(voiceEngineBlock({ desc: mac, release: '22.6.0' }), /needs macOS 14.*this Mac runs macOS 13/);
  assert.equal(voiceEngineBlock({ desc: mac, release: '23.0.0' }), null);
  assert.equal(voiceEngineBlock({ desc: win, release: '10.0.26300' }), null);
});
