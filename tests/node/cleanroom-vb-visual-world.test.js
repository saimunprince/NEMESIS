'use strict';
// Clean-room black-box tests for electron/services/voice-beta/visual.js and world.js
// (docs/cleanroom/voice-beta.md, sections 7 and 9).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { VoiceBetaManager } = require('../../electron/services/voice-beta-manager');
const { VisualPart } = require('../../electron/services/voice-beta/visual');
const { WorldPart } = require('../../electron/services/voice-beta/world');

const dirs = [];
test.after(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });
const fakeKey = (tag) => ['test', tag, 'k3y', '0000'].join('-');

function manager({ ready = true, answer, ...opts } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-cr-vb-vw-'));
  dirs.push(dir);
  const mgr = new VoiceBetaManager({ userDataDir: dir, getAppGeminiKey: () => fakeKey('g'), ...opts });
  const calls = [];
  const sent = [];
  mgr.setWindow({ isDestroyed: () => false, webContents: { send: (channel, payload) => sent.push({ channel, payload }) } });
  mgr._ensureEngine = async () => { calls.push(['ensure']); };
  mgr._cancelIdleStop = () => {};
  mgr._scheduleIdleStop = (ms) => calls.push(['idle', ms]);
  mgr._request = async (method, route, body) => {
    calls.push([method, route, body]);
    return answer ? answer(route, body) : { status: 200, data: { ok: true, stopped: true, memory: true } };
  };
  if (ready) { mgr.child = {}; mgr.state = 'ready'; }
  return { mgr, dir, calls, sent };
}
const quietly = async (fn) => {
  const { log, warn } = console;
  console.log = () => {}; console.warn = () => {};
  try { return await fn(); } finally { console.log = log; console.warn = warn; }
};
const on = (sent, channel) => sent.filter((s) => s.channel === channel).map((s) => s.payload);
const tick = () => new Promise((r) => setImmediate(r));

test('exports', () => {
  assert.equal(typeof VisualPart, 'function');
  assert.equal(typeof WorldPart, 'function');
});

// ── visual ──

test('visualRun: validation', async () => {
  const { mgr, calls } = manager();
  assert.deepEqual(await mgr.visualRun({ run: 'bad id', kind: 'page', system: 's', prompt: 'p' }), { ok: false, code: 'bad_request' });
  assert.deepEqual(await mgr.visualRun({ run: 'r1', kind: 'poster', system: 's', prompt: 'p' }), { ok: false, code: 'bad_request' });
  assert.deepEqual(await mgr.visualRun({ run: 'r1', kind: 'page', system: ' ', prompt: 'p' }), { ok: false, code: 'bad_request' });
  const long = await mgr.visualRun({ run: 'r1', kind: 'page', system: 's'.repeat(20001), prompt: 'p' });
  assert.equal(long.code, 'bad_request');
  assert.equal(typeof long.message, 'string');
  assert.equal(calls.filter((c) => c[1] === '/visual/run').length, 0);
});

test('visualRun: request, route, run remembered, idle scheduled', async () => {
  const { mgr, calls } = manager();
  const out = await mgr.visualRun({ run: 'r1', kind: 'page', system: ' sys ', prompt: 'p'.repeat(170000) });
  assert.deepEqual(out, { ok: true, run: 'r1', route: 'gemini' });
  const req = calls.find((c) => c[1] === '/visual/run')[2];
  assert.equal(req.run, 'r1');
  assert.equal(req.kind, 'page');
  assert.equal(req.system, 'sys');
  assert.equal(req.prompt.length, 160000);
  assert.equal(typeof req.config, 'object');
  assert.equal(req.config.keys.gemini_backup, '');
  assert.ok(mgr._visualRuns.has('r1'));
  assert.ok(calls.some((c) => c[0] === 'idle' && c[1] === 10 * 60 * 1000));
});

test('visualRun: engine refusal, route refusal, cloud without an agent brain', async () => {
  const { mgr } = manager({ answer: () => ({ status: 200, data: { ok: false, code: 'visual_busy', message: 'm' } }) });
  assert.deepEqual(await mgr.visualRun({ run: 'r1', kind: 'page', system: 's', prompt: 'p' }), { ok: false, code: 'visual_busy', message: 'm' });
  mgr._request = async () => ({ status: 500, data: null });
  assert.deepEqual(await mgr.visualRun({ run: 'r1', kind: 'page', system: 's', prompt: 'p' }), { ok: false, code: 'visual_rejected', message: '' });
  mgr.saveConfig({ mode: 'cloud' });
  mgr._openCloudSession = async () => ({ ok: true, cloud: { brain_provider: 'gemini' } });
  assert.deepEqual(await mgr.visualRun({ run: 'r1', kind: 'page', system: 's', prompt: 'p' }), { ok: false, code: 'cloud_no_agent' });
  const plain = manager({ getAppGeminiKey: () => '' });
  assert.deepEqual(await plain.mgr.visualRun({ run: 'r1', kind: 'page', system: 's', prompt: 'p' }), { ok: false, code: 'gemini_key_missing' });
});

test('visualWarm never starts the engine', async () => {
  const off = manager({ ready: false });
  assert.deepEqual(await off.mgr.visualWarm({ kind: 'page', system: 's' }), { ok: true, warmed: false });
  assert.equal(off.calls.length, 0);
  assert.deepEqual(await off.mgr.visualWarm({ kind: 'x', system: 's' }), { ok: false, code: 'bad_request' });
  const { mgr, calls } = manager();
  assert.deepEqual(await mgr.visualWarm({ kind: 'page', system: 's' }), { ok: true, warmed: true });
  assert.deepEqual(calls.at(-1).slice(0, 2), ['POST', '/visual/warm']);
  mgr._request = async () => { throw new Error('x'); };
  assert.deepEqual(await mgr.visualWarm({ kind: 'page', system: 's' }), { ok: true, warmed: false });
});

test('visualStop', async () => {
  const off = manager({ ready: false });
  assert.deepEqual(await off.mgr.visualStop({ run: 'r1' }), { ok: true, stopped: false });
  assert.deepEqual(await off.mgr.visualStop({ run: '' }), { ok: false, code: 'bad_request' });
  const { mgr, calls } = manager();
  assert.deepEqual(await mgr.visualStop({ run: 'r1' }), { ok: true, stopped: true });
  assert.deepEqual(calls.at(-1), ['POST', '/visual/stop', { run: 'r1' }]);
});

test('_onVisual: delta, started, done to the window', () => {
  const { mgr, sent } = manager();
  mgr._visualRuns.add('r1');
  mgr._onVisual({ run: 'bad id', kind: 'delta', text: 'x' });
  mgr._onVisual({ run: 'r1', kind: 'delta', text: '' });
  mgr._onVisual({ run: 'r1', kind: 'started', warm: 1 });
  mgr._onVisual({ run: 'r1', kind: 'delta', text: 'w'.repeat(25000) });
  mgr._onVisual({ run: 'r1', kind: 'done', status: 'odd', error: 'e', output_tokens: '12', first_ms: 5, truncated: 1 });
  const v = on(sent, 'voice-beta:visual');
  assert.equal(v.length, 3);
  assert.deepEqual(v[0], { run: 'r1', kind: 'started', warm: true });
  assert.equal(v[1].text.length, 20000);
  assert.deepEqual(v[2], { run: 'r1', kind: 'done', status: 'failed', error: 'e', detail: '', truncated: true, outputTokens: 12, ms: 0, firstMs: 5, warm: false });
  assert.equal(mgr._visualRuns.has('r1'), false);
});

test('_onVisual: a meeting waiter collects the text and is never shown in the window', () => {
  const { mgr, sent } = manager();
  let result = null;
  mgr._meetingWaiters = new Map([['m1', { text: '', resolve: (r) => { result = r; } }]]);
  mgr._visualRuns.add('m1');
  mgr._onVisual({ run: 'm1', kind: 'delta', text: 'Hello ' });
  mgr._onVisual({ run: 'm1', kind: 'delta', text: 'there' });
  mgr._onVisual({ run: 'm1', kind: 'done', status: 'done' });
  assert.deepEqual(result, { status: 'done', error: '', text: 'Hello there' });
  assert.equal(on(sent, 'voice-beta:visual').length, 0);
  assert.equal(mgr._meetingWaiters.size, 0);
});

test('_failOpenVisuals', () => {
  const { mgr, sent } = manager();
  let result = null;
  mgr._meetingWaiters = new Map([['m1', { text: 'part', resolve: (r) => { result = r; } }]]);
  mgr._visualRuns.add('r2');
  mgr._failOpenVisuals();
  assert.deepEqual(result, { status: 'failed', error: 'engine_stopped', text: 'part' });
  assert.deepEqual(on(sent, 'voice-beta:visual'), [{ run: 'r2', kind: 'done', status: 'failed', error: 'engine_stopped', detail: '', truncated: false, outputTokens: 0, ms: 0, firstMs: 0, warm: false }]);
  assert.equal(mgr._visualRuns.size, 0);
});

test('_idleAfterVisual only when nothing else holds the engine', () => {
  const { mgr, calls } = manager();
  mgr._session = { mode: 'custom' };
  mgr._idleAfterVisual();
  mgr._session = null;
  mgr._classicLive = true;
  mgr._idleAfterVisual();
  assert.equal(calls.filter((c) => c[0] === 'idle').length, 0);
  mgr._classicLive = false;
  mgr._idleAfterVisual();
  assert.equal(calls.filter((c) => c[0] === 'idle').length, 1);
});

// ── world ──

test('worldRun: validation and request shape (memory folder only when there is one)', async () => {
  const { mgr, calls } = manager();
  assert.deepEqual(await mgr.worldRun({ run: 'w1', system: '', prompt: 'p' }), { ok: false, code: 'bad_request' });
  const long = await mgr.worldRun({ run: 'w1', system: 's'.repeat(20001), prompt: 'p' });
  assert.equal(long.code, 'bad_request');
  const out = await quietly(() => mgr.worldRun({ run: 'w1', system: 's', prompt: 'p'.repeat(70000) }));
  assert.deepEqual(out, { ok: true, run: 'w1', route: 'gemini', memory: true });
  const req = calls.find((c) => c[1] === '/world/run')[2];
  assert.equal(req.max_searches, 5);
  assert.equal(req.prompt.length, 60000);
  assert.ok(!('memory_dir' in req));
  assert.ok(mgr._worldRuns.has('w1'));
  assert.equal(mgr._worldStartingRuns().size, 0);
});

test('worldRun: refusal removes the run; a hold code logs the skip line', async () => {
  const { mgr } = manager({ answer: () => ({ status: 200, data: { ok: false, code: 'local_brain_busy' } }) });
  const lines = [];
  const { log, warn } = console;
  console.log = (...a) => lines.push(a.join(' ')); console.warn = (...a) => lines.push(a.join(' '));
  let out;
  try { out = await mgr.worldRun({ run: 'w1', system: 's', prompt: 'p' }); } finally { console.log = log; console.warn = warn; }
  assert.deepEqual(out, { ok: false, code: 'local_brain_busy' });
  assert.equal(mgr._worldRuns.has('w1'), false);
  assert.ok(lines.some((l) => /background world brief skipped — local brain busy/.test(l)));
});

test('worldStop while the run is still starting: the engine is never asked to run it', async () => {
  const { mgr, calls } = manager();
  let wake;
  mgr._ensureEngine = () => new Promise((r) => { wake = r; });
  const pending = quietly(() => mgr.worldRun({ run: 'w1', system: 's', prompt: 'p' }));
  await tick();
  assert.deepEqual(await mgr.worldStop({ run: 'w1' }), { ok: true, stopped: true });
  wake();
  assert.deepEqual(await pending, { ok: false, code: 'stopped' });
  assert.equal(calls.filter((c) => c[1] === '/world/run').length, 0);
});

test('worldStop: bad id, engine off, engine asked', async () => {
  const off = manager({ ready: false });
  assert.deepEqual(await off.mgr.worldStop({ run: 'a b' }), { ok: false, code: 'bad_request' });
  assert.deepEqual(await off.mgr.worldStop({ run: 'w1' }), { ok: true, stopped: false });
  const { mgr, calls } = manager();
  assert.deepEqual(await mgr.worldStop({ run: 'w1' }), { ok: true, stopped: true });
  assert.deepEqual(calls.at(-1), ['POST', '/world/stop', { run: 'w1' }]);
});

test('_worldMemoryDir: none without a notes service; People mode asks the scope', () => {
  const { mgr, dir } = manager();
  assert.equal(mgr._worldMemoryDir(), '');
  mgr.fileMemory = { folder: () => { throw new Error('x'); } };
  assert.equal(mgr._worldMemoryDir(), '');
  mgr._memoryScope = { active: () => true, notesDir: (ch) => path.join(dir, `notes-${ch}`) };
  assert.equal(mgr._worldMemoryDir(), path.join(dir, 'notes-typed'));
});

test('_onWorld: steps, done with https sources only, unknown runs ignored', async () => {
  const { mgr, sent } = manager();
  mgr._onWorld({ run: 'w9', kind: 'started' });
  mgr._worldRuns.add('w1');
  await quietly(() => {
    mgr._onWorld({ run: 'w1', kind: 'started', memory: 1 });
    mgr._onWorld({ run: 'w1', kind: 'step', tool: 'shell', detail: 'x' });
    mgr._onWorld({ run: 'w1', kind: 'step', tool: 'read', detail: 'notes', n: '2' });
    mgr._onWorld({ run: 'w1', kind: 'done', status: 'done', text: 'brief', sources: [{ uri: 'https://a.example/x', title: ' A ' }, { uri: 'http://b.example' }, null], searches: 2, reads: 3, ms: 4000, cost_usd: 0.01 });
  });
  const w = on(sent, 'voice-beta:world');
  assert.deepEqual(w[0], { run: 'w1', kind: 'started', memory: true });
  assert.deepEqual(w[1], { run: 'w1', kind: 'step', tool: 'read', detail: 'notes', n: 2 });
  assert.deepEqual(w[2], { run: 'w1', kind: 'done', status: 'done', error: '', detail: '', text: 'brief', sources: [{ uri: 'https://a.example/x', title: 'A' }], searches: 2, reads: 3, ms: 4000, costUsd: 0.01 });
  assert.equal(w.length, 3);
  assert.equal(mgr._worldRuns.has('w1'), false);
});

test('_onWorld search: the main process searches and answers the engine', async () => {
  const { mgr, calls, sent } = manager();
  mgr._worldRuns.add('w1');
  const asked = [];
  mgr._searchRaw = async (q) => { asked.push(q); return { ok: true, mode: 'custom', text: 't'.repeat(7000), sources: [{ uri: 'https://x', title: 'x' }, { title: 'no uri' }] }; };
  mgr._onWorld({ run: 'w1', kind: 'search', id: 's1', query: ' rain in Dhaka ', n: 1 });
  await tick(); await tick();
  assert.equal(asked.length, 1);
  assert.ok(asked[0].startsWith('rain in Dhaka. '));
  const w = on(sent, 'voice-beta:world');
  assert.deepEqual(w[0], { run: 'w1', kind: 'step', tool: 'search', detail: 'rain in Dhaka', n: 1 });
  assert.deepEqual(w[1], { run: 'w1', kind: 'searched', ok: true, code: '', n: 1 });
  const back = calls.find((c) => c[1] === '/world/search-result')[2];
  assert.equal(back.run, 'w1');
  assert.equal(back.id, 's1');
  assert.equal(back.ok, true);
  assert.equal(back.text.length, 6000);
  assert.deepEqual(back.sources, [{ uri: 'https://x', title: 'x' }]);
});

test('_onWorld search failure: the engine gets ok false and a text to carry on', async () => {
  const { mgr, calls, sent } = manager();
  mgr._worldRuns.add('w1');
  mgr._searchRaw = async () => ({ ok: false, mode: 'custom', code: 'search_no_key' });
  await quietly(async () => { await mgr._worldSearch('w1', 's1', 'q', 2); });
  assert.deepEqual(on(sent, 'voice-beta:world')[1], { run: 'w1', kind: 'searched', ok: false, code: 'search_no_key', n: 2 });
  const back = calls.find((c) => c[1] === '/world/search-result')[2];
  assert.equal(back.ok, false);
  assert.deepEqual(back.sources, []);
  assert.equal(typeof back.text, 'string');
  assert.ok(back.text.length > 0);
});

test('runRoutine: answered from the done event, never shown on the World page', async () => {
  const { mgr, sent } = manager();
  const pending = quietly(() => mgr.runRoutine({ run: 'rt1', system: 's', prompt: 'p' }));
  await tick(); await tick();
  await quietly(() => mgr._onWorld({ run: 'rt1', kind: 'started' }));
  await quietly(() => mgr._onWorld({ run: 'rt1', kind: 'done', status: 'done', text: 'summary', sources: [{ uri: 'https://s', title: 't' }] }));
  assert.deepEqual(await pending, { ok: true, text: 'summary', sources: [{ uri: 'https://s', title: 't' }] });
  assert.equal(on(sent, 'voice-beta:world').length, 0);
  assert.equal(mgr._routineWaiters.size, 0);
});

test('runRoutine: bad id, failed start, failed run, timeout', async () => {
  const { mgr, calls } = manager();
  assert.deepEqual(await mgr.runRoutine({ run: 'a b' }), { ok: false, code: 'bad_request' });
  const noPrompt = await mgr.runRoutine({ run: 'rt1', system: 's', prompt: '' });
  assert.deepEqual(noPrompt, { ok: false, code: 'bad_request', message: '' });
  assert.equal(mgr._routineWaiters.size, 0);
  const failing = quietly(() => mgr.runRoutine({ run: 'rt2', system: 's', prompt: 'p' }));
  await tick(); await tick();
  await quietly(() => mgr._onWorld({ run: 'rt2', kind: 'done', status: 'failed', error: 'brain_error', detail: 'd' }));
  assert.deepEqual(await failing, { ok: false, code: 'brain_error', message: 'd' });
  const slow = await quietly(() => mgr.runRoutine({ run: 'rt3', system: 's', prompt: 'p', timeoutMs: 20 }));
  assert.equal(slow.ok, false);
  assert.equal(slow.code, 'timeout');
  assert.equal(typeof slow.message, 'string');
  await tick();
  assert.ok(calls.some((c) => c[1] === '/world/stop' && c[2].run === 'rt3'));
});

test('_failOpenWorlds', () => {
  const { mgr, sent } = manager();
  mgr._worldRuns.add('w1');
  mgr._failOpenWorlds();
  assert.deepEqual(on(sent, 'voice-beta:world'), [{ run: 'w1', kind: 'done', status: 'failed', error: 'engine_stopped', detail: '', text: '', sources: [], searches: 0, reads: 0, ms: 0 }]);
  assert.equal(mgr._worldRuns.size, 0);
});

// ── soul ──

function soulManager(t, opts = {}) {
  const made = manager(opts);
  const notes = path.join(made.dir, 'notes');
  fs.mkdirSync(notes, { recursive: true });
  made.mgr._memoryDir = (p) => (p ? String(p) : '');
  made.mgr.fileMemory = { agentSetup: async () => ({ ok: true, dir: notes, rules: '# Memory rules' }) };
  return { ...made, notes };
}

test('soulThink: validation, no memory, images filtered, request shape', async (t) => {
  const { mgr, calls, notes } = soulManager(t);
  assert.deepEqual(await mgr.soulThink({ run: 's1', mode: 'dream', system: 's', prompt: 'p' }), { ok: false, code: 'bad_request' });
  const long = await mgr.soulThink({ run: 's1', mode: 'moment', system: 's'.repeat(18001), prompt: 'p' });
  assert.equal(long.code, 'bad_request');
  const png = 'data:image/png;base64,' + 'QUJD';
  const images = [png, 'data:image/gif;base64,QUJD', 'https://x/y.png', png, png, png, png];
  const out = await quietly(() => mgr.soulThink({ run: 's1', mode: 'moment', system: ' be kind ', prompt: 'p', images }));
  assert.deepEqual(out, { ok: true, run: 's1', route: 'gemini' });
  const req = calls.find((c) => c[1] === '/soul/think')[2];
  assert.equal(req.mode, 'moment');
  assert.equal(req.system, 'be kind\n\n# Memory rules');
  assert.equal(req.images.length, 4);
  assert.equal(req.memory_dir, notes);
  assert.ok(mgr._soulRuns.has('s1'));
  mgr.fileMemory = null;
  assert.deepEqual(await quietly(() => mgr.soulThink({ run: 's2', mode: 'sleep', system: 's', prompt: 'p' })), { ok: false, code: 'no_memory' });
});

test('soulThink in People mode runs only for the Owner at the screen', async (t) => {
  const { mgr, calls } = soulManager(t);
  mgr._memoryScope = { active: () => true, ownerAtScreen: () => false };
  assert.deepEqual(await quietly(() => mgr.soulThink({ run: 's1', mode: 'moment', system: 's', prompt: 'p' })), { ok: false, code: 'no_memory' });
  mgr._memoryScope = { active: () => true, ownerAtScreen: () => { throw new Error('x'); } };
  assert.deepEqual(await quietly(() => mgr.soulThink({ run: 's1', mode: 'moment', system: 's', prompt: 'p' })), { ok: false, code: 'no_memory' });
  assert.equal(calls.filter((c) => c[1] === '/soul/think').length, 0);
  mgr._memoryScope = { active: () => true, ownerAtScreen: () => true };
  assert.equal((await quietly(() => mgr.soulThink({ run: 's1', mode: 'moment', system: 's', prompt: 'p' }))).ok, true);
});

test('soulThink refusal removes the run', async (t) => {
  const { mgr } = soulManager(t, { answer: () => ({ status: 200, data: { ok: false, code: 'busy' } }) });
  assert.deepEqual(await quietly(() => mgr.soulThink({ run: 's1', mode: 'moment', system: 's', prompt: 'p' })), { ok: false, code: 'busy' });
  assert.equal(mgr._soulRuns.has('s1'), false);
});

test('soulStop', async () => {
  const off = manager({ ready: false });
  assert.deepEqual(await off.mgr.soulStop({ run: 's1' }), { ok: true, stopped: false });
  assert.deepEqual(await off.mgr.soulStop({ run: '' }), { ok: false, code: 'bad_request' });
  const { mgr, calls } = manager();
  assert.deepEqual(await mgr.soulStop({ run: 's1' }), { ok: true, stopped: true });
  assert.deepEqual(calls.at(-1), ['POST', '/soul/stop', { run: 's1' }]);
});

test('_onSoul: started, read/write steps only, done with writes', async () => {
  const { mgr, sent } = manager();
  mgr._onSoul({ run: 's9', kind: 'started' });
  mgr._soulRuns.add('s1');
  await quietly(() => {
    mgr._onSoul({ run: 's1', kind: 'started', images: '2' });
    mgr._onSoul({ run: 's1', kind: 'step', tool: 'shell' });
    mgr._onSoul({ run: 's1', kind: 'step', tool: 'write', file: 'mood.md', action: 'created-now-long', n: 1 });
    mgr._onSoul({ run: 's1', kind: 'done', status: 'done', mode: 'moment', text: 'thought', writes: [{ file: 'a.md', action: 'created' }, { file: 'b.md', action: 'x' }, { action: 'created' }], reads: 2, ms: 1500, model: 'm', cost_usd: 'n/a' });
  });
  const s = on(sent, 'voice-beta:soul');
  assert.equal(s.length, 3);
  assert.deepEqual(s[0], { run: 's1', kind: 'started', images: 2 });
  assert.deepEqual(s[1], { run: 's1', kind: 'step', tool: 'write', file: 'mood.md', action: 'created-now-', n: 1 });
  assert.deepEqual(s[2], { run: 's1', kind: 'done', status: 'done', error: '', detail: '', text: 'thought', writes: [{ file: 'a.md', action: 'created' }, { file: 'b.md', action: 'updated' }], reads: 2, ms: 1500, model: 'm' });
  assert.equal(mgr._soulRuns.has('s1'), false);
});

test('_failOpenSouls', () => {
  const { mgr, sent } = manager();
  mgr._soulRuns.add('s1');
  mgr._failOpenSouls();
  assert.deepEqual(on(sent, 'voice-beta:soul'), [{ run: 's1', kind: 'done', status: 'failed', error: 'engine_stopped', detail: '', text: '', writes: [], reads: 0, ms: 0, model: '' }]);
  assert.equal(mgr._soulRuns.size, 0);
});
