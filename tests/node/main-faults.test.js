'use strict';
// A9 (production readiness): an uncaught exception in the main process is logged, recorded, and
// offered a restart once; a burst of them (a fatal state) relaunches once, never in a loop.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const { createFaultPolicy, AFTER_FAULT_ARG } = require('../../electron/services/main-faults');

function rig(over = {}) {
  const clock = { t: 1000 };
  const seen = { records: [], prompts: 0, relaunches: [], logs: [] };
  const policy = createFaultPolicy({
    record: (kind, reason) => seen.records.push([kind, reason]),
    prompt: () => { seen.prompts += 1; return Promise.resolve('keep'); },
    relaunch: (args) => seen.relaunches.push(args),
    now: () => clock.t,
    isReady: () => true,
    argv: [],
    log: { error: (...a) => seen.logs.push(a.join(' ')), warn: (...a) => seen.logs.push(a.join(' ')) },
    ...over,
  });
  return { policy, clock, seen };
}

test('one uncaught exception: logged, recorded with a fixed reason word, one restart prompt', async () => {
  const { policy, seen } = rig();
  policy.onUncaught(new Error('boom C:\\Users\\x\\secret'));
  assert.equal(seen.logs.length, 1);
  assert.deepEqual(seen.records, [['app', 'uncaught_exception']]);
  assert.equal(seen.prompts, 1);
  assert.deepEqual(seen.relaunches, []);
  // A second one later in the run does not ask again.
  policy.onUncaught(new Error('again'));
  assert.equal(seen.prompts, 1);
});

test('"Restart now" on the prompt relaunches once', async () => {
  const { policy, seen } = rig({ prompt: () => Promise.resolve('restart') });
  policy.onUncaught(new Error('boom'));
  await new Promise((r) => setImmediate(r));
  assert.equal(seen.relaunches.length, 1);
  assert.ok(seen.relaunches[0].includes(AFTER_FAULT_ARG));
});

test('a burst (3 in 60 s) is a fatal state: relaunch once, with the after-fault mark', () => {
  const { policy, clock, seen } = rig({ prompt: () => new Promise(() => {}) });
  policy.onUncaught(new Error('1'));
  clock.t += 1000; policy.onUncaught(new Error('2'));
  clock.t += 1000; policy.onUncaught(new Error('3'));
  assert.equal(seen.relaunches.length, 1);
  clock.t += 1000; policy.onUncaught(new Error('4'));
  assert.equal(seen.relaunches.length, 1);
});

test('no crash loop: a run that was itself relaunched after a fault never relaunches again', async () => {
  let prompts = 0;
  const { policy, clock, seen } = rig({ argv: ['jarvis.exe', AFTER_FAULT_ARG], prompt: () => { prompts += 1; return Promise.resolve('restart'); } });
  for (let i = 0; i < 5; i += 1) { policy.onUncaught(new Error(String(i))); clock.t += 100; }
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(seen.relaunches, []);
  // It still tells the user once.
  assert.equal(prompts, 1);
});

test('spread-out exceptions are not a burst', () => {
  const { policy, clock, seen } = rig({ prompt: () => new Promise(() => {}) });
  for (let i = 0; i < 5; i += 1) { policy.onUncaught(new Error(String(i))); clock.t += 61000; }
  assert.deepEqual(seen.relaunches, []);
});

test('before the app is ready, or in a smoke run: log and record only', () => {
  const early = rig({ isReady: () => false });
  early.policy.onUncaught(new Error('x'));
  assert.equal(early.seen.prompts, 0);
  assert.deepEqual(early.seen.records, [['app', 'uncaught_exception']]);
  const smoke = rig({ smoke: true });
  for (let i = 0; i < 4; i += 1) smoke.policy.onUncaught(new Error('x'));
  assert.equal(smoke.seen.prompts, 0);
  assert.deepEqual(smoke.seen.relaunches, []);
});

test('an unhandled rejection is logged only (no prompt, no relaunch); a broken helper never throws', () => {
  const { policy, seen } = rig();
  policy.onRejection(new Error('late'));
  assert.equal(seen.logs.length, 1);
  assert.equal(seen.prompts, 0);
  const broken = rig({ record: () => { throw new Error('disk'); }, prompt: () => { throw new Error('no ui'); } });
  assert.doesNotThrow(() => broken.policy.onUncaught(new Error('x')));
});

test('main.js routes both process events through the policy', () => {
  const main = fs.readFileSync(path.join(__dirname, '../../electron/main.js'), 'utf8');
  assert.match(main, /process\.on\('uncaughtException', \(err\) => faultPolicy\.onUncaught\(err\)\)/);
  assert.match(main, /process\.on\('unhandledRejection', \(err\) => faultPolicy\.onRejection\(err\)\)/);
});
