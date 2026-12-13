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

test('Face Lock support: Windows with encryption, Linux only with a real keyring', () => {
  const os = require('os');
  const fs = require('fs');
  const path = require('path');
  const { FaceLockManager } = (() => { const m = require('../../electron/services/facelock-manager'); return m.FaceLockManager ? m : { FaceLockManager: m }; })();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fl-'));
  const store = (available, backend) => ({ encryptionAvailable: () => available, storageBackend: () => backend, readObject: () => ({ status: 'missing' }), writeObject: () => {} });
  const supported = (platform, available, backend) => new FaceLockManager({ userDataDir: dir, store: store(available, backend), platform }).isSupported();
  assert.strictEqual(supported('win32', true, ''), true);
  assert.strictEqual(supported('win32', false, ''), false);
  assert.strictEqual(supported('linux', true, 'gnome_libsecret'), true);
  assert.strictEqual(supported('linux', true, 'kwallet6'), true);
  assert.strictEqual(supported('linux', true, 'basic_text'), false);
  assert.strictEqual(supported('linux', true, ''), false);
  assert.strictEqual(supported('linux', false, 'gnome_libsecret'), false);
  assert.strictEqual(supported('darwin', true, ''), false);
});
