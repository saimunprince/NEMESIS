'use strict';
// Timed quiet in the notification centre (ported from the owner's Zoya repo, tests/test_quiet_is_felt.py).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createNotifyCenter, MAX_HUSH_HOURS, DEFAULT_HUSH_HOURS } = require('../../electron/services/notify-center');

const HOUR = 3600 * 1000;
const at = (h, m = 0) => new Date(2026, 0, 15, h, m, 0, 0).getTime();
const silent = { warn() {}, log() {} };

function setup(t, { time = at(12), dir = null } = {}) {
  const d = dir || fs.mkdtempSync(path.join(os.tmpdir(), 'quiet-test-'));
  if (!dir) t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  const clock = { t: time };
  const shown = [];
  const nc = createNotifyCenter({ userDataDir: d, showNotification: (n) => shown.push(n), now: () => clock.t, log: silent });
  return { dir: d, clock, shown, nc };
}

test('a hush makes Jarvis quiet: normal alerts are held, urgent ones pass', (t) => {
  const { nc, shown } = setup(t);
  nc.hush({ hours: 2 });
  assert.equal(nc.isQuiet(), true);
  assert.equal(nc.notify({ key: 'a', title: 'Normal' }).status, 'held');
  assert.equal(nc.notify({ key: 'b', title: 'Urgent', priority: 'urgent' }).status, 'delivered');
  assert.deepEqual(shown.map((s) => s.title), ['Urgent']);
});

test('a hush lapses on its own, and what was held is delivered', (t) => {
  const { nc, clock, shown } = setup(t);
  nc.hush({ hours: 2 });
  nc.notify({ key: 'a', title: 'Held one' });
  clock.t += 3 * HOUR;
  assert.equal(nc.isQuiet(), false);
  assert.equal(nc.quietState().hush, null);
  nc.flushHeld();
  assert.deepEqual(shown.map((s) => s.title), ['Held one']);
});

test('6 hours by default, 24 at most ("nobody means a week")', (t) => {
  const { nc, clock } = setup(t);
  assert.equal(nc.hush().hours, DEFAULT_HUSH_HOURS);
  assert.equal(nc.quietState().hush.until, clock.t + 6 * HOUR);
  const res = nc.hush({ hours: 999 });
  assert.equal(res.hours, MAX_HUSH_HOURS);
  assert.ok(nc.quietState().hush.leftMs <= MAX_HUSH_HOURS * HOUR);
  assert.equal(nc.hush({ hours: -3 }).hours, DEFAULT_HUSH_HOURS);
});

test('a hush survives a restart inside its window, and is not resurrected after it', (t) => {
  const first = setup(t);
  first.nc.hush({ hours: 2, reason: 'meeting' });
  const again = setup(t, { dir: first.dir, time: first.clock.t + HOUR });
  assert.equal(again.nc.isQuiet(), true);
  assert.equal(again.nc.quietState().hush.reason, 'meeting');
  const later = setup(t, { dir: first.dir, time: first.clock.t + 3 * HOUR });
  assert.equal(later.nc.isQuiet(), false);
  // The ended hush is gone from the file too, and the settings shape is unchanged.
  later.nc.isQuiet();
  const stored = JSON.parse(fs.readFileSync(path.join(first.dir, 'notify.json'), 'utf8'));
  assert.equal(stored.hush, undefined);
  assert.deepEqual(Object.keys(later.nc.getSettings()).sort(), ['hardwareAlerts', 'phoneAlerts', 'quietHours']);
});

test('the user can lift it early', (t) => {
  const { nc } = setup(t);
  nc.hush({ hours: 6 });
  assert.equal(nc.unhush().ended, true);
  assert.equal(nc.isQuiet(), false);
});

test('a broken file does not gag Jarvis', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quiet-bad-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'notify.json'), JSON.stringify({ hush: { until: 'soon' } }));
  const { nc } = setup(t, { dir });
  assert.equal(nc.isQuiet(), false);
});

test('it says why it is silent and until when, never "check your settings"', (t) => {
  const { nc } = setup(t, { time: at(15, 0) });
  nc.hush({ hours: 3, reason: 'focus time' });
  const s = nc.quietState();
  assert.equal(s.quiet, true);
  assert.match(s.text, /quiet/i);
  assert.match(s.text, /18:00/);
  assert.match(s.text, /back/i);
  assert.doesNotMatch(s.text, /setting/i);
  nc.unhush();
  nc.setSettings({ quietHours: { enabled: true, start: '14:00', end: '16:00' } });
  const q = nc.quietState();
  assert.equal(q.quiet, true);
  assert.equal(q.quietHours.now, true);
  assert.match(q.text, /quiet hours/);
  assert.match(q.text, /16:00/);
});
