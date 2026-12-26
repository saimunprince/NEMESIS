'use strict';
// The update trial (plan R3) counts the crashes of this run only, including the main process's own faults.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createCrashRecords, crashesThisRun } = require('../../electron/services/crash-records');

test('crashesThisRun: an uncaught exception in main counts; the unclean end of the run before does not', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crash-trial-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let clock = 1000;
  const rec = createCrashRecords({ dir, now: () => clock });
  rec.record('window', 'crashed'); // a run before this one
  clock = 5000;
  fs.writeFileSync(path.join(dir, 'running.marker'), '1');
  assert.equal(rec.begin(), true); // the last run did not quit cleanly: recorded now, as 'app'
  assert.equal(crashesThisRun(rec.list(), 5000), 0);
  clock = 6000;
  rec.record('app', 'uncaught_exception');
  assert.equal(crashesThisRun(rec.list(), 5000), 1);
  rec.record('helper', 'crashed');
  assert.equal(crashesThisRun(rec.list(), 5000), 2);
  assert.equal(crashesThisRun(null, 5000), 0);
});
