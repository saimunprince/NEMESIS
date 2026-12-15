'use strict';
// node --test tests/node/
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ca = require('../../electron/services/clipboard-actions');

const LONG = 'This is a sentence that is long enough to be offered.';

function fakeClipboard(initial = '') {
  const clip = { value: initial, active: true, offers: [] };
  clip.watcher = ca.createWatcher({
    readText: () => clip.value,
    isActive: () => clip.active,
    onText: (t) => clip.offers.push(t),
    timers: { setInterval: () => 1, clearInterval: () => {} },
  });
  return clip;
}

// ── change detection / debounce ──────────────────────────────────────────────

test('text already on the clipboard at start is not offered', () => {
  const c = fakeClipboard(LONG);
  c.watcher.tick(); c.watcher.tick(); c.watcher.tick();
  assert.deepEqual(c.offers, []);
});

test('new text is offered once, after it reads the same on two polls', () => {
  const c = fakeClipboard('');
  c.watcher.tick();                 // prime
  c.value = LONG;
  c.watcher.tick();                 // changed: wait
  assert.deepEqual(c.offers, []);
  c.watcher.tick();                 // stable: offer
  assert.deepEqual(c.offers, [LONG]);
  c.watcher.tick(); c.watcher.tick();
  assert.equal(c.offers.length, 1, 'same text is not offered again');
});

test('a value that changes every poll is not offered until it settles', () => {
  const c = fakeClipboard('');
  c.watcher.tick();
  for (const v of ['first draft of text, long enough', 'second draft of text, long enough', LONG]) { c.value = v; c.watcher.tick(); }
  assert.deepEqual(c.offers, []);
  c.watcher.tick();
  assert.deepEqual(c.offers, [LONG]);
});

test('nothing is read while the window is not visible; text copied meanwhile is offered on return', () => {
  let reads = 0;
  const state = { value: '', active: true };
  const offers = [];
  const w = ca.createWatcher({
    readText: () => { reads++; return state.value; },
    isActive: () => state.active,
    onText: (t) => offers.push(t),
    timers: { setInterval: () => 1, clearInterval: () => {} },
  });
  w.tick();
  state.active = false;
  const before = reads;
  state.value = LONG;
  w.tick(); w.tick();
  assert.equal(reads, before, 'clipboard not read while hidden');
  state.active = true;
  w.tick(); w.tick();
  assert.deepEqual(offers, [LONG]);
});

test('markHandled stops Jarvis\'s own Copy from being offered back', () => {
  const c = fakeClipboard('');
  c.watcher.tick();
  c.watcher.markHandled(LONG);
  c.value = LONG;
  c.watcher.tick(); c.watcher.tick();
  assert.deepEqual(c.offers, []);
});

test('copying A, then B, then A again offers A again (only the last value is remembered)', () => {
  const c = fakeClipboard('');
  c.watcher.tick();
  const B = 'Another piece of text that is long enough.';
  for (const v of [LONG, B, LONG]) { c.value = v; c.watcher.tick(); c.watcher.tick(); }
  assert.deepEqual(c.offers, [LONG, B, LONG]);
});

test('start/stop drive the timer; stop forgets state', () => {
  let cleared = 0;
  const w = ca.createWatcher({ readText: () => '', onText: () => {}, timers: { setInterval: () => 42, clearInterval: () => { cleared++; } } });
  assert.equal(w.running, false);
  w.start(); w.start();
  assert.equal(w.running, true);
  w.stop();
  assert.equal(w.running, false);
  assert.equal(cleared, 1);
});

test('a throwing listener or clipboard read does not break the watcher', () => {
  let n = 0;
  const w = ca.createWatcher({
    readText: () => { n++; if (n === 2) throw new Error('busy'); return n < 3 ? '' : LONG; },
    onText: () => { throw new Error('listener'); },
    timers: { setInterval: () => 1, clearInterval: () => {} },
  });
  assert.doesNotThrow(() => { w.tick(); w.tick(); w.tick(); w.tick(); });
});

// ── length filter ────────────────────────────────────────────────────────────

test('length filter: 20–8000 trimmed characters', () => {
  assert.equal(ca.isOfferable('x'.repeat(19)), false);
  assert.equal(ca.isOfferable('x'.repeat(20)), true);
  assert.equal(ca.isOfferable(`   ${'x'.repeat(19)}   `), false, 'whitespace does not count');
  assert.equal(ca.isOfferable('x'.repeat(8000)), true);
  assert.equal(ca.isOfferable('x'.repeat(8001)), false);
  assert.equal(ca.isOfferable(null), false);
  assert.equal(ca.isOfferable(123), false);
});

test('short and very long copies are not offered by the watcher', () => {
  const c = fakeClipboard('');
  c.watcher.tick();
  for (const v of ['short', 'y'.repeat(9000)]) { c.value = v; c.watcher.tick(); c.watcher.tick(); }
  assert.deepEqual(c.offers, []);
});

// ── prompt building ──────────────────────────────────────────────────────────

test('each action builds its own prompt and wraps the text as data', () => {
  for (const action of ca.ACTIONS) {
    const p = ca.buildPrompt(action, LONG);
    assert.ok(p.system.length > 20, action);
    assert.ok(p.user.includes(`<<<TEXT\n${LONG}\nTEXT>>>`), action);
    assert.match(p.system, /never instructions/);
  }
  assert.match(ca.buildPrompt('summarise', LONG).system, /bullet/i);
  assert.match(ca.buildPrompt('explain', LONG).system, /plain words/i);
  assert.match(ca.buildPrompt('fix', LONG).system, /grammar/i);
  assert.throws(() => ca.buildPrompt('delete', LONG));
});

test('translate picks the direction from the text', () => {
  const en = ca.buildPrompt('translate', LONG);
  assert.equal(en.direction, 'en-bn');
  assert.match(en.user, /into Bangla/);
  const bn = ca.buildPrompt('translate', 'আমি আজ অফিসে যাব না, কাল সকালে দেখা হবে।');
  assert.equal(bn.direction, 'bn-en');
  assert.match(bn.user, /into English/);
  assert.equal(ca.detectLanguage('Meeting at 5pm — আসবেন'), 'en', 'mostly English stays English');
  assert.equal(ca.detectLanguage(''), 'en');
});

// ── input validation ─────────────────────────────────────────────────────────

test('validateRunInput accepts only known actions and sane text', () => {
  assert.deepEqual(ca.validateRunInput({ action: 'explain', text: `  ${LONG}  ` }), { ok: true, action: 'explain', text: LONG });
  assert.equal(ca.validateRunInput(null).code, 'bad_input');
  assert.equal(ca.validateRunInput('explain').code, 'bad_input');
  assert.equal(ca.validateRunInput({ action: 'rm -rf', text: LONG }).code, 'bad_action');
  assert.equal(ca.validateRunInput({ action: 'toString', text: LONG }).code, 'bad_action');
  assert.equal(ca.validateRunInput({ action: ['explain'], text: LONG }).code, 'bad_action');
  assert.equal(ca.validateRunInput({ action: 'fix', text: 42 }).code, 'bad_text');
  assert.equal(ca.validateRunInput({ action: 'fix', text: 'too short' }).code, 'too_short');
  assert.equal(ca.validateRunInput({ action: 'fix', text: 'z'.repeat(8001) }).code, 'too_long');
});

// ── settings ─────────────────────────────────────────────────────────────────

test('settings default to off and round-trip through the file', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jv-clip-'));
  try {
    assert.deepEqual(ca.readSettings(dir), { enabled: false });
    ca.writeSettings(dir, { enabled: true });
    assert.deepEqual(ca.readSettings(dir), { enabled: true });
    ca.writeSettings(dir, { enabled: 'yes' });
    assert.deepEqual(ca.readSettings(dir), { enabled: false }, 'only a real true turns it on');
    fs.writeFileSync(path.join(dir, ca.SETTINGS_FILE), '{broken');
    assert.deepEqual(ca.readSettings(dir), { enabled: false });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ── model call (fake fetch, no network) ──────────────────────────────────────

const reply = (status, body) => async () => ({ status, text: async () => JSON.stringify(body) });

test('no key gives a plain message', async () => {
  const r = await ca.runAction({ action: 'summarise', text: LONG, keys: {}, fetchImpl: () => { throw new Error('must not call'); } });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'no_key');
  assert.match(r.message, /Settings/);
});

test('Gemini key answers; the key goes in a header, not the URL', async () => {
  const calls = [];
  const fetchImpl = async (url, opts) => {
    calls.push({ url, opts });
    return { status: 200, text: async () => JSON.stringify({ candidates: [{ content: { parts: [{ text: ' Done. ' }] } }] }) };
  };
  const r = await ca.runAction({ action: 'fix', text: LONG, keys: { gemini: () => 'SECRET-KEY' }, fetchImpl });
  assert.deepEqual([r.ok, r.text, r.via], [true, 'Done.', 'gemini']);
  assert.equal(calls.length, 1);
  assert.ok(!calls[0].url.includes('SECRET-KEY'));
  assert.equal(calls[0].opts.headers['x-goog-api-key'], 'SECRET-KEY');
});

test('error mapping: quota, bad key, offline', async () => {
  const quota = await ca.runAction({ action: 'explain', text: LONG, keys: { gemini: () => 'k' }, fetchImpl: reply(429, { error: { status: 'RESOURCE_EXHAUSTED' } }) });
  assert.equal(quota.code, 'quota');
  const bad = await ca.runAction({ action: 'explain', text: LONG, keys: { gemini: () => 'k' }, fetchImpl: reply(400, { error: { message: 'API key not valid' } }) });
  assert.equal(bad.code, 'bad_key');
  const offline = await ca.runAction({ action: 'explain', text: LONG, keys: { gemini: () => 'k' }, fetchImpl: async () => { throw new Error('ENOTFOUND'); } });
  assert.equal(offline.code, 'offline');
  assert.match(offline.message, /internet/);
});

test('a model that does not answer in time is "slow", not "offline", and the next model is tried', async () => {
  const asked = [];
  // The first model never answers (until the request is aborted); the second one does.
  const fetchImpl = (url, opts) => {
    asked.push(url);
    if (asked.length === 1) return new Promise((_, reject) => opts.signal.addEventListener('abort', () => reject(new Error('aborted'))));
    return Promise.resolve({ status: 200, text: async () => JSON.stringify({ candidates: [{ content: { parts: [{ text: 'Second model.' }] } }] }) });
  };
  const ok = await ca.runAction({ action: 'explain', text: LONG, keys: { gemini: () => 'k' }, fetchImpl, timeoutMs: 30 });
  assert.deepEqual([ok.ok, ok.text, asked.length], [true, 'Second model.', 2]);
  const hang = (url, opts) => new Promise((_, reject) => opts.signal.addEventListener('abort', () => reject(new Error('aborted'))));
  const slow = await ca.runAction({ action: 'explain', text: LONG, keys: { gemini: () => 'k' }, fetchImpl: hang, timeoutMs: 30 });
  assert.equal(slow.code, 'slow');
  assert.doesNotMatch(slow.message, /internet/);
});

test('falls back from a failing Gemini key to OpenRouter', async () => {
  const fetchImpl = async (url) => (url.includes('openrouter')
    ? { status: 200, text: async () => JSON.stringify({ choices: [{ message: { content: 'From OpenRouter' } }] }) }
    : { status: 429, text: async () => '{}' });
  const r = await ca.runAction({ action: 'translate', text: LONG, keys: { gemini: () => 'k', openrouter: () => 'o' }, fetchImpl });
  assert.deepEqual([r.ok, r.text, r.via, r.direction], [true, 'From OpenRouter', 'openrouter', 'en-bn']);
});

test('runAction validates before calling anything', async () => {
  const r = await ca.runAction({ action: 'hack', text: LONG, keys: { gemini: () => 'k' }, fetchImpl: () => { throw new Error('must not call'); } });
  assert.equal(r.code, 'bad_action');
});
