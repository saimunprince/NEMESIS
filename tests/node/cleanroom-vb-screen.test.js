'use strict';
// Clean-room black-box tests for electron/services/voice-beta/screen.js (docs/cleanroom/voice-beta.md, section 6).
const test = require('node:test');
// The code under test unrefs its timers (they must not hold the app open). With nothing else keeping
// the event loop alive, node:test ends a test that waits on one as "still pending"; this interval
// holds the loop open for this file's tests only.
const keepAlive = setInterval(() => {}, 1000);
test.after(() => clearInterval(keepAlive));
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { VoiceBetaManager } = require('../../electron/services/voice-beta-manager');
const { ScreenPart } = require('../../electron/services/voice-beta/screen');
const { supports } = require('../../electron/platform/supports');

const dirs = [];
test.after(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });

function manager() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-cr-vb-screen-'));
  dirs.push(dir);
  const mgr = new VoiceBetaManager({ userDataDir: dir });
  const events = [];
  const window = [];
  mgr.setOverlay({ event: (e) => events.push(e) });
  mgr._sendToWindow = (channel, payload) => window.push({ channel, payload });
  return { mgr, events, window };
}

test('exports', () => assert.equal(typeof ScreenPart, 'function'));

test('start, step, end: HUD events with a beta-<n> id', () => {
  const { mgr, events } = manager();
  mgr._onScreen({ phase: 'start', task: '  open the mail  ', max_steps: 12 });
  assert.deepEqual(mgr._screen, { id: 'beta-1', maxSteps: 12 });
  assert.deepEqual(events[0], { event: 'task_queued', id: 'beta-1', source: 'voice', engine: true, max_steps: 12, task: 'open the mail' });
  assert.deepEqual(events[1], { event: 'task_started', id: 'beta-1', max_steps: 12 });
  mgr._onScreen({ phase: 'step', step: 2, label: 'clicking Send' });
  assert.deepEqual(events[2], { event: 'step', id: 'beta-1', step: 2, max_steps: 12, thought: 'clicking Send', action: '' });
  mgr._onScreen({ phase: 'end', status: 'weird', steps: 4 });
  assert.deepEqual(events[3], { event: 'task_done', id: 'beta-1', status: 'done', steps: 4, summary: '' });
  assert.equal(mgr._screen, null);
});

test('start without task text uses a default label; a new start ends the old task as stopped', () => {
  const { mgr, events } = manager();
  mgr._onScreen({ phase: 'start', max_steps: -1 });
  assert.equal(typeof events[0].task, 'string');
  assert.ok(events[0].task.length > 0);
  assert.equal(events[0].max_steps, undefined);
  mgr._onScreen({ phase: 'start' });
  assert.deepEqual(events[2], { event: 'task_done', id: 'beta-1', status: 'stopped', steps: undefined, summary: '' });
  assert.equal(events[3].id, 'beta-2');
});

test('steps and marks without a screen task are ignored', () => {
  const { mgr, events } = manager();
  mgr._onScreen({ phase: 'step', step: 1 });
  mgr._onScreen({ phase: 'check', ok: false });
  mgr._onScreen({ phase: 'nonsense' });
  assert.equal(events.length, 0);
});

test('a refused check goes to the HUD and to the page step view', () => {
  const { mgr, events, window } = manager();
  mgr._onScreen({ phase: 'start', task: 't' });
  mgr._onScreen({ phase: 'check', step: 1, tool: 'click', ok: false, reason: 'password field' });
  const mark = events.at(-1);
  assert.equal(mark.event, 'screen_mark');
  assert.equal(mark.id, 'beta-1');
  assert.equal(mark.phase, 'check');
  assert.equal(mark.ok, false);
  assert.equal(window.length, 1);
  assert.equal(window[0].channel, 'voice-beta:screen');
  assert.equal(window[0].payload.ok, false);
  assert.equal(typeof window[0].payload.at, 'number');
  mgr._onScreen({ phase: 'check', step: 2, tool: 'click', ok: true });
  assert.equal(window.length, 1, 'a passed check is not sent to the page');
});

test('a pointer preview mark loses its preview words while the switch is off', () => {
  const { mgr, events } = manager();
  mgr._onScreen({ phase: 'start', task: 't' });
  mgr._onScreen({ phase: 'target', step: 1, tool: 'click', points: [[1, 2]], preview: true, verb: 'click', name: 'Send' });
  const mark = events.at(-1);
  assert.equal(mark.event, 'screen_mark');
  assert.ok(!('preview' in mark) && !('verb' in mark) && !('name' in mark));
});

test('stop_all from the engine: task ends, drawing cleared, onEmergencyStop called with the reason', () => {
  const { mgr, events } = manager();
  const reasons = [];
  mgr.onEmergencyStop = (r) => reasons.push(r);
  mgr._onScreen({ phase: 'start', task: 't' });
  mgr._onScreen({ phase: 'stop_all', reason: 'spoken' });
  assert.deepEqual(events.slice(-2), [{ event: 'task_done', id: 'beta-1', status: 'stopped', steps: undefined, summary: '' }, { event: 'draw_clear' }]);
  mgr._onScreen({ phase: 'stop_all' });
  assert.deepEqual(reasons, ['spoken', 'voice']);
  mgr.onEmergencyStop = () => { throw new Error('x'); };
  const warn = console.warn; console.warn = () => {};
  try { mgr._onScreen({ phase: 'stop_all' }); } finally { console.warn = warn; }
});

test('emergencyStop without an engine: HUD cleared, task stopped, engine false', async () => {
  const { mgr, events } = manager();
  mgr._onScreen({ phase: 'start', task: 't' });
  events.length = 0;
  assert.deepEqual(await mgr.emergencyStop('app'), { ok: true, engine: false });
  assert.deepEqual(events, [
    { event: 'pointer_clear' },
    { event: 'stopping', id: 'beta-1' },
    { event: 'task_done', id: 'beta-1', status: 'stopped', steps: undefined, summary: '' },
  ]);
});

test('emergencyStop with an engine: stop-all request and the answer summary', async () => {
  const { mgr } = manager();
  mgr.child = {}; mgr.state = 'ready'; mgr._stopRetryMs = 1;
  const calls = [];
  mgr._request = async (m, r, b) => { calls.push([m, r, b]); return { status: 200, data: { latched: true, hands: true, live: 'yes', desks: '2', approvals: 1, tasks: ['a', 'b', 'c'] } }; };
  assert.deepEqual(await mgr.emergencyStop(''), { ok: true, engine: true, latched: true, hands: true, live: false, desks: 2, approvals: 1, tasks: 3 });
  assert.deepEqual(calls, [['POST', '/beta/stop-all', { reason: 'app' }]]);
  await mgr.emergencyStop('x'.repeat(60));
  assert.equal(calls[1][2].reason.length, 40);
  mgr._request = async () => ({ status: 503, data: {} });
  const bad = await mgr.emergencyStop('app');
  assert.equal(bad.ok, false);
  assert.match(bad.error, /503/);
  mgr._request = async () => { throw Object.assign(new Error('x'), { code: 'engine_unreachable' }); };
  // Security fix BL-03: the stop is tried 3 times before it reports a failure.
  assert.deepEqual(await mgr.emergencyStop('app'), { ok: false, error: 'engine_unreachable', attempts: 3 });
});

test('declineOpenAsks: local questions answered no, engine banner closed', () => {
  const { mgr } = manager();
  const answers = [];
  mgr._localAsks = new Map([['a', (v) => answers.push(v)], ['b', () => { throw new Error('x'); }], ['c', (v) => answers.push(v)]]);
  let size = 2; let closed = null;
  mgr._approvals = { size: () => size, clear: () => { size = 0; } };
  mgr._sendApprovalClosed = (id) => { closed = id === null ? 'all' : id; };
  assert.deepEqual(mgr.declineOpenAsks(), { ok: true, declined: 5 });
  assert.deepEqual(answers, [false, false]);
  assert.equal(closed, 'all');
  assert.equal(size, 0);
});

test('_onPointer: show (at most 8 steps) or clear', () => {
  const { mgr, events } = manager();
  mgr._onPointer({ phase: 'show', steps: Array.from({ length: 10 }, (_, i) => ({ i })) });
  assert.equal(events[0].event, 'pointer');
  assert.equal(events[0].steps.length, 8);
  mgr._onPointer({ phase: 'show' });
  assert.deepEqual(events[1], { event: 'pointer', steps: [] });
  mgr._onPointer({ phase: 'hide' });
  assert.deepEqual(events[2], { event: 'pointer_clear' });
});

test('pointer preview switch and payload', () => {
  const { mgr } = manager();
  assert.equal(mgr._pointerPreviewOn(), false);
  mgr.saveConfig({ pointerPreview: true });
  assert.equal(mgr._pointerPreviewOn(), true);
  const on = { pointerPreview: true };
  const p = { screen: { aim: 'claude' } };
  assert.equal(mgr._pointerPreviewPayload(p, on), p);
  assert.deepEqual(p.screen, { aim: 'claude', pointer_preview: true });
  assert.deepEqual(mgr._pointerPreviewPayload({ screen: { aim: 'off' } }, on), { screen: { aim: 'off' } });
  assert.deepEqual(mgr._pointerPreviewPayload({ screen: { aim: 'claude' } }, { pointerPreview: false }), { screen: { aim: 'claude' } });
  assert.equal(mgr._pointerPreviewPayload(null, on), null);
  mgr._read = () => { throw new Error('x'); };
  assert.equal(mgr._pointerPreviewOn(), false);
});

test('screenHandsOn follows the platform and the screen setting', () => {
  const { mgr } = manager();
  assert.equal(mgr.screenHandsOn(), false, 'off until the user turns screen control on');
  mgr.saveConfig({ screen: 'claude' });
  assert.equal(mgr.screenHandsOn(), supports('screen.hands'));
});

test('overlay errors never escape', () => {
  const { mgr } = manager();
  mgr.setOverlay({ event: () => { throw new Error('hud gone'); } });
  const warn = console.warn; console.warn = () => {};
  try { mgr._overlayEvent({ event: 'x' }); } finally { console.warn = warn; }
  mgr.setOverlay(null);
  mgr._overlayEvent({ event: 'x' });
  mgr._endScreen('done');
});
