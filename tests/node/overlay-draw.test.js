// Free drawing on the screen, the app side. The engine's `draw` events (jarvis-voice draw.py, brain tool
// draw_on_screen) -> voice-beta/draw.js -> overlay-marks.js kind "draw" -> computer-overlay.js -> the HUD
// process (a stand-in that records lines here). Also the switch: voice config `drawOnScreen`, off by
// default, and the engine payload's `screen.draw`.
//
// Stand-ins only: no HUD process, no window, no mouse or keyboard.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const marksLib = require('../../electron/services/overlay-marks');
const { cleanDrawing, cleanDrawText, cleanScreenMark, emptyMarks, reduceMarks, marksForHud, isInputMark } = marksLib;
const { ComputerOverlay, DRAW_GRACE_MS, DRAW_READY_WAIT_MS } = require('../../electron/services/computer-overlay');
const { DrawPart } = require('../../electron/services/voice-beta/draw');
const { ScreenPart } = require('../../electron/services/voice-beta/screen');
const { supports } = require('../../electron/platform/supports');
const { VoiceBetaManager } = require('../../electron/services/voice-beta-manager');

const SHOW = {
  phase: 'show', seconds: 6,
  shapes: [
    { kind: 'arrow', at: [300.4, 200], from: [100, 80], text: 'Click  here\n', color: 'red' },
    { kind: 'circle', rect: [500, 150, 620, 190], text: '', color: 'green' },
  ],
};

// ── overlay-marks.js: the draw kind ──────────────────────────────────────────

test('cleanDrawing keeps only known shapes, their place, a clean label and a colour of the fixed set', () => {
  assert.deepEqual(cleanDrawing(SHOW), {
    seconds: 6,
    shapes: [
      { kind: 'arrow', at: [300, 200], rect: null, text: 'Click here', color: 'red', from: [100, 80] },
      { kind: 'circle', at: null, rect: [500, 150, 620, 190], text: '', color: 'green' },
    ],
  });
  for (const bad of [null, {}, { phase: 'clear' }, { phase: 'show' }, { phase: 'show', shapes: 'x' }, { phase: 'show', shapes: [] }, { ...SHOW, phase: 'other' }]) {
    assert.equal(cleanDrawing(bad), null, JSON.stringify(bad));
  }
  const dropped = [
    { kind: 'line', at: [1, 2] },                              // unknown kind
    { kind: 'box' },                                           // no place
    { kind: 'box', at: [1, 2], rect: [0, 0, 5, 5] },           // two places
    { kind: 'box', rect: [10, 10, 5, 20] },                    // an empty rect
    { kind: 'box', rect: [0, 0, 1e9, 10] },                    // off any desktop
    { kind: 'circle', at: ['1', 2] },                          // not numbers
    { kind: 'circle', at: [NaN, 2] },
    { kind: 'text', at: [1, 2] },                              // a label with no words
    { kind: 'text', at: [1, 2], text: '\u202e\u200b  ' },      // ... or only hidden characters
    'arrow', null, 7,
  ];
  for (const shape of dropped) assert.equal(cleanDrawing({ phase: 'show', shapes: [shape] }), null, JSON.stringify(shape));
  const odd = cleanDrawing({ phase: 'show', seconds: 'long', shapes: [{ kind: 'box', at: [5, 5], color: 'url(x)', from: [1, 1], onclick: 'x', extra: '<script>' }] });
  assert.deepEqual(odd, { seconds: 6, shapes: [{ kind: 'box', at: [5, 5], rect: null, text: '', color: 'blue' }] });   // `from` is an arrow's only
});

test('cleanDrawing caps the count, the label and the lifetime', () => {
  const many = cleanDrawing({ phase: 'show', seconds: 3, shapes: Array.from({ length: 40 }, (_, i) => ({ kind: 'circle', at: [i, i] })) });
  assert.equal(many.shapes.length, marksLib.DRAW_MAX_SHAPES);
  assert.equal(marksLib.DRAW_MAX_SHAPES, 6);
  const long = cleanDrawing({ phase: 'show', shapes: [{ kind: 'text', at: [1, 1], text: 'x'.repeat(500) }] });
  assert.equal(Array.from(long.shapes[0].text).length, marksLib.DRAW_TEXT_CHARS);
  assert.ok(long.shapes[0].text.endsWith('…'));
  assert.equal(cleanDrawing({ ...SHOW, seconds: 0.1 }).seconds, marksLib.DRAW_MIN_S);
  assert.equal(cleanDrawing({ ...SHOW, seconds: 9999 }).seconds, marksLib.DRAW_MAX_S);
  assert.equal(cleanDrawing({ ...SHOW, seconds: Infinity }).seconds, marksLib.DRAW_DEFAULT_S);
  assert.equal(cleanDrawing({ ...SHOW, seconds: 4.26 }).seconds, 4.3);
});

test('cleanDrawText: one line, no control or direction-override characters, Bangla kept whole', () => {
  assert.equal(cleanDrawText('  Click\r\n\there\u0000 '), 'Click here');
  assert.equal(cleanDrawText('safe\u202Eexe.txt\u2066x\u2069\uFEFF\u200B\u00AD'), 'safeexe.txtx');
  assert.equal(cleanDrawText('a\uE000b\uD800c'), 'abc');            // private use, a broken surrogate
  assert.equal(cleanDrawText('এখানে ক্লিক করুন'), 'এখানে ক্লিক করুন');
  assert.equal(cleanDrawText('র\u200d্য'), 'র\u200d্য');             // the joiner Bangla needs stays
  assert.equal(cleanDrawText('😀 ok'), '😀 ok');
  assert.equal(cleanDrawText(42), '');
  assert.equal(cleanDrawText({ toString: () => 'x' }), '');
  assert.equal(cleanDrawText('abcdef', 4), 'abc…');
});

test('reduceMarks: a drawing has its own id, a new one replaces it, draw_clear takes it', () => {
  const drawing = cleanDrawing(SHOW);
  let m = reduceMarks(emptyMarks(), { event: 'draw', drawing }, 5);
  assert.equal(m.draw.id, m.seq);
  assert.deepEqual(marksForHud(m).draw, { id: m.seq, seconds: 6, shapes: drawing.shapes });
  assert.equal(m.active, false, 'a drawing is not an engine action mark');
  const first = m.draw.id;
  m = reduceMarks(m, { event: 'draw', drawing });
  assert.ok(m.draw.id > first);
  m = reduceMarks(m, { event: 'draw_clear' });
  assert.equal(m.draw, null);
  assert.equal(reduceMarks(m, { event: 'draw_clear' }), m);
  assert.equal(reduceMarks(m, { event: 'draw', drawing: null }), m);
  assert.equal(reduceMarks(m, { event: 'draw', drawing: { seconds: 6, shapes: [] } }), m);
});

test('reduceMarks: the drawing goes when a screen input is about to run or ran, and stays for looks', () => {
  const drawing = cleanDrawing(SHOW);
  const start = () => reduceMarks(emptyMarks(), { event: 'draw', drawing }, 1);
  const mark = (phase, fields) => ({ event: 'screen_mark', ...cleanScreenMark(phase, { step: 1, ...fields }) });
  // Stays: a run's clear, a new step (a screenshot is a step), a wait, a check, a target with no place.
  for (const ev of [{ event: 'clear' }, { event: 'step', step: 2 }, mark('acted', { tool: 'wait' }), mark('target', { tool: 'key', points: [] }),
    mark('check', { tool: 'left_click', check: 'fresh', ok: true }), mark('check', { tool: 'left_click', check: 'focus', ok: false, reason: 'x' })]) {
    assert.ok(reduceMarks(start(), ev, 2).draw, JSON.stringify(ev));
    assert.equal(isInputMark(ev), false, JSON.stringify(ev));
  }
  // Goes: a click's target, and an input that ran (typing has no target, only `acted`).
  const aimed = reduceMarks(start(), mark('target', { tool: 'left_click', points: [[10, 20]] }), 2);
  assert.equal(aimed.draw, null);
  assert.deepEqual(aimed.target.points, [[10, 20]]);
  assert.equal(reduceMarks(start(), mark('acted', { tool: 'type' }), 2).draw, null);
  assert.equal(reduceMarks(start(), mark('acted', { tool: 'key' }), 2).draw, null);
});

test('a drawing never changes an action mark, and marksForHud is exactly as before without one', () => {
  assert.deepEqual(marksForHud(emptyMarks()), { seq: 0, active: false, target: null, ripple: null, refused: null });
  const events = [
    { event: 'screen_mark', ...cleanScreenMark('target', { step: 1, tool: 'left_click', points: [[10, 20]] }) },
    { event: 'screen_mark', ...cleanScreenMark('acted', { step: 1, tool: 'left_click' }) },
    { event: 'screen_mark', ...cleanScreenMark('target', { step: 2, tool: 'left_click', points: [[30, 40]] }) },
    { event: 'screen_mark', ...cleanScreenMark('check', { step: 2, tool: 'left_click', check: 'fresh', ok: false, reason: 'the screen changed' }) },
  ];
  const plain = events.reduce((m, ev) => reduceMarks(m, ev, 9), emptyMarks());
  // The same run with a drawing put up before every event.
  const drawn = events.reduce((m, ev) => reduceMarks(reduceMarks(m, { event: 'draw', drawing: cleanDrawing(SHOW) }, 9), ev, 9), emptyMarks());
  const strip = (m) => { const { seq, draw, ...rest } = marksForHud(m); return JSON.parse(JSON.stringify(rest).replace(/"id":\d+/g, '"id":0')); };
  assert.deepEqual(strip(drawn), strip(plain));
  assert.ok(marksForHud(drawn).draw, 'the last event was a check, not an input: the drawing put up before it is still there');
  const gone = reduceMarks(reduceMarks(emptyMarks(), { event: 'draw', drawing: cleanDrawing(SHOW) }), { event: 'draw_clear' });
  assert.equal('draw' in marksForHud(gone), false);
});

// ── computer-overlay.js ──────────────────────────────────────────────────────

function overlayWith({ locked = false, onStop, onGuideStop, hud = true, ready = true } = {}) {
  const sent = [];
  const fakeChild = {
    stdout: { on() {} }, stderr: { on() {} }, on() {}, pid: 1,
    stdin: { on() {}, writable: true, write: (line) => { sent.push(JSON.parse(line)); return true; } },
  };
  const state = { locked };
  const overlay = new ComputerOverlay({
    onStop, onGuideStop,
    lookSign: { setSteady() {} },
    isLocked: () => state.locked,
    spawnProcess: () => fakeChild,
    runtime: { resolveLaunch: () => ({ python: 'py', env: {} }), resolveOverlayScript: () => path.join('x', 'overlay_hud.py') },
  });
  overlay._ensureProcess = function () { if (hud && !this.child) { this.child = fakeChild; this.ready = ready; } };
  const marks = () => sent.filter((m) => m.cmd === 'marks').map((m) => m.marks);
  return { overlay, sent, marks, state, fakeChild };
}

test('overlay: a draw event starts the HUD process and sends the drawing; draw_clear takes it down', () => {
  const { overlay, marks } = overlayWith();
  overlay.event({ event: 'draw', drawing: cleanDrawing(SHOW) });
  assert.equal(marks().at(-1).draw.shapes.length, 2);
  assert.equal(overlay.getDrawing().shapes[0].text, 'Click here');
  overlay.event({ event: 'draw_clear' });
  assert.equal('draw' in marks().at(-1), false);
  assert.equal(overlay.getDrawing(), null);
  overlay.destroy();
});

test('overlay: the drawing goes by itself after its own seconds', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { overlay, marks } = overlayWith();
  overlay.event({ event: 'draw', drawing: cleanDrawing({ ...SHOW, seconds: 3 }) });
  t.mock.timers.tick(3000 + DRAW_GRACE_MS - 1);
  assert.ok(overlay.getDrawing());
  t.mock.timers.tick(2);
  assert.equal(overlay.getDrawing(), null);
  assert.equal('draw' in marks().at(-1), false);
  // A new drawing starts its own time; the old timer never takes the new one down early.
  overlay.event({ event: 'draw', drawing: cleanDrawing({ ...SHOW, seconds: 10 }) });
  t.mock.timers.tick(5000);
  overlay.event({ event: 'draw', drawing: cleanDrawing({ ...SHOW, seconds: 10 }) });
  t.mock.timers.tick(9000);
  assert.ok(overlay.getDrawing());
  t.mock.timers.tick(1000 + DRAW_GRACE_MS + 1);
  assert.equal(overlay.getDrawing(), null);
  overlay.destroy();
});

test('overlay: nothing is drawn while locked, and the lock takes a drawing down', () => {
  const { overlay, sent, state } = overlayWith({ locked: true });
  assert.equal(overlay.showDrawing(cleanDrawing(SHOW)), false);
  assert.equal(overlay.getDrawing(), null);
  assert.equal(sent.length, 0);
  state.locked = false;
  assert.equal(overlay.showDrawing(cleanDrawing(SHOW)), true);
  overlay.clearDrawing();   // what main.js calls on the lock
  assert.equal(overlay.getDrawing(), null);
  overlay.destroy();
  const main = fs.readFileSync(path.join(__dirname, '..', '..', 'electron', 'main.js'), 'utf8');
  assert.match(main, /state\?\.type === 'locked'.*services\.overlay\?\.clearDrawing\?\.\(\)/);
});

test('overlay: with no HUD process nothing is kept as "drawn"', () => {
  const { overlay, sent } = overlayWith({ hud: false });
  assert.equal(overlay.showDrawing(cleanDrawing(SHOW)), false);
  assert.equal(overlay.getDrawing(), null);
  assert.equal(sent.length, 0);
  overlay.destroy();
});

test('overlay: the emergency stop and the other agent\'s task take the drawing down; the engine\'s own run start does not', () => {
  for (const ev of [{ event: 'pointer_clear' }, { event: 'task_queued', id: 't1', task: 'x', source: 'chat' }, { event: 'task_queued', id: 't2', task: 'x', source: 'voice' }]) {
    const { overlay } = overlayWith();
    overlay.event({ event: 'draw', drawing: cleanDrawing(SHOW) });
    overlay.event(ev);
    assert.equal(overlay.getDrawing(), null, JSON.stringify(ev));
    overlay.destroy();
  }
  const { overlay } = overlayWith();
  overlay.event({ event: 'draw', drawing: cleanDrawing(SHOW) });
  overlay.event({ event: 'task_queued', id: 'beta-1', task: 'look', source: 'voice', engine: true });
  overlay.event({ event: 'task_started', id: 'beta-1' });
  overlay.event({ event: 'step', id: 'beta-1', step: 1, thought: 'Looking at the screen' });
  assert.ok(overlay.getDrawing(), 'a look does not erase the drawing');
  overlay.event({ event: 'task_done', id: 'beta-1', status: 'done' });
  assert.ok(overlay.getDrawing(), 'the turn ending does not erase it: they are still reading it');
  overlay._hideNow();
  assert.ok(overlay.getDrawing());
  overlay.destroy();
});

test('overlay: the next screen input takes the drawing down and its timer with it', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { overlay, marks } = overlayWith();
  overlay.event({ event: 'task_queued', id: 'beta-1', task: 'x', source: 'voice', engine: true });
  overlay.event({ event: 'task_started', id: 'beta-1' });
  overlay.event({ event: 'step', id: 'beta-1', step: 1, thought: 'Clicking' });
  overlay.event({ event: 'draw', drawing: cleanDrawing(SHOW) });
  overlay.event({ event: 'screen_mark', id: 'beta-1', ...cleanScreenMark('target', { step: 1, tool: 'left_click', points: [[10, 20]] }) });
  assert.equal(overlay.getDrawing(), null);
  assert.deepEqual(marks().at(-1).target.points, [[10, 20]]);
  assert.equal(overlay._drawTimer, null);
  overlay.destroy();
});

test('overlay: Esc while only a drawing shows takes the drawing down and stops nothing', () => {
  const stops = [];
  const guideStops = [];
  const { overlay, fakeChild } = overlayWith({ onStop: (...args) => stops.push(args), onGuideStop: (via) => guideStops.push(via) });
  overlay.event({ event: 'draw', drawing: cleanDrawing(SHOW) });
  overlay._onLine(fakeChild, JSON.stringify({ event: 'draw_stop', via: 'esc' }));
  assert.equal(overlay.getDrawing(), null);
  assert.deepEqual([stops, guideStops], [[], []]);
  // The HUD's task Esc is still the emergency stop.
  overlay._onLine(fakeChild, JSON.stringify({ event: 'stop', id: 't1', via: 'esc' }));
  assert.deepEqual(stops, [['t1', 'esc']]);
  overlay.destroy();
});

test('overlay: the drawing goes with the HUD process, and a drawing that waited for it gets its whole time', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { overlay, fakeChild } = overlayWith();
  overlay.event({ event: 'draw', drawing: cleanDrawing({ ...SHOW, seconds: 4 }) });
  t.mock.timers.tick(2000);
  overlay._onLine(fakeChild, JSON.stringify({ event: 'ready' }));   // the process is up only now
  t.mock.timers.tick(3900);
  assert.ok(overlay.getDrawing());
  overlay._onExit(fakeChild, 'exit 1');
  assert.equal(overlay.getDrawing(), null);
  assert.equal(overlay._drawTimer, null);
  overlay.destroy();
});

test('overlay: a drawing sent while the HUD process is still starting waits for it and then gets its whole time', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { overlay, marks, fakeChild } = overlayWith({ ready: false });
  overlay.event({ event: 'draw', drawing: cleanDrawing({ ...SHOW, seconds: 2 }) });
  assert.equal(marks().length, 0, 'nothing reaches a process that is not ready');
  t.mock.timers.tick(2000 + DRAW_GRACE_MS + 1);   // longer than its own seconds: the process is still starting
  assert.ok(overlay.getDrawing(), 'not taken down before it was ever shown');
  t.mock.timers.tick(3000);
  overlay._onLine(fakeChild, JSON.stringify({ event: 'ready' }));
  assert.equal(marks().filter((m) => m.draw).length, 1, 'shown once the process is up');
  t.mock.timers.tick(2000);
  assert.ok(overlay.getDrawing(), 'its seconds count from "ready"');
  t.mock.timers.tick(DRAW_GRACE_MS + 1);
  assert.equal(overlay.getDrawing(), null);
  assert.equal(marks().at(-1).draw, undefined);
  overlay.destroy();
});

test('overlay: a drawing whose HUD process never gets ready is dropped unseen, and a clear while waiting drops it too', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { overlay, marks, fakeChild } = overlayWith({ ready: false });
  overlay.event({ event: 'draw', drawing: cleanDrawing(SHOW) });
  t.mock.timers.tick(DRAW_READY_WAIT_MS - 1);
  assert.ok(overlay.getDrawing());
  t.mock.timers.tick(2);
  assert.equal(overlay.getDrawing(), null);
  assert.equal(overlay._drawTimer, null);
  overlay._onLine(fakeChild, JSON.stringify({ event: 'ready' }));
  assert.equal(marks().filter((m) => m.draw).length, 0, 'never shown late');
  // The engine acted (or the brain cleared it) while it waited: nothing is shown when the process comes up.
  const second = overlayWith({ ready: false });
  second.overlay.event({ event: 'draw', drawing: cleanDrawing(SHOW) });
  second.overlay.event({ event: 'draw_clear' });
  second.overlay._onLine(second.fakeChild, JSON.stringify({ event: 'ready' }));
  assert.equal(second.marks().filter((m) => m.draw).length, 0);
  assert.equal(second.overlay._drawTimer, null);
  overlay.destroy();
  second.overlay.destroy();
});

// ── voice-beta/draw.js and screen.js ─────────────────────────────────────────

function part(Part = DrawPart, config = { drawOnScreen: true }) {
  const events = [];
  const p = Object.create(Part.prototype);
  p._overlayEvent = (ev) => events.push(ev);
  p._read = () => config;
  if (Part !== DrawPart) for (const name of ['_drawSwitchOn', '_drawSwitched']) p[name] = DrawPart.prototype[name];
  return { p, events, config };
}

test('the switch turned off in a running conversation: no engine drawing is shown any more, a clear still goes through', () => {
  const { p, events, config } = part();
  p._onDraw(SHOW);
  config.drawOnScreen = false;
  p._onDraw(SHOW);
  p._onDraw({ phase: 'clear' });
  assert.deepEqual(events.map((ev) => ev.event), ['draw', 'draw_clear']);
  for (const odd of [{}, { drawOnScreen: 'true' }, { drawOnScreen: 1 }, null]) {
    const off = part(DrawPart, odd);
    off.p._onDraw(SHOW);
    assert.deepEqual(off.events, [], JSON.stringify(odd));
  }
  const broken = part();
  broken.p._read = () => { throw new Error('unreadable'); };
  broken.p._onDraw(SHOW);
  assert.deepEqual(broken.events, []);
});

test('the engine clears the drawing before its own window tools and inputs: only start and step follow, and it is gone', () => {
  // draw.py screen_changes(): "clear" comes before windows_tools.py's start + step (which carry no mark).
  const { overlay } = overlayWith();
  const m = Object.create(DrawPart.prototype);
  for (const name of Object.getOwnPropertyNames(ScreenPart.prototype)) if (name !== 'constructor') m[name] = ScreenPart.prototype[name];
  Object.assign(m, { _screenRuns: 0, _screen: null, _overlayEvent: (ev) => overlay.event(ev), _sendToWindow() {}, _read: () => ({ drawOnScreen: true }) });
  m._onDraw({ ...SHOW, seconds: 15 });
  assert.ok(overlay.getDrawing());
  m._onDraw({ phase: 'clear' });
  m._onScreen({ phase: 'start', task: 'x' });
  m._onScreen({ phase: 'step', step: 1, label: 'Bringing Chrome to the front' });
  assert.equal(overlay.getDrawing(), null);
  overlay.destroy();
});

test('draw events become the overlay\'s drawing, cleaned; anything else draws nothing', () => {
  const { p, events } = part();
  p._onDraw(SHOW);
  p._onDraw({ phase: 'clear' });
  p._onDraw({ phase: 'show', shapes: [{ kind: 'spiral', at: [1, 1] }] });
  p._onDraw({ phase: 'nonsense', shapes: SHOW.shapes });
  p._onDraw();
  assert.deepEqual(events, [{ event: 'draw', drawing: cleanDrawing(SHOW) }, { event: 'draw_clear' }]);
});

test('a drawing is never an action mark: `draw` events send no screen_mark and no step result', () => {
  const { p, events } = part();
  p._onDraw({ ...SHOW, step: 3, tool: 'left_click', points: [[1, 2]], check: 'fresh', ok: false });
  assert.deepEqual(events.map((ev) => ev.event), ['draw']);
  assert.deepEqual(Object.keys(events[0].drawing).sort(), ['seconds', 'shapes']);
});

test('a stop that began in the engine takes the drawing down, and its run start is marked as the engine\'s own', () => {
  const { p, events } = part(ScreenPart);
  let stopped = 0;
  p._screenRuns = 0;
  p._screen = null;
  p.onEmergencyStop = () => { stopped += 1; };
  p._onScreen({ phase: 'start', task: 'look', max_steps: 5 });
  assert.equal(events.find((ev) => ev.event === 'task_queued').engine, true);
  p._onScreen({ phase: 'stop_all', reason: 'voice' });
  assert.ok(events.some((ev) => ev.event === 'draw_clear'));
  assert.equal(stopped, 1);
});

test('the payload gets screen.draw only with the switch on and screen hands on', () => {
  const { p } = part();
  assert.deepEqual(p._drawPayload({ screen: { aim: 'claude' } }, { drawOnScreen: false }), { screen: { aim: 'claude' } });
  assert.deepEqual(p._drawPayload({ screen: { aim: 'off' } }, { drawOnScreen: true }), { screen: { aim: 'off' } });
  assert.deepEqual(p._drawPayload({}, { drawOnScreen: true }), {});
  assert.deepEqual(p._drawPayload({ screen: { aim: 'claude' } }, { drawOnScreen: 'yes' }), { screen: { aim: 'claude' } });
  assert.deepEqual(p._drawPayload({ screen: { aim: 'claude' } }, { drawOnScreen: true }), supports('computer.hud') ? { screen: { aim: 'claude', draw: true } } : { screen: { aim: 'claude' } });
});

// ── the switch in the voice config ───────────────────────────────────────────

const CHARACTER = { id: 'jarvis', name: 'Jarvis', gender: 'male', prompt: 'You are Jarvis.' };

function manager() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-draw-'));
  const mgr = new VoiceBetaManager({ userDataDir: dir, getAppGeminiKey: () => 'g-test' });
  mgr._sendToWindow = () => {};
  return { mgr, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('the switch is off by default, saved only as a boolean, and reaches the engine', () => {
  const { mgr, done } = manager();
  try {
    assert.equal(mgr.getConfig().drawOnScreen, false);
    assert.deepEqual(mgr.saveConfig({ drawOnScreen: 'on' }), { ok: false, code: 'bad_drawOnScreen' });
    mgr.saveConfig({ mode: 'custom', provider: 'anthropic', keys: { anthropic: 'sk-test' } });
    assert.equal(mgr._enginePayload(mgr._read(), CHARACTER).screen.draw, undefined);
    const overlayEvents = [];
    mgr.overlay = { event: (ev) => overlayEvents.push(ev) };
    const saved = mgr.saveConfig({ drawOnScreen: true });
    assert.equal(saved.ok, true);
    assert.equal(saved.drawOnScreen, true);
    // The saved switch is what an engine drawing is held to, in a running conversation too.
    mgr._onDraw(SHOW);
    assert.deepEqual(overlayEvents.map((ev) => ev.event), ['draw']);
    assert.equal(mgr.saveConfig({ drawOnScreen: false }).drawOnScreen, false);
    assert.deepEqual(overlayEvents.map((ev) => ev.event), ['draw', 'draw_clear'], 'turned off: the drawing that is up goes now');
    mgr._onDraw(SHOW);
    assert.equal(overlayEvents.length, 2, 'and nothing more is drawn');
    mgr.saveConfig({ drawOnScreen: true });
    assert.equal(overlayEvents.length, 2, 'turning it on clears nothing');
    assert.equal(mgr.saveConfig({ thinking: 'medium' }).drawOnScreen, true);
    const on = mgr._enginePayload(mgr._read(), CHARACTER);
    assert.equal(on.screen.draw, on.screen.aim !== 'off' ? true : undefined);
    assert.equal(on.screen.walkthrough, undefined, 'the other screen switch is untouched');
    // Lite mode turns the screen hands off: no drawing then.
    mgr.saveConfig({ lite: true });
    assert.deepEqual(mgr._enginePayload(mgr._read(), CHARACTER).screen, { aim: 'off' });
  } finally { done(); }
});

test('the engine event is handed to the draw part by the manager\'s reader', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', '..', 'electron', 'services', 'voice-beta-manager.js'), 'utf8');
  assert.match(source, /message\.event === 'draw'\) \{[\s\S]{0,200}this\._onDraw\(message\)/);
});
