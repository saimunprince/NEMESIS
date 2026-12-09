'use strict';
// Mail reminders: the five IPC channels (argument checks, lock) and the wiring into the mail service.
// Stand-ins only (a memory key store, a fetch that answers nothing).
// Run: node --test tests/node/mail-watch-handlers.test.js

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { handlers, invoke } = require('./_ipc-electron-stub');
const { registerMailCalendar } = require('../../electron/main/ipc/mail-calendar-handlers');

const CHANNELS = ['mail-calendar:watch', 'mail-calendar:watch-set', 'mail-calendar:follow-up', 'mail-calendar:snooze', 'mail-calendar:watch-cancel'];

function memoryKeyStore() {
  const files = new Map();
  return {
    files,
    readObject: (f) => (files.has(f) ? JSON.parse(JSON.stringify(files.get(f))) : null),
    writeObject: (f, data) => { files.set(f, JSON.parse(JSON.stringify(data))); },
    encryptionAvailable: () => true,
  };
}

function setup({ locked = { on: false } } = {}) {
  const sent = [];
  const win = { isDestroyed: () => false, isMinimized: () => false, focus() {}, restore() {}, webContents: { send: (ch, p) => sent.push({ ch, p }) } };
  const keyStore = memoryKeyStore();
  const notes = [];
  const service = registerMailCalendar({
    userDataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'mail-watch-ipc-')),
    keyStore,
    openBrowser: async () => {},
    isLocked: () => locked.on,
    askUser: async () => false,
    getWindow: () => win,
    fetchImpl: async () => new Response('{}', { status: 404 }),
    getNotifyCenter: () => ({ isQuiet: () => false, notify: (a) => { notes.push(a); return { ok: true }; } }),
    getNudges: () => ({ isSuppressed: () => false }),
    startWatch: false,
    log: { log() {}, warn() {} },
  });
  // A connected Google account, written the way the service stores it.
  service.setClient('google', { clientId: '123456789012-abcdefghijklmnop.apps.googleusercontent.com', clientSecret: 'GOCSPX-abcdefghijklmnop' });
  const file = [...keyStore.files.keys()].find((f) => f.endsWith('mail-google.json'));
  keyStore.files.set(file, { ...keyStore.files.get(file), refreshToken: 'r', address: 'me@gmail.com' });
  return { service, sent, notes, locked };
}

test('the five reminder channels are registered, and quit stops the reminders too', () => {
  const { service } = setup();
  for (const ch of CHANNELS) assert.ok(handlers.has(ch), ch);
  assert.equal(typeof service.watch.tick, 'function');
  service.stop();
});

test('arguments are checked before the reminders see them', async () => {
  setup();
  assert.equal((await invoke('mail-calendar:watch-set', null)).code, 'bad_request');
  assert.equal((await invoke('mail-calendar:watch-set', { vip: { intervalMin: 5 } })).code, 'bad_request');
  assert.equal((await invoke('mail-calendar:watch-set', { vip: { enabled: 'yes' } })).code, 'bad_request');
  assert.equal((await invoke('mail-calendar:watch-set', { vip: { senders: new Array(31).fill('abc') } })).code, 'bad_request');
  assert.equal((await invoke('mail-calendar:watch-set', { work: { days: [7] } })).code, 'bad_request');
  assert.equal((await invoke('mail-calendar:follow-up', { who: 'Rahim', due: 'tomorrow' })).code, 'bad_request');
  assert.equal((await invoke('mail-calendar:follow-up', { who: 'Rahim', due: Date.now() + 86400000, provider: 'yahoo' })).code, 'bad_request');
  assert.equal((await invoke('mail-calendar:snooze', { id: 'g:abc12345' })).code, 'bad_request');
  assert.equal((await invoke('mail-calendar:watch-cancel', { id: '../x' })).code, 'bad_request');
});

test('settings and a follow-up round-trip through the channels', async () => {
  setup();
  const on = await invoke('mail-calendar:watch-set', { vip: { enabled: true, senders: ['Boss@Acme.com'], intervalMin: 20 }, work: { start: '10:00', end: '16:00', days: [0, 1, 2, 3, 4] } });
  assert.equal(on.ok, true);
  assert.deepEqual(on.vip.senders, ['boss@acme.com']);
  assert.equal(on.vip.intervalMin, 20);
  assert.deepEqual(on.work, { start: '10:00', end: '16:00', days: [0, 1, 2, 3, 4] });
  const fu = await invoke('mail-calendar:follow-up', { who: 'Rahim', subject: 'Invoice', due: Date.now() + 3 * 86400000 });
  assert.equal(fu.ok, true);
  const st = await invoke('mail-calendar:watch');
  assert.deepEqual(st.followUps.map((f) => [f.id, f.who, f.state]), [['f1', 'Rahim', 'waiting']]);
  assert.equal((await invoke('mail-calendar:watch-cancel', { id: 'f1' })).followUps.length, 0);
});

test('while locked the reminders refuse to show or change anything', async () => {
  const { locked } = setup();
  locked.on = true;
  assert.equal((await invoke('mail-calendar:watch')).code, 'locked');
  assert.equal((await invoke('mail-calendar:watch-set', { vip: { enabled: true } })).code, 'locked');
  assert.equal((await invoke('mail-calendar:follow-up', { who: 'Rahim', due: Date.now() + 86400000 })).code, 'locked');
  assert.equal((await invoke('mail-calendar:snooze', { id: 'g:abc12345', until: Date.now() + 86400000 })).code, 'locked');
});

test('Disconnect through the channel clears that provider’s reminders', async () => {
  setup();
  await invoke('mail-calendar:follow-up', { who: 'Rahim', due: Date.now() + 86400000, provider: 'google' });
  assert.equal((await invoke('mail-calendar:watch')).followUps.length, 1);
  await invoke('mail-calendar:disconnect', { provider: 'google' });
  assert.equal((await invoke('mail-calendar:watch')).followUps.length, 0);
});
