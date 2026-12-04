'use strict';
// Round 10: idle cost of the boot screen and the menu's flowing lights (dist/index.html,
// dist/jv-home.*), chat message actions (dist/jv-polish.*), rounded Visual Hub library chips.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const home = require('../../dist/jv-home.js');
const polish = require('../../dist/jv-polish.js');

const DIST = path.join(__dirname, '..', '..', 'dist');
const read = (f) => fs.readFileSync(path.join(DIST, f), 'utf8');

test('boot screen: its styles cannot reach the home screen and leave with it', () => {
  const html = read('index.html');
  const css = (/<style id="jv-boot-css">([\s\S]*?)<\/style>/.exec(html) || [])[1];
  assert.ok(css, 'the boot <style> has the id jv-boot-css');
  // Every rule that names a class the home layer also uses is scoped to #jv-boot.
  for (const name of ['jv-grid', 'jv-bg']) {
    assert.ok(!new RegExp(`(^\\s*|[,}]\\s*)\\.${name}\\{`, 'm').test(css), `.${name} is scoped to #jv-boot`);
    assert.match(css, new RegExp(`#jv-boot \\.${name}\\{`));
  }
  // finish() takes the boot layer and its styles away.
  assert.match(html, /getElementById\('jv-boot-css'\)/);
  // Nothing in our home layer uses another boot class name.
  const ours = read('jv-home.js') + read('jv-home.css') + read('jv-polish.js') + read('jv-polish.css');
  const bootClasses = new Set((css.match(/\.jv-[a-z-]+/g) || []).map((c) => c.slice(1)));
  for (const name of bootClasses) {
    if (['jv-grid', 'jv-bg', 'jv-out'].includes(name)) continue; // scoped above / boot-only state
    assert.ok(!new RegExp(`['". ]${name}\\b`).test(ours.replace(/#jv-bg/g, '')), `${name} is used outside the boot screen`);
  }
});

test('stillState: lights stand still when hidden, covered, unfocused or idle and quiet', () => {
  const base = { hidden: false, covered: false, focused: true, idleMs: 0, talking: false };
  assert.strictEqual(home.stillState(base), false);
  assert.strictEqual(home.stillState({ ...base, hidden: true }), true);
  assert.strictEqual(home.stillState({ ...base, covered: true }), true);
  assert.strictEqual(home.stillState({ ...base, focused: false }), true);
  assert.strictEqual(home.stillState({ ...base, idleMs: home.STILL_IDLE_MS }), true);
  assert.strictEqual(home.stillState({ ...base, idleMs: home.STILL_IDLE_MS - 1 }), false);
  assert.strictEqual(home.stillState({ ...base, idleMs: home.STILL_IDLE_MS * 4, talking: true }), false);
  assert.strictEqual(home.stillState({ ...base, covered: true, talking: true }), true);
});

test('home css: flowing lights pause on jv-still, window glass drops on jv-covered', () => {
  const css = read('jv-home.css');
  assert.match(css, /html\.jv-still svg\[style\*="tc-flow-"\][^{]*\{[^}]*animation-play-state:\s*paused\s*!important/);
  assert.match(css, /html\.jv-covered \[data-jv-win\][^{]*\{[^}]*backdrop-filter:\s*none\s*!important/);
});

test('lastUserText: the last shown user message from the saved chat', () => {
  assert.strictEqual(polish.lastUserText([
    { role: 'user', text: 'first' },
    { role: 'assistant', text: 'a' },
    { role: 'user', text: '  **second**  ' },
    { role: 'user', text: 'hidden', isHidden: true },
    { role: 'assistant', text: 'b' },
  ]), '**second**');
  assert.strictEqual(polish.lastUserText([{ role: 'assistant', text: 'x' }]), '');
  assert.strictEqual(polish.lastUserText(null), '');
  assert.strictEqual(polish.lastUserText([{ role: 'user', text: '[SYSTEM_DATA_LOAD] x' }, { role: 'user', text: 'ok' }]), 'ok');
  assert.strictEqual(polish.lastUserText([{ role: 'user', text: 'ok' }, { role: 'user', text: '[Attached file] x' }]), 'ok');
});

test('retryText: the saved words when they match the bubble, else the bubble', () => {
  assert.strictEqual(polish.retryText('make it bold', '**make** it bold'), '**make** it bold');
  assert.strictEqual(polish.retryText('what is the time', 'something else entirely'), 'what is the time');
  assert.strictEqual(polish.retryText('  hi  ', ''), 'hi');
  assert.strictEqual(polish.retryText('', ''), '');
});

test('polish css: message actions and library chips are rounded, no square focus ring', () => {
  const css = read('jv-polish.css');
  assert.match(css, /\.jv-msg-acts button\s*\{[^}]*border-radius:\s*999px/);
  assert.match(css, /\.jv-msg-acts button:focus-visible\s*\{[^}]*outline:\s*none/);
  assert.match(css, /\.vhub-chip\s*\{[^}]*border-radius:\s*999px/);
});

test('cardBangla: what the cards say after an action', () => {
  assert.strictEqual(polish.cardBangla('Signing in…'), 'সাইন ইন হচ্ছে…');
  assert.strictEqual(polish.cardBangla('Creating your account…'), 'আপনার অ্যাকাউন্ট খোলা হচ্ছে…');
  assert.strictEqual(polish.cardBangla('Could not save (disk full).'), 'সেভ হয়নি (disk full)।');
  assert.strictEqual(polish.cardBangla('Could not switch: no window'), 'বদলানো গেল না: no window');
  assert.match(polish.cardBangla('That is not a plain server address (like http://192.168.1.20:11434).'), /^এটা সাধারণ সার্ভার ঠিকানা নয়/);
});

test('diagnosticsOutcome: Saved, back to normal on cancel, else failed', () => {
  assert.deepStrictEqual(polish.diagnosticsOutcome({ ok: true, path: 'x' }), { text: 'Saved', ok: true });
  assert.deepStrictEqual(polish.diagnosticsOutcome({ ok: false, code: 'canceled' }), { text: '', ok: false });
  assert.deepStrictEqual(polish.diagnosticsOutcome({ ok: false, code: 'write_failed' }), { text: 'Export failed', ok: false });
  assert.deepStrictEqual(polish.diagnosticsOutcome(null), { text: 'Export failed', ok: false });
  assert.match(polish.DIAG_TIP, /Keys, emails, phone numbers and personal folders are removed/);
  assert.match(read('jv-polish.css'), /#jv-diag\s*\{[^}]*border-radius:\s*999px/);
});
