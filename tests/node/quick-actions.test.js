'use strict';
// Quick actions (electron/services/quick-actions.js): a fixed list of keys, sites and apps, with
// no AI. A made-up keyboard and program starter: nothing is pressed or started on this PC.
// Run: node --test tests/node/quick-actions.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createQuickActions, SITES, STEPS } = require('../../electron/services/quick-actions');

function rig({ os = 'windows', locked = false, keyboard = true, spawnFails = new Set(), findApp = null } = {}) {
  const pressed = [];
  const opened = [];
  const started = [];
  const run = (file, args) => {
    const child = new EventEmitter();
    child.unref = () => {};
    started.push([file, ...args]);
    setImmediate(() => child.emit(spawnFails.has(file) ? 'error' : 'spawn', new Error('ENOENT')));
    return child;
  };
  const actions = createQuickActions({
    os: () => os,
    loadRobot: () => {
      if (!keyboard) throw new Error('no robot');
      return { keyTap: (k) => pressed.push(k) };
    },
    openExternal: async (url) => { opened.push(url); },
    run,
    isLocked: () => locked,
    findApp,
  });
  return { actions, pressed, opened, started };
}

test('volume keys are pressed a few times, a little or a lot as asked; other keys once', async () => {
  const r = rig();
  assert.deepEqual(await r.actions.run({ action: 'key', id: 'volume_up' }), { ok: true });
  assert.equal(r.pressed.length, STEPS.few);
  assert.ok(r.pressed.every((k) => k === 'audio_vol_up'));
  r.pressed.length = 0;
  await r.actions.run({ action: 'key', id: 'volume_down', amount: 'lot' });
  assert.equal(r.pressed.length, STEPS.lot);
  r.pressed.length = 0;
  await r.actions.run({ action: 'key', id: 'volume_down', amount: 'one' });
  assert.equal(r.pressed.length, STEPS.one);
  r.pressed.length = 0;
  for (const id of ['mute', 'play_pause', 'next', 'previous']) await r.actions.run({ action: 'key', id, amount: 'lot' });
  assert.deepEqual(r.pressed, ['audio_mute', 'audio_play', 'audio_next', 'audio_prev']);
});

test('a site is opened only from the fixed list, by its own https address', async () => {
  const r = rig();
  assert.deepEqual(await r.actions.run({ action: 'open_site', id: 'youtube' }), { ok: true });
  assert.deepEqual(r.opened, [SITES.youtube]);
  for (const id of ['https://evil.example.com', 'file:///c:/x', '__proto__', 'constructor', '']) {
    assert.deepEqual(await r.actions.run({ action: 'open_site', id }), { ok: false, code: 'unknown' }, id);
  }
  assert.equal(r.opened.length, 1);
  assert.ok(Object.values(SITES).every((u) => u.startsWith('https://')));
});

test('an app is started from the fixed list for this OS, with fixed arguments only', async () => {
  const win = rig();
  assert.deepEqual(await win.actions.run({ action: 'open_app', id: 'notepad' }), { ok: true });
  assert.deepEqual(win.started, [['notepad.exe']]);
  assert.deepEqual(await win.actions.run({ action: 'open_app', id: 'settings' }), { ok: true });
  assert.deepEqual(win.opened, ['ms-settings:'], 'the settings page opens through the system handler');
  for (const id of ['notepad.exe', 'cmd /c del', '../calc', 'powershell', '']) {
    assert.deepEqual(await win.actions.run({ action: 'open_app', id }), { ok: false, code: 'unknown' }, id);
  }
  const linux = rig({ os: 'linux' });
  assert.deepEqual(await linux.actions.run({ action: 'open_app', id: 'paint' }), { ok: false, code: 'unknown' }, 'not on the Linux list');
  await linux.actions.run({ action: 'open_app', id: 'calculator' });
  assert.deepEqual(linux.started, [['gnome-calculator']]);
});

test('Linux: the desktop\'s own app is found by a fixed kind, and its name is reported', async () => {
  const asked = [];
  const installed = { 'text editor': { name: 'COSMIC Text Editor', argv: ['cosmic-edit'] }, 'task manager': { name: 'COSMIC System Monitor', argv: ['cosmic-monitor'] } };
  const linux = rig({ os: 'linux', findApp: (name) => { asked.push(name); return installed[name] || null; } });
  assert.deepEqual(await linux.actions.run({ action: 'open_app', id: 'notepad' }), { ok: true, name: 'COSMIC Text Editor' });
  assert.deepEqual(await linux.actions.run({ action: 'open_app', id: 'task_manager' }), { ok: true, name: 'COSMIC System Monitor' });
  assert.deepEqual(linux.started, [['cosmic-edit'], ['cosmic-monitor']]);
  // Nothing of that kind installed: the GNOME program is tried, and a missing one is reported.
  assert.deepEqual(await linux.actions.run({ action: 'open_app', id: 'calculator' }), { ok: true });
  assert.deepEqual(linux.started.at(-1), ['gnome-calculator']);
  assert.deepEqual(await linux.actions.run({ action: 'open_app', id: 'paint' }), { ok: false, code: 'unknown' });
  // Only the fixed kinds are looked up, never the id or the user's words.
  assert.deepEqual(asked, ['text editor', 'task manager', 'calculator', 'paint']);
  // Windows never looks anything up.
  const win = rig({ findApp: () => { throw new Error('must not be asked'); } });
  assert.deepEqual(await win.actions.run({ action: 'open_app', id: 'notepad' }), { ok: true });
});

test('a program that is not there is reported, and the terminal falls back to cmd', async () => {
  const r = rig({ spawnFails: new Set(['mspaint.exe', 'wt.exe']) });
  assert.deepEqual(await r.actions.run({ action: 'open_app', id: 'paint' }), { ok: false, code: 'failed' });
  assert.deepEqual(await r.actions.run({ action: 'open_app', id: 'terminal' }), { ok: true });
  assert.deepEqual(r.started.slice(-2), [['wt.exe'], ['cmd.exe', '/c', 'start', 'cmd.exe']]);
});

test('nothing is done while Jarvis is locked, and an unknown action is refused', async () => {
  const r = rig({ locked: true });
  assert.deepEqual(await r.actions.run({ action: 'key', id: 'mute' }), { ok: false, code: 'locked' });
  assert.deepEqual(await r.actions.run({ action: 'open_site', id: 'youtube' }), { ok: false, code: 'locked' });
  assert.equal(r.pressed.length + r.opened.length + r.started.length, 0);
  const open = rig();
  for (const bad of [null, {}, { action: 'type', id: 'x' }, { action: 'run', id: 'calc' }]) assert.deepEqual(await open.actions.run(bad), { ok: false, code: 'unknown' });
  assert.deepEqual(await open.actions.run({ action: 'key', id: 'enter' }), { ok: false, code: 'unknown' });
});

test('no keyboard helper on this PC: said plainly', async () => {
  const r = rig({ keyboard: false });
  assert.deepEqual(await r.actions.run({ action: 'key', id: 'volume_up' }), { ok: false, code: 'no_keyboard' });
});

test('the screen is locked by a fixed program per OS, run to its end; macOS is said plainly to be unsupported', async () => {
  // A made-up program runner: the callback says how the helper ended (nothing runs on this PC).
  const lockRig = ({ os = 'windows', fails = new Set(), locked = false } = {}) => {
    const ran = [];
    const run = (file, args, _opts, done) => {
      ran.push([file, ...args]);
      setImmediate(() => done(fails.has(file) ? new Error('exit 1') : null));
      return new EventEmitter();
    };
    const actions = createQuickActions({ os: () => os, loadRobot: () => ({ keyTap() {} }), openExternal: async () => {}, run, isLocked: () => locked });
    return { actions, ran };
  };
  const win = lockRig();
  assert.deepEqual(await win.actions.run({ action: 'lock', id: 'screen' }), { ok: true });
  assert.deepEqual(win.ran, [['rundll32.exe', 'user32.dll,LockWorkStation']]);
  const linux = lockRig({ os: 'linux', fails: new Set(['loginctl']) });
  assert.deepEqual(await linux.actions.run({ action: 'lock', id: 'screen' }), { ok: true });
  assert.deepEqual(linux.ran, [['loginctl', 'lock-session'], ['xdg-screensaver', 'lock']], 'logind first, then the screensaver helper');
  const none = lockRig({ os: 'linux', fails: new Set(['loginctl', 'xdg-screensaver']) });
  assert.deepEqual(await none.actions.run({ action: 'lock', id: 'screen' }), { ok: false, code: 'failed' });
  const mac = lockRig({ os: 'macos' });
  assert.deepEqual(await mac.actions.run({ action: 'lock', id: 'screen' }), { ok: false, code: 'unsupported' });
  assert.equal(mac.ran.length, 0);
  // Only the one fixed id; and nothing while Jarvis itself is locked.
  for (const id of ['', 'pc', 'rundll32.exe', '__proto__']) assert.deepEqual(await win.actions.run({ action: 'lock', id }), { ok: false, code: 'unknown' }, id);
  const behind = lockRig({ locked: true });
  assert.deepEqual(await behind.actions.run({ action: 'lock', id: 'screen' }), { ok: false, code: 'locked' });
  assert.equal(behind.ran.length, 0);
});
