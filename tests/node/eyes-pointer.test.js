// "Show me how" (voice point_at -> computer-overlay.js -> overlay_hud.py): the
// pointer state Electron keeps, what it sends to the HUD process, and every way
// the ring comes down. No real process: the HUD is a stand-in that records lines.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const { ComputerOverlay, POINTER_MAX_MS } = require('../../electron/services/computer-overlay');

function overlayWith({ locked = false } = {}) {
  const sent = [];
  const fakeChild = {
    stdout: { on() {} }, stderr: { on() {} }, on() {}, pid: 1,
    stdin: { on() {}, writable: true, write: (line) => { sent.push(JSON.parse(line)); return true; } },
  };
  const state = { locked };
  const overlay = new ComputerOverlay({
    lookSign: { setSteady() {} },
    isLocked: () => state.locked,
    spawnProcess: () => fakeChild,
    runtime: { resolveLaunch: () => ({ python: 'py', env: {} }), resolveOverlayScript: () => path.join('x', 'overlay_hud.py') },
  });
  let spawned = 0;
  overlay._ensureProcess = function () { if (!this.child) { spawned += 1; this.child = fakeChild; this.ready = true; } };
  const pointerLines = () => sent.filter((m) => m.cmd === 'pointer');
  return { overlay, sent, pointerLines, state, spawned: () => spawned };
}

const STEPS = [{ x: -1000, y: 400, label: 'Click  File\n' }, { x: 50, y: 60, label: 'Then Save' }];

test('pointer: shows the first step on the HUD process, cleaned', () => {
  const { overlay, pointerLines, spawned } = overlayWith();
  assert.equal(overlay.showPointer(STEPS), true);
  assert.equal(spawned(), 1);
  assert.deepEqual(pointerLines().at(-1), { cmd: 'pointer', pointer: { steps: [{ x: -1000, y: 400, label: 'Click File' }, { x: 50, y: 60, label: 'Then Save' }], index: 0 } });
  overlay.destroy();
});

test('pointer: the engine event shows it and pointer_clear takes it down', () => {
  const { overlay, pointerLines } = overlayWith();
  overlay.event({ event: 'pointer', steps: STEPS });
  assert.equal(overlay.getPointer().index, 0);
  overlay.event({ event: 'pointer_clear' });
  assert.equal(overlay.getPointer(), null);
  assert.deepEqual(pointerLines().at(-1), { cmd: 'pointer', pointer: null });
  overlay.destroy();
});

test('pointer: Next walks the steps, Next on the last one and Done close it', () => {
  const { overlay, pointerLines } = overlayWith();
  overlay.showPointer(STEPS);
  overlay._onLine(overlay.child, JSON.stringify({ event: 'pointer', action: 'next' }));
  assert.equal(pointerLines().at(-1).pointer.index, 1);
  overlay._onLine(overlay.child, JSON.stringify({ event: 'pointer', action: 'next' }));
  assert.equal(overlay.getPointer(), null);
  overlay.showPointer(STEPS);
  overlay._onLine(overlay.child, JSON.stringify({ event: 'pointer', action: 'done' }));
  assert.equal(overlay.getPointer(), null);
  overlay.showPointer(STEPS);
  overlay._onLine(overlay.child, JSON.stringify({ event: 'pointer', action: 'gone' }));
  assert.equal(overlay.getPointer(), null);
  overlay.destroy();
});

test('pointer: a computer-control task takes it down (the agent is about to change the screen)', () => {
  const { overlay } = overlayWith();
  overlay.showPointer(STEPS);
  overlay.event({ event: 'task_queued', id: 't1', task: 'x' });
  assert.equal(overlay.getPointer(), null);
  overlay.destroy();
});

test('pointer: nothing while Jarvis is locked, and Next is refused once it locks', () => {
  const { overlay, state } = overlayWith({ locked: true });
  assert.equal(overlay.showPointer(STEPS), false);
  assert.equal(overlay.getPointer(), null);
  state.locked = false;
  overlay.showPointer(STEPS);
  state.locked = true;
  overlay._onLine(overlay.child, JSON.stringify({ event: 'pointer', action: 'next' }));
  assert.equal(overlay.getPointer(), null);
  overlay.destroy();
});

test('pointer: bad steps are dropped; none left = nothing shown', () => {
  const { overlay } = overlayWith();
  assert.equal(overlay.showPointer([{ x: 'a', y: 1 }, { x: 1e9, y: 0 }]), false);
  assert.equal(overlay.showPointer(Array.from({ length: 20 }, (_, i) => ({ x: i, y: i, label: 'x' }))), true);
  assert.equal(overlay.getPointer().steps.length, 8);
  overlay.destroy();
});

test('pointer: goes by itself after a while without Next, and when the HUD process exits', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { overlay } = overlayWith();
  overlay.showPointer(STEPS);
  t.mock.timers.tick(POINTER_MAX_MS - 1);
  assert.notEqual(overlay.getPointer(), null);
  t.mock.timers.tick(2);
  assert.equal(overlay.getPointer(), null);
  overlay.showPointer(STEPS);
  overlay._onExit(overlay.child, 'exit 1');
  assert.equal(overlay.getPointer(), null);
  overlay.destroy();
});

test('pointer: a HUD process that starts later gets the pointer when it is ready', () => {
  const { overlay, pointerLines } = overlayWith();
  overlay.ready = false;
  overlay._ensureProcess = function () { this.child = { stdin: { writable: true, write: () => true } }; };
  overlay.showPointer(STEPS);
  const sent = [];
  overlay.child.stdin.write = (line) => { sent.push(JSON.parse(line)); return true; };
  overlay._onLine(overlay.child, JSON.stringify({ event: 'ready' }));
  assert.equal(sent.filter((m) => m.cmd === 'pointer').length, 1);
  assert.equal(pointerLines().length, 0);
  overlay.destroy();
});

// ── the engine's "pointer" line reaches the overlay; any "stop" takes it down ──

test('voice manager: engine pointer events go to the overlay; interruptWork (Esc, lock) clears it', async () => {
  const fs = require('fs');
  const os = require('os');
  const { VoiceBetaManager } = require('../../electron/services/voice-beta-manager');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jv-eyes-'));
  const manager = new VoiceBetaManager({ userDataDir: dir });
  const events = [];
  manager.setOverlay({ event: (ev) => events.push(ev) });
  manager._onPointer({ event: 'pointer', phase: 'show', steps: Array.from({ length: 12 }, (_, i) => ({ x: i, y: i, label: 'x' })) });
  assert.equal(events.at(-1).event, 'pointer');
  assert.equal(events.at(-1).steps.length, 8);
  manager._onPointer({ event: 'pointer', phase: 'clear' });
  assert.deepEqual(events.at(-1), { event: 'pointer_clear' });
  events.length = 0;
  await manager.interruptWork();
  assert.deepEqual(events, [{ event: 'pointer_clear' }]);
  fs.rmSync(dir, { recursive: true, force: true });
});
