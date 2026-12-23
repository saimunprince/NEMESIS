'use strict';
// Clean-room acceptance tests for electron/services/memory/consolidate.js (docs/cleanroom/memory.md, C3).
// Black box: runMaintenance on a store opened by MemoryService in a temp folder.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { MemoryService } = require('../../electron/services/memory/service');
const { JobQueue } = require('../../electron/services/memory/jobs');
const { runMaintenance } = require('../../electron/services/memory/consolidate');

const MIN = 60 * 1000;
const DAY = 24 * 60 * MIN;

function setup(t) {
  const clock = { t: new Date(2026, 5, 10, 12, 0).getTime() };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cr-mem-maint-'));
  const svc = new MemoryService({ baseDir: dir, now: () => clock.t });
  assert.equal(svc.init().ok, true, svc.reason);
  t.after(() => { svc.shutdown(); try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* Windows */ } });
  return { clock, svc, dir, store: svc.store, jobs: new JobQueue(svc.store) };
}

test('result shape on an empty store; last_maintenance_at is written', (t) => {
  const { store, jobs, dir, clock } = setup(t);
  const out = runMaintenance(store, jobs, dir, clock.t);
  assert.equal(out.expired, 0);
  assert.equal(out.promoted, 0);
  assert.equal(out.prunedJobs, 0);
  assert.equal(out.healthy, true);
  assert.equal(out.backupWanted, true, 'no backup yet: one is wanted');
  assert.equal(out.backupCheck, null, 'nothing to verify without a backup');
  assert.equal(typeof out.scrubbed, 'number');
  assert.equal(Number(store.getMeta('last_maintenance_at', '0')), clock.t);
});

test('no base folder: no backup wanted and no check; jobs may be null', (t) => {
  const { store, clock } = setup(t);
  const out = runMaintenance(store, null, '', clock.t);
  assert.equal(out.backupWanted, false);
  assert.equal(out.backupCheck, null);
  assert.equal(out.prunedJobs, 0);
});

test('open follow-ups past their expiry become expired', (t) => {
  const { store, clock } = setup(t);
  store.addIntention({ what: 'call the plumber', dueTs: clock.t - 2 * DAY, expiryTs: clock.t - 1 });
  store.addIntention({ what: 'buy milk', dueTs: clock.t + DAY, expiryTs: clock.t + 2 * DAY });
  const out = runMaintenance(store, null, '', clock.t);
  assert.equal(out.expired, 1);
  assert.equal(store.listIntentions({ status: 'open' }).length, 1);
});

test('a candidate seen in 2+ sessions becomes active with confidence at least 0.9, and is audited', (t) => {
  const { store, clock } = setup(t);
  const a = store.addMemory({ text: 'Likes hiking in the hills.', origin: 'inferred', status: 'candidate', confidence: 0.5 });
  const b = store.addMemory({ text: 'Plays the violin on weekends.', origin: 'inferred', status: 'candidate', confidence: 0.5 });
  assert.ok(a.ok && b.ok);
  store.db.prepare('update memories set session_count = 2, status = ? where id = ?').run('candidate', a.id);
  store.db.prepare('update memories set session_count = 1, status = ? where id = ?').run('candidate', b.id);
  const out = runMaintenance(store, null, '', clock.t);
  assert.equal(out.promoted, 1);
  const ma = store.getMemory(a.id);
  assert.equal(ma.status, 'active');
  assert.ok(ma.confidence >= 0.9);
  assert.equal(store.getMemory(b.id).status, 'candidate');
  const hist = store.listAudit({ targetKind: 'memory', targetId: a.id, limit: 30 });
  assert.ok(hist.some((h) => h.op === 'promote' && h.actor === 'system'));
});

test('finished jobs older than 45 days are pruned', (t) => {
  const { store, jobs, clock } = setup(t);
  const j = jobs.enqueue('digest', {}, 'old');
  jobs.claim();
  jobs.complete(j.id);
  clock.t += 45 * DAY + 1;
  const out = runMaintenance(store, jobs, '', clock.t);
  assert.equal(out.prunedJobs, 1);
});

test('the newest backup is opened and checked at most every 30 days; the result is kept in meta', async (t) => {
  const { svc, store, dir, clock } = setup(t);
  const made = await svc.backup();
  assert.equal(made.ok, true, made.reason);
  const first = runMaintenance(store, null, dir, clock.t);
  assert.equal(first.backupWanted, false, 'a fresh backup exists');
  assert.ok(first.backupCheck && first.backupCheck.ok === true);
  assert.equal(store.getMeta('last_backup_check_ok', ''), '1');
  assert.equal(Number(store.getMeta('last_backup_check_at', '0')), clock.t);
  clock.t += 10 * DAY;
  assert.equal(runMaintenance(store, null, dir, clock.t).backupCheck, null, 'not again within 30 days');
  clock.t += 20 * DAY;
  assert.ok(runMaintenance(store, null, dir, clock.t).backupCheck, 'again after 30 days');
});
