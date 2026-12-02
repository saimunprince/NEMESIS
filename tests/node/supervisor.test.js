'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createSupervisor } = require('../../electron/services/supervisor');

// Fake clock + timers: advance(ms) fires due timers in order.
function fakeTime() {
  let t = 0;
  let seq = 0;
  const timers = new Map();
  return {
    now: () => t,
    setTimer: (fn, ms) => { const id = ++seq; timers.set(id, { at: t + ms, fn }); return id; },
    clearTimer: (id) => { timers.delete(id); },
    pending: () => [...timers.values()].map((x) => x.at - t),
    async advance(ms) {
      const end = t + ms;
      for (;;) {
        const due = [...timers.entries()].filter(([, x]) => x.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        timers.delete(due[0]);
        t = due[1].at;
        due[1].fn();
        await new Promise((r) => setImmediate(r)); // let start() promises settle
      }
      t = end;
    },
  };
}

function make(opts = {}) {
  const clock = fakeTime();
  const changes = [];
  const starts = [];
  const sup = createSupervisor({
    name: 'test',
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    onChange: (s) => changes.push(s.state),
    start: opts.noStart ? null : () => { starts.push(clock.now()); return opts.start ? opts.start() : Promise.resolve(); },
    ...opts.config,
  });
  return { sup, clock, changes, starts };
}

test('initial status is stopped with no restarts', () => {
  const { sup } = make();
  const s = sup.status();
  assert.equal(s.name, 'test');
  assert.equal(s.state, 'stopped');
  assert.equal(s.restarts, 0);
  assert.equal(s.lastExitCode, null);
  assert.equal(s.lastError, null);
});

test('unexpected exit restarts with exponential backoff 1s, 2s, 4s', async () => {
  const { sup, clock, starts } = make();
  sup.started();
  assert.deepEqual(sup.exited({ code: 1 }), { action: 'restart', delayMs: 1000 });
  assert.equal(sup.status().state, 'restarting');
  assert.equal(sup.status().lastExitCode, 1);
  await clock.advance(999);
  assert.equal(starts.length, 0);
  await clock.advance(1);
  assert.equal(starts.length, 1);
  assert.equal(sup.status().state, 'running', 'start() resolved -> running');

  assert.equal(sup.exited({ code: 1 }).delayMs, 2000);
  await clock.advance(2000);
  assert.equal(sup.exited({ code: 1 }).delayMs, 4000);
  assert.equal(sup.status().restarts, 3);
});

test('backoff is capped at maxDelayMs', () => {
  const { sup } = make({ noStart: true, config: { maxCrashes: 100, windowMs: 1 } });
  sup.started();
  let last;
  for (let i = 0; i < 10; i++) last = sup.exited({ code: 1 });
  assert.equal(last.delayMs, 30000);
});

test('gives up after 5 crashes within 2 minutes', async () => {
  const { sup, clock } = make();
  sup.started();
  for (let i = 0; i < 4; i++) {
    assert.equal(sup.exited({ code: 3 }).action, 'restart');
    await clock.advance(10000);
  }
  assert.deepEqual(sup.exited({ code: 3, error: 'boom' }), { action: 'give_up', reason: 'too_many_crashes' });
  const s = sup.status();
  assert.equal(s.state, 'failed');
  assert.equal(s.lastError, 'boom');
  assert.deepEqual(clock.pending(), [], 'no restart scheduled after giving up');
  // Further exits are ignored.
  assert.equal(sup.exited({ code: 3 }).action, 'ignore');
});

test('crashes spread beyond the window do not trip the limit', async () => {
  const { sup, clock } = make({ noStart: true });
  sup.started();
  for (let i = 0; i < 8; i++) {
    assert.equal(sup.exited({ code: 1 }).action, 'restart');
    await clock.advance(40000);  // > windowMs / 4 apart: at most 3 in any 2-minute window
    sup.started();
  }
});

test('a run stable for 5 minutes resets the backoff', async () => {
  const { sup, clock } = make({ noStart: true });
  sup.started();
  sup.exited({ code: 1 });
  sup.started();
  assert.equal(sup.exited({ code: 1 }).delayMs, 2000);
  sup.started();
  await clock.advance(5 * 60 * 1000);
  assert.equal(sup.exited({ code: 1 }).delayMs, 1000);
  assert.equal(sup.status().restarts, 1);
});

test('intentional stop cancels a pending restart and ignores later exits', async () => {
  const { sup, clock, starts } = make();
  sup.started();
  sup.exited({ code: 1 });
  sup.stop();
  assert.equal(sup.status().state, 'stopped');
  await clock.advance(60000);
  assert.equal(starts.length, 0);
  assert.equal(sup.exited({ code: 0 }).action, 'ignore');
  assert.equal(sup.status().state, 'stopped');
});

test('stop while running: the exit that follows does not restart', async () => {
  const { sup, clock, starts } = make();
  sup.started();
  sup.stop();
  assert.equal(sup.exited({ code: null }).action, 'ignore');
  await clock.advance(60000);
  assert.equal(starts.length, 0);
});

test('fatal (configuration) exit fails at once with no retries', async () => {
  const { sup, clock, starts } = make();
  sup.started();
  assert.deepEqual(sup.exited({ error: 'no key', fatal: true }), { action: 'give_up', reason: 'fatal' });
  assert.equal(sup.status().state, 'failed');
  await clock.advance(60000);
  assert.equal(starts.length, 0);
});

test('a restart whose start() rejects with a fatal error stops retrying', async () => {
  const err = Object.assign(new Error('runtime missing'), { fatal: true });
  const { sup, clock, starts } = make({ start: () => Promise.reject(err) });
  sup.started();
  sup.exited({ code: 1 });
  await clock.advance(1000);
  assert.equal(starts.length, 1);
  assert.equal(sup.status().state, 'failed');
  assert.equal(sup.status().lastError, 'runtime missing');
  await clock.advance(60000);
  assert.equal(starts.length, 1);
});

test('a restart whose start() rejects (non-fatal) backs off again', async () => {
  let fail = true;
  const { sup, clock, starts } = make({ start: () => (fail ? Promise.reject(new Error('died on boot')) : Promise.resolve()) });
  sup.started();
  sup.exited({ code: 1 });
  await clock.advance(1000);
  assert.equal(sup.status().state, 'restarting');
  assert.deepEqual(clock.pending(), [2000]);
  fail = false;
  await clock.advance(2000);
  assert.equal(starts.length, 2);
  assert.equal(sup.status().state, 'running');
});

test('start() throwing synchronously counts as a crash', async () => {
  const { sup, clock } = make({ start: () => { throw new Error('spawn ENOENT'); } });
  sup.started();
  sup.exited({ code: 1 });
  await clock.advance(1000);
  assert.equal(sup.status().state, 'restarting');
  assert.equal(sup.status().lastError, 'spawn ENOENT');
});

test('a stop during the restart start() is not undone when start() settles', async () => {
  let resolveStart;
  const { sup, clock } = make({ start: () => new Promise((r) => { resolveStart = r; }) });
  sup.started();
  sup.exited({ code: 1 });
  await clock.advance(1000);
  sup.stop();
  resolveStart();
  await new Promise((r) => setImmediate(r));
  assert.equal(sup.status().state, 'stopped');
});

test('reset clears the failed state and crash history', () => {
  const { sup } = make({ noStart: true });
  sup.started();
  sup.exited({ fatal: true });
  assert.equal(sup.status().state, 'failed');
  sup.reset();
  assert.equal(sup.status().state, 'stopped');
  assert.equal(sup.status().restarts, 0);
  sup.started();
  assert.equal(sup.exited({ code: 1 }).delayMs, 1000);
});

test('onChange fires on each state change with the status object', async () => {
  const { sup, clock, changes } = make();
  sup.started();
  sup.exited({ code: 1 });
  await clock.advance(1000);
  sup.started(); // a synchronous start() reports "up" itself
  sup.stop();
  assert.deepEqual(changes, ['running', 'restarting', 'running', 'stopped']);
});

test('a throwing onChange does not break the supervisor', () => {
  const sup = createSupervisor({ onChange: () => { throw new Error('x'); }, start: null });
  sup.started();
  assert.equal(sup.status().state, 'running');
});

test('dispose cancels timers and ignores everything after', async () => {
  const { sup, clock, starts } = make();
  sup.started();
  sup.exited({ code: 1 });
  sup.dispose();
  await clock.advance(60000);
  assert.equal(starts.length, 0);
  assert.equal(sup.exited({ code: 1 }).action, 'ignore');
});

test('managers load with the supervisor wired (voice engine status getter)', () => {
  const os = require('os');
  const fs = require('fs');
  const path = require('path');
  const { VoiceBetaManager } = require('../../electron/services/voice-beta-manager');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sup-'));
  const mgr = new VoiceBetaManager({ userDataDir: dir });
  assert.equal(mgr.getSupervisorStatus().name, 'voice-engine');
  assert.equal(mgr.getSupervisorStatus().state, 'stopped');
  mgr.stop();
  assert.equal(mgr.getSupervisorStatus().state, 'stopped');
  mgr.shutdown();
});

// ── Voice engine wiring, with a fake engine (a Node script that speaks the engine's stdout protocol) ──

const FAKE_ENGINE = `
const fs = require('fs');
const plan = JSON.parse(fs.readFileSync('plan.json', 'utf8'));
const runs = fs.existsSync('runs.txt') ? Number(fs.readFileSync('runs.txt', 'utf8')) : 0;
fs.writeFileSync('runs.txt', String(runs + 1));
const step = plan[Math.min(runs, plan.length - 1)];
if (step === 'fatal') { console.log(JSON.stringify({ event: 'fatal', code: 'no_token', message: 'no token' })); setTimeout(() => process.exit(2), 20); }
else {
  console.log(JSON.stringify({ event: 'ready', port: 5999, pipecat: 'fake' }));
  if (step === 'crash') setTimeout(() => process.exit(3), 100);
  else setInterval(() => {}, 1000);
}
`;

function fakeEngineManager(plan) {
  const os = require('os');
  const fs = require('fs');
  const path = require('path');
  const { VoiceBetaManager } = require('../../electron/services/voice-beta-manager');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sup-engine-'));
  const server = path.join(dir, 'fake-engine.js');
  fs.writeFileSync(server, FAKE_ENGINE);
  fs.writeFileSync(path.join(dir, 'plan.json'), JSON.stringify(plan));
  const mgr = new VoiceBetaManager({
    userDataDir: dir,
    describeRuntime: () => ({ ok: true, python: process.execPath, server, missing: [] }),
  });
  const runs = () => (fs.existsSync(path.join(dir, 'runs.txt')) ? Number(fs.readFileSync(path.join(dir, 'runs.txt'), 'utf8')) : 0);
  return { mgr, runs };
}

const waitFor = async (cond, ms = 8000) => {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 25));
  }
};

test('voice engine: an unexpected exit is restarted by the supervisor', async () => {
  const { mgr, runs } = fakeEngineManager(['crash', 'stay']);
  try {
    await mgr._ensureEngine();
    assert.equal(mgr.getSupervisorStatus().state, 'running');
    await waitFor(() => mgr.getSupervisorStatus().state === 'restarting');
    assert.equal(mgr.state, 'error');
    assert.equal(mgr.getSupervisorStatus().lastExitCode, 3);
    await waitFor(() => mgr.state === 'ready' && runs() === 2);
    assert.equal(mgr.getSupervisorStatus().state, 'running');
    assert.equal(mgr.getSupervisorStatus().restarts, 1);
  } finally {
    mgr.shutdown();
  }
});

test('voice engine: a user stop never restarts', async () => {
  const { mgr, runs } = fakeEngineManager(['stay']);
  try {
    await mgr._ensureEngine();
    mgr.stop();
    assert.equal(mgr.getSupervisorStatus().state, 'stopped');
    await new Promise((r) => setTimeout(r, 1500));
    assert.equal(runs(), 1);
    assert.equal(mgr.state, 'stopped');
  } finally {
    mgr.shutdown();
  }
});

test('voice engine: a fatal start during a restart fails with no further retries', async () => {
  const { mgr, runs } = fakeEngineManager(['crash', 'fatal']);
  try {
    await mgr._ensureEngine();
    await waitFor(() => mgr.getSupervisorStatus().state === 'failed');
    await new Promise((r) => setTimeout(r, 1500));
    assert.equal(runs(), 2);
    assert.equal(mgr.state, 'error');
  } finally {
    mgr.shutdown();
  }
});

test('voice engine: a user start that fails is not retried by the supervisor', async () => {
  const { mgr, runs } = fakeEngineManager(['fatal']);
  try {
    await assert.rejects(mgr._ensureEngine());
    await new Promise((r) => setTimeout(r, 1500));
    assert.equal(runs(), 1);
    assert.equal(mgr.getSupervisorStatus().state, 'stopped');
  } finally {
    mgr.shutdown();
  }
});
