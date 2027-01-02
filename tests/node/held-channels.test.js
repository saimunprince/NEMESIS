'use strict';
// N8: while Face Lock is closed or nobody is signed in, only the lock screen's and the sign-in screen's
// own channels answer. One gate for every handler (electron/services/ipc-sender-gate.js with
// held-channels.js), installed by main.js before anything registers.
// Run: node --test tests/node/held-channels.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const stub = require('./_ipc-electron-stub');
const { createHeldGate, WHILE_HELD } = require('../../electron/services/held-channels');
const { installSenderGate } = require('../../electron/services/ipc-sender-gate');

const ROOT = path.join(__dirname, '..', '..');
const read = (...parts) => fs.readFileSync(path.join(ROOT, ...parts), 'utf8');

// The gate goes on the stub's ipcMain first, as main.js puts it on the real one; then the real handler files register.
const now = { locked: false, signedOut: false, people: null };
const sent = new Map();
stub.electronStub.ipcMain.on = (channel, fn) => sent.set(channel, fn);
const held = createHeldGate({ isLocked: () => now.locked, isSignedOut: () => now.signedOut, getLanguage: () => now.language || 'en' });
const offered = new Map();
installSenderGate({
  ipcMain: stub.electronStub.ipcMain,
  trusted: (event) => event?.trusted !== false,
  held: (channel) => held.check(channel),
  rules: [(channel) => (now.people && channel === now.people ? { ok: false, code: 'not_allowed' } : null)],
  offer: (channel, run) => offered.set(channel, run),
});

const ipc = require('../../electron/main/ipc/index');
ipc.registerDomainHandlers();

const asked = [];
const win = { isDestroyed: () => false, webContents: stub.defaultSender };
ipc.setMainWindow(win);
ipc.setMemoryService({ listMemories: () => { asked.push('memory:list'); return { ok: true, memories: [{ id: 'm1' }] }; }, forget: () => { asked.push('memory:forget'); return { ok: true }; } });
ipc.setFileMemoryService({ list: () => { asked.push('file-memory:list'); return { ok: true, files: ['a.md'] }; } });
ipc.setVisualMemoryService({ listPhotos: () => { asked.push('visual-memory:photos'); return { ok: true, photos: [{ id: 'p1' }] }; } });
ipc.setIdentityService({ listProfiles: () => { asked.push('identity:profiles'); return { ok: true, profiles: [{ id: 'owner' }] }; } });
const lock = { status: () => ({ enabled: true, locked: now.locked }), getWindow: () => win, verifyPin: () => { now.locked = false; return { ok: true }; } };
ipc.setFaceLockManager(lock);

const DATA = ['memory:list', 'identity:profiles', 'visual-memory:photos', 'file-memory:list'];

test('unlocked and signed in: memory, People, picture memory and file memory answer', async () => {
  Object.assign(now, { locked: false, signedOut: false });
  asked.length = 0;
  for (const channel of DATA) assert.equal((await stub.invoke(channel, {})).ok, true, channel);
  assert.deepEqual(asked, DATA);
});

test('locked: a memory read, a People read, a picture-memory read and a file-memory read are refused and the store is never asked', async () => {
  Object.assign(now, { locked: true, signedOut: false });
  asked.length = 0;
  for (const channel of [...DATA, 'memory:forget']) {
    const reply = await stub.invoke(channel, { id: 'm1' });
    assert.equal(reply.ok, false, channel);
    assert.equal(reply.success, false, channel);
    assert.equal(reply.code, 'locked', channel);
    assert.equal(JSON.stringify(reply).includes('m1'), false);
  }
  assert.deepEqual(asked, [], 'no store was read or changed');
});

test('locked: the lock screen\'s own channels work, and a right PIN opens everything again', async () => {
  Object.assign(now, { locked: true, signedOut: false });
  assert.deepEqual(await stub.invoke('facelock:status'), { enabled: true, locked: true });
  assert.equal((await stub.invoke('facelock:verify-pin', { pin: '123456', purpose: 'unlock' })).ok, true);
  assert.equal(now.locked, false);
  assert.equal((await stub.invoke('memory:list', {})).ok, true);
});

test('signed out: the same channels are refused with their own code; the sign-in screen\'s channels are let through', async () => {
  Object.assign(now, { locked: false, signedOut: true });
  asked.length = 0;
  for (const channel of DATA) assert.equal((await stub.invoke(channel, {})).code, 'signed_out', channel);
  assert.deepEqual(asked, []);
  for (const channel of ['cloud-account:status', 'cloud-account:sign-in', 'cloud-account:sign-up', 'cloud-account:google', 'auth-get-profile', 'language:set', 'facelock:status']) {
    assert.equal(held.check(channel), null, channel);
  }
  now.signedOut = false;
});

test('the refusal is in the person\'s language and names no stored thing', () => {
  Object.assign(now, { locked: true, language: 'bn' });
  assert.match(held.check('memory:export').message, /[\u0980-\u09FF]/);
  now.language = 'en';
  assert.match(held.check('memory:export').message, /locked/);
  now.locked = false;
  assert.equal(held.check('memory:export'), null);
});

test('a lock that cannot be asked counts as closed', () => {
  const broken = createHeldGate({ isLocked: () => { throw new Error('gone'); } });
  assert.equal(broken.check('memory:list').code, 'locked');
  assert.equal(broken.check('facelock:status'), null);
});

test('one-way messages are dropped while held, except the page\'s own start-up read', () => {
  const calls = [];
  stub.electronStub.ipcMain.on('gesture:hud', () => calls.push('hud'));
  stub.electronStub.ipcMain.on('app-config:sync', (event) => { calls.push('sync'); event.returnValue = { language: 'en' }; });
  now.locked = true;
  const hud = {}; sent.get('gesture:hud')(hud, { t: 'move' });
  const sync = {}; sent.get('app-config:sync')(sync);
  assert.deepEqual(calls, ['sync']);
  assert.equal(hud.returnValue, null);
  assert.deepEqual(sync.returnValue, { language: 'en' });
  now.locked = false;
  sent.get('gesture:hud')({}, { t: 'move' });
  assert.deepEqual(calls, ['sync', 'hud']);
});

test('a foreign page is still refused first, and People\'s rules still apply when open', async () => {
  Object.assign(now, { locked: false, signedOut: false });
  const fn = stub.handlers.get('memory:list');
  assert.throws(() => fn({ sender: stub.defaultSender, trusted: false }, {}), /Not allowed from this page/);
  now.people = 'memory:list';
  assert.equal((await stub.invoke('memory:list', {})).code, 'not_allowed');
  now.people = null;
});

test('the cockpit link reads through the same gate: its handlers are refused while held', async () => {
  now.locked = true;
  asked.length = 0;
  assert.equal((await offered.get('memory:list')({ sender: null, senderFrame: null }, {})).code, 'locked');
  assert.deepEqual(asked, []);
  now.locked = false;
});

test('the list of channels that answer while held holds nothing that reads, exports, changes or deletes what is kept', () => {
  const preload = read('electron', 'preload.js');
  const callable = new Set([...preload.matchAll(/^\s+'([a-zA-Z0-9:_-]+)',\r?$/gm)].map((m) => m[1]));
  for (const channel of WHILE_HELD) assert.ok(callable.has(channel), `${channel} is a channel of the page`);
  const closed = /^(memory|identity|visual-memory|file-memory|mail-calendar|connectors|keys|notes|docs|docindex|self|lessons|routines|commitments|context-reminders|reminders|workspaces|browser|geo|home|boards|devices|phone|phone-link|awareness|notif-reader|clipboard-actions|skills|data|security|diagnostics|heard|tool-stats|world-feed|cockpit-link|cockpit-ui|usage-sharing|user-blocked|local-only|web-safety|addons|media|quick|app-control|doctor|notify|proactive|startup|ptt|ask-area|ask-cursor|ask-relay|cli-commands|weather|system|sidecars):/;
  for (const channel of WHILE_HELD) assert.doesNotMatch(channel, closed, channel);
  for (const channel of ['load-chats', 'save-chats', 'chats:delete', 'chats:rename', 'load-user-profile', 'save-user-profile', 'clipboard-read', 'clipboard-write',
    'desktop-screenshot', 'pick-and-read-files', 'open-external-link', 'get-info-panel-data', 'open-info-panel', 'jarvis-cloud-token', 'save-gemini-token', 'save-openrouter-token',
    'facelock:enroll', 'facelock:change-pin', 'facelock:disable', 'cloud-account:sign-out', 'cloud-account:upload-answer', 'problems:list', 'problems:save', 'cards:show',
    'voice-beta:start', 'voice-beta:live', 'voice-beta:save-config', 'voice-beta:get-config', 'voice-beta:work-task', 'meeting:start', 'teach:start', 'gesture:start', 'gesture:hud',
    'presence:set-prefs', 'presence:go-desktop', 'visual-hub-capture', 'visual-hub-capture-page', 'send-notification', 'access-check', 'payment-claim-submit']) {
    assert.equal(WHILE_HELD.has(channel), false, channel);
  }
  // Of the conversation only "stop" is open.
  for (const channel of WHILE_HELD) if (channel.startsWith('voice-beta:')) assert.match(channel, /(hangup|-stop)$/, channel);
});

test('what the lock screen and the sign-in screen call is on the list', () => {
  const calls = (file) => [...read(...file).matchAll(/invoke(?:\s+as\s+[^)]*\))?\)?\(\s*'([a-z0-9:_-]+)'/g)].map((m) => m[1]);
  const lockScreen = [...calls(['src', 'renderer', 'features', 'facelock', 'LockScreen.tsx']), ...calls(['src', 'renderer', 'features', 'facelock', 'FaceUnlock.tsx']), ...calls(['src', 'renderer', 'features', 'facelock', 'useFaceLock.ts'])];
  const signIn = [...calls(['src', 'renderer', 'features', 'signin', 'AccountGate.tsx']), ...calls(['src', 'renderer', 'features', 'signin', 'SignInScreen.tsx'])];
  assert.ok(lockScreen.includes('facelock:verify-pin') && lockScreen.includes('facelock:verify-face') && lockScreen.includes('facelock:status'));
  assert.ok(signIn.includes('cloud-account:status') && signIn.includes('cloud-account:google'));
  for (const channel of [...lockScreen, ...signIn]) assert.ok(WHILE_HELD.has(channel), `${channel} answers while held`);
  // SignInScreen picks sign-in or sign-up by a variable.
  assert.match(read('src', 'renderer', 'features', 'signin', 'SignInScreen.tsx'), /'cloud-account:sign-in'|cloud-account:sign-up/);
});

test('main.js puts the gate on ipcMain before any handler registers, with Face Lock and sign-in behind it', () => {
  const main = require('./_main-source').mainSource();
  const gate = main.indexOf("require('./services/ipc-sender-gate').installSenderGate(");
  assert.ok(gate > 0, 'the sender gate is installed');
  const firstHandler = main.search(/\n\s*(?:ipcMain\.handle|handle)\(\s*'/);
  assert.ok(firstHandler < 0 || gate < firstHandler, 'before the first handler');
  assert.ok(gate < main.indexOf('registerDomainHandlers('), 'before the domain handlers');
  const block = main.slice(main.indexOf('const heldGate ='), gate + 400);
  assert.match(block, /isLocked: \(\) => Boolean\(services\.faceLock\?\.isLocked\?\.\(\)\)/);
  assert.match(block, /heldWhileSignedOut\(services\.account\?\.status\?\.\(\)\)/);
  assert.match(block, /held: \(channel\) => heldGate\.check\(channel\)/);
  assert.match(block, /rules: \[peopleRefusal\]/);
  // Nothing else wraps or replaces ipcMain's registration after it.
  assert.equal((main.match(/ipcMain\.handle\s*=/g) || []).length, 0);
  assert.equal((main.match(/ipcMain\.on\s*=/g) || []).length, 0);
});

test('behind the lock screen of a signed-in account nobody signs in as another; signed out, the sign-in screen works, also when locked too', () => {
  const at = { locked: true, signedOut: false };
  const gate = createHeldGate({ isLocked: () => at.locked, isSignedOut: () => at.signedOut });
  for (const channel of ['cloud-account:sign-in', 'cloud-account:sign-up', 'cloud-account:google']) assert.equal(gate.check(channel).code, 'locked', channel);
  assert.equal(gate.check('cloud-account:status'), null);
  assert.equal(gate.check('facelock:verify-pin'), null);
  at.signedOut = true;
  for (const channel of ['cloud-account:sign-in', 'cloud-account:sign-up', 'cloud-account:google']) assert.equal(gate.check(channel), null, channel);
  Object.assign(at, { locked: false, signedOut: false });
  assert.equal(gate.check('cloud-account:sign-in'), null, 'open app: Settings may still switch account');
});
