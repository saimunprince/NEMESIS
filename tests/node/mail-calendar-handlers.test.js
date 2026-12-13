'use strict';
// B2 mail + calendar: the IPC channels (argument checks, window events) and the app's own
// question on the approval banner (voice-beta-manager askUser). Stand-ins only.
// Run: node --test tests/node/mail-calendar-handlers.test.js

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { handlers, invoke } = require('./_ipc-electron-stub');
const { registerMailCalendar } = require('../../electron/main/ipc/mail-calendar-handlers');
const { parseAsk } = require('../../electron/services/approval-requests');
const { VoiceBetaManager } = require('../../electron/services/voice-beta-manager');

const CHANNELS = [
  'mail-calendar:status', 'mail-calendar:set-client', 'mail-calendar:connect', 'mail-calendar:disconnect', 'mail-calendar:calendar',
  'mail-calendar:add-event', 'mail-calendar:search', 'mail-calendar:read', 'mail-calendar:draft', 'mail-calendar:send',
];

function memoryKeyStore() {
  const files = new Map();
  return {
    files,
    readObject: (f) => (files.has(f) ? JSON.parse(JSON.stringify(files.get(f))) : null),
    writeObject: (f, data) => { files.set(f, JSON.parse(JSON.stringify(data))); },
    encryptionAvailable: () => true,
  };
}

function setup({ askUser = async () => false, fetchImpl = async () => new Response('{}', { status: 404 }) } = {}) {
  const sent = [];
  const win = { isDestroyed: () => false, isMinimized: () => false, focus() {}, restore() {}, webContents: { send: (ch, p) => sent.push({ ch, p }) } };
  const keyStore = memoryKeyStore();
  const service = registerMailCalendar({
    userDataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'mail-ipc-')),
    keyStore,
    openBrowser: async () => {},
    isLocked: () => false,
    askUser,
    getWindow: () => win,
    fetchImpl,
    log: { log() {}, warn() {} },
  });
  return { service, sent, keyStore };
}

test('all channels are registered', () => {
  setup();
  for (const ch of CHANNELS) assert.ok(handlers.has(ch), ch);
});

test('arguments are checked before the service sees them', async () => {
  setup();
  assert.equal((await invoke('mail-calendar:set-client', { provider: 'yahoo', clientId: 'x' })).code, 'bad_request');
  assert.equal((await invoke('mail-calendar:set-client', { provider: 'google', clientId: 'x'.repeat(500) })).code, 'bad_request');
  assert.equal((await invoke('mail-calendar:connect', null)).code, 'bad_request');
  assert.equal((await invoke('mail-calendar:search', { query: 5 })).code, 'bad_request');
  assert.equal((await invoke('mail-calendar:search', { max: 500 })).code, 'bad_request');
  assert.equal((await invoke('mail-calendar:read', { id: 'g:x'.repeat(400) })).code, 'bad_request');
  assert.equal((await invoke('mail-calendar:send', { to: Array(40).fill('a@b.com'), subject: 's', body: 'b' })).code, 'bad_request');
  assert.equal((await invoke('mail-calendar:send', { to: ['a@b.com'], subject: 's', body: 'b', __proto__: { x: 1 }, constructor: 1 })).code, 'bad_request');
  assert.equal((await invoke('mail-calendar:calendar', { from: { $gt: 1 } })).code, 'bad_request');
  // Well-formed but not connected: the service answers plainly.
  assert.equal((await invoke('mail-calendar:calendar', {})).code, 'not_connected');
  assert.equal((await invoke('mail-calendar:send', { to: 'a@b.com', subject: 's', body: 'b' })).code, 'not_connected');
});

test('status and client changes reach the window as events', async () => {
  const { sent } = setup();
  const st = await invoke('mail-calendar:status');
  assert.equal(st.ok, true);
  assert.equal(st.providers.length, 2);
  const res = await invoke('mail-calendar:set-client', { provider: 'microsoft', clientId: '0123abcd-1234-5678-9abc-def012345678' });
  assert.equal(res.ok, true);
  assert.ok(sent.some((m) => m.ch === 'mail-calendar:event' && m.p.type === 'changed'));
});

test('parseAsk keeps an optional detail (new lines kept, control characters dropped, capped)', () => {
  const ID = 'c'.repeat(32);
  assert.deepEqual(parseAsk({ id: ID, summary: 'x', timeout: 40 }), { id: ID, summary: 'x', timeoutSecs: 40 });
  const ask = parseAsk({ id: ID, summary: 'Send', detail: 'To: a@b.com\r\n\nHi\u0007 there', timeout: 40 });
  assert.equal(ask.detail, 'To: a@b.com\n\nHi there');
  assert.equal(parseAsk({ id: ID, summary: 'x', detail: 'y'.repeat(9000) }).detail.length, 4001);
});

function manager() {
  const mgr = new VoiceBetaManager({ userDataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'mail-ask-')) });
  const sent = [];
  mgr.setWindow({ isDestroyed: () => false, isFocused: () => true, flashFrame: () => {}, webContents: { send: (channel, data) => sent.push({ channel, data }) } });
  const requests = [];
  mgr._request = async (method, route, body) => { requests.push({ method, route, body }); return { status: 200, data: { delivered: true } }; };
  return { mgr, sent, requests };
}

test('askUser: the app\'s question on the banner, answered in main, never forwarded to the engine', async () => {
  const { mgr, sent, requests } = manager();
  const pending = mgr.askUser({ summary: 'Send an email to a@b.com: "Hi"', detail: 'To: a@b.com\n\nHello', timeoutSecs: 40 });
  const ask = sent.find((m) => m.channel === 'voice-beta:approve').data;
  assert.match(ask.id, /^[0-9a-f]{32}$/);
  assert.equal(ask.detail, 'To: a@b.com\n\nHello');
  assert.equal(ask.timeoutSecs, 40);
  assert.deepEqual(await mgr.answerApproval({ id: ask.id, approved: true }), { ok: true, delivered: true });
  assert.equal(await pending, true);
  assert.equal(requests.length, 0, 'nothing goes to the engine');
  assert.ok(sent.some((m) => m.channel === 'voice-beta:approve-closed' && m.data.id === ask.id));
  // Once only.
  assert.equal((await mgr.answerApproval({ id: ask.id, approved: true })).code, 'unknown_approval');
});

test('askUser: Deny, a non-true answer, or no window all mean no', async () => {
  let { mgr, sent } = manager();
  let pending = mgr.askUser({ summary: 'Add an event' });
  let id = sent[0].data.id;
  await mgr.answerApproval({ id, approved: 'true' });
  assert.equal(await pending, false);

  ({ mgr, sent } = manager());
  pending = mgr.askUser({ summary: 'Add an event' });
  id = sent[0].data.id;
  await mgr.answerApproval({ id, approved: false });
  assert.equal(await pending, false);

  const bare = new VoiceBetaManager({ userDataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'mail-ask-')) });
  assert.equal(await bare.askUser({ summary: 'Send' }), false);
  assert.equal(await manager().mgr.askUser({ summary: '' }), false, 'no summary, no question');
});

test('askUser: no answer in time is no, and the card closes', async () => {
  const { mgr, sent } = manager();
  const t0 = Date.now();
  // The ask's own timer is unref'd, so it does not hold the process open: this one does.
  const hold = setInterval(() => {}, 200);
  let res;
  try { res = await mgr.askUser({ summary: 'Send', timeoutSecs: 1 }); } finally { clearInterval(hold); }
  assert.equal(res, false);
  assert.ok(Date.now() - t0 < 8000);
  assert.ok(sent.some((m) => m.channel === 'voice-beta:approve-closed'));
});
