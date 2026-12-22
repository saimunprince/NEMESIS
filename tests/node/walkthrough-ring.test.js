// Roamies plan R4, "Show me how": the walkthrough's ring on the app side. The engine's `guide`
// events (jarvis-voice walkthrough.py) -> voice-beta/guide.js -> overlay-marks.js kind "ring" ->
// computer-overlay.js -> the HUD process (a stand-in that records lines here). Also the switch:
// voice config `walkthrough`, off by default, and the engine payload's `screen.walkthrough`.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { cleanRing, emptyMarks, reduceMarks, marksForHud } = require('../../electron/services/overlay-marks');
const { ComputerOverlay, RING_MAX_MS } = require('../../electron/services/computer-overlay');
const { GuidePart } = require('../../electron/services/voice-beta/guide');
const { VoiceBetaManager } = require('../../electron/services/voice-beta-manager');

const STEP = { phase: 'ring', index: 1, total: 3, rect: [400.4, 300, 480, 330], label: 'Click  File\n', say: 'Open the File menu' };

// ── overlay-marks.js: the ring kind ──────────────────────────────────────────

test('cleanRing keeps only the step, its place and its words', () => {
  assert.deepEqual(cleanRing(STEP), { index: 1, total: 3, rect: [400, 300, 480, 330], label: 'Click File', say: 'Open the File menu' });
  assert.equal(cleanRing({ ...STEP, phase: 'clear' }), null);
  assert.equal(cleanRing({ ...STEP, phase: 'other' }), null);
  assert.equal(cleanRing({ ...STEP, label: '   ' }), null);
  // Not found: the card alone, never a ring somewhere else.
  assert.equal(cleanRing({ ...STEP, phase: 'missing' }).rect, null);
  for (const rect of [[1, 2, 3], [10, 10, 5, 20], [0, 0, 1e9, 10], ['a', 0, 1, 1], 'x']) {
    assert.equal(cleanRing({ ...STEP, rect }).rect, null, JSON.stringify(rect));
  }
  const cut = cleanRing({ ...STEP, label: 'x'.repeat(500), say: 'y '.repeat(500), index: 400, total: 500, extra: '<script>' });
  assert.ok(cut.label.length <= 60 && cut.say.length <= 240);
  assert.deepEqual([cut.index, cut.total], [98, 99]);
  assert.equal('extra' in cut, false);
  assert.deepEqual([cleanRing({ ...STEP, index: 'a', total: null }).index, cleanRing({ ...STEP, index: 'a', total: null }).total], [0, 1]);
});

test('reduceMarks: a ring comes with an id, a run\'s clear leaves it, ring_clear takes it', () => {
  const ring = cleanRing(STEP);
  let m = reduceMarks(emptyMarks(), { event: 'ring', ring }, 5);
  assert.equal(m.ring.id, m.seq);
  assert.deepEqual(marksForHud(m).ring, { id: m.seq, index: 1, total: 3, rect: [400, 300, 480, 330], label: 'Click File', say: 'Open the File menu' });
  const id = m.ring.id;
  m = reduceMarks(m, { event: 'clear' });
  assert.equal(m.ring.id, id);
  m = reduceMarks(m, { event: 'ring', ring });
  assert.ok(m.ring.id > id, 'the same step sent again is drawn again (a new id)');
  m = reduceMarks(m, { event: 'ring_clear' });
  assert.equal(m.ring, null);
  assert.equal(reduceMarks(m, { event: 'ring_clear' }), m);
  assert.equal(reduceMarks(m, { event: 'ring', ring: null }), m);
  assert.equal(reduceMarks(m, { event: 'ring', ring: { label: '' } }), m);
});

test('marksForHud is exactly as before while no ring shows', () => {
  assert.deepEqual(marksForHud(emptyMarks()), { seq: 0, active: false, target: null, ripple: null, refused: null });
  const gone = reduceMarks(reduceMarks(emptyMarks(), { event: 'ring', ring: cleanRing(STEP) }), { event: 'ring_clear' });
  assert.equal('ring' in marksForHud(gone), false);
});

// ── computer-overlay.js ──────────────────────────────────────────────────────

function overlayWith({ locked = false, onStop, onGuideStop } = {}) {
  const sent = [];
  const fakeChild = {
    stdout: { on() {} }, stderr: { on() {} }, on() {}, pid: 1,
    stdin: { on() {}, writable: true, write: (line) => { sent.push(JSON.parse(line)); return true; } },
  };
  const state = { locked };
  const overlay = new ComputerOverlay({
    onStop,
    onGuideStop,
    lookSign: { setSteady() {} },
    isLocked: () => state.locked,
    spawnProcess: () => fakeChild,
    runtime: { resolveLaunch: () => ({ python: 'py', env: {} }), resolveOverlayScript: () => path.join('x', 'overlay_hud.py') },
  });
  overlay._ensureProcess = function () { if (!this.child) { this.child = fakeChild; this.ready = true; } };
  const marks = () => sent.filter((m) => m.cmd === 'marks').map((m) => m.marks);
  return { overlay, sent, marks, state, fakeChild };
}

test('overlay: a ring event starts the HUD process and sends the ring', () => {
  const { overlay, marks } = overlayWith();
  overlay.event({ event: 'ring', ring: cleanRing(STEP) });
  assert.equal(marks().at(-1).ring.label, 'Click File');
  assert.deepEqual(overlay.getRing().rect, [400, 300, 480, 330]);
  overlay.event({ event: 'ring_clear' });
  assert.equal('ring' in marks().at(-1), false);
  assert.equal(overlay.getRing(), null);
  overlay.destroy();
});

test('overlay: the stops that take the pointer down take the ring down too', () => {
  for (const ev of [{ event: 'pointer_clear' }, { event: 'task_queued', id: 't1', task: 'x', source: 'chat' }]) {
    const { overlay } = overlayWith();
    overlay.event({ event: 'ring', ring: cleanRing(STEP) });
    overlay.event(ev);
    assert.equal(overlay.getRing(), null, ev.event);
    overlay.destroy();
  }
});

test('overlay: nothing shows while locked', () => {
  const { overlay, sent } = overlayWith({ locked: true });
  assert.equal(overlay.showRing(cleanRing(STEP)), false);
  assert.equal(overlay.getRing(), null);
  assert.equal(sent.length, 0);
  overlay.destroy();
});

test('overlay: the ring comes back after the HUD hides a finished screen run, and goes with the process', () => {
  const { overlay, sent, marks, fakeChild } = overlayWith();
  overlay.event({ event: 'ring', ring: cleanRing(STEP) });
  overlay._hideNow();
  const hide = sent.findIndex((m) => m.cmd === 'hide');
  assert.ok(hide >= 0);
  assert.equal(sent.slice(hide + 1).find((m) => m.cmd === 'marks').marks.ring.label, 'Click File');
  overlay._onExit(fakeChild, 'exit 1');
  assert.equal(overlay.getRing(), null);
  assert.ok(marks().length >= 2);
  overlay.destroy();
});

test('overlay: a ring with no new step for RING_MAX_MS goes by itself', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { overlay } = overlayWith();
  overlay.event({ event: 'ring', ring: cleanRing(STEP) });
  t.mock.timers.tick(RING_MAX_MS - 1000);
  overlay.event({ event: 'ring', ring: cleanRing({ ...STEP, index: 2 }) });   // a new step starts the time again
  t.mock.timers.tick(RING_MAX_MS - 1000);
  assert.equal(overlay.getRing().index, 2);
  t.mock.timers.tick(2000);
  assert.equal(overlay.getRing(), null);
  overlay.destroy();
});

test('overlay: Esc while only a ring shows ends the walkthrough alone, never the emergency stop', () => {
  const stops = [];
  const guideStops = [];
  const { overlay, fakeChild } = overlayWith({ onStop: (...args) => stops.push(args), onGuideStop: (via) => guideStops.push(via) });
  overlay.event({ event: 'ring', ring: cleanRing(STEP) });
  overlay._onLine(fakeChild, JSON.stringify({ event: 'guide_stop', via: 'esc' }));
  assert.deepEqual(guideStops, ['esc']);
  assert.deepEqual(stops, []);
  assert.equal(overlay.getRing(), null);
  // The HUD's task Esc is still the emergency stop.
  overlay._onLine(fakeChild, JSON.stringify({ event: 'stop', id: 't1', via: 'esc' }));
  assert.deepEqual(stops, [['t1', 'esc']]);
  assert.deepEqual(guideStops, ['esc']);
  overlay.destroy();
});

test('main.js wires the HUD\'s ring Esc to the walkthrough stop, not stopAll', () => {
  const main = fs.readFileSync(path.join(__dirname, '..', '..', 'electron', 'main.js'), 'utf8');
  assert.match(main, /onGuideStop: \(\) => \{ void services\.voiceBeta\?\.stopWalkthrough\?\.\(\); \}/);
});

// ── voice-beta/guide.js ──────────────────────────────────────────────────────

function part() {
  const events = [];
  const p = Object.create(GuidePart.prototype);
  p._overlayEvent = (ev) => events.push(ev);
  return { p, events };
}

test('guide events become the overlay\'s ring, cleaned', () => {
  const { p, events } = part();
  p._onGuide(STEP);
  p._onGuide({ ...STEP, phase: 'missing' });
  p._onGuide({ phase: 'clear' });
  p._onGuide({ phase: 'ring', label: '' });
  p._onGuide({ phase: 'nonsense', label: 'x' });
  assert.deepEqual(events, [
    { event: 'ring', ring: { index: 1, total: 3, rect: [400, 300, 480, 330], label: 'Click File', say: 'Open the File menu' } },
    { event: 'ring', ring: { index: 1, total: 3, rect: null, label: 'Click File', say: 'Open the File menu' } },
    { event: 'ring_clear' },
  ]);
});

test('stopWalkthrough takes the ring down and asks the engine to end only the walkthrough', async () => {
  const { p, events } = part();
  const requests = [];
  p._request = async (method, route) => { requests.push([method, route]); return { data: { ok: true, stopped: 1 } }; };
  p.child = null;
  assert.deepEqual(await p.stopWalkthrough(), { ok: true, stopped: 0 });   // no engine: the ring still goes
  assert.deepEqual(requests, []);
  p.child = {};
  p.state = 'ready';
  assert.deepEqual(await p.stopWalkthrough(), { ok: true, stopped: 1 });
  assert.deepEqual(requests, [['POST', '/beta/walkthrough-stop']]);
  assert.deepEqual(events, [{ event: 'ring_clear' }, { event: 'ring_clear' }]);
  p._request = async () => { throw new Error('engine gone'); };
  assert.deepEqual(await p.stopWalkthrough(), { ok: true, stopped: 0 });
});

test('the payload gets screen.walkthrough only with the switch on and screen hands on', () => {
  const { p } = part();
  assert.deepEqual(p._walkthroughPayload({ screen: { aim: 'claude' } }, { walkthrough: false }), { screen: { aim: 'claude' } });
  assert.deepEqual(p._walkthroughPayload({ screen: { aim: 'off' } }, { walkthrough: true }), { screen: { aim: 'off' } });
  assert.deepEqual(p._walkthroughPayload({}, { walkthrough: true }), {});
  assert.deepEqual(p._walkthroughPayload({ screen: { aim: 'claude' } }, { walkthrough: 'yes' }), { screen: { aim: 'claude' } });
  assert.deepEqual(p._walkthroughPayload({ screen: { aim: 'claude' } }, { walkthrough: true }), { screen: { aim: 'claude', walkthrough: true } });
});

// ── the switch in the voice config ───────────────────────────────────────────

const CHARACTER = { id: 'jarvis', name: 'Jarvis', gender: 'male', prompt: 'You are Jarvis.' };

function manager() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-r4-'));
  const mgr = new VoiceBetaManager({ userDataDir: dir, getAppGeminiKey: () => 'g-test' });
  mgr._sendToWindow = () => {};
  return { mgr, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('the switch is off by default, saved only as a boolean, and reaches the engine', () => {
  const { mgr, done } = manager();
  try {
    assert.equal(mgr.getConfig().walkthrough, false);
    assert.deepEqual(mgr.saveConfig({ walkthrough: 'on' }), { ok: false, code: 'bad_walkthrough' });
    mgr.saveConfig({ mode: 'custom', provider: 'anthropic', keys: { anthropic: 'sk-test' } });
    const off = mgr._enginePayload(mgr._read(), CHARACTER);
    assert.equal(off.screen.walkthrough, undefined);
    const saved = mgr.saveConfig({ walkthrough: true });
    assert.equal(saved.ok, true);
    assert.equal(saved.walkthrough, true);
    assert.equal(mgr.saveConfig({ thinking: 'medium' }).walkthrough, true);
    const on = mgr._enginePayload(mgr._read(), CHARACTER);
    assert.equal(on.screen.walkthrough, on.screen.aim !== 'off' ? true : undefined);
    // Lite mode turns the screen hands off: no walkthrough then.
    mgr.saveConfig({ lite: true });
    assert.deepEqual(mgr._enginePayload(mgr._read(), CHARACTER).screen, { aim: 'off' });
  } finally { done(); }
});
