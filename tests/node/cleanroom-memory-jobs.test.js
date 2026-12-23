'use strict';
// Clean-room acceptance tests for electron/services/memory/jobs.js (docs/cleanroom/memory.md, C2).
// Black box: only the JobQueue public API, on a store opened by MemoryService in a temp folder.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { MemoryService } = require('../../electron/services/memory/service');
const { JobQueue } = require('../../electron/services/memory/jobs');

const MIN = 60 * 1000;
const DAY = 24 * 60 * MIN;

function setup(t) {
  const clock = { t: new Date(2026, 5, 10, 12, 0).getTime() };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cr-mem-jobs-'));
  const svc = new MemoryService({ baseDir: dir, now: () => clock.t });
  assert.equal(svc.init().ok, true, svc.reason);
  t.after(() => { svc.shutdown(); try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* Windows */ } });
  return { clock, svc, q: new JobQueue(svc.store) };
}

test('counts start at zero for every state', (t) => {
  const { q } = setup(t);
  assert.deepEqual(q.counts(), { queued: 0, running: 0, done: 0, dead: 0 });
});

test('enqueue is idempotent on its key and returns the existing id and state', (t) => {
  const { q } = setup(t);
  const a = q.enqueue('digest', { sessionKey: 's' }, 'k1');
  assert.equal(a.created, true);
  assert.equal(a.state, 'queued');
  assert.equal(typeof a.id, 'number');
  const b = q.enqueue('digest', { other: 1 }, 'k1');
  assert.deepEqual(b, { id: a.id, created: false, state: 'queued' });
  assert.equal(q.counts().queued, 1);
});

test('claim gives nothing before run_after, then the job with its payload and attempt number', (t) => {
  const { q, clock } = setup(t);
  q.enqueue('digest', { sessionKey: 'voice:a' }, 'k', { runAfter: clock.t + 10 * MIN });
  assert.equal(q.claim(), null);
  clock.t += 10 * MIN;
  const job = q.claim();
  assert.equal(job.kind, 'digest');
  assert.deepEqual(job.payload, { sessionKey: 'voice:a' });
  assert.equal(job.attempts, 1);
  assert.deepEqual(q.counts(), { queued: 0, running: 1, done: 0, dead: 0 });
  assert.equal(q.claim(), null, 'a leased job is not handed out twice');
});

test('re-enqueue of a queued job only pushes its time later, never earlier', (t) => {
  const { q, clock } = setup(t);
  q.enqueue('digest', {}, 'k', { runAfter: clock.t + 5 * MIN });
  q.enqueue('digest', {}, 'k', { runAfter: clock.t + 20 * MIN });
  q.enqueue('digest', {}, 'k', { runAfter: clock.t + 1 * MIN });
  clock.t += 19 * MIN;
  assert.equal(q.claim(), null);
  clock.t += 1 * MIN;
  assert.ok(q.claim());
});

test('claim order is run_after then id, and a kinds filter is respected', (t) => {
  const { q, clock } = setup(t);
  const late = q.enqueue('digest', { n: 'late' }, 'a', { runAfter: clock.t - 1 * MIN });
  const early = q.enqueue('review', { n: 'early' }, 'b', { runAfter: clock.t - 5 * MIN });
  const same = q.enqueue('digest', { n: 'same' }, 'c', { runAfter: clock.t - 1 * MIN });
  assert.equal(q.claim(['digest']).id, late.id, 'filter skips the earlier review');
  assert.equal(q.claim().id, early.id);
  assert.equal(q.claim().id, same.id);
  assert.equal(q.claim(), null);
});

test('a running job whose lease (5 min) ran out is handed out again', (t) => {
  const { q, clock } = setup(t);
  q.enqueue('digest', {}, 'k');
  assert.equal(q.claim().attempts, 1);
  clock.t += 5 * MIN - 1;
  assert.equal(q.claim(), null);
  clock.t += 1;
  const again = q.claim();
  assert.equal(again.attempts, 2);
});

test('a payload that is not valid JSON is read as an empty object', (t) => {
  const { q, svc } = setup(t);
  const { id } = q.enqueue('digest', {}, 'k');
  svc.store.db.prepare('update jobs set payload = ? where id = ?').run('{broken', id);
  assert.deepEqual(q.claim().payload, {});
});

test('complete marks done and adds its cost to the spend since a time', (t) => {
  const { q, clock } = setup(t);
  const start = clock.t;
  const { id } = q.enqueue('digest', {}, 'k');
  q.claim();
  q.complete(id, { costUsd: 0.25 });
  assert.equal(q.counts().done, 1);
  assert.equal(q.spentSince(start), 0.25);
  assert.equal(q.spentSince(start + 1), 0, 'spend is counted by the job creation time');
  const done = q.enqueue('digest', {}, 'k');
  assert.deepEqual(done, { id, created: false, state: 'done' }, 'a finished key is not queued again');
});

test('fail retries with doubling wait (2, 4 min) and is dead after 3 attempts; cost counts', (t) => {
  const { q, clock } = setup(t);
  const start = clock.t;
  const { id } = q.enqueue('digest', {}, 'k');
  q.claim();
  assert.equal(q.fail(id, 'bad_json', { costUsd: 0.1 }), 'queued');
  clock.t += 2 * MIN - 1;
  assert.equal(q.claim(), null);
  clock.t += 1;
  assert.equal(q.claim().attempts, 2);
  assert.equal(q.fail(id, 'bad_json'), 'queued');
  clock.t += 4 * MIN - 1;
  assert.equal(q.claim(), null);
  clock.t += 1;
  assert.equal(q.claim().attempts, 3);
  assert.equal(q.fail(id, 'bad_json', { costUsd: 0.05 }), 'dead');
  assert.deepEqual(q.counts(), { queued: 0, running: 0, done: 0, dead: 1 });
  assert.ok(Math.abs(q.spentSince(start) - 0.15) < 1e-9);
  clock.t += DAY;
  assert.equal(q.claim(), null, 'a dead job never runs again');
});

test('fail honours maxAttempts and retryInMs; an unknown id is dead', (t) => {
  const { q, clock } = setup(t);
  const { id } = q.enqueue('review', {}, 'k');
  q.claim();
  assert.equal(q.fail(id, 'aborted', { maxAttempts: 2, retryInMs: 15 * MIN }), 'queued');
  clock.t += 15 * MIN - 1;
  assert.equal(q.claim(), null);
  clock.t += 1;
  q.claim();
  assert.equal(q.fail(id, 'x', { maxAttempts: 2 }), 'dead');
  assert.equal(q.fail(999999, 'x'), 'dead');
});

test('defer puts the job back after the wait without counting the attempt', (t) => {
  const { q, clock } = setup(t);
  const { id } = q.enqueue('digest', {}, 'k');
  q.claim();
  q.defer(id, 10 * MIN);
  assert.equal(q.counts().queued, 1);
  clock.t += 10 * MIN - 1;
  assert.equal(q.claim(), null);
  clock.t += 1;
  assert.equal(q.claim().attempts, 1, 'the deferred try is not counted');
});

test('ranSince counts jobs of a kind that were tried at least once, by creation time', (t) => {
  const { q, clock } = setup(t);
  const start = clock.t;
  q.enqueue('digest', {}, 'a');
  q.enqueue('digest', {}, 'b');
  q.enqueue('review', {}, 'c');
  assert.equal(q.ranSince(start, 'digest'), 0);
  q.claim(['digest']);
  q.claim(['review']);
  assert.equal(q.ranSince(start, 'digest'), 1);
  assert.equal(q.ranSince(start, 'review'), 1);
  assert.equal(q.ranSince(start + 1, 'digest'), 0);
});

test('prune deletes only done/dead jobs that finished before the cut-off', (t) => {
  const { q, clock } = setup(t);
  const a = q.enqueue('digest', {}, 'a');
  const b = q.enqueue('digest', {}, 'b');
  q.enqueue('digest', {}, 'c');
  q.claim(); q.complete(a.id);
  q.claim(); q.fail(b.id, 'x', { maxAttempts: 1 });
  clock.t += DAY;
  assert.equal(q.prune(clock.t - 2 * DAY), 0);
  assert.equal(q.prune(clock.t), 2);
  assert.deepEqual(q.counts(), { queued: 1, running: 0, done: 0, dead: 0 });
});
