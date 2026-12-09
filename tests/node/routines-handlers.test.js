'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { handlers, invoke } = require('./_ipc-electron-stub');
const { registerRoutines } = require('../../electron/main/ipc/routines-handlers');

function setup({ dialogAnswer = 1, locked = false } = {}) {
  const sent = [];
  const dialogs = [];
  const win = { isDestroyed: () => false, webContents: { send: (ch, p) => sent.push({ ch, p }) } };
  const service = registerRoutines({
    userDataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'routines-ipc-')),
    getVoiceBeta: () => ({ runRoutine: async () => ({ ok: true, text: 'Result text' }) }),
    notify: () => ({ ok: true, status: 'delivered' }),
    sendToPhone: async () => ({ ok: true }),
    phoneReady: () => true,
    isLocked: () => locked,
    getWindow: () => win,
    dialog: { showMessageBox: async (_w, o) => { dialogs.push(o); return { response: dialogAnswer }; } },
    log: { log() {}, warn() {} },
  });
  service.stop();
  return { service, sent, dialogs };
}

const routine = (extra = {}) => ({ kind: 'prompt', name: 'News', prompt: 'Top 3 tech headlines', schedule: { type: 'daily', time: '09:00' }, delivery: { desktop: true, chat: true, phone: false }, ...extra });

test('all six channels are registered', () => {
  setup();
  for (const ch of ['routines:list', 'routines:create', 'routines:update', 'routines:delete', 'routines:run-now', 'routines:set-settings']) assert.ok(handlers.has(ch), ch);
});

test('create from the page, list, run now, event to the window, delete', async () => {
  const { sent, service } = setup();
  const made = await invoke('routines:create', { routine: routine(), source: 'page' });
  assert.equal(made.ok, true);
  const list = await invoke('routines:list');
  assert.equal(list.routines.length, 1);
  assert.equal((await invoke('routines:run-now', { id: made.routine.id })).ok, true);
  await service.idle();
  assert.ok(sent.some((s) => s.ch === 'routines:event' && s.p.type === 'result' && s.p.text === 'Result text'));
  assert.equal((await invoke('routines:delete', { id: made.routine.id })).ok, true);
});

test('the brain asking for phone delivery opens a dialog; Cancel declines', async () => {
  const { dialogs } = setup({ dialogAnswer: 1 });
  const res = await invoke('routines:create', { routine: routine({ delivery: { phone: true } }) });
  assert.equal(res.code, 'declined');
  assert.equal(dialogs.length, 1);
  assert.match(dialogs[0].detail, /leave this PC/);
  const ok = setup({ dialogAnswer: 0 });
  assert.equal((await invoke('routines:create', { routine: routine({ delivery: { phone: true } }), source: 'tool' })).ok, true);
  assert.equal(ok.dialogs.length, 1);
});

test('bad input answers bad_request', async () => {
  setup();
  assert.equal((await invoke('routines:create', null)).code, 'bad_request');
  assert.equal((await invoke('routines:delete', { id: '../x' })).code, 'bad_request');
  assert.equal((await invoke('routines:run-now', { id: 5 })).code, 'bad_request');
  assert.equal((await invoke('routines:create', { routine: { __proto__: { x: 1 }, kind: 'prompt' } })).ok, false);
});

test('locked: create refused', async () => {
  setup({ locked: true });
  assert.equal((await invoke('routines:create', { routine: routine(), source: 'page' })).code, 'locked');
});
