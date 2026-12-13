'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('events');
const { watchSessionLock, parseLine } = require('../../electron/services/linux-session-lock');

function fakeSpawn(made) {
  return (cmd, args) => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.kill = () => { child.killed = true; };
    made.push({ cmd, args, child });
    return child;
  };
}

test('session lock: gdbus monitor lines are read as locked / unlocked', () => {
  assert.strictEqual(parseLine('/org/gnome/ScreenSaver: org.gnome.ScreenSaver.ActiveChanged (true,)'), true);
  assert.strictEqual(parseLine('/org/freedesktop/ScreenSaver: org.freedesktop.ScreenSaver.ActiveChanged (false,)'), false);
  assert.strictEqual(parseLine('Monitoring signals on object /org/gnome/ScreenSaver owned by org.gnome.ScreenSaver'), null);
  assert.strictEqual(parseLine('/org/gnome/ScreenSaver: org.gnome.ScreenSaver.WakeUpScreen ()'), null);
});

test('session lock: each change is sent once, across both sources and split chunks', () => {
  const made = [];
  const seen = [];
  const stop = watchSessionLock((name) => seen.push(name), { platform: 'linux', start: fakeSpawn(made) });
  assert.strictEqual(made.length, 2);
  assert.deepStrictEqual(made[0].args.slice(0, 2), ['monitor', '--session']);
  made[0].child.stdout.emit('data', '/org/gnome/ScreenSaver: org.gnome.ScreenSaver.Active');
  assert.deepStrictEqual(seen, []);
  made[0].child.stdout.emit('data', 'Changed (true,)\n');
  made[1].child.stdout.emit('data', '/org/freedesktop/ScreenSaver: org.freedesktop.ScreenSaver.ActiveChanged (true,)\n');
  made[0].child.stdout.emit('data', '/org/gnome/ScreenSaver: org.gnome.ScreenSaver.ActiveChanged (false,)\n');
  assert.deepStrictEqual(seen, ['lock-screen', 'unlock-screen']);
  stop();
  assert.ok(made.every((m) => m.child.killed));
});

test('session lock: nothing is started off Linux, and a missing gdbus is survived', () => {
  const made = [];
  watchSessionLock(() => {}, { platform: 'win32', start: fakeSpawn(made) });
  assert.strictEqual(made.length, 0);
  const warned = [];
  const stop = watchSessionLock(() => {}, { platform: 'linux', start: () => { throw new Error('ENOENT'); }, log: { warn: (...a) => warned.push(a.join(' ')) } });
  assert.strictEqual(warned.length, 2);
  stop();
});
