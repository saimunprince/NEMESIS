'use strict';
// Freefall audit F16 (docs/FREEFALL_AUDIT.md), the app side of Live mode (electron/services/voice-beta/live.js):
// off by default; on only with the consent screen's answer; the engine gets live_mode only with consent and never in
// Local-only mode; a per-hour estimate before it is offered; start / stop through main; the sign while it runs.
// Fakes only: no engine process, no network. Run: node --test tests/node/live-mode.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const stub = require('./_ipc-electron-stub');
const { VoiceBetaManager } = require('../../electron/services/voice-beta-manager');
const live = require('../../electron/services/voice-beta/live');
const localOnly = require('../../electron/services/local-only');

const { invoke } = stub;
const CHARACTER = { id: 'jarvis', name: 'Jarvis', gender: 'male', prompt: 'You are Jarvis.' };

function manager() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-f16-'));
  const mgr = new VoiceBetaManager({ userDataDir: dir, getAppGeminiKey: () => 'g-test' });
  mgr.saveConfig({ mode: 'custom', provider: 'gemini', keys: { gemini: 'g-test' } });
  const overlay = [];
  const sent = [];
  mgr.overlay = { event: (e) => overlay.push(e) };
  mgr._sendToWindow = (channel, payload) => sent.push([channel, payload]);
  return { mgr, dir, overlay, sent, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('off by default: no switch, no consent, nothing for the engine, and an estimate to show', () => {
  const m = manager();
  try {
    const config = m.mgr.getConfig();
    assert.equal(config.liveMode, false);
    assert.equal(config.liveConsent, 0);
    assert.equal(config.liveEstimate.estimate, true);
    assert.equal('live_mode' in m.mgr._enginePayload(m.mgr._read(), CHARACTER), false);
  } finally { m.done(); }
});

test('the switch cannot go on without the consent of this version', () => {
  const m = manager();
  try {
    assert.deepEqual(m.mgr.saveConfig({ liveMode: true }), { ok: false, code: 'live_consent' });
    assert.deepEqual(m.mgr.saveConfig({ liveMode: 'yes' }), { ok: false, code: 'bad_liveMode' });
    assert.deepEqual(m.mgr.saveConfig({ liveConsent: 2 }), { ok: false, code: 'bad_liveConsent' });
    const on = m.mgr.saveConfig({ liveMode: true, liveConsent: live.LIVE_CONSENT_VERSION });
    assert.equal(on.liveMode, true);
    assert.equal(on.liveConsent, 1);
    const payload = m.mgr._enginePayload(m.mgr._read(), CHARACTER);
    assert.equal(payload.live_mode, true);
    assert.equal(payload.live_consent, 1);
    // Off again: the consent stays (it is not asked twice), the engine gets nothing.
    const off = m.mgr.saveConfig({ liveMode: false });
    assert.equal(off.liveMode, false);
    assert.equal(off.liveConsent, 1);
    assert.equal('live_mode' in m.mgr._enginePayload(m.mgr._read(), CHARACTER), false);
    assert.equal(m.mgr.saveConfig({ liveMode: true }).liveMode, true);
  } finally { m.done(); }
});

test('a stored switch from an older consent version counts as off', () => {
  assert.deepEqual(live.liveStored({ liveMode: true, liveConsent: 0 }), { liveMode: false, liveConsent: 0 });
  assert.deepEqual(live.liveStored({ liveMode: true }), { liveMode: false, liveConsent: 0 });
  assert.deepEqual(live.liveStored({ liveMode: true, liveConsent: 1 }), { liveMode: true, liveConsent: 1 });
});

test('Local-only mode: the engine never gets live_mode and starting is refused at once', async (t) => {
  const m = manager();
  t.after(() => { localOnly.set(false); m.done(); });
  m.mgr.saveConfig({ liveMode: true, liveConsent: 1 });
  localOnly.set(true);
  assert.equal('live_mode' in m.mgr._enginePayload(m.mgr._read(), CHARACTER), false);
  m.mgr.child = {};
  m.mgr.state = 'ready';
  let asked = 0;
  m.mgr._request = async () => { asked += 1; return { status: 200, data: { ok: true, on: true } }; };
  assert.deepEqual(await m.mgr.setLive({ on: true }), { ok: false, on: false, code: 'local_only' });
  assert.equal(asked, 0);
});

test('start and stop go to the engine; refusals carry its code', async () => {
  const m = manager();
  try {
    assert.deepEqual(await m.mgr.setLive({ on: true }), { ok: false, on: false, code: 'off' });
    m.mgr.saveConfig({ liveMode: true, liveConsent: 1 });
    assert.deepEqual(await m.mgr.setLive({ on: true }), { ok: false, on: false, code: 'no_session' });
    m.mgr.child = {};
    m.mgr.state = 'ready';
    const calls = [];
    let answer = { ok: false, on: false, code: 'no_screen' };
    m.mgr._request = async (method, route, body) => { calls.push([method, route, body]); return { status: 200, data: answer }; };
    assert.deepEqual(await m.mgr.setLive({ on: true }), { ok: false, on: false, code: 'no_screen' });
    answer = { ok: true, on: true };
    assert.deepEqual(await m.mgr.setLive({ on: true }), { ok: true, on: true });
    assert.deepEqual(await m.mgr.setLive({ on: false }), { ok: true, on: false });
    assert.deepEqual(calls.map((c) => c[2]), [{ on: true }, { on: true }, { on: false }]);
    assert.deepEqual(await m.mgr.stopLive('lock'), { ok: true, on: false });
    assert.deepEqual(calls.at(-1), ['POST', '/beta/live', { on: false }]);
  } finally { m.done(); }
});

test('the sign: the HUD shows a Live task while it runs, another screen task never takes it down, and the page is told', () => {
  const m = manager();
  try {
    m.mgr._onLive({ phase: 'on' });
    assert.equal(m.mgr.liveOn(), true);
    assert.deepEqual(m.overlay.map((e) => e.event), ['task_queued', 'task_started']);
    assert.equal(m.overlay[0].id, 'live-1');
    assert.deepEqual(m.sent.at(-1)[0], 'voice-beta:live-state');
    assert.equal(m.sent.at(-1)[1].on, true);
    // The brain's own screen task starts and ends (a typed chat turn): the Live sign never goes down meanwhile.
    m.overlay.length = 0;
    m.mgr._onScreen({ phase: 'start', task: 'x' });
    m.mgr._onScreen({ phase: 'end', status: 'done' });
    assert.deepEqual(m.overlay, []);
    assert.equal(m.mgr._screen.id, 'live-1');
    // Off: the sign goes, the page hears why.
    m.overlay.length = 0;
    m.mgr._onLive({ phase: 'off', reason: 'stopped' });
    assert.equal(m.mgr.liveOn(), false);
    assert.deepEqual(m.overlay.map((e) => [e.event, e.id]), [['task_done', 'live-1']]);
    assert.deepEqual([m.sent.at(-1)[0], m.sent.at(-1)[1].on, m.sent.at(-1)[1].reason], ['voice-beta:live-state', false, 'stopped']);
  } finally { m.done(); }
});

test('the estimate: list-price constants, labelled an estimate, low for a still screen and high for a busy one', () => {
  const e = live.liveEstimate();
  assert.equal(e.estimate, true);
  assert.equal(e.currency, 'USD');
  assert.equal(e.frameGapSecs, 2);
  // 3,600 s of mic at 25 tokens/s, 720 s of speech; frames: 60 (still) or 1,800 (busy) at 258 tokens; 3.00 / 12.00 per million.
  assert.equal(e.low, 0.53);
  assert.equal(e.high, 1.88);
  assert.equal(live.liveEstimate('some-unknown-model'), null);
  // The engine and the app price the same model name and ask the same consent version.
  const py = fs.readFileSync(path.join(__dirname, '..', '..', 'jarvis-voice', 'jarvis_voice', 'live_eye.py'), 'utf8');
  assert.match(py, new RegExp(`LIVE_MODEL = "${live.LIVE_MODEL}"`));
  const cfg = fs.readFileSync(path.join(__dirname, '..', '..', 'jarvis-voice', 'jarvis_voice', 'config.py'), 'utf8');
  assert.match(cfg, new RegExp(`LIVE_CONSENT_VERSION = ${live.LIVE_CONSENT_VERSION}\\b`));
});

test('the sign stays up the whole time a brain screen task runs beside Live (review finding 4)', () => {
  const m = manager();
  try {
    m.mgr._onLive({ phase: 'on' });
    m.overlay.length = 0;
    m.mgr._onScreen({ phase: 'start', task: 'a typed line that uses the screen' });
    m.mgr._onScreen({ phase: 'step', step: 1, label: 'x' });
    // Never a task_done for the Live task while Live runs, and no other task replaces it.
    assert.equal(m.overlay.some((e) => e.event === 'task_done'), false);
    assert.equal(m.overlay.some((e) => e.event === 'task_queued' && e.id !== 'live-1'), false);
    m.mgr._onScreen({ phase: 'end', status: 'done' });
    m.mgr._onScreen({ phase: 'stop_all' });
    assert.equal(m.overlay.some((e) => e.event === 'task_done' && e.id === 'live-1'), false);
    assert.equal(m.mgr._screen.id, 'live-1');
    // Only the engine saying Live is off takes it down.
    m.mgr._onLive({ phase: 'off', reason: 'stopped' });
    assert.deepEqual(m.overlay.filter((e) => e.event === 'task_done').map((e) => e.id), ['live-1']);
    // Without Live, a brain screen task works as before.
    m.overlay.length = 0;
    m.mgr._onScreen({ phase: 'start', task: 'x' });
    m.mgr._onScreen({ phase: 'end', status: 'done' });
    assert.deepEqual(m.overlay.map((e) => e.event), ['task_queued', 'task_started', 'task_done']);
  } finally { m.done(); }
});

test('the Settings page can ask whether Live runs (getConfig liveRunning)', () => {
  const m = manager();
  try {
    assert.equal(m.mgr.getConfig().liveRunning, false);
    m.mgr._onLive({ phase: 'on' });
    assert.equal(m.mgr.getConfig().liveRunning, true);
    m.mgr._onLive({ phase: 'off', reason: 'stopped' });
    assert.equal(m.mgr.getConfig().liveRunning, false);
  } finally { m.done(); }
});

test('voice-beta:live is a registered channel with a boolean `on`', async () => {
  require('../../electron/main/ipc/voice-beta-handlers');
  const checks = require('../../electron/main/ipc/channel-checks');
  assert.throws(() => checks.voiceBetaArgs('voice-beta:live', { on: 'yes' }));
  assert.deepEqual(checks.voiceBetaArgs('voice-beta:live', { on: true }), { on: true });
  const preload = fs.readFileSync(path.join(__dirname, '..', '..', 'electron', 'preload.js'), 'utf8');
  assert.match(preload, /'voice-beta:live',/);
  assert.equal(typeof invoke, 'function');
});

// ── Review of 27ebe46 (Live mode) ──────────────────────────────────────────────

test('Local-only switched on while Live runs hangs Live up at once (review finding 1)', async (t) => {
  const m = manager();
  t.after(() => { localOnly.set(false); m.done(); });
  m.mgr.saveConfig({ liveMode: true, liveConsent: 1 });
  m.mgr.child = {};
  m.mgr.state = 'ready';
  const calls = [];
  m.mgr._request = async (method, route, body) => { calls.push([method, route, body]); return { status: 200, data: { ok: true, on: true } }; };
  assert.deepEqual(await m.mgr.setLive({ on: true }), { ok: true, on: true });
  m.mgr._onLive({ phase: 'on' });
  localOnly.set(true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls.at(-1), ['POST', '/beta/live', { on: false }]);
  // Without an engine, the app's own Live state is cleared at once.
  m.mgr.child = null;
  m.mgr.state = 'stopped';
  localOnly.set(false);
  localOnly.set(true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(m.mgr.liveOn(), false);
});

test('starting Live needs the app\'s access; stopping never does (review finding 4)', async () => {
  const m = manager();
  try {
    m.mgr.saveConfig({ liveMode: true, liveConsent: 1 });
    m.mgr.child = {};
    m.mgr.state = 'ready';
    const calls = [];
    m.mgr._request = async (method, route, body) => { calls.push(body); return { status: 200, data: { ok: true, on: true } }; };
    m.mgr.isAllowed = () => false;
    assert.deepEqual(await m.mgr.setLive({ on: true }), { ok: false, on: false, code: 'no_access' });
    assert.deepEqual(calls, []);
    assert.deepEqual(await m.mgr.setLive({ on: false }), { ok: true, on: false });
    assert.deepEqual(calls, [{ on: false }]);
    m.mgr.isAllowed = () => { throw new Error('no answer'); };
    assert.deepEqual(await m.mgr.setLive({ on: true }), { ok: false, on: false, code: 'no_access' });
  } finally { m.done(); }
});

test('stopping the engine takes the Live sign down (review finding 7)', () => {
  const m = manager();
  try {
    m.mgr._onLive({ phase: 'on' });
    assert.equal(m.mgr.liveOn(), true);
    m.overlay.length = 0;
    m.mgr.stop();
    assert.equal(m.mgr.liveOn(), false);
    assert.deepEqual(m.overlay.filter((e) => e.event === 'task_done').map((e) => e.id), ['live-1']);
    assert.deepEqual([m.sent.at(-1)[0], m.sent.at(-1)[1].on, m.sent.at(-1)[1].reason], ['voice-beta:live-state', false, 'engine_stopped']);
  } finally { m.done(); }
});
