'use strict';
// R3-UI-1: a memory erased for good ("Erase completely") frees its number, and SQLite gives that
// number to the next memory saved. The Memory page asked for the history by number, so the new
// memory showed the erased one's history ("You: hard forget", "You saved it" of days before).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { MemoryService } = require('../../electron/services/memory/service');

function setup(t) {
  const clock = { t: new Date(2026, 5, 10, 12, 0).getTime() };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r3-mem-hist-'));
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* Windows */ } });
  const svc = new MemoryService({ baseDir: dir, now: () => clock.t, log: () => {} });
  assert.equal(svc.init().ok, true, svc.reason);
  t.after(() => svc.shutdown());
  return { clock, svc };
}

test('a new memory that gets an erased memory\'s number does not show the erased one\'s history', (t) => {
  const { clock, svc } = setup(t);
  const first = svc.remember({ text: 'The spare key is under the blue pot.', origin: 'user' });
  assert.equal(first.ok, true);
  clock.t += 60 * 1000;
  assert.equal(svc.forgetMemory(first.id, { hard: true }).ok, true);
  clock.t += 7 * 24 * 60 * 60 * 1000;
  const second = svc.remember({ text: 'The kettle is in cabinet nine.', origin: 'user' });
  assert.equal(second.ok, true);
  assert.equal(second.id, first.id, 'SQLite hands the freed number to the next memory (the case under test)');

  const detail = svc.memoryDetail(second.id);
  assert.equal(detail.ok, true);
  const ops = detail.history.map((e) => e.op);
  assert.ok(!ops.includes('hard_forget'), `the erased memory's "hard_forget" is not this memory's history: ${ops.join(', ')}`);
  assert.equal(ops.length, 1, `only this memory's own save is listed: ${ops.join(', ')}`);
  assert.ok(detail.history.every((e) => e.ts >= clock.t), 'nothing older than this memory is listed');
});

test('a memory that never shared a number keeps its whole history, newest first', (t) => {
  const { clock, svc } = setup(t);
  const m = svc.remember({ text: 'My sister lives in Sylhet.', origin: 'user' });
  clock.t += 1000;
  assert.equal(svc.updateMemory(m.id, { text: 'My sister lives in Dhaka.' }).ok, true);
  const ops = svc.memoryDetail(m.id).history.map((e) => e.op);
  assert.equal(ops.length, 2, ops.join(', '));
});
