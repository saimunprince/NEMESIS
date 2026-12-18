'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createToolStats, dayKey, KEEP_DAYS } = require('../../electron/services/tool-stats');

const DAY = 24 * 3600 * 1000;
const silent = { warn() {}, log() {} };
const noTimers = { setTimeout: () => null, clearTimeout() {} };

function setup(t0 = new Date(2026, 11, 18, 12).getTime()) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tool-stats-'));
  const clock = { t: t0 };
  const make = () => createToolStats({ userDataDir: dir, now: () => clock.t, log: silent, timers: noTimers });
  return { dir, clock, make, stats: make() };
}

test('adds runs up per tool, with success rate and average time', () => {
  const { stats } = setup();
  stats.record([{ name: 'Read', calls: 3, errors: 1, ms: 300 }, { name: 'recall', calls: 1, errors: 0, ms: 50 }]);
  stats.record([{ name: 'Read', calls: 1, errors: 0, ms: 100 }]);
  const s = stats.summary({ days: 7 });
  assert.equal(s.calls, 5);
  assert.equal(s.errors, 1);
  assert.deepEqual(s.tools[0], { name: 'Read', calls: 4, errors: 1, okRate: 75, avgMs: 100 });
  assert.deepEqual(s.tools[1], { name: 'recall', calls: 1, errors: 0, okRate: 100, avgMs: 50 });
});

test('survives a restart, and only the asked days count', () => {
  const { clock, make, stats } = setup();
  stats.record([{ name: 'Bash', calls: 2, errors: 2, ms: 0 }]);
  assert.equal(stats.flush(), true);
  clock.t += 3 * DAY;
  const again = make();
  again.record([{ name: 'Bash', calls: 1, errors: 0, ms: 10 }]);
  assert.equal(again.summary({ days: 7 }).tools[0].calls, 3);
  assert.equal(again.summary({ days: 1 }).tools[0].calls, 1);
  assert.equal(again.summary({ days: 1 }).tools[0].avgMs, 10);
});

test('old days are dropped on save', () => {
  const { dir, clock, make, stats } = setup();
  stats.record([{ name: 'Read', calls: 1 }]);
  stats.flush();
  clock.t += (KEEP_DAYS + 1) * DAY;
  const later = make();
  later.record([{ name: 'Read', calls: 1 }]);
  later.flush();
  const stored = JSON.parse(fs.readFileSync(path.join(dir, 'tool-stats.json'), 'utf8'));
  assert.deepEqual(Object.keys(stored.days), [dayKey(clock.t)]);
});

test('bad names, counts and shapes are refused; errors never exceed calls', () => {
  const { stats } = setup();
  assert.equal(stats.record('nope'), 0);
  assert.equal(stats.record([{ name: 'rm -rf /', calls: 1 }, { name: 'Read', calls: 0 }, { name: 'Read', calls: -2 }, null]), 0);
  stats.record([{ name: 'Read', calls: 1, errors: 9 }]);
  assert.deepEqual(stats.summary().tools[0], { name: 'Read', calls: 1, errors: 1, okRate: 0, avgMs: null });
});

test('a corrupt or foreign file starts empty instead of failing', () => {
  const { dir, make } = setup();
  fs.writeFileSync(path.join(dir, 'tool-stats.json'), '{not json');
  assert.equal(make().summary().calls, 0);
  fs.writeFileSync(path.join(dir, 'tool-stats.json'), JSON.stringify({ days: { 'x': {}, '2026-12-18': { 'bad name': [1, 0, 0], ok_one: [2, 'x', -1] } } }));
  assert.deepEqual(make().summary().tools, [{ name: 'ok_one', calls: 2, errors: 0, okRate: 100, avgMs: null }]);
});
