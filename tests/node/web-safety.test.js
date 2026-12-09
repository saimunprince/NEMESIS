'use strict';
// Ported from the owner's ERIX repo (tests/test_browser_resolve.py, tests/test_browser_risk.py; redact cases
// from core/browser/redact.py), adapted to web-safety.js and JARVIS's index-based web agent.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const ws = require('../../electron/services/web-safety');

const { resolve, score, riskOf, consequenceOf, CONSEQUENTIAL, CASUAL, DECISIVE, WANT_CLICK, WANT_TYPE } = ws;
const el = (label, kind = 'button', more = {}) => ({ label, kind, visible: true, enabled: true, ...more });

// ── scoring ─────────────────────────────────────────────────────────────────

test('score: exact beats partial; capitals matter a little', () => {
  assert.ok(score('Post', el('Post')).score > score('Post', el('Post to your story')).score);
  assert.ok(score('post', el('Post')).score > 0.9);
  assert.ok(score('Post', el('Post')).score > score('post', el('Post')).score);
});

test('score: the name outranks the visible text; word order may differ', () => {
  assert.ok(score('Create Post', el('Create Post')).score > score('Create Post', el('', 'button', { text: 'Create Post' })).score);
  const scattered = score('post create', el('Create Post'));
  assert.ok(scattered.score > 0 && scattered.score < score('Create Post', el('Create Post')).score);
  assert.equal(score('Aeroplane', el('Create Post')).score, 0);
});

test('score: the right kind of element ranks above the wrong kind', () => {
  const button = score('Search', el('Search', 'button'), WANT_CLICK).score;
  const box = score('Search', el('Search', 'field'), WANT_CLICK).score;
  assert.ok(button > box && box > 0);
  assert.ok(score('Search', el('Search', 'field'), WANT_TYPE).score > score('Search', el('Search', 'button'), WANT_TYPE).score);
  assert.match(score('Post', el('Post', 'button', { enabled: false })).why, /disabled/);
});

// ── resolve: the three different "no"s and THE decision ───────────────────

test('resolve: nothing matching, disabled, invisible, empty', () => {
  assert.equal(resolve('Create Post', [el('Home'), el('Settings')]).found, null);
  const disabled = resolve('Post', [el('Post', 'button', { enabled: false })]);
  assert.equal(disabled.found, null);
  assert.match(disabled.reason, /not usable/);
  const hidden = el('Post', 'button', { visible: false });
  const shown = el('Post');
  assert.equal(resolve('Post', [hidden, shown]).found, shown);
  assert.equal(resolve('   ', [el('Post')]).found, null);
});

test('resolve: equally good matches stop a consequential action and name the options', () => {
  const r = resolve('Delete', [el('Delete'), el('Delete'), el('Delete')]);
  assert.equal(r.needsUser, true);
  assert.equal(r.tied, 3);
  const q = resolve('Delete', [el('Delete post'), el('Delete comment')]);
  assert.equal(q.needsUser, true);
  assert.ok(q.question.includes('Delete post') && q.question.includes('Delete comment'));
});

test('resolve: the same tie resolves itself when nothing is at stake; a clear winner needs no question', () => {
  const tie = [el('More'), el('More')];
  assert.ok(resolve('More', tie, { consequence: CASUAL }).found);
  assert.equal(resolve('More', tie, { consequence: CONSEQUENTIAL }).needsUser, true);
  assert.ok(resolve('Delete account', [el('Delete account'), el('Delete draft')]).found);
});

test('resolve: the margin makes a winner; the default is the careful answer', () => {
  const close = [el('Send message'), el('Send invite')];
  const top = close.map((e) => score('Send', e).score).sort((a, b) => b - a);
  assert.ok(top[0] - top[1] < DECISIVE);
  assert.equal(resolve('Send', close).needsUser, true);
  assert.ok(resolve('Send', [el('Send'), el('Send now')]).found);
  assert.equal(resolve('Delete', [el('Delete'), el('Delete')]).needsUser, true);
});

// ── risk (ERIX policy.py BR-6) ──────────────────────────────────────────────

test('risk: clicks that cannot be taken back are dangerous', () => {
  for (const said of ['Delete account', 'Delete post', 'Remove photo', 'Unsend message', 'Publish', 'Post', 'Share to story',
    'Submit application', 'Send message', 'Confirm purchase', 'Buy now', 'Pay $40', 'Transfer funds', 'Withdraw',
    'Deactivate account', 'Log out', 'Sign in', 'Place order', 'Proceed to checkout', 'Subscribe']) {
    assert.equal(riskOf('click', { label: said, kind: 'button' }).level, 'dangerous', said);
  }
  assert.equal(riskOf('click', { label: 'অর্ডার নিশ্চিত করুন', kind: 'button' }).level, 'dangerous');
});

test('risk: ordinary clicks are not promoted to a question; words inside words do not fire', () => {
  for (const said of ['Read more', 'Next page', 'Show details', 'Expand', 'Home', 'Settings', 'Order history', 'Books', 'Posts']) {
    assert.equal(riskOf('click', { label: said, kind: 'link' }).level, 'elevated', said);
  }
  assert.equal(riskOf('type', { label: 'Postcode', name: 'postcode' }).level, 'elevated');
  assert.equal(riskOf('type', { label: 'Leave a comment' }).level, 'elevated', 'typing posts nothing');
  assert.equal(riskOf('type', { label: 'Type DELETE to confirm' }).level, 'dangerous');
  assert.equal(riskOf('type', { label: 'Amount' }).level, 'dangerous');
});

test('risk: a Sign in LINK only opens the form; the button that sends it counts', () => {
  assert.equal(riskOf('click', { label: 'Sign in', kind: 'link' }).level, 'elevated');
  assert.equal(riskOf('click', { label: 'Sign in', kind: 'button' }).level, 'dangerous');
  assert.equal(riskOf('click', { label: 'Sign in to send', kind: 'link' }).level, 'dangerous');
});

test('risk: looking at a page is never dangerous however it reads; Enter counts only on a committing form', () => {
  for (const act of ['read', 'scroll', 'screenshot', 'back', 'open']) assert.equal(riskOf(act, { label: 'Delete everything' }).level, 'safe');
  assert.equal(riskOf('press', { key: 'Tab', label: 'Delete' }).level, 'elevated');
  assert.equal(riskOf('press', { key: 'Enter', label: 'Search', formLabels: ['Search'] }).level, 'elevated');
  assert.equal(riskOf('press', { key: 'Enter', label: 'Card holder', formLabels: ['Pay now'] }).level, 'dangerous');
  assert.equal(riskOf('press', { key: 'Enter', label: '', formAction: 'https://shop.example/checkout/submit' }).level, 'dangerous');
  assert.equal(consequenceOf('click', { label: 'Delete' }), CONSEQUENTIAL);
  assert.equal(consequenceOf('click', { label: 'More' }), CASUAL);
});

test('risk: words only ever escalate', () => {
  for (const said of ['delete', 'Read more', '', ' ', 'post', 'hello']) {
    assert.notEqual(riskOf('click', { label: said }).level, 'safe');
  }
});

// ── redact (ERIX redact.py over memory/secrets.js) ──────────────────────────

test('redact: a Luhn-valid card goes, an order number of the same length stays', () => {
  const a = ws.redactPageText('Pay with 4111 1111 1111 1111 now');
  assert.ok(!a.text.includes('4111 1111'));
  assert.equal(a.count, 1);
  const b = ws.redactPageText('Order #4111111111111112 shipped');
  assert.equal(b.text, 'Order #4111111111111112 shipped');
  assert.equal(b.count, 0);
});

test('redact: tokens, keys, long hex and one-time codes by their words', () => {
  const cases = [
    'token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefg',
    'Authorization: Bearer abcdefghijklmnop123456',
    'key AIzaSyA1234567890abcdefghijklmnopqrstu',
    'ghp_abcdefghijklmnopqrstuvwxyz12',
    'session 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08',
    'Your verification code is 482913',
    'Login code: 5521',
    'SMS code 77441',
  ];
  for (const text of cases) {
    const r = ws.redactPageText(text);
    assert.ok(r.count >= 1, text);
    assert.match(r.text, /\[redacted [a-z_]+\]/, text);
  }
});

test('redact: ordinary page text is left alone', () => {
  for (const text of ['Your password must be at least 8 characters. Forgot password?', 'Call 01712345678 today',
    'Price 1,299.00 BDT', 'Flight BG 147 leaves at 10:45', 'Room 2026, floor 3', 'Order 123456 is on its way']) {
    const r = ws.redactPageText(text);
    assert.equal(r.text, text);
    assert.equal(r.count, 0);
  }
});

test('redact: a whole snapshot (text, links, labels, options, title, url) with the count', () => {
  const snap = {
    url: 'https://x.example/reset?t=9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08',
    title: 'Reset', text: 'Card 4111 1111 1111 1111 on file',
    links: [{ index: 0, text: 'Next', href: 'https://x.example/next' }],
    controls: [{ index: 1, kind: 'select', label: 'Code 4111 1111 1111 1111', options: ['4111 1111 1111 1111', 'None'] }],
  };
  const out = ws.redactSnapshot(snap);
  assert.ok(!JSON.stringify(out).includes('4111 1111'));
  assert.ok(!out.url.includes('9f86d081'));
  assert.equal(out.redacted, 4);
  assert.equal(out.links[0].href, 'https://x.example/next');
  assert.equal(ws.redactSnapshot({ text: 'nothing here' }).redacted, undefined);
});

test('approval text names the target, the place, the look-alikes, and redacts page text', () => {
  const q = ws.approvalText({
    action: 'click', host: 'shop.example', risk: { word: 'delete' },
    target: { label: 'Delete', context: 'Card 4111 1111 1111 1111 · Delete' },
    ambiguity: { tied: 3, options: ['Delete', 'Delete', 'Delete'] },
  });
  assert.equal(q.summary, 'Jarvis wants to click "Delete" on shop.example.');
  assert.match(q.detail, /3 things on this page that look the same/);
  assert.ok(!q.detail.includes('4111 1111'));
});

// ── settings ────────────────────────────────────────────────────────────────

test('settings: both on by default, saved to web-safety.json, booleans only', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'websafety-'));
  const s = ws.createWebSafetySettings({ userDataDir: dir });
  assert.deepEqual(s.get(), { askBeforeImportant: true, redactPageText: true });
  assert.equal(s.set({ askBeforeImportant: 'no' }).ok, false);
  assert.equal(s.set({}).ok, false);
  assert.deepEqual(s.set({ redactPageText: false }).settings, { askBeforeImportant: true, redactPageText: false });
  assert.deepEqual(ws.createWebSafetySettings({ userDataDir: dir }).get(), { askBeforeImportant: true, redactPageText: false });
  fs.writeFileSync(path.join(dir, 'web-safety.json'), '{broken');
  assert.deepEqual(ws.createWebSafetySettings({ userDataDir: dir }).get(), { askBeforeImportant: true, redactPageText: true });
});
