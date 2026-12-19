'use strict';
// The overlay's marks around one engine screen action (electron/services/overlay-marks.js), how
// computer-overlay.js keeps them and the step results (the action timeline), and how
// voice-beta/screen.js hands the engine's events on. All fakes: no HUD process, no engine, no window.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

require('./_ipc-electron-stub');

const {
  cleanScreenMark, emptyMarks, reduceMarks, marksForHud, resultOf, resultFor, withResult, settleRunning,
} = require('../../electron/services/overlay-marks');
const { ComputerOverlay } = require('../../electron/services/computer-overlay');
const { VoiceBetaManager } = require('../../electron/services/voice-beta-manager');

const mark = (phase, fields) => ({ event: 'screen_mark', ...cleanScreenMark(phase, fields) });
const run = (events) => events.reduce((m, ev, i) => reduceMarks(m, ev, 1000 + i), emptyMarks());

// ── Cleaning the engine's event ──────────────────────────────────────────

test('clean: only known phases, safe fields, a check never carries the window or program', () => {
  assert.equal(cleanScreenMark('step', { step: 1 }), null);
  assert.deepEqual(cleanScreenMark('target', { step: 3, tool: 'left_click', points: [[10.4, 20.6], [1, 2], [3, 4]] }),
    { phase: 'target', step: 3, tool: 'left_click', points: [[10, 21], [1, 2]] });
  assert.deepEqual(cleanScreenMark('target', { step: 'x', tool: 'a b<script>', points: [[1e9, 0], { x: 5, y: 6 }, [7, 8]] }),
    { phase: 'target', step: 0, tool: 'abscript', points: [[5, 6]] });
  const check = cleanScreenMark('check', { step: 2, tool: 'type', check: 'focus', ok: false, reason: ' a different\nwindow ', exe: 'secret.exe', window_kind: 'shell', title: 'Bank' });
  assert.deepEqual(check, { phase: 'check', step: 2, tool: 'type', check: 'focus', ok: false, reason: 'a different window' });
  assert.equal(cleanScreenMark('check', { check: 'nope', ok: 'yes' }).check, 'other');
  assert.equal(cleanScreenMark('check', { check: 'fresh', ok: 'yes' }).ok, null);
  assert.equal(cleanScreenMark('check', { check: 'fresh', ok: true, reason: 'kept only for a refusal' }).reason, '');
  // `part` (a later part of a type / key call) is kept only as a whole number from 1.
  assert.equal(cleanScreenMark('check', { check: 'password', ok: false, reason: 'r', part: 2 }).part, 2);
  for (const part of [0, -1, 1.5, '1', null, 1e9]) assert.equal('part' in cleanScreenMark('check', { check: 'focus', ok: false, part }), false, String(part));
  assert.equal('part' in cleanScreenMark('target', { step: 1, tool: 'type', points: [], part: 1 }), false);
});

test('settleRunning: a step that never said it ran loses "running"; other results stay', () => {
  const rows = [{ step: 1, result: 'ran', reason: '' }, { step: 2, result: 'running', reason: '' }, { step: 3 }];
  assert.deepEqual(settleRunning(rows), [{ step: 1, result: 'ran', reason: '' }, { step: 2 }, { step: 3 }]);
  assert.deepEqual(settleRunning(rows, { result: 'stopped', reason: '' })[1], { step: 2, result: 'stopped', reason: '' });
  const none = [{ step: 1, result: 'refused', reason: 'r' }];
  assert.equal(settleRunning(none), none);
  assert.equal(settleRunning(undefined), undefined);
  assert.equal(resultFor(rows, 2), 'running');
  assert.equal(resultFor(rows, 3), null);
  assert.equal(resultFor(rows, 9), null);
});

test('a refusal after part of a type call was sent draws no "not done" marker', () => {
  const m = run([
    mark('target', { step: 1, tool: 'left_click', points: [[5, 5]] }),
    mark('check', { step: 1, tool: 'left_click', check: 'focus', ok: false, reason: 'r', part: 1 }),
  ]);
  assert.equal(marksForHud(m).refused, null);
  assert.equal(marksForHud(m).target, null);
});

// ── The reducer ──────────────────────────────────────────────────────────

test('nothing happened: nothing to draw', () => {
  const hud = marksForHud(emptyMarks());
  assert.deepEqual(hud, { seq: 0, active: false, target: null, ripple: null, refused: null });
  assert.deepEqual(marksForHud(reduceMarks(emptyMarks(), { event: 'nonsense' })), hud);
});

test('target -> acted: the box shows, then goes and a ripple plays at the clicked point', () => {
  const t = run([mark('target', { step: 1, tool: 'left_click', points: [[400, 300]] })]);
  assert.deepEqual(marksForHud(t).target, { tool: 'left_click', points: [[400, 300]] });
  assert.equal(marksForHud(t).active, true);
  const a = reduceMarks(t, mark('acted', { step: 1, tool: 'left_click' }), 2000);
  const hud = marksForHud(a);
  assert.equal(hud.target, null);
  assert.deepEqual({ x: hud.ripple.x, y: hud.ripple.y }, { x: 400, y: 300 });
  assert.ok(hud.ripple.id > 0);
});

test('a drag ripples where the button came up; a scroll or a pointer move gets no ripple', () => {
  const drag = run([mark('target', { step: 1, tool: 'left_click_drag', points: [[1, 1], [9, 9]] }), mark('acted', { step: 1, tool: 'left_click_drag' })]);
  assert.deepEqual([marksForHud(drag).ripple.x, marksForHud(drag).ripple.y], [9, 9]);
  for (const tool of ['scroll', 'mouse_move']) {
    const m = run([mark('target', { step: 1, tool, points: [[5, 5]] }), mark('acted', { step: 1, tool })]);
    assert.equal(marksForHud(m).ripple, null, tool);
    assert.equal(marksForHud(m).target, null, tool);
  }
});

test('acted for another step than the box ripples nowhere (no guessed place)', () => {
  const m = run([mark('target', { step: 1, tool: 'left_click', points: [[5, 5]] }), mark('acted', { step: 2, tool: 'left_click' })]);
  assert.equal(marksForHud(m).ripple, null);
});

test('a refusal before the input: the box becomes a refusal marker with the reason, no ripple', () => {
  const m = run([
    mark('target', { step: 4, tool: 'left_click', points: [[700, 500]] }),
    mark('check', { step: 4, tool: 'left_click', check: 'fresh', ok: false, reason: 'the screen changed since your last look' }),
  ]);
  const hud = marksForHud(m);
  assert.equal(hud.target, null);
  assert.equal(hud.ripple, null);
  assert.deepEqual({ ...hud.refused, id: 0 }, { id: 0, check: 'fresh', reason: 'the screen changed since your last look', x: 700, y: 500 });
});

test('checks that passed or could not run draw nothing; after-input checks are no refusal marker', () => {
  const target = mark('target', { step: 1, tool: 'left_click', points: [[1, 2]] });
  for (const ok of [true, null]) {
    const m = run([target, mark('check', { step: 1, tool: 'left_click', check: 'fresh', ok })]);
    assert.equal(marksForHud(m).refused, null);
    assert.deepEqual(marksForHud(m).target.points, [[1, 2]]);
  }
  for (const check of ['effect', 'stuck']) {
    const m = run([target, mark('acted', { step: 1, tool: 'left_click' }), mark('check', { step: 1, tool: 'left_click', check, ok: false, reason: 'no visible change' })]);
    assert.equal(marksForHud(m).refused, null, check);
  }
});

test('a refusal with no place (typing) has no marker', () => {
  const m = run([mark('check', { step: 2, tool: 'type', check: 'password', ok: false, reason: 'the focused box is a password box' })]);
  assert.equal(marksForHud(m).refused, null);
});

test('a new step takes the old box down; clear takes everything down; ids never repeat', () => {
  const m = run([mark('target', { step: 1, tool: 'left_click', points: [[1, 2]] })]);
  assert.equal(marksForHud(reduceMarks(m, { event: 'step', step: 2 })).target, null);
  const rippled = reduceMarks(m, mark('acted', { step: 1, tool: 'left_click' }));
  const cleared = reduceMarks(rippled, { event: 'clear' });
  assert.deepEqual([marksForHud(cleared).target, marksForHud(cleared).ripple, marksForHud(cleared).refused], [null, null, null]);
  const next = run([]);
  assert.equal(reduceMarks(cleared, { event: 'clear' }), cleared);          // nothing to clear: same object, nothing sent
  assert.ok(emptyMarks(cleared.seq + 1).seq > marksForHud(rippled).ripple.id);
  assert.equal(next.seq, 0);
});

test('step results: only from the engine, only on a row that exists', () => {
  assert.deepEqual(resultOf(mark('target', { step: 1, tool: 'left_click', points: [[1, 1]] })), { result: 'running', reason: '' });
  assert.equal(resultOf(mark('target', { step: 1, tool: 'left_click', points: [] })), null);
  assert.deepEqual(resultOf(mark('acted', { step: 1, tool: 'type' })), { result: 'ran', reason: '' });
  assert.deepEqual(resultOf(mark('check', { step: 1, check: 'focus', ok: false, reason: 'r' })), { result: 'refused', reason: 'r' });
  // effect / stuck mean "it ran, nothing changed" only once the step ran.
  assert.deepEqual(resultOf(mark('check', { step: 1, check: 'effect', ok: false, reason: 'no visible change' }), 'ran'), { result: 'no_change', reason: 'no visible change' });
  assert.deepEqual(resultOf(mark('check', { step: 1, check: 'stuck', ok: false, reason: 'no progress' }), 'ran'), { result: 'no_change', reason: 'no progress' });
  for (const prior of [null, 'running', 'refused', 'partly']) {
    assert.equal(resultOf(mark('check', { step: 1, check: 'stuck', ok: false, reason: 'the screen never settled' }), prior), null, String(prior));
    assert.equal(resultOf(mark('check', { step: 1, check: 'effect', ok: false, reason: 'no visible change' }), prior), null, String(prior));
  }
  // A refusal before a later part of a type / key call: the earlier part(s) went.
  assert.deepEqual(resultOf(mark('check', { step: 1, tool: 'type', check: 'password', ok: false, reason: 'r', part: 1 })), { result: 'partly', reason: 'r' });
  assert.equal(resultOf(mark('check', { step: 1, check: 'fresh', ok: true })), null);
  assert.equal(resultOf({ event: 'step' }), null);
  const history = [{ step: 1, thought: 'a' }, { step: 2, thought: 'b' }];
  assert.deepEqual(withResult(history, 2, { result: 'ran', reason: '' })[1], { step: 2, thought: 'b', result: 'ran', reason: '' });
  assert.equal(withResult(history, 9, { result: 'ran', reason: '' }), history);
  assert.equal(withResult(history, 1, null), history);
});

// ── computer-overlay.js ──────────────────────────────────────────────────

function overlayWith() {
  const sent = [];
  const fakeChild = {
    stdout: { on() {} }, stderr: { on() {} }, on() {}, pid: 1,
    stdin: { on() {}, writable: true, write: (line) => { sent.push(JSON.parse(line)); return true; } },
  };
  const overlay = new ComputerOverlay({ lookSign: { setSteady() {} } });
  overlay._ensureProcess = function () { if (!this.child) { this.child = fakeChild; this.ready = true; } };
  return { overlay, sent, marks: () => sent.filter((m) => m.cmd === 'marks').map((m) => m.marks) };
}

test('overlay: a run of engine events draws the box, the ripple, and puts each result on its row', () => {
  const { overlay, marks } = overlayWith();
  overlay.event({ event: 'task_queued', id: 'beta-1', task: 'save it', source: 'voice' });
  overlay.event({ event: 'task_started', id: 'beta-1' });
  overlay.event({ event: 'step', id: 'beta-1', step: 1, thought: 'Clicking Save' });
  overlay.event({ id: 'beta-1', ...mark('target', { step: 1, tool: 'left_click', points: [[640, 360]] }) });
  assert.deepEqual(marks().at(-1).target, { tool: 'left_click', points: [[640, 360]] });
  assert.equal(overlay.getState().history[0].result, 'running');
  overlay.event({ id: 'beta-1', ...mark('acted', { step: 1, tool: 'left_click' }) });
  assert.equal(marks().at(-1).target, null);
  assert.deepEqual([marks().at(-1).ripple.x, marks().at(-1).ripple.y], [640, 360]);
  assert.equal(overlay.getState().history[0].result, 'ran');
  overlay.event({ event: 'step', id: 'beta-1', step: 2, thought: 'Typing' });
  overlay.event({ id: 'beta-1', ...mark('check', { step: 2, tool: 'type', check: 'focus', ok: false, reason: 'a different window is in front' }) });
  assert.deepEqual(overlay.getState().history.map((r) => [r.step, r.result, r.reason]), [[1, 'ran', ''], [2, 'refused', 'a different window is in front']]);
  overlay.event({ event: 'task_done', id: 'beta-1', status: 'done' });
  assert.deepEqual([marks().at(-1).target, marks().at(-1).ripple, marks().at(-1).refused], [null, null, null]);
  overlay.destroy();
});

test("overlay: marks of another run, or with no run, are ignored", () => {
  const { overlay, marks } = overlayWith();
  overlay.event({ id: 'beta-9', ...mark('target', { step: 1, tool: 'left_click', points: [[1, 1]] }) });
  assert.equal(marks().length, 0);
  overlay.event({ event: 'task_queued', id: 'beta-1', task: 't' });
  overlay.event({ id: 'beta-2', ...mark('target', { step: 1, tool: 'left_click', points: [[1, 1]] }) });
  assert.equal(overlay.getMarks().target, null);
  overlay.destroy();
});

test('overlay: stopping takes the box down at once (no input is about to run)', () => {
  const { overlay } = overlayWith();
  overlay.event({ event: 'task_queued', id: 'beta-1', task: 't' });
  overlay.event({ event: 'step', id: 'beta-1', step: 1, thought: 'x' });
  overlay.event({ id: 'beta-1', ...mark('target', { step: 1, tool: 'left_click', points: [[1, 1]] }) });
  overlay.event({ event: 'stopping', id: 'beta-1' });
  assert.equal(overlay.getMarks().target, null);
  overlay.destroy();
});

test('overlay: a step stopped while running says "Stopped", never "Running", in the done panel', () => {
  const { overlay } = overlayWith();
  overlay.event({ event: 'task_queued', id: 'beta-1', task: 't' });
  overlay.event({ event: 'task_started', id: 'beta-1' });
  overlay.event({ event: 'step', id: 'beta-1', step: 1, thought: 'Clicking' });
  overlay.event({ id: 'beta-1', ...mark('target', { step: 1, tool: 'left_click', points: [[100, 100]] }) });
  overlay.event({ event: 'stopping', id: 'beta-1' });
  assert.equal(overlay.getState().history[0].result, 'stopped');
  overlay.event({ event: 'task_done', id: 'beta-1', status: 'stopped' });
  assert.equal(overlay.getState().phase, 'done');
  assert.deepEqual(overlay.getState().history.map((r) => r.result), ['stopped']);
  overlay.destroy();
});

test('overlay: an input that ran just as the stop came still says it ran', () => {
  const { overlay } = overlayWith();
  overlay.event({ event: 'task_queued', id: 'beta-1', task: 't' });
  overlay.event({ event: 'step', id: 'beta-1', step: 1, thought: 'Clicking' });
  overlay.event({ id: 'beta-1', ...mark('target', { step: 1, tool: 'left_click', points: [[100, 100]] }) });
  overlay.event({ event: 'stopping', id: 'beta-1' });
  overlay.event({ id: 'beta-1', ...mark('acted', { step: 1, tool: 'left_click' }) });
  overlay.event({ event: 'task_done', id: 'beta-1', status: 'stopped' });
  assert.equal(overlay.getState().history[0].result, 'ran');
  overlay.destroy();
});

test('overlay: a target with no acted (the hands failed) loses "Running" at the next step and at the end', () => {
  const { overlay } = overlayWith();
  overlay.event({ event: 'task_queued', id: 'beta-1', task: 't' });
  overlay.event({ event: 'step', id: 'beta-1', step: 1, thought: 'Clicking' });
  overlay.event({ id: 'beta-1', ...mark('target', { step: 1, tool: 'left_click', points: [[1, 1]] }) });
  overlay.event({ event: 'step', id: 'beta-1', step: 2, thought: 'Clicking again' });
  assert.deepEqual(overlay.getState().history.map((r) => r.result), [undefined, undefined]);
  overlay.event({ id: 'beta-1', ...mark('target', { step: 2, tool: 'left_click', points: [[1, 1]] }) });
  overlay.event({ event: 'task_done', id: 'beta-1', status: 'done' });
  assert.deepEqual(overlay.getState().history.map((r) => r.result), [undefined, undefined]);
  overlay.destroy();
});

test('overlay: a target that arrives after the stop draws no box and sets no "running"', () => {
  const { overlay } = overlayWith();
  overlay.event({ event: 'task_queued', id: 'beta-1', task: 't' });
  overlay.event({ event: 'task_started', id: 'beta-1' });
  overlay.event({ event: 'step', id: 'beta-1', step: 1, thought: 'Clicking' });
  overlay.event({ event: 'stopping', id: 'beta-1' });
  overlay.event({ id: 'beta-1', ...mark('target', { step: 1, tool: 'left_click', points: [[100, 100]] }) });
  assert.equal(overlay.getMarks().target, null);
  assert.equal(overlay.getState().history[0].result, undefined);
  // A refusal that lands during the stop is still written on its row.
  overlay.event({ id: 'beta-1', ...mark('check', { step: 1, tool: 'left_click', check: 'fresh', ok: false, reason: 'r' }) });
  assert.equal(overlay.getState().history[0].result, 'refused');
  overlay.destroy();
});

test('overlay: a new run starts with no marks and higher ids; the HUD gets the marks when it is ready', () => {
  const { overlay, sent } = overlayWith();
  overlay.event({ event: 'task_queued', id: 'beta-1', task: 't' });
  overlay.event({ event: 'step', id: 'beta-1', step: 1, thought: 'x' });
  overlay.event({ id: 'beta-1', ...mark('target', { step: 1, tool: 'left_click', points: [[1, 1]] }) });
  overlay.event({ id: 'beta-1', ...mark('acted', { step: 1, tool: 'left_click' }) });
  const firstId = overlay.getMarks().ripple.id;
  overlay.event({ event: 'task_queued', id: 'beta-2', task: 't' });
  assert.deepEqual(overlay.getMarks(), { seq: overlay.getMarks().seq, active: false, target: null, ripple: null, refused: null });
  overlay.event({ event: 'step', id: 'beta-2', step: 1, thought: 'x' });
  overlay.event({ id: 'beta-2', ...mark('target', { step: 1, tool: 'left_click', points: [[1, 1]] }) });
  overlay.event({ id: 'beta-2', ...mark('acted', { step: 1, tool: 'left_click' }) });
  assert.ok(overlay.getMarks().ripple.id > firstId);
  sent.length = 0;
  overlay._onLine(overlay.child, JSON.stringify({ event: 'ready' }));
  assert.ok(sent.some((m) => m.cmd === 'marks'));
  overlay.destroy();
});

// ── voice-beta/screen.js ─────────────────────────────────────────────────

test('screen.js: target / acted / check reach the overlay cleaned; a refusal also reaches the page', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jv-marks-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const mgr = new VoiceBetaManager({ userDataDir: dir });
  const hud = [];
  const page = [];
  mgr.setOverlay({ event: (ev) => hud.push(ev) });
  mgr._sendToWindow = (channel, payload) => page.push([channel, payload]);
  // No run yet: nothing is handed on.
  mgr._onScreen({ phase: 'target', step: 1, tool: 'left_click', points: [[1, 2]] });
  assert.equal(hud.length, 0);
  mgr._onScreen({ phase: 'start', task: 'save', max_steps: 5 });
  hud.length = 0;
  mgr._onScreen({ phase: 'target', step: 1, tool: 'left_click', points: [[1, 2]] });
  mgr._onScreen({ phase: 'check', step: 1, tool: 'left_click', check: 'fresh', ok: true, reason: '', changed: 0.01 });
  mgr._onScreen({ phase: 'acted', step: 1, tool: 'left_click' });
  mgr._onScreen({ phase: 'check', step: 2, tool: 'type', check: 'focus', ok: false, reason: 'a different window is in front', exe: 'x.exe' });
  assert.deepEqual(hud.map((e) => [e.event, e.phase, e.id]), [
    ['screen_mark', 'target', 'beta-1'], ['screen_mark', 'check', 'beta-1'], ['screen_mark', 'acted', 'beta-1'], ['screen_mark', 'check', 'beta-1'],
  ]);
  assert.equal(hud[3].exe, undefined);
  assert.equal(page.length, 1);
  assert.equal(page[0][0], 'voice-beta:screen');
  assert.deepEqual({ ...page[0][1], at: 0 }, { phase: 'check', step: 2, tool: 'type', check: 'focus', ok: false, reason: 'a different window is in front', at: 0 });
  mgr._onScreen({ phase: 'end', status: 'done', steps: 2 });
});

// ── The engine's real sequences, end to end (screen.js -> computer-overlay.js) ──
//
// Recorded from jarvis-voice/jarvis_voice/screen.py with the stand-in hands of
// jarvis-voice/tests/test_screen_checks.py (no real screen or keyboard); the engine side of each
// order is pinned by jarvis-voice/tests/test_screen_marks.py RefusalSequenceTests.

// type "alice\thunter2\n": "alice" + Tab went, then the password check refused part 1 ("PARTLY DONE").
const PART_REFUSAL = [
  { phase: 'step', step: 1, label: 'Looking at the screen' },
  { phase: 'step', step: 2, label: 'Typing' },
  { phase: 'check', step: 2, tool: 'type', check: 'focus', ok: true, reason: '', window_kind: '', exe: 'notepad.exe', risk: '' },
  { phase: 'check', step: 2, tool: 'type', check: 'password', ok: true, reason: '' },
  { phase: 'check', step: 2, tool: 'type', check: 'fresh', ok: true, reason: '', changed: 0.0, near: 0, ignored: 0, probed: false, moving_near: false, learned: 0, ms: 16 },
  { phase: 'check', step: 2, tool: 'type', check: 'focus', ok: true, reason: '', window_kind: '', exe: 'notepad.exe', risk: '', part: 1 },
  { phase: 'check', step: 2, tool: 'type', check: 'password', ok: false, reason: 'the focused box is a password box', part: 1 },
];

// Three clicks on a screen that keeps changing: each refused by "fresh" (0 clicks done); the third
// is followed, on the same step, by the "never settled" stuck record.
const REFUSED_THEN_STUCK = [
  { phase: 'step', step: 1, label: 'Looking at the screen' },
  ...[2, 3, 4].flatMap((n) => [
    { phase: 'step', step: n, label: 'Clicking x' },
    { phase: 'target', step: n, tool: 'left_click', points: [[960, 540]] },
    { phase: 'check', step: n, tool: 'left_click', check: 'fresh', ok: false, reason: 'the screen changed since your last look (8.2% of it is different)', changed: 0.0823, probed: true },
  ]),
  { phase: 'check', step: 4, tool: 'left_click', check: 'stuck', ok: false, reason: 'the screen never settled', in_a_row: 3 },
];

function replay(t, events) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jv-marks-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const mgr = new VoiceBetaManager({ userDataDir: dir });
  const { overlay, marks } = overlayWith();
  const page = [];
  mgr.setOverlay(overlay);
  mgr._sendToWindow = (channel, payload) => page.push([channel, payload]);
  mgr._onScreen({ phase: 'start', task: 'do it', max_steps: 10 });
  for (const ev of events) mgr._onScreen(ev);
  t.after(() => overlay.destroy());
  return { overlay, marks, page, mgr };
}

test('replay: a type stopped part way is "partly", never "not done", on the HUD row and on the page', (t) => {
  const { overlay, marks, page, mgr } = replay(t, PART_REFUSAL);
  const rows = overlay.getState().history;
  assert.deepEqual(rows.map((r) => [r.step, r.result, r.reason]), [[1, undefined, undefined], [2, 'partly', 'the focused box is a password box']]);
  assert.equal(marks().some((m) => m.refused), false);
  assert.equal(page.length, 1);
  assert.equal(page[0][1].part, 1);
  assert.equal(page[0][1].exe, undefined);
  mgr._onScreen({ phase: 'end', status: 'done', steps: 2 });
  assert.equal(overlay.getState().history[1].result, 'partly');
});

test('replay: a refusal followed by "never settled" stays refused (nothing ran)', (t) => {
  const { overlay, mgr } = replay(t, REFUSED_THEN_STUCK);
  const rows = overlay.getState().history;
  assert.deepEqual(rows.map((r) => r.result), [undefined, 'refused', 'refused', 'refused']);
  assert.equal(rows[3].reason, 'the screen changed since your last look (8.2% of it is different)');
  mgr._onScreen({ phase: 'end', status: 'done', steps: 4 });
  assert.deepEqual(overlay.getState().history.map((r) => r.result), [undefined, 'refused', 'refused', 'refused']);
});

test('replay: a click that ran and changed nothing is "no visible change"', (t) => {
  const { overlay } = replay(t, [
    { phase: 'step', step: 1, label: 'Clicking Save' },
    { phase: 'target', step: 1, tool: 'left_click', points: [[10, 10]] },
    { phase: 'check', step: 1, tool: 'left_click', check: 'fresh', ok: true, reason: '' },
    { phase: 'acted', step: 1, tool: 'left_click' },
    { phase: 'check', step: 1, tool: 'left_click', check: 'effect', ok: false, reason: 'no visible change' },
  ]);
  assert.deepEqual(overlay.getState().history.map((r) => [r.result, r.reason]), [['no_change', 'no visible change']]);
});
