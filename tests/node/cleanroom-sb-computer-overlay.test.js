'use strict';
// Clean-room black-box tests for electron/services/computer-overlay.js (docs/cleanroom/services-b.md, section 10).
// The HUD process is a stand-in: stdout/stderr are PassThrough streams, stdin records the JSON lines sent.
const test = require('node:test');
// The code under test unrefs its timers (they must not hold the app open). With nothing else keeping
// the event loop alive, node:test ends a test that waits on one as "still pending"; this interval
// holds the loop open for this file's tests only.
const keepAlive = setInterval(() => {}, 1000);
test.after(() => clearInterval(keepAlive));
const assert = require('node:assert/strict');
const path = require('path');
const { PassThrough } = require('stream');
const { EventEmitter } = require('events');
const { ComputerOverlay, LINGER_MS, POINTER_MAX_MS, RING_MAX_MS, SIGN_WAIT_MS, DRAW_GRACE_MS, DRAW_READY_WAIT_MS } = require('../../electron/services/computer-overlay');

function fakeChild(pid) {
  const c = new EventEmitter();
  c.pid = pid;
  c.stdout = new PassThrough();
  c.stderr = new PassThrough();
  c.sent = [];
  c.ended = false;
  c.killed = 0;
  c.stdin = Object.assign(new EventEmitter(), {
    writable: true,
    write: (line) => { c.sent.push(JSON.parse(line)); return true; },
    end: () => { c.ended = true; },
  });
  c.kill = () => { c.killed += 1; };
  return c;
}

function rig({ route = { ok: true, kind: 'windows-layered' }, locked = false, python = 'py.exe', script = path.join('rt', 'overlay_hud.py') } = {}) {
  const spawns = [];
  const kills = [];
  const steady = [];
  const stops = [];
  const guideStops = [];
  const state = { locked };
  let pid = 100;
  const overlay = new ComputerOverlay({
    onStop: (id, via) => stops.push([id, via]),
    onGuideStop: (via) => guideStops.push(via),
    spawnProcess: (command, args, opts) => { const child = fakeChild(pid += 1); spawns.push({ command, args, opts, child }); return child; },
    runtime: {
      resolveLaunch: () => ({ python, env: { FROM_LAUNCH: '1' }, mode: 'venv' }),
      resolveOverlayScript: () => script,
      killProcessTree: (p, o) => { kills.push([p, o]); return true; },
    },
    lookSign: { setSteady: (on) => steady.push(on) },
    isLocked: () => state.locked,
    route: () => route,
  });
  const child = () => spawns.at(-1)?.child;
  const say = (ev) => overlay._onLine(overlay.child, JSON.stringify(ev));
  const cmds = (name) => (child()?.sent || []).filter((m) => m.cmd === name);
  return { overlay, spawns, kills, steady, stops, guideStops, state, child, say, cmds };
}

const quietly = (fn) => {
  const { log, warn } = console;
  console.log = () => {}; console.warn = () => {};
  try { return fn(); } finally { console.log = log; console.warn = warn; }
};

test('constants', () => {
  assert.equal(LINGER_MS, 6000);
  assert.equal(POINTER_MAX_MS, 5 * 60 * 1000);
  assert.equal(RING_MAX_MS, 5 * 60 * 1000);
  assert.equal(SIGN_WAIT_MS, 10000);
  assert.equal(DRAW_GRACE_MS, 400);
  assert.equal(DRAW_READY_WAIT_MS, 10000);
});

test('a task: the process starts on task_queued, gets the state once ready; steps build the history', () => {
  const r = rig();
  quietly(() => r.overlay.event({ event: 'task_queued', id: 't1', task: 'Open Notepad', max_steps: 9 }));
  assert.equal(r.spawns.length, 1);
  const s = r.spawns[0];
  assert.equal(s.command, 'py.exe');
  assert.deepEqual(s.args, [path.join('rt', 'overlay_hud.py')]);
  assert.equal(s.opts.cwd, 'rt');
  assert.equal(s.opts.windowsHide, true);
  assert.deepEqual(s.opts.stdio, ['pipe', 'pipe', 'pipe']);
  assert.equal(s.opts.env.PYTHONIOENCODING, 'utf-8');
  assert.equal(s.opts.env.PYTHONUNBUFFERED, '1');
  assert.equal(s.opts.env.FROM_LAUNCH, '1');
  assert.equal(r.cmds('state').length, 0, 'nothing is sent before ready');
  assert.deepEqual(r.overlay.getState(), { ...r.overlay.getState(), phase: 'starting', id: 't1', task: 'Open Notepad', source: 'unknown', maxSteps: 9, step: 0, history: [] });
  assert.equal(r.overlay.isSteady(), true);

  quietly(() => r.say({ event: 'ready' }));
  assert.equal(r.overlay.ready, true);
  assert.equal(r.cmds('state').at(-1).state.phase, 'starting');
  assert.ok(r.cmds('marks').length >= 1);

  r.overlay.event({ event: 'task_starting', id: 't1', elapsed: '3' });
  assert.equal(r.overlay.getState().loadingFor, 3);
  r.overlay.event({ event: 'task_started', id: 'other' });
  assert.equal(r.overlay.getState().phase, 'starting', 'an event for another task is ignored');
  r.overlay.event({ event: 'task_started', id: 't1', max_steps: 12 });
  assert.equal(r.overlay.getState().phase, 'running');
  assert.equal(r.overlay.getState().maxSteps, 12);
  r.overlay.event({ event: 'step', id: 't1', step: 1, thought: 'look', action: 'click' });
  r.overlay.event({ event: 'step', id: 't1', step: 2, action: 'type' });
  const st = r.overlay.getState();
  assert.equal(st.step, 2);
  assert.equal(st.thought, 'look', 'a step without a thought keeps the last one');
  assert.deepEqual(st.history.map((h) => [h.step, h.thought, h.action]), [[1, 'look', 'click'], [2, '', 'type']]);
  assert.ok(st.history.every((h) => Number.isFinite(h.at) && h.at >= 0));
  for (let i = 3; i <= 50; i += 1) r.overlay.event({ event: 'step', id: 't1', step: i });
  assert.equal(r.overlay.getState().history.length, 40);
  assert.equal(r.overlay.getState().history[0].step, 11);
  assert.equal(r.cmds('state').at(-1).state.step, 50);
  quietly(() => r.overlay.destroy());
});

test('task_done lingers, then the HUD hides; stopping settles a running row; process_exit hides at once', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const r = rig();
  quietly(() => r.overlay.event({ event: 'task_queued', id: 'a', task: 'x' }));
  quietly(() => r.say({ event: 'ready' }));
  r.overlay.event({ event: 'step', id: 'a', step: 1 });
  r.overlay.event({ event: 'task_done', id: 'a', status: 'ok', summary: 'Done it' });
  const done = r.overlay.getState();
  assert.equal(done.phase, 'done');
  assert.equal(done.summary, 'Done it');
  assert.equal(done.steps, 1, 'steps falls back to the last step');
  t.mock.timers.tick(LINGER_MS - 450);
  assert.equal(r.cmds('state').at(-1).state.leaving, true);
  t.mock.timers.tick(450);
  assert.deepEqual(r.overlay.getState(), { phase: 'idle' });
  assert.equal(r.cmds('hide').length, 1);

  quietly(() => r.overlay.event({ event: 'task_queued', id: 'b', task: 'y' }));
  r.overlay.event({ event: 'step', id: 'b', step: 1 });
  r.overlay.event({ event: 'stopping' });
  assert.equal(r.overlay.getState().phase, 'stopping');
  r.overlay.event({ event: 'step', id: 'b', step: 2 });
  assert.equal(r.overlay.getState().phase, 'stopping', 'a step while stopping stays stopping');
  r.overlay.event({ event: 'process_exit' });
  assert.deepEqual(r.overlay.getState(), { phase: 'idle' });
  quietly(() => r.overlay.destroy());
});

test('show me how: cleaned steps, refused while locked; Next / Done from the HUD; the process ending takes it down', () => {
  const r = rig();
  const steps = [{ x: 10.4, y: '20', label: '  Click\n  File  ' }, { x: 'x', y: 1 }, { x: 200000, y: 0 }, ...Array.from({ length: 10 }, (_, i) => ({ x: i, y: i, label: 'L'.repeat(300) }))];
  assert.equal(quietly(() => r.overlay.showPointer(steps)), true);
  const p = r.overlay.getPointer();
  assert.equal(p.index, 0);
  assert.equal(p.steps.length, 6, 'at most 8 steps are kept before the bad ones are dropped');
  assert.deepEqual(p.steps[0], { x: 10, y: 20, label: 'Click File' });
  assert.equal(p.steps[1].label.length, 160);
  quietly(() => r.say({ event: 'ready' }));
  assert.equal(r.cmds('pointer').at(-1).pointer.index, 0, 'ready sends the pointer');
  r.say({ event: 'pointer', action: 'next' });
  assert.equal(r.overlay.getPointer().index, 1);
  r.state.locked = true;
  r.say({ event: 'pointer', action: 'next' });
  assert.equal(r.overlay.getPointer(), null, 'Next while locked closes it');
  assert.equal(r.overlay.showPointer(steps), false);
  r.state.locked = false;
  assert.equal(r.overlay.showPointer([]), false);
  r.overlay.showPointer(steps);
  quietly(() => r.overlay._onExit(r.overlay.child, 'exit 0'));
  assert.equal(r.overlay.getPointer(), null);
  assert.equal(r.overlay.child, null);
  quietly(() => r.overlay.destroy());
});

test('HUD events: stop goes to onStop with the task id, guide_stop to onGuideStop, layout is kept, unavailable stops restarts', () => {
  const r = rig();
  quietly(() => r.overlay.event({ event: 'task_queued', id: 'job-7', task: 'x' }));
  quietly(() => r.say({ event: 'stop', via: 'esc' }));
  quietly(() => r.say({ event: 'stop', id: 'given' }));
  assert.deepEqual(r.stops, [['job-7', 'esc'], ['given', 'hud']]);
  quietly(() => r.say({ event: 'guide_stop' }));
  assert.deepEqual(r.guideStops, ['hud']);
  r.say({ event: 'layout', pill: [1, 2, 3, 4] });
  assert.deepEqual(r.overlay.layout, { pill: [1, 2, 3, 4], stop: null, panel: null });
  quietly(() => r.overlay._onLine(r.overlay.child, 'not json at all'));
  quietly(() => r.say({ event: 'unavailable', reason: `no Tk ${'x'.repeat(400)}` }));
  assert.equal(r.overlay._unavailable.length, 300);
  quietly(() => r.overlay._onExit(r.overlay.child, 'exit 1'));
  quietly(() => r.overlay.event({ event: 'task_queued', id: 'next', task: 'y' }));
  assert.equal(r.spawns.length, 1, 'no new start after the HUD said it cannot run here');
  quietly(() => r.overlay.destroy());
});

test('no HUD on this system, or no Python: screen work runs without a process', () => {
  const none = rig({ route: { ok: false, reason: 'unavailable: no X display for the HUD window' } });
  quietly(() => none.overlay.event({ event: 'task_queued', id: 'a', task: 'x' }));
  assert.equal(none.spawns.length, 0);
  assert.equal(none.overlay.child, null);
  assert.equal(none.overlay.isSteady(), false);
  assert.equal(quietly(() => none.overlay.showDrawing({ shapes: [{ kind: 'circle' }], seconds: 3 })), false);
  const noPy = rig({ python: null });
  quietly(() => noPy.overlay.event({ event: 'task_queued', id: 'a', task: 'x' }));
  assert.equal(noPy.spawns.length, 0);
});

test('Linux Tk route: the system Python with its own arguments and a clean environment', () => {
  const old = { ...process.env };
  process.env.PYTHONPATH = 'bad';
  process.env.VIRTUAL_ENV = 'bad';
  try {
    const r = rig({ route: { ok: true, kind: 'linux-tk', command: '/usr/bin/python3', args: ['-I', '/opt/j/linux_hud.py'], script: '/opt/j/linux_hud.py' } });
    quietly(() => r.overlay.event({ event: 'task_queued', id: 'a', task: 'x' }));
    const s = r.spawns[0];
    assert.equal(s.command, '/usr/bin/python3');
    assert.deepEqual(s.args, ['-I', '/opt/j/linux_hud.py']);
    assert.equal(s.opts.cwd, path.dirname('/opt/j/linux_hud.py'));
    assert.equal(s.opts.env.PYTHONPATH, undefined);
    assert.equal(s.opts.env.VIRTUAL_ENV, undefined);
    assert.equal(s.opts.env.PYTHONUNBUFFERED, '1');
    quietly(() => r.overlay.destroy());
  } finally {
    process.env.PYTHONPATH = old.PYTHONPATH; if (old.PYTHONPATH === undefined) delete process.env.PYTHONPATH;
    process.env.VIRTUAL_ENV = old.VIRTUAL_ENV; if (old.VIRTUAL_ENV === undefined) delete process.env.VIRTUAL_ENV;
  }
});

test('recording sign: true only once the HUD says it is drawn; a lost sign calls onRecordingLost', async () => {
  const r = rig();
  const waiting = quietly(() => r.overlay.showRecording({ since: Date.now() - 1000, steps: 2 }, 5000));
  assert.equal(r.spawns.length, 1);
  quietly(() => r.say({ event: 'ready' }));
  const sent = r.cmds('recording').at(-1);
  assert.equal(sent.seq, 1);
  assert.equal(sent.recording.steps, 2);
  r.say({ event: 'recording', shown: true, seq: sent.seq });
  assert.equal(await waiting, true);
  assert.deepEqual(Object.keys(r.overlay.getRecording()).sort(), ['since', 'steps']);

  let lost = 0;
  r.overlay.onRecordingLost = () => { lost += 1; };
  r.overlay.setRecording({ since: Date.now(), steps: 3 });
  const latest = r.cmds('recording').at(-1).seq;
  r.say({ event: 'recording', shown: false, seq: latest });
  assert.equal(r.overlay.getRecording(), null);
  assert.equal(lost, 1);

  assert.equal(r.overlay.setRecording({ since: -5 }), false, 'a recording that cleans to nothing is refused');
  const timedOut = await r.overlay.showRecording({ since: Date.now(), steps: 0 }, 1);
  assert.equal(timedOut, false, 'no answer in time: false, and the sign is taken down');
  assert.equal(r.overlay.getRecording(), null);

  r.overlay.setRecording({ since: Date.now(), steps: 1 });
  quietly(() => r.overlay._onExit(r.overlay.child, 'crash'));
  assert.equal(lost, 2, 'the HUD going away during a recording is a lost sign');
  quietly(() => r.overlay.destroy());
});

test('destroy: shutdown, end, kill and a synchronous tree kill; later calls do nothing', () => {
  const r = rig();
  quietly(() => r.overlay.event({ event: 'task_queued', id: 'a', task: 'x' }));
  const child = r.child();
  quietly(() => r.overlay.destroy());
  assert.deepEqual(child.sent.at(-1), { cmd: 'shutdown' });
  assert.equal(child.ended, true);
  assert.equal(child.killed, 1);
  assert.deepEqual(r.kills, [[child.pid, { sync: true }]]);
  assert.equal(r.overlay.child, null);
  assert.equal(r.overlay.showPointer([{ x: 1, y: 1 }]), false);
  assert.equal(r.overlay.setRecording({ since: Date.now() }), false);
  r.overlay.event({ event: 'task_queued', id: 'b', task: 'y' });
  assert.equal(r.spawns.length, 1);
});
