'use strict';
// "Show saved key" (electron/services/key-reveal.js + main/ipc/key-reveal-handlers.js).
// The clipboard and the timers are fakes; the security log is a real one in a temp folder.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createKeyReveal, CLIPBOARD_CLEAR_MS } = require('../../electron/services/key-reveal');
const { registerKeyReveal } = require('../../electron/main/ipc/key-reveal-handlers');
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

function setup({ locked = false, keys = { gemini: KEY } } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'keyrev-'));
  const log = createSecurityLog({ dir, asDefault: false });
  const state = { locked };
  const clipboard = fakeClipboard('something else');
  const timers = fakeTimers();
  const warned = [];
  const reveal = createKeyReveal({
    readSavedKey: (slot) => keys[slot] || '',
    isLocked: () => state.locked,
    getSecurityLog: () => log,
    clipboard,
    timers,
    log: { warn: (...a) => warned.push(a.join(' ')) },
  });
  const raw = () => fs.readFileSync(path.join(dir, 'security.log'), 'utf8');
  return { reveal, log, state, clipboard, timers, raw, dir, warned };
}

test('show: the key only with confirmed true, for a known slot that has one', () => {
  const s = setup();
  assert.equal(s.reveal.show({ slot: 'gemini' }).code, 'not_confirmed');
  assert.equal(s.reveal.show({ slot: 'gemini', confirmed: 'yes' }).code, 'not_confirmed');
  assert.equal(s.reveal.show({ slot: 'openai', confirmed: true }).code, 'bad_request');
  assert.equal(s.reveal.show({ slot: '__proto__', confirmed: true }).code, 'bad_request');
  assert.equal(s.reveal.show(null).code, 'bad_request');
  assert.equal(s.reveal.show({ slot: 'groq', confirmed: true }).code, 'not_set');
  assert.deepEqual(s.reveal.show({ slot: 'gemini', confirmed: true }), { ok: true, key: KEY });
});

test('show: refused while locked (Face Lock on or signed out), nothing logged', () => {
  const s = setup({ locked: true });
  const r = s.reveal.show({ slot: 'gemini', confirmed: true });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'locked');
  assert.equal('key' in r, false);
  assert.equal(s.log.recent(5).length, 0);
});

test('a broken lock check counts as locked', () => {
  const reveal = createKeyReveal({ readSavedKey: () => KEY, isLocked: () => { throw new Error('x'); } });
  assert.equal(reveal.show({ slot: 'gemini', confirmed: true }).code, 'locked');
});

test('show and copy write key_viewed with slot and action, never the key', async () => {
  const s = setup();
  s.reveal.show({ slot: 'gemini', confirmed: true });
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
  const none = createKeyReveal({ readSavedKey: () => KEY, isLocked: () => false });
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
  const reveal = registerKeyReveal({ getVoiceBeta: () => ({ savedKey: (n) => (n === 'anthropic' ? 'sk-ant-api03-abcdefghijklmnop' : '') }), isLocked: () => locked, getSecurityLog: () => null, ipcMain, clipboard, timers });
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
  registerKeyReveal({ getVoiceBeta: () => null, isLocked: () => false, ipcMain: { handle: (c, f) => h2.set(c, f) }, clipboard, timers });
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
