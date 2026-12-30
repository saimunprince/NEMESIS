'use strict';
// Round 4, R3-AI-7 (app side): a run record keeps every execution attempt on its own, the last runs are
// kept across a restart, and a file written before this still loads.
// Run: node --test tests/node/r4-run-attempts.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { VoiceBetaManager } = require('../../electron/services/voice-beta-manager');
const { attemptRows } = require('../../electron/services/voice-beta/runs');
const { createToolStats, KEEP_RUNS, MAX_ATTEMPTS } = require('../../electron/services/tool-stats');

const silent = { warn() {}, log() {} };
const noTimers = { setTimeout: () => null, clearTimeout() {} };
const T0 = new Date(2026, 11, 30, 12).getTime();

// What the engine sends for: send_mail failed, send_mail again worked (agent_runs.py `_attempt_rows`).
const RETRY = {
  mode: 'new', status: 'completed', trigger: 'user', steps: 3, tool_calls: 2, tool_errors: 1, duration_ms: 9000,
  tools: [{ name: 'send_mail', calls: 2, errors: 1, ms: 940 }],
  attempts: [
    { n: 1, tool: 'send_mail', at: T0 + 100, ms: 40, status: 'failed', kind: 'timeout' },
    { n: 2, tool: 'send_mail', at: T0 + 7600, ms: 900, status: 'ok' },
  ],
};

function cleaned(message) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-attempts-'));
  const seen = [];
  try {
    new VoiceBetaManager({ userDataDir: dir, getAppGeminiKey: () => 'g-test', recordRun: (run) => seen.push(run) })._onRun(message);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  return seen[0];
}

function store(clock = { t: T0 }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tool-runs-'));
  const make = () => createToolStats({ userDataDir: dir, now: () => clock.t, log: silent, timers: noTimers });
  return { dir, clock, make, file: path.join(dir, 'tool-stats.json') };
}

test('fail, retry, ok: two attempts with their own times and results reach recordRun', () => {
  const run = cleaned(RETRY);
  assert.deepEqual(run.attempts, [
    { n: 1, tool: 'send_mail', at: T0 + 100, status: 'failed', ms: 40, kind: 'timeout' },
    { n: 2, tool: 'send_mail', at: T0 + 7600, status: 'ok', ms: 900 },
  ]);
  assert.notEqual(run.attempts[0].at, run.attempts[1].at);
  // The rows agree with the counts of the same record.
  assert.equal(run.attempts.filter((a) => a.status !== 'refused' && a.status !== 'held' && a.status !== 'cancelled').length, run.toolCalls);
  assert.equal(run.attempts.filter((a) => a.status === 'failed').length, run.toolErrors);
});

test('a run from an engine that sends no attempts is recorded as before, with none', () => {
  const { attempts, ...old } = RETRY;
  const run = cleaned(old);
  assert.deepEqual(run.attempts, []);
  assert.equal(run.toolCalls, 2);
  assert.equal('attemptsDropped' in run, false);
});

test('only known values are kept: no free text, no arguments, no unknown result word', () => {
  const rows = attemptRows([
    { n: 1, tool: 'Bash', at: T0, ms: 5, status: 'ok', args: { command: 'whoami' }, output: 'the user', label: 'Running whoami' },
    { n: 2, tool: 'Bash', at: T0, ms: 5, status: 'exploded' },
    { n: 3, tool: 'not a tool name!', at: T0, ms: 5, status: 'ok' },
    { n: 4, tool: 'Read', at: T0, ms: 5, status: 'failed', kind: 'No such file: C:\\Users\\someone\\notes.txt' },
    { n: 5, tool: 'Read', at: 'yesterday', ms: -4, status: 'unfinished', kind: 'timeout' },
    'row', null, [1, 2],
  ]);
  assert.deepEqual(rows, [
    { n: 1, tool: 'Bash', at: T0, status: 'ok', ms: 5 },
    { n: 4, tool: 'Read', at: T0, status: 'failed', ms: 5 },
    { n: 5, tool: 'Read', at: 0, status: 'unfinished' },
  ]);
  assert.equal(JSON.stringify(rows).includes('whoami'), false);
  assert.equal(JSON.stringify(rows).includes('someone'), false);
});

test('the same attempt number never gives two rows, and the list is capped', () => {
  const twice = attemptRows([{ n: 1, tool: 'Read', at: T0, status: 'failed' }, { n: 1, tool: 'Read', at: T0, status: 'ok' }]);
  assert.deepEqual(twice.map((a) => a.status), ['failed'], 'the first row of a number stands');
  const many = Array.from({ length: 200 }, (_, i) => ({ n: i + 1, tool: 'Read', at: T0 + i, ms: 1, status: 'ok' }));
  assert.equal(attemptRows(many).length, MAX_ATTEMPTS);
  assert.equal(cleaned({ ...RETRY, attempts: many, attempts_dropped: 140 }).attemptsDropped, 140);
});

test('calls that ran side by side and an id used again stay separate rows', () => {
  const run = cleaned({
    ...RETRY, tool_calls: 4, tool_errors: 1,
    attempts: [
      { n: 1, tool: 'Read', at: T0 + 1, ms: 11, status: 'ok' },
      { n: 2, tool: 'Grep', at: T0 + 1, ms: 3, status: 'failed' },
      { n: 3, tool: 'Read', at: T0 + 2, ms: 7, status: 'ok' },
      { n: 4, tool: 'Read', at: T0 + 9, status: 'interrupted' },
    ],
  });
  assert.deepEqual(run.attempts.map((a) => [a.n, a.tool, a.status]), [[1, 'Read', 'ok'], [2, 'Grep', 'failed'], [3, 'Read', 'ok'], [4, 'Read', 'interrupted']]);
  assert.equal('ms' in run.attempts[3], false, 'no time is made up for a call that gave no result');
});

test('the last runs survive a restart, failed attempts included', () => {
  const { make, file, clock } = store();
  const stats = make();
  assert.equal(stats.recordRun(cleaned(RETRY)), 2);
  assert.equal(stats.flush(), true);
  clock.t += 60 * 1000;
  const again = make();
  const [run] = again.recentRuns();
  assert.equal(run.status, 'completed');
  assert.deepEqual(run.attempts.map((a) => [a.n, a.tool, a.status, a.ms, a.kind]), [[1, 'send_mail', 'failed', 40, 'timeout'], [2, 'send_mail', 'ok', 900, '']]);
  assert.equal(run.attempts[0].at, T0 + 100);
  // Nothing but names, numbers and known words is in the file.
  assert.match(fs.readFileSync(file, 'utf8'), /^[\x20-\x7e]+$/);
});

test('a file written before attempts were kept still loads, and its day counts are untouched', () => {
  const { make, file, dir } = store();
  const days = { '2026-12-29': { Read: [4, 1, 400] }, '2026-12-30': { Bash: [2, 2, 0] } };
  fs.writeFileSync(file, JSON.stringify({ v: 1, days }), 'utf8');
  const stats = make();
  assert.deepEqual(stats.recentRuns(), []);
  const before = stats.summary({ days: 7 });
  assert.equal(before.calls, 6);
  assert.equal(before.errors, 3);
  stats.recordRun(cleaned(RETRY));
  assert.equal(stats.flush(), true);
  const stored = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(stored.days, days, 'the old counts are written back as they were');
  assert.equal(stored.runs.length, 1);
  assert.deepEqual(fs.readdirSync(dir), ['tool-stats.json'], 'no backup or half-written file is left');
});

test('a damaged "runs" costs only itself: the day counts and the good runs load', () => {
  const { make, file } = store();
  const good = { at: T0, mode: 'new', status: 'failed', attempts: [[1, 'Read', T0, 12, 'failed', 'not_found'], [1, 'Read', T0, 1, 'ok'], ['x'], null] };
  fs.writeFileSync(file, JSON.stringify({ v: 1, days: { '2026-12-30': { Read: [1, 1, 12] } }, runs: [good, 'junk', { status: 'completed', attempts: 'none' }, null, { at: T0, status: 'nope', attempts: [[1, 'Read', T0, 1, 'ok']] }] }), 'utf8');
  const stats = make();
  assert.equal(stats.summary({ days: 7 }).calls, 1);
  const runs = stats.recentRuns();
  assert.equal(runs.length, 1);
  assert.deepEqual(runs[0].attempts, [{ n: 1, tool: 'Read', at: T0, ms: 12, status: 'failed', kind: 'not_found' }]);
  fs.writeFileSync(file, JSON.stringify({ v: 1, days: { '2026-12-30': { Read: [1, 1, 12] } }, runs: { not: 'a list' } }), 'utf8');
  const other = make();
  assert.deepEqual(other.recentRuns(), []);
  assert.equal(other.summary({ days: 7 }).calls, 1);
});

test('only the last runs are kept, a run with no attempt is not, and what is handed out is a copy', () => {
  const { make } = store();
  const stats = make();
  assert.equal(stats.recordRun({ mode: 'new', status: 'completed', attempts: [] }), 0);
  assert.equal(stats.recordRun(null), 0);
  for (let i = 0; i < KEEP_RUNS + 7; i += 1) stats.recordRun({ mode: 'classic', status: 'completed', attempts: [{ n: 1, tool: 'Read', at: T0 + i, ms: i, status: 'ok' }] });
  stats.flush();
  const kept = make().recentRuns({ limit: 500 });
  assert.equal(kept.length, KEEP_RUNS);
  assert.equal(kept[0].attempts[0].ms, KEEP_RUNS + 6, 'newest first');
  assert.equal(kept[kept.length - 1].attempts[0].ms, 7, 'the oldest seven went');
  const handed = stats.recentRuns();
  handed[0].attempts[0].status = 'failed';
  assert.equal(stats.recentRuns()[0].attempts[0].status, 'ok');
});
