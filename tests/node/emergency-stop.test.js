'use strict';
// The one emergency stop (electron/services/emergency-stop.js, docs/DESKTOP_AGENT_PLAN.md section 3
// decision 6): every source reaches every target once; the shortcut is held while anybody needs it,
// and a shortcut another app has taken is reported, never a start-up failure. All fakes: no real
// shortcut, no engine, no Chrome, no window.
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

require('./_ipc-electron-stub');

const { createEmergencyStop, ACCELERATOR, REPEAT_MS, SHORTCUT_OFF } = require('../../electron/services/emergency-stop');
const { ComputerOverlay } = require('../../electron/services/computer-overlay');
const { VoiceBetaManager } = require('../../electron/services/voice-beta-manager');
const { supports } = require('../../electron/platform/supports');

const quiet = { log: () => {}, warn: () => {} };

function fakeShortcut({ answer = true, throws = false } = {}) {
  const keys = new Map();
  return {
    keys,
    registers: 0,
    unregisters: 0,
    register(accelerator, fn) {
      this.registers += 1;
      if (throws) throw new Error('no shortcut service');
      if (!answer) return false;
      keys.set(accelerator, fn);
      return true;
    },
    unregister(accelerator) { this.unregisters += 1; keys.delete(accelerator); },
    press() { const fn = keys.get(ACCELERATOR); if (fn) fn(); return Boolean(fn); },
  };
}

/** An emergency stop whose targets count their calls. */
function rig({ clock = { t: 1000 }, shortcut = fakeShortcut(), targets: extra = {} } = {}) {
  const calls = { engine: [], chrome: [], asks: [] };
  const records = [];
  const events = [];
  const targets = {
    engine: (reason) => { calls.engine.push(reason); return { ok: true, engine: true, latched: true }; },
    chrome: (reason) => { calls.chrome.push(reason); return { ok: true, released: 0 }; },
    asks: (reason) => { calls.asks.push(reason); return { ok: true, declined: 0 }; },
    ...extra,
  };
  const stop = createEmergencyStop({
    targets, record: (fields) => records.push(fields), notify: (payload) => events.push(payload),
    globalShortcut: shortcut, now: () => clock.t, log: quiet, targetWaitMs: 200,
  });
  return { stop, calls, records, events, shortcut, clock };
}

const once = (reason, { engine = true } = {}) => ({
  engine: engine ? [reason] : [], chrome: [reason], asks: [reason],
});

// ── Each source reaches every target once ───────────────────────────────────

test('Ctrl+Alt+Esc reaches every target once, one log entry, the page hears it', async () => {
  const r = rig();
  r.stop.hold('engine-screen');
  assert.equal(r.shortcut.press(), true);
  const result = await r.stop.stopAll('shortcut'); // the press's own stop, still in progress
  assert.equal(result.ok, true);
  assert.deepEqual(r.calls, once('shortcut'));
  assert.equal(r.records.length, 1);
  assert.deepEqual(r.records[0], { what: 'stop_all', reason: 'shortcut', failed: 'none', skipped: 'none' });
  assert.deepEqual(r.events.map((e) => [e.phase, e.reason]), [['stopping', 'shortcut'], ['stopped', 'shortcut']]);
  assert.deepEqual(r.events[1].failed, []);
});

test("the screen HUD's Esc (overlay onStop) reaches every target once", async () => {
  const r = rig();
  let done;
  const overlay = new ComputerOverlay({ onStop: (id, via) => { done = r.stop.stopAll('overlay'); assert.equal(via, 'esc'); assert.equal(id, 'beta-3'); } });
  const child = { stdin: { writable: false } };
  overlay.child = child;
  overlay._onLine(child, JSON.stringify({ event: 'stop', id: 'beta-3', via: 'esc' }));
  await done;
  assert.deepEqual(r.calls, once('overlay'));
  assert.equal(r.records.length, 1);
  overlay.child = null; // the fake child is no process: nothing to end
  overlay.destroy();
});

test("the floating window's Stop reaches every target once", async () => {
  const r = rig();
  await r.stop.stopAll('floating');
  assert.deepEqual(r.calls, once('floating'));
  assert.equal(r.records[0].reason, 'floating');
});

test('a stop that began in the engine (spoken) reaches the app parts once and not the engine again', async (t) => {
  const r = rig();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jv-estop-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const mgr = new VoiceBetaManager({ userDataDir: dir });
  let done;
  mgr.onEmergencyStop = () => { done = r.stop.stopAll('voice', { skip: ['engine'] }); };
  mgr._onScreen({ phase: 'stop_all', reason: 'voice' });
  await done;
  assert.deepEqual(r.calls, once('voice', { engine: false }));
  assert.equal(r.records.length, 1);
  assert.equal(r.records[0].skipped, 'engine');
});

test('several sources at the same moment are one stop: every target still once', async () => {
  const r = rig();
  r.stop.hold('sidecar');
  r.shortcut.press();
  const a = r.stop.stopAll('overlay');
  r.clock.t += REPEAT_MS - 1;
  const b = r.stop.stopAll('floating');
  assert.equal(a, b);
  await a;
  assert.deepEqual(r.calls, once('shortcut'));
  assert.equal(r.records.length, 1);
  r.clock.t += 2;
  await r.stop.stopAll('floating');
  assert.equal(r.calls.engine.length, 2, 'a later stop is a new stop');
});

test('a target that fails or never answers does not keep the others from stopping', async (t) => {
  // The stop's own wait timer is unref'd (it must not hold the app open). With a target that never
  // answers, nothing else would keep this test's event loop alive and node:test cancels the rest.
  const keepAlive = setInterval(() => {}, 1000);
  t.after(() => clearInterval(keepAlive));
  const r = rig({
    targets: {
      engine: () => { throw new Error('engine unreachable'); },
      chrome: () => new Promise(() => {}), // hangs
    },
  });
  const result = await r.stop.stopAll('shortcut');
  assert.equal(result.ok, false);
  assert.deepEqual(r.calls.asks, ['shortcut']);
  assert.equal(result.results.engine.ok, false);
  assert.equal(result.results.chrome.error, 'no answer in time');
  assert.equal(r.records[0].failed, 'engine,chrome');
  assert.deepEqual(r.stop.status().lastStop.failed, ['engine', 'chrome']);
});

test('an unknown reason is recorded as "app", never as the text given', async () => {
  const r = rig();
  await r.stop.stopAll('rm -rf /');
  assert.equal(r.records[0].reason, 'app');
});

// ── The engine's part in the main process (voice-beta/screen.js) ────────────

function engineManager(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jv-estop-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const mgr = new VoiceBetaManager({ userDataDir: dir });
  const hud = [];
  mgr.setOverlay({ event: (ev) => hud.push(ev) });
  return { mgr, hud };
}

test('the engine part posts /beta/stop-all once and the HUD shows stopping, then stopped', async (t) => {
  const { mgr, hud } = engineManager(t);
  const posted = [];
  mgr.child = {}; mgr.port = 1; mgr.token = 'x'; mgr.state = 'ready';
  mgr._request = async (method, route, body) => { posted.push([method, route, body]); return { status: 200, data: { ok: true, latched: true, hands: true, live: true, desks: 0, approvals: 1, tasks: [] } }; };
  mgr._onScreen({ phase: 'start', task: 'rename files', max_steps: 5 });
  hud.length = 0;
  const answer = await mgr.emergencyStop('shortcut');
  assert.deepEqual(posted, [['POST', '/beta/stop-all', { reason: 'shortcut' }]]);
  assert.deepEqual(answer, { ok: true, engine: true, latched: true, hands: true, live: true, desks: 0, approvals: 1, tasks: 0 });
  assert.deepEqual(hud.map((e) => e.event), ['pointer_clear', 'stopping', 'task_done']);
  assert.equal(hud[2].status, 'stopped');
  assert.equal(mgr._screen, null);
  mgr.child = null;
});

test('no engine running: nothing to post, the stop still answers', async (t) => {
  const { mgr } = engineManager(t);
  mgr._request = async () => { throw new Error('must not be called'); };
  assert.deepEqual(await mgr.emergencyStop('overlay'), { ok: true, engine: false });
});

test('open approval questions on the banner are answered no and the banner closes', async (t) => {
  const { mgr } = engineManager(t);
  const sent = [];
  mgr.mainWindow = { isDestroyed: () => false, isFocused: () => true, flashFrame: () => {}, webContents: { send: (ch, p) => sent.push([ch, p]) } };
  const asked = mgr.askUser({ summary: 'Send the email to Rahim?' });
  mgr._approvals.add({ id: 'a'.repeat(32), summary: 'Delete 40 files?', timeout: 60 });
  const result = mgr.declineOpenAsks();
  assert.deepEqual(result, { ok: true, declined: 2 });
  assert.equal(await asked, false);
  assert.equal(mgr._approvals.size(), 0);
  assert.ok(sent.some(([ch, p]) => ch === 'voice-beta:approve-closed' && p.id === null));
});

test('screen hands are on only where the engine has them (Windows, a Wayland portal desktop; screen setting on)', (t) => {
  const { mgr } = engineManager(t);
  // QA-INV-06: off by default; on where the engine has hands once the user turned screen control on.
  assert.equal(mgr.screenHandsOn(), false);
  mgr._aim = () => 'claude';
  assert.equal(mgr.screenHandsOn(), supports('screen.hands'));
  assert.equal(supports('screen.hands', { platform: 'win32' }), true);
  mgr._aim = () => 'off';
  assert.equal(mgr.screenHandsOn(), false);
});

// ── The shortcut ─────────────────────────────────────────────────────────────

test('the shortcut is registered while anybody holds it and let go when nobody does', () => {
  const r = rig();
  assert.equal(r.stop.status().shortcut.registered, false);
  r.stop.hold('engine-screen');
  r.stop.hold('sidecar');
  assert.equal(r.shortcut.registers, 1);
  assert.deepEqual(r.stop.status().shortcut, { accelerator: ACCELERATOR, wanted: true, registered: true, conflict: false, message: '', holders: ['engine-screen', 'sidecar'] });
  r.stop.release('sidecar');
  assert.equal(r.stop.status().shortcut.registered, true, 'the engine still holds it');
  r.stop.setHeld('engine-screen', false);
  assert.equal(r.shortcut.unregisters, 1);
  assert.equal(r.shortcut.keys.size, 0);
});

test('taken by another app: start-up goes on and the status says so', () => {
  const r = rig({ shortcut: fakeShortcut({ answer: false }) });
  const state = r.stop.hold('engine-screen');
  assert.deepEqual([state.registered, state.conflict, state.message], [false, true, SHORTCUT_OFF]);
  r.stop.hold('sidecar');
  assert.equal(r.shortcut.registers, 2, 'tried again when the next holder came');
  r.stop.release('sidecar');
  r.stop.release('engine-screen');
  assert.deepEqual([r.stop.status().shortcut.conflict, r.stop.status().shortcut.message], [false, '']);
});

test('a shortcut service that throws is a refused shortcut, not a crash', () => {
  const r = rig({ shortcut: fakeShortcut({ throws: true }) });
  assert.doesNotThrow(() => r.stop.hold('engine-screen'));
  assert.equal(r.stop.status().shortcut.conflict, true);
});

test('app quit lets the keys go and nothing takes them again', () => {
  const r = rig();
  r.stop.hold('engine-screen');
  r.stop.shutdown();
  assert.equal(r.shortcut.keys.size, 0);
  r.stop.hold('sidecar');
  assert.equal(r.shortcut.keys.size, 0);
  assert.equal(r.stop.status().shortcut.wanted, false);
});

// ── Production readiness (BL-04): the dead sidecar target is gone, Chrome control is a target,
//    the engine part retries until the engine confirms its latch ─────────────────────────────

test('targets: Chrome control is stopped with everything else; the dead sidecar target is gone', () => {
  const { TARGETS } = require('../../electron/services/emergency-stop');
  assert.ok(TARGETS.includes('chrome'));
  assert.ok(!TARGETS.includes('sidecar'));
  const main = fs.readFileSync(path.join(__dirname, '../../electron/main.js'), 'utf8');
  assert.match(main, /chrome: \(reason\) => services\.chromeControl\?\.emergencyStop\?\.\(reason\)/);
});

function readyEngine(t, answers) {
  const { mgr, hud } = engineManager(t);
  const posted = [];
  mgr.child = {}; mgr.port = 1; mgr.token = 'x'; mgr.state = 'ready';
  mgr._stopRetryMs = 1;
  mgr._request = async (method, route, body) => {
    posted.push([method, route, body]);
    const next = answers.shift();
    if (next instanceof Error) throw next;
    return next;
  };
  return { mgr, hud, posted };
}

test('engine stop: a failed request is retried and the confirmed answer wins', async (t) => {
  const err = Object.assign(new Error('socket hang up'), { code: 'engine_unreachable' });
  const { mgr, posted } = readyEngine(t, [err, { status: 503, data: {} }, { status: 200, data: { ok: true, latched: true, hands: true } }]);
  const answer = await mgr.emergencyStop('shortcut');
  assert.equal(posted.length, 3);
  assert.equal(answer.ok, true);
  assert.equal(answer.latched, true);
  assert.equal(answer.attempts, 3);
  mgr.child = null;
});

test('engine stop: an answer without the latch is not taken as confirmed and is asked again', async (t) => {
  const { mgr, posted } = readyEngine(t, [{ status: 200, data: { ok: true, latched: false } }, { status: 200, data: { ok: true, latched: true } }]);
  const answer = await mgr.emergencyStop('overlay');
  assert.equal(posted.length, 2);
  assert.equal(answer.ok, true);
  assert.equal(answer.latched, true);
  mgr.child = null;
});

test('engine stop: still failing after every try is reported as failed, never as stopped', async (t) => {
  const err = Object.assign(new Error('refused'), { code: 'engine_unreachable' });
  const { mgr, posted, hud } = readyEngine(t, [err, err, err, err, err]);
  const answer = await mgr.emergencyStop('shortcut');
  assert.equal(posted.length, 3);
  assert.equal(answer.ok, false);
  assert.equal(answer.attempts, 3);
  assert.match(answer.error, /engine_unreachable/);
  // The HUD's screen work still ends on our side.
  assert.equal(hud.at(-1)?.event === 'task_done' || hud.some((e) => e.event === 'pointer_clear'), true);
  mgr.child = null;
});

test('engine stop: latched but never confirmed is reported as unconfirmed (ok false)', async (t) => {
  const { mgr, posted } = readyEngine(t, [{ status: 200, data: { latched: false } }, { status: 200, data: { latched: false } }, { status: 200, data: { latched: false } }]);
  const answer = await mgr.emergencyStop('shortcut');
  assert.equal(posted.length, 3);
  assert.equal(answer.ok, false);
  assert.equal(answer.error, 'latch_not_confirmed');
  mgr.child = null;
});

test('SEC-41: a hung engine is given up in time for every try to fit the 8 s cap', async (t) => {
  const { mgr } = engineManager(t);
  mgr.child = {}; mgr.port = 1; mgr.token = 'x'; mgr.state = 'ready';
  mgr._fetch = (_url, { signal }) => new Promise((_, no) => signal.addEventListener('abort', () => no(new Error('aborted'))));
  const keep = setInterval(() => {}, 500); // the manager's own timers do not hold the process
  const began = Date.now();
  try {
    const answer = await mgr.emergencyStop('shortcut');
    assert.equal(answer.ok, false);
    assert.equal(answer.attempts, 3);
    assert.ok(Date.now() - began < 8000);
  } finally { clearInterval(keep); mgr.child = null; }
});
