'use strict';
// Round 11: the Face Lock unlock screen (dist/jv-polish.* section Q, tools/patch-bundle.js dial
// rules) and Copy / Retry under Jarvis Voice replies drawn as steps (section N).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const polish = require('../../dist/jv-polish.js');

const ROOT = path.join(__dirname, '..', '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

test('status line: each lock-screen heading becomes one plain sentence', () => {
  const s = (headline, extra = {}) => polish.faceLockStatus({ headline, bn: false, ...extra });
  assert.deepStrictEqual(s('Awaiting operator', { left: 5, max: 5 }), { tone: 'live', text: 'Looking for your face…' });
  assert.deepStrictEqual(s('Hold steady'), { tone: 'live', text: 'Face found. Hold still.' });
  assert.deepStrictEqual(s('Blink to confirm').tone, 'live');
  assert.deepStrictEqual(s('Matching face print'), { tone: 'live', text: 'Checking…' });
  assert.deepStrictEqual(s('Reading  face print'), { tone: 'live', text: 'Checking…' }, 'spaces between the two words do not matter');
  assert.deepStrictEqual(s('Identity confirmed', { left: 2, max: 5 }), { tone: 'ok', text: 'Recognised. Unlocking…' }, 'no attempts once recognised');
  assert.deepStrictEqual(s('Optics offline').tone, 'warn');
  assert.strictEqual(s('Something new'), null, 'an unknown heading: no line at all');
  assert.strictEqual(s(''), null);
});

test('status line: attempts left after a miss, always when denied; lock-out says for how long', () => {
  const s = (headline, extra) => polish.faceLockStatus({ headline, bn: false, ...extra }).text;
  assert.strictEqual(s('Access denied', { left: 3, max: 5 }), 'Not recognised. 3 of 5 attempts left.');
  assert.strictEqual(s('Access denied', { left: 1, max: 5 }), 'Not recognised. 1 attempt left.');
  assert.strictEqual(s('Awaiting operator', { left: 4, max: 5 }), 'Looking for your face… 4 of 5 attempts left.');
  assert.strictEqual(s('Awaiting operator', { left: NaN, max: NaN }), 'Looking for your face…', 'no pips on screen: nothing about attempts');
  assert.strictEqual(s('Passcode override', { left: 2, max: 5 }), 'Unlocking with your passcode. 2 of 5 attempts left.');
  assert.strictEqual(s('Security hold', { left: 0, max: 5, hold: '04:59' }), 'Locked out. Try again in 04:59.');
  assert.strictEqual(s('Security hold', { left: 0, max: 5, hold: '' }), 'Locked out.', 'no timer read: no made-up time');
  assert.strictEqual(polish.faceLockStatus({ headline: 'Security hold', hold: '01:05', bn: true }).text, 'আপাতত বন্ধ। 01:05 পরে আবার চেষ্টা করুন।');
});

test('face lock CSS: one soft border, opaque cover, no leftover readouts', () => {
  const css = read('dist/jv-polish.css');
  assert.match(css, /#jv-fl-status \{[^}]*border-radius: 999px/);
  assert.match(css, /\.fl-root\[data-jv-win\] \{ background: #02060a !important; border: 0 !important;/, 'the lock screen never takes the see-through window glass');
  assert.match(css, /\.fl-cells span \{ border: 0 !important; border-radius: 12px;/, 'passcode cells are rounded wells, not underlines');
  assert.match(css, /\.fl-top code, \.fl-tile header code/);
  // The polish script must also leave the lock screen untagged as a window.
  assert.match(read('dist/jv-polish.js'), /win\.classList\.contains\('fl-root'\)\) \{ if \(win\.dataset\.jvWin\) delete win\.dataset\.jvWin; continue; \}/);
});

test('face lock dial: drawing rules applied once, nothing else of Face Lock changed', () => {
  const bundle = read('dist/assets/index-jctDx1f9.js');
  for (const mark of ['/*jv:fl-soft-box*/', '/*jv:fl-no-ticks*/', '/*jv:fl-no-ruler*/', '/*jv:fl-no-cross*/']) {
    assert.strictEqual(bundle.split(mark).length - 1, 1, `${mark} applied exactly once`);
  }
  assert.ok(!bundle.includes('for(const[U,A]of[[-1,-1],[1,-1],[1,1],[-1,1]]){const L=w+U*H,T=R+A*S;x.moveTo(L-U*J,T)'), 'corner brackets gone');
  // Thresholds and attempts still come from the main process as before.
  assert.ok(bundle.includes('"facelock:verify-face"') || bundle.includes('facelock:verify-face'));
  const rules = read('tools/patch-bundle.js');
  // Line endings are the checkout's (CRLF on Windows, LF on Linux): nothing to assert here.
  assert.match(rules, /face lock: soft rounded face outline, no corner brackets/);
});

test('Copy / Retry: steps-mode answers are found, a pulsing status dot is not "still writing"', () => {
  const js = read('dist/jv-polish.js');
  assert.match(js, /const STEP_BUSY = '\.animate-pulse:not\(\.w-1\), \.animate-spin';/);
  assert.match(js, /bubble = box\.closest\('\.rounded-xl'\)/);
});
