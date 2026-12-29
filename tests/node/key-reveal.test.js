'use strict';
// "Show saved key" (electron/services/key-reveal.js + main/ipc/key-reveal-handlers.js).
// The clipboard and the timers are fakes; the security log is a real one in a temp folder.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createKeyReveal, CLIPBOARD_CLEAR_MS } = require('../../electron/services/key-reveal');
const { registerKeyReveal, confirmOptions } = require('../../electron/main/ipc/key-reveal-handlers');
const assistantName = require('../../electron/services/assistant-name');
const { createSecurityLog } = require('../../electron/services/security-log');

const KEY = 'AIzaSyD-abcdefghijklmnopqrstuvwxyz012345';

function fakeClipboard(initial = '') {
  const c = { text: initial, writes: [] };
  c.readText = async () => c.text;
  c.writeText = async (t) => { c.text = String(t); c.writes.push(String(t)); };
  return c;
}

function fakeTimers() {
  const list = [];
  return {
    list,
    setTimeout: (fn, ms) => { const t = { fn, ms, cleared: false }; list.push(t); return t; },
    clearTimeout: (t) => { if (t) t.cleared = true; },
    async fire() { for (const t of list.splice(0)) if (!t.cleared) await t.fn(); await new Promise((r) => setImmediate(r)); },
  };
}

/** A stand-in for Electron's dialog: answers with `response` (0 = yes, 1 = Cancel) and keeps what it was asked. */
function fakeDialog(response = 0) {
  const d = { response, asked: [] };
  d.showMessageBox = async (win, options) => { d.asked.push({ win, options }); return { response: d.response }; };
  return d;
}

function setup({ locked = false, keys = { gemini: KEY }, yes = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'keyrev-'));
  const log = createSecurityLog({ dir, asDefault: false });
  const state = { locked, yes, asked: [] };
  const clipboard = fakeClipboard('something else');
  const timers = fakeTimers();
  const warned = [];
  const reveal = createKeyReveal({
    readSavedKey: (slot) => keys[slot] || '',
    isLocked: () => state.locked,
    confirm: async (ask) => { state.asked.push(ask); return state.yes; },
    getSecurityLog: () => log,
    clipboard,
    timers,
    log: { warn: (...a) => warned.push(a.join(' ')) },
  });
  const raw = () => fs.readFileSync(path.join(dir, 'security.log'), 'utf8');
  return { reveal, log, state, clipboard, timers, raw, dir, warned };
}

test('show: the key only with confirmed true, for a known slot that has one', async () => {
  const s = setup();
  assert.equal((await s.reveal.show({ slot: 'gemini' })).code, 'not_confirmed');
  assert.equal((await s.reveal.show({ slot: 'gemini', confirmed: 'yes' })).code, 'not_confirmed');
  assert.equal((await s.reveal.show({ slot: 'openai', confirmed: true })).code, 'bad_request');
  assert.equal((await s.reveal.show({ slot: '__proto__', confirmed: true })).code, 'bad_request');
  assert.equal((await s.reveal.show(null)).code, 'bad_request');
  assert.equal((await s.reveal.show({ slot: 'groq', confirmed: true })).code, 'not_set');
  assert.deepEqual(await s.reveal.show({ slot: 'gemini', confirmed: true }), { ok: true, key: KEY });
  // Main's question is asked only for a request that passed every other check.
  assert.deepEqual(s.state.asked, [{ slot: 'gemini', action: 'show' }]);
});

test('show: refused while locked (Face Lock on or signed out), nothing logged', async () => {
  const s = setup({ locked: true });
  const r = await s.reveal.show({ slot: 'gemini', confirmed: true });
  assert.equal(r.ok, false);
  assert.equal(s.state.asked.length, 0);
  assert.equal(r.code, 'locked');
  assert.equal('key' in r, false);
  assert.equal(s.log.recent(5).length, 0);
});

test('a broken lock check counts as locked', async () => {
  const reveal = createKeyReveal({ readSavedKey: () => KEY, isLocked: () => { throw new Error('x'); }, confirm: async () => true });
  assert.equal((await reveal.show({ slot: 'gemini', confirmed: true })).code, 'locked');
});

test('show and copy write key_viewed with slot and action, never the key', async () => {
  const s = setup();
  await s.reveal.show({ slot: 'gemini', confirmed: true });
  await s.reveal.copy({ slot: 'gemini', confirmed: true });
  const entries = s.log.recent(5);
  assert.equal(entries.length, 2);
  assert.deepEqual(new Set(entries.map((e) => e.action)), new Set(['show', 'copy']));
  for (const e of entries) { assert.equal(e.kind, 'key_viewed'); assert.equal(e.slot, 'gemini'); assert.equal(e.unknownKind, undefined); }
  assert.equal(s.raw().includes(KEY), false);
  assert.equal(s.raw().includes('AIzaSy'), false);
});

test('copy: main writes the clipboard, the answer has no key, and it is emptied 30 s later', async () => {
  const s = setup();
  const r = await s.reveal.copy({ slot: 'gemini', confirmed: true });
  assert.deepEqual(r, { ok: true, clearsInMs: CLIPBOARD_CLEAR_MS });
  assert.equal(CLIPBOARD_CLEAR_MS, 30_000);
  assert.equal(s.clipboard.text, KEY);
  assert.equal(s.timers.list[0].ms, 30_000);
  await s.timers.fire();
  assert.equal(s.clipboard.text, '');
});

test('copy: something the user copied meanwhile is left alone', async () => {
  const s = setup();
  await s.reveal.copy({ slot: 'gemini', confirmed: true });
  s.clipboard.text = 'my own text';
  await s.timers.fire();
  assert.equal(s.clipboard.text, 'my own text');
});

test('copy: a second copy replaces the first timer; clearNow empties at once', async () => {
  const s = setup({ keys: { gemini: KEY, groq: 'gsk_0123456789abcdefghijkl' } });
  await s.reveal.copy({ slot: 'gemini', confirmed: true });
  await s.reveal.copy({ slot: 'groq', confirmed: true });
  assert.equal(s.timers.list[0].cleared, true);
  await s.reveal.clearNow();
  assert.equal(s.clipboard.text, '');
  await s.reveal.clearNow(); // nothing pending: no-op
});

test('copy: refused unconfirmed or locked; locked during the write empties the clipboard', async () => {
  const s = setup();
  assert.equal((await s.reveal.copy({ slot: 'gemini' })).code, 'not_confirmed');
  assert.equal(s.clipboard.writes.length, 0);
  s.state.locked = true;
  assert.equal((await s.reveal.copy({ slot: 'gemini', confirmed: true })).code, 'locked');
  assert.equal(s.clipboard.writes.length, 0);
  s.state.locked = false;
  const orig = s.clipboard.writeText;
  s.clipboard.writeText = async (t) => { await orig(t); s.state.locked = true; };
  assert.equal((await s.reveal.copy({ slot: 'gemini', confirmed: true })).code, 'locked');
  assert.equal(s.clipboard.text, '');
});

test('copy: no clipboard or a failing one is a plain failure, never a throw or a logged key', async () => {
  const none = createKeyReveal({ readSavedKey: () => KEY, isLocked: () => false, confirm: async () => true });
  assert.equal((await none.copy({ slot: 'gemini', confirmed: true })).code, 'unavailable');
  const s = setup();
  s.clipboard.writeText = async () => { throw new Error(`boom ${KEY}`.replace(KEY, 'x')); };
  assert.equal((await s.reveal.copy({ slot: 'gemini', confirmed: true })).code, 'failed');
  assert.equal(s.warned.join('\n').includes(KEY), false);
});

test('handlers: two channels, bad input refused, the reveal object returned', async () => {
  const handlers = new Map();
  const ipcMain = { handle: (ch, fn) => handlers.set(ch, fn) };
  const clipboard = fakeClipboard();
  const timers = fakeTimers();
  let locked = false;
  const dialog = fakeDialog(0);
  const win = { isDestroyed: () => false };
  const reveal = registerKeyReveal({ getVoiceBeta: () => ({ savedKey: (n) => (n === 'anthropic' ? 'sk-ant-api03-abcdefghijklmnop' : '') }), isLocked: () => locked, getSecurityLog: () => null, ipcMain, clipboard, timers, dialog, getWindow: () => win });
  assert.deepEqual([...handlers.keys()], ['keys:show-saved', 'keys:copy-saved']);
  const call = (ch, arg) => handlers.get(ch)({}, arg);
  assert.equal((await call('keys:show-saved', 'gemini')).code, 'bad_request');
  assert.deepEqual(await call('keys:show-saved', { slot: 'anthropic', confirmed: true }), { ok: true, key: 'sk-ant-api03-abcdefghijklmnop' });
  assert.equal((await call('keys:copy-saved', { slot: 'anthropic', confirmed: true })).ok, true);
  assert.equal(clipboard.text, 'sk-ant-api03-abcdefghijklmnop');
  locked = true;
  assert.equal((await call('keys:show-saved', { slot: 'anthropic', confirmed: true })).code, 'locked');
  assert.equal(typeof reveal.clearNow, 'function');
  // No voice manager yet: nothing saved.
  const h2 = new Map();
  registerKeyReveal({ getVoiceBeta: () => null, isLocked: () => false, ipcMain: { handle: (c, f) => h2.set(c, f) }, clipboard, timers, dialog, getWindow: () => win });
  assert.equal((await h2.get('keys:show-saved')({}, { slot: 'gemini', confirmed: true })).code, 'not_set');
});

test('VoiceBetaManager.savedKey: the key each Settings row stands for', () => {
  const { VoiceBetaManager } = require('../../electron/services/voice-beta-manager');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'keyrev-vb-'));
  let appKey = 'AIzaFAKEapp00000000000000000000000000000';
  const mgr = new VoiceBetaManager({ userDataDir: dir, getAppGeminiKey: () => appKey });
  try {
    assert.equal(mgr.saveConfig({ mode: 'custom', provider: 'anthropic', keys: { anthropic: 'sk-ant-fake-123456789', geminiBackup: 'AIzaFAKEspare1111111111111111111111111', gemini: 'AIzaFAKEbeta2222222222222222222222222' } }).ok, true);
    assert.equal(mgr.savedKey('anthropic'), 'sk-ant-fake-123456789');
    assert.equal(mgr.savedKey('geminiBackup'), 'AIzaFAKEspare1111111111111111111111111');
    assert.equal(mgr.savedKey('gemini'), appKey, 'the app key wins, as in getConfig');
    appKey = '';
    assert.equal(mgr.savedKey('gemini'), 'AIzaFAKEbeta2222222222222222222222222');
    assert.equal(mgr.savedKey('groq'), '');
    assert.equal(mgr.savedKey('openai'), '');
    assert.equal(mgr.savedKey('__proto__'), '');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ─── SEC-09: the page's `confirmed: true` is not the yes; main asks in a native dialog ───────────

function handlerSetup({ response = 0, window: win = { isDestroyed: () => false }, language, dialog, locked = () => false } = {}) {
  const handlers = new Map();
  const box = dialog === undefined ? fakeDialog(response) : dialog;
  const clipboard = fakeClipboard('mine');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'keyrev-'));
  const log = createSecurityLog({ dir, asDefault: false });
  registerKeyReveal({
    getVoiceBeta: () => ({ savedKey: (n) => (n === 'gemini' ? KEY : '') }),
    isLocked: locked, getSecurityLog: () => log, ipcMain: { handle: (ch, fn) => handlers.set(ch, fn) },
    clipboard, timers: fakeTimers(), dialog: box, getWindow: () => win, getLanguage: () => language, log: { warn() {} },
  });
  const call = (ch, arg) => handlers.get(ch)({}, arg);
  return { call, dialog: box, clipboard, log, win };
}

test('SEC-09 show: a page that sends confirmed true gets no key when the native dialog is answered No', async () => {
  const s = handlerSetup({ response: 1 });
  const r = await s.call('keys:show-saved', { slot: 'gemini', confirmed: true });
  assert.deepEqual({ ok: r.ok, code: r.code }, { ok: false, code: 'not_confirmed' });
  assert.equal(JSON.stringify(r).includes(KEY), false);
  assert.equal(s.dialog.asked.length, 1);
  assert.equal(s.dialog.asked[0].win, s.win, 'asked on the main window');
  assert.equal(s.log.recent(5).length, 0, 'nothing was viewed');
});

test('SEC-09 copy: nothing reaches the clipboard when the native dialog is answered No', async () => {
  const s = handlerSetup({ response: 1 });
  const r = await s.call('keys:copy-saved', { slot: 'gemini', confirmed: true });
  assert.equal(r.code, 'not_confirmed');
  assert.equal(s.clipboard.text, 'mine');
  assert.equal(s.clipboard.writes.length, 0);
  assert.equal(s.dialog.asked.length, 1);
});

test('SEC-09: a yes in the native dialog shows and copies; Cancel is the default and the Esc button', async () => {
  const s = handlerSetup({ response: 0 });
  assert.deepEqual(await s.call('keys:show-saved', { slot: 'gemini', confirmed: true }), { ok: true, key: KEY });
  assert.equal((await s.call('keys:copy-saved', { slot: 'gemini', confirmed: true })).ok, true);
  assert.equal(s.clipboard.text, KEY);
  assert.equal(s.dialog.asked.length, 2);
  for (const { options } of s.dialog.asked) {
    assert.equal(options.buttons.length, 2);
    assert.equal(options.defaultId, 1);
    assert.equal(options.cancelId, 1);
    assert.equal(JSON.stringify(options).includes(KEY), false, 'the question never holds the key');
  }
});

test('SEC-09: no dialog, no main window, a destroyed window or a failing dialog all mean no', async () => {
  const ask = { slot: 'gemini', confirmed: true };
  assert.equal((await handlerSetup({ dialog: null }).call('keys:show-saved', ask)).code, 'not_confirmed');
  const none = handlerSetup({ window: null });
  assert.equal((await none.call('keys:show-saved', ask)).code, 'not_confirmed');
  assert.equal(none.dialog.asked.length, 0);
  const gone = handlerSetup({ window: { isDestroyed: () => true } });
  assert.equal((await gone.call('keys:copy-saved', ask)).code, 'not_confirmed');
  assert.equal(gone.clipboard.writes.length, 0);
  const broken = handlerSetup({ dialog: { showMessageBox: async () => { throw new Error('boom'); } } });
  assert.equal((await broken.call('keys:show-saved', ask)).code, 'not_confirmed');
  const odd = handlerSetup({ dialog: { showMessageBox: async () => ({ response: '0' }) } });
  assert.equal((await odd.call('keys:show-saved', ask)).code, 'not_confirmed');
});

test('SEC-09: the dialog is not asked for a bad, unconfirmed, locked or empty request', async () => {
  const s = handlerSetup();
  assert.equal((await s.call('keys:show-saved', { slot: 'gemini' })).code, 'not_confirmed');
  assert.equal((await s.call('keys:show-saved', { slot: 'nope', confirmed: true })).code, 'bad_request');
  assert.equal((await s.call('keys:show-saved', { slot: 'groq', confirmed: true })).code, 'not_set');
  assert.equal(s.dialog.asked.length, 0);
  const locked = handlerSetup({ locked: () => true });
  assert.equal((await locked.call('keys:show-saved', { slot: 'gemini', confirmed: true })).code, 'locked');
  assert.equal(locked.dialog.asked.length, 0);
});

test('SEC-09: locked while the dialog is open = no key, and only one question at a time', async () => {
  let locked = false;
  let release;
  const dialog = { asked: 0, showMessageBox: () => { dialog.asked += 1; return new Promise((r) => { release = r; }); } };
  const s = handlerSetup({ dialog, locked: () => locked });
  const first = s.call('keys:show-saved', { slot: 'gemini', confirmed: true });
  await new Promise((r) => setImmediate(r));
  // A second request while the question is open is refused, without a second dialog.
  assert.equal((await s.call('keys:copy-saved', { slot: 'gemini', confirmed: true })).code, 'not_confirmed');
  assert.equal(dialog.asked, 1);
  locked = true;
  release({ response: 0 });
  assert.equal((await first).code, 'locked');
  // The next question can be asked again.
  locked = false;
  const next = s.call('keys:show-saved', { slot: 'gemini', confirmed: true });
  await new Promise((r) => setImmediate(r));
  release({ response: 0 });
  assert.deepEqual(await next, { ok: true, key: KEY });
});

test('SEC-09: without a confirm function the service reveals nothing', async () => {
  const clipboard = fakeClipboard();
  const reveal = createKeyReveal({ readSavedKey: () => KEY, isLocked: () => false, clipboard });
  assert.equal((await reveal.show({ slot: 'gemini', confirmed: true })).code, 'not_confirmed');
  assert.equal((await reveal.copy({ slot: 'gemini', confirmed: true })).code, 'not_confirmed');
  assert.equal(clipboard.writes.length, 0);
  const truthy = createKeyReveal({ readSavedKey: () => KEY, isLocked: () => false, confirm: async () => 'yes' });
  assert.equal((await truthy.show({ slot: 'gemini', confirmed: true })).code, 'not_confirmed');
});

test('SEC-09: the question is in English and Bangla, names the slot, and carries the chosen name, never a literal one', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', '..', 'electron', 'main', 'ipc', 'key-reveal-handlers.js'), 'utf8');
  const words = src.slice(src.indexOf('const WORDS'), src.indexOf('function confirmOptions'));
  assert.equal(/Jarvis/.test(words), false, 'no literal name in the dialog strings');
  const en = confirmOptions({ slot: 'anthropic', action: 'show', language: 'en' });
  assert.match(en.message, /^Show the saved Anthropic key\?$/);
  assert.deepEqual(en.buttons, ['Show the key', 'Cancel']);
  const bn = confirmOptions({ slot: 'groq', action: 'copy', language: 'bn' });
  assert.match(bn.message, /Groq/);
  assert.match(bn.message + bn.detail + bn.buttons.join(''), /[\u0980-\u09FF]/);
  assert.equal(/[A-Za-z]{4,}/.test(bn.detail), false, 'the Bangla detail is in Bangla');
  for (const o of [en, bn]) assert.equal(/Jarvis/.test(o.message + o.detail + o.buttons.join('')), false);
  // The title is the assistant's name: the factory one, or the one the customer chose.
  assert.equal(en.title, assistantName.DEFAULT_NAME);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'keyrev-name-'));
  const store = assistantName.createAssistantName({ userDataDir: dir });
  try {
    assert.equal(store.set('Friday').ok, true);
    assert.equal(confirmOptions({ slot: 'gemini', action: 'show', language: 'en' }).title, 'Friday');
  } finally {
    store.set('');
  }
});

test('SEC-09: the question follows the language switch', async () => {
  const bn = handlerSetup({ language: 'bn' });
  await bn.call('keys:show-saved', { slot: 'gemini', confirmed: true });
  assert.match(bn.dialog.asked[0].options.message, /[\u0980-\u09FF]/);
  const auto = handlerSetup({ language: 'auto' });
  await auto.call('keys:show-saved', { slot: 'gemini', confirmed: true });
  assert.match(auto.dialog.asked[0].options.message, /^Show the saved Gemini key/);
});
