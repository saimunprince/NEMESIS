'use strict';
// Learning from dismissed suggestions (ported from the owner's Zoya repo:
// tests/test_nudge_suppression.py, tests/test_nudge_feedback.py).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createNudgeLearning, MAX_SUPPRESS_DAYS, FILE_NAME } = require('../../electron/services/nudge-learning');

const DAY = 24 * 3600 * 1000;
const silent = { warn() {}, log() {} };

function setup(t, { dir = null, start = Date.UTC(2026, 11, 1) } = {}) {
  const d = dir || fs.mkdtempSync(path.join(os.tmpdir(), 'nudges-'));
  if (!dir) t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  const clock = { t: start };
  const n = createNudgeLearning({ userDataDir: d, now: () => clock.t, log: silent });
  return { dir: d, clock, n };
}

const dismiss = (n, kind, times) => { let r; for (let i = 0; i < times; i += 1) r = n.recordDismissal(kind); return r; };

test('three dismissals in a week open a 14-day silence', (t) => {
  const { n, clock } = setup(t);
  assert.equal(dismiss(n, 'awareness:break', 2).suppressed, false);
  const r = n.recordDismissal('awareness:break');
  assert.equal(r.opened, true);
  assert.equal(r.until, clock.t + 14 * DAY);
  assert.equal(n.isSuppressed('awareness:break'), true);
  assert.equal(n.isSuppressed('awareness:health'), false);
});

test('two dismissals are not enough', (t) => {
  const { n } = setup(t);
  dismiss(n, 'follow_up', 2);
  assert.equal(n.isSuppressed('follow_up'), false);
});

test('the count decays out of the 7-day window', (t) => {
  const { n, clock } = setup(t);
  dismiss(n, 'clipboard', 2);
  clock.t += 8 * DAY;
  assert.equal(n.recordDismissal('clipboard').suppressed, false);
});

test('a lapsed silence no longer blocks and is deleted, not merely ignored', (t) => {
  const { n, clock, dir } = setup(t);
  dismiss(n, 'follow_up', 3);
  clock.t += 15 * DAY;
  assert.equal(n.isSuppressed('follow_up'), false);
  const stored = JSON.parse(fs.readFileSync(path.join(dir, FILE_NAME), 'utf8'));
  assert.deepEqual(stored.suppressions, {});
});

test('the list says how long is left and clears what it will not show', (t) => {
  const { n, clock } = setup(t);
  dismiss(n, 'follow_up', 3);
  clock.t += 2 * DAY;
  dismiss(n, 'clipboard', 3);
  clock.t += 13 * DAY; // follow_up lapsed, clipboard has 1 day left
  const list = n.list();
  assert.deepEqual(list.map((x) => x.kind), ['clipboard']);
  assert.ok(list[0].expiresInDays > 0.5 && list[0].expiresInDays <= 1);
});

test('an undated or unreadable record cannot silence forever', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nudges-bad-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, FILE_NAME), JSON.stringify({ suppressions: { follow_up: { kind: 'follow_up' } } }));
  const { n } = setup(t, { dir });
  assert.equal(n.isSuppressed('follow_up'), false);
  assert.deepEqual(n.list(), []);
  fs.writeFileSync(path.join(dir, FILE_NAME), 'not json');
  assert.equal(setup(t, { dir }).n.isSuppressed('follow_up'), false);
});

test('clearing a backlog does not slide the window; fresh dismissals do extend it', (t) => {
  const { n, clock } = setup(t);
  const opened = dismiss(n, 'awareness:break', 3);
  // One or two more after it opened: not new evidence enough to extend.
  clock.t += DAY;
  dismiss(n, 'awareness:break', 2);
  assert.equal(n.list()[0].until, opened.until);
  clock.t += DAY;
  const r = n.recordDismissal('awareness:break'); // the third since it opened
  assert.equal(r.extended, true);
  assert.ok(r.until > opened.until);
});

test('a window cannot be pushed past 60 days from when it first opened', (t) => {
  const { n, clock } = setup(t);
  const first = clock.t;
  dismiss(n, 'follow_up', 3);
  for (let i = 0; i < 8; i += 1) {
    clock.t += 7 * DAY;
    dismiss(n, 'follow_up', 3);
  }
  const rec = n.list()[0];
  assert.ok(rec.until <= first + MAX_SUPPRESS_DAYS * DAY, `${(rec.until - first) / DAY} days of silence`);
});

test('"Allow again" lifts it now and starts the count over', (t) => {
  const { n } = setup(t);
  dismiss(n, 'follow_up', 3);
  assert.equal(n.allowAgain('follow_up').cleared, true);
  assert.equal(n.isSuppressed('follow_up'), false);
  assert.equal(n.recordDismissal('follow_up').suppressed, false);
});

test('a broader family silences every kind under it', (t) => {
  const { n } = setup(t);
  dismiss(n, 'awareness', 3);
  assert.equal(n.isSuppressed('awareness:break'), true);
  assert.equal(n.isSuppressed('awareness:health'), true);
  assert.equal(n.isSuppressed('follow_up'), false);
});

test('silences survive a restart', (t) => {
  const a = setup(t);
  dismiss(a.n, 'clipboard', 3);
  const b = setup(t, { dir: a.dir, start: a.clock.t + DAY });
  assert.equal(b.n.isSuppressed('clipboard'), true);
});

test('bad kinds are refused and never throw', (t) => {
  const { n } = setup(t);
  assert.equal(n.recordDismissal('').code, 'bad_kind');
  assert.equal(n.recordDismissal('Bad Kind!').code, 'bad_kind');
  assert.equal(n.isSuppressed(null), false);
});

test('ignored nudges wait longer: the cooldown factor rises, clamped to 0.5x..3x', (t) => {
  const { n } = setup(t);
  assert.equal(n.cooldownFactor('awareness:break'), 1);
  n.recordDismissal('awareness:break');
  assert.ok(n.cooldownFactor('awareness:break') > 1);
  for (let i = 0; i < 20; i += 1) n.recordWelcome('awareness:chat');
  assert.equal(n.cooldownFactor('awareness:chat'), 0.5);
  for (let i = 0; i < 30; i += 1) n.recordDismissal('awareness:x');
  assert.ok(n.cooldownFactor('awareness:x') <= 3);
});
