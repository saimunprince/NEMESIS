'use strict';
// Clean-room black-box tests for electron/services/voice-beta-manager.js (docs/cleanroom/services-b.md, section 13).
// No Python runs: child_process.spawn is replaced for the manager before it loads; the gateway is a fake fetch.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');
const { PassThrough } = require('stream');
const { EventEmitter } = require('events');

const spawns = [];
const realLoad = Module._load;
Module._load = function load(request, parent) {
  const real = realLoad.apply(this, arguments);
  if (request === 'child_process' && parent && /voice-beta-manager\.js$/.test(parent.filename || '')) {
    return { ...real, spawn: (command, args, opts) => { const child = fakeChild(); spawns.push({ command, args, opts, child }); return child; } };
  }
  return real;
};
const { VoiceBetaManager } = require('../../electron/services/voice-beta-manager');
Module._load = realLoad;

// No pid on purpose: the manager then never calls the real process-tree kill.
function fakeChild() {
  const c = new EventEmitter();
  c.stdout = new PassThrough();
  c.stderr = new PassThrough();
  c.say = (obj) => c.stdout.write(`${JSON.stringify(obj)}\n`);
  return c;
}

const dirs = [];
const made = [];
test.after(() => {
  for (const m of made) { try { m.shutdown(); } catch { /* */ } }
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

const quietly = async (fn) => {
  const { log, warn } = console;
  console.log = () => {}; console.warn = () => {};
  try { return await fn(); } finally { console.log = log; console.warn = warn; }
};

function manager(opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-cr-vbm-'));
  dirs.push(dir);
  const mgr = new VoiceBetaManager({
    userDataDir: dir,
    describeRuntime: () => ({ ok: true, python: 'fake-python', server: path.join(dir, 'server.py'), root: dir, missing: [] }),
    ...opts,
  });
  const sent = [];
  mgr.setWindow({ isDestroyed: () => false, webContents: { send: (channel, payload) => sent.push({ channel, payload }) } });
  made.push(mgr);
  return { mgr, dir, sent };
}

const tick = () => new Promise((r) => setImmediate(r));

test('a new manager: stopped, no engine, nothing for the header step', () => {
  const { mgr, dir } = manager();
  assert.equal(mgr.configPath, path.join(dir, 'voice_beta.json'));
  assert.equal(mgr.logPath, path.join(dir, 'logs', 'voice-beta.log'));
  assert.equal(mgr.state, 'stopped');
  assert.equal(mgr.child, null);
  const st = mgr.getStatus();
  assert.equal(st.ok, true);
  assert.equal(st.state, 'stopped');
  assert.equal(st.error, null);
  assert.equal(st.running, false);
  assert.ok('identityGate' in st);
  assert.deepEqual(mgr.engineAuth(), { port: null, token: null });
  assert.equal(mgr.inConversation(), false);
  assert.equal(mgr.brainHealth(), null);
  assert.equal(mgr.modelResolved(), null);
  assert.equal(mgr.lastCharacter(), null);
});

test('no runtime: start answers runtime_missing (fatal) and the state says error', async () => {
  const { mgr, sent } = manager({ describeRuntime: () => ({ ok: false, missing: ['python not found', 'run setup'] }) });
  const before = spawns.length;
  const res = await quietly(() => mgr.start());
  assert.equal(res.ok, false);
  assert.equal(res.code, 'runtime_missing');
  assert.equal(res.message, 'python not found run setup');
  assert.equal(spawns.length, before, 'nothing spawned');
  assert.equal(mgr.state, 'error');
  assert.equal(mgr.error.code, 'runtime_missing');
  assert.equal(sent.filter((m) => m.channel === 'voice-beta:state').at(-1).payload.state, 'error');
});

test('engine start: spawn shape, fresh 64-hex token, ready line -> ready; warm-up start returns the page URL and a placeholder token', async () => {
  const { mgr, dir, sent } = manager();
  const starting = quietly(() => mgr.start());
  await tick();
  const s = spawns.at(-1);
  assert.equal(s.command, 'fake-python');
  assert.ok(s.args.includes(path.join(dir, 'server.py')));
  assert.equal(s.opts.cwd, dir);
  assert.equal(s.opts.windowsHide, true);
  assert.deepEqual(s.opts.stdio, ['ignore', 'pipe', 'pipe']);
  assert.match(mgr.token, /^[0-9a-f]{64}$/);
  assert.equal(s.opts.env.JARVIS_VOICE_TOKEN, mgr.token);
  assert.equal(s.opts.env.JARVIS_VOICE_PARENT_PID, String(process.pid));
  assert.equal(mgr.state, 'starting');
  s.child.stdout.write('not json\n');
  s.child.say({ event: 'ready', port: 51234, pipecat: 'x' });
  const res = await starting;
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.url, 'http://127.0.0.1:51234');
  assert.equal(typeof res.token, 'string');
  assert.notEqual(res.token, mgr.token, 'the page never gets the real token');
  assert.equal(res.clip, false);
  assert.ok(Array.isArray(res.missing));
  assert.equal(mgr.state, 'ready');
  assert.deepEqual(mgr.engineAuth(), { port: 51234, token: mgr.token });
  assert.ok(sent.some((m) => m.channel === 'voice-beta:state' && m.payload.state === 'ready'));
  assert.equal(mgr.getStatus().running, true);

  const firstToken = mgr.token;
  await quietly(() => mgr.stop());
  assert.equal(mgr.child, null);
  assert.equal(mgr.port, null);
  assert.equal(mgr.token, null);
  assert.equal(mgr.state, 'stopped');
  const again = quietly(() => mgr._ensureEngine());
  await tick();
  assert.notEqual(mgr.token, firstToken, 'a new token every start');
  spawns.at(-1).child.say({ event: 'ready', port: 51235 });
  await again;
  await quietly(() => mgr.stop());
});

test('engine lines: brain_health and model_resolved are remembered and sent; fatal fails the start', async () => {
  const { mgr, sent } = manager();
  const p = quietly(() => mgr._ensureEngine());
  await tick();
  const child = spawns.at(-1).child;
  child.say({ event: 'ready', port: 40000 });
  await p;
  child.say({ event: 'brain_health', changed: 'gemini', state: 'down', providers: { gemini: 'down' } });
  await quietly(async () => { child.say({ event: 'model_resolved', provider: 'openrouter', wanted: 'a/b', using: 'a/c' }); await tick(); });
  await tick();
  assert.deepEqual(mgr.brainHealth().providers, { gemini: 'down' });
  assert.deepEqual(sent.find((m) => m.channel === 'voice-beta:brain-health').payload, { changed: 'gemini', state: 'down', providers: { gemini: 'down' } });
  const mr = mgr.modelResolved();
  assert.equal(mr.provider, 'openrouter');
  assert.equal(mr.wanted, 'a/b');
  assert.equal(mr.using, 'a/c');
  assert.deepEqual(sent.find((m) => m.channel === 'voice-beta:model-resolved').payload, { provider: 'openrouter', wanted: 'a/b', using: 'a/c' });
  await quietly(() => mgr.stop());

  const q = quietly(() => mgr._ensureEngine());
  await tick();
  spawns.at(-1).child.say({ event: 'fatal', message: 'bad config' });
  await assert.rejects(q, (err) => err.code === 'engine_failed' && err.message === 'bad config');
  assert.equal(mgr.state, 'error');
  assert.equal(mgr.child, null);
});

test('engine ending: right after starting -> engine_failed; after ready -> engine_exited', async () => {
  const { mgr } = manager();
  const p = quietly(() => mgr._ensureEngine());
  await tick();
  spawns.at(-1).child.emit('exit', 3, null);
  await assert.rejects(p, (err) => err.code === 'engine_failed' && /^Engine stopped right after starting \(code 3\)/.test(err.message));

  const q = quietly(() => mgr._ensureEngine());
  await tick();
  const child = spawns.at(-1).child;
  child.say({ event: 'ready', port: 40001 });
  await q;
  mgr._supervisor.dispose();
  await quietly(async () => { child.emit('exit', 1, null); await tick(); });
  assert.equal(mgr.child, null);
  assert.equal(mgr.port, null);
  assert.equal(mgr.token, null);
  assert.equal(mgr.state, 'error');
  assert.equal(mgr.error.code, 'engine_exited');
  assert.match(mgr.error.message, /^Engine stopped \(code 1\)\./);
});

test('engine HTTP: no engine -> engine_stopped; hangup and leave are fine without an engine', async () => {
  const { mgr } = manager();
  await assert.rejects(mgr._request('GET', '/beta/health'), (err) => err.code === 'engine_stopped' && err.message === 'Engine is not running.');
  assert.deepEqual(await quietly(() => mgr.hangup()), { ok: true });
  assert.deepEqual(await quietly(() => mgr.leave()), { ok: true });
  const h = await mgr.health();
  assert.equal(h.state, 'stopped');
  assert.equal(h.running, false);
  assert.equal(await mgr.conversationLive(), false);
  assert.deepEqual(mgr.addonsChanged(), { restarted: false });
});

test('Jarvis Cloud session: sign-in and status codes map to clear codes; a good answer becomes the cloud block', async () => {
  const token = ['cloud', 'tok', 'en'].join('-');
  const calls = [];
  let reply = { status: 200, body: {} };
  const fetchImpl = async (url, opts) => { calls.push({ url, opts }); return { status: reply.status, json: async () => reply.body }; };
  const { mgr } = manager({ fetchImpl, getCloudAccess: async () => ({ ok: true, gateway: 'wss://gw.example.test//', token }) });
  const config = { thinking: 'low' };

  const answer = async (status, body = {}) => { reply = { status, body }; return mgr._openCloudSession(config); };
  assert.deepEqual(await answer(401), { ok: false, code: 'cloud_signin', message: '' });
  assert.deepEqual(await answer(403), { ok: false, code: 'cloud_signin', message: '' });
  assert.deepEqual(await answer(402), { ok: false, code: 'cloud_no_plan', message: '' });
  assert.deepEqual(await answer(429, { error: { resets_at: '2026-12-25T00:00:00Z' } }), { ok: false, code: 'cloud_limit', message: 'resets_at=2026-12-25T00:00:00Z' });
  assert.deepEqual(await answer(404), { ok: false, code: 'cloud_not_live', message: '' });
  assert.deepEqual(await answer(500), { ok: false, code: 'cloud_unavailable', message: '' });
  assert.deepEqual(await answer(200, { brain: { model: 'bad model!' } }), { ok: false, code: 'cloud_unavailable', message: 'the gateway did not name a model' });

  const c = calls.at(-1);
  assert.equal(c.url, 'https://gw.example.test/v1/voice-beta/session');
  assert.equal(c.opts.method, 'POST');
  assert.equal(c.opts.body, '{}');
  assert.equal(c.opts.headers.authorization, `Bearer ${token}`);
  assert.equal(c.opts.headers['content-type'], 'application/json');
  assert.ok(c.opts.signal);

  const good = await answer(200, { brain: { model: 'claude-x', provider: 'anthropic', reasoning: { low: 'minimal' }, purpose: 'talk' }, transcribe: { model: 'stt-1' } });
  assert.deepEqual(good, { ok: true, cloud: { url: 'https://gw.example.test', token, brain_model: 'claude-x', brain_provider: 'anthropic', reasoning: 'minimal', purpose: 'talk', transcribe: true } });
  const old = await answer(200, { brain: { model: 'gpt-x' } });
  assert.equal(old.cloud.brain_provider, 'openai');
  assert.equal(old.cloud.purpose, 'voice_beta_brain');
  assert.equal('transcribe' in old.cloud, false);

  const { mgr: noSignIn } = manager({ getCloudAccess: async () => ({ ok: false }) });
  assert.deepEqual(await noSignIn._openCloudSession(config), { ok: false, code: 'cloud_signin' });
  const { mgr: broken } = manager({ getCloudAccess: async () => { throw new Error('offline'); } });
  assert.deepEqual(await broken._openCloudSession(config), { ok: false, code: 'cloud_unavailable', message: 'offline' });
  const { mgr: down } = manager({ fetchImpl: async () => { throw new Error('ECONNREFUSED'); }, getCloudAccess: async () => ({ ok: true, gateway: 'https://g.test', token }) });
  assert.deepEqual(await down._openCloudSession(config), { ok: false, code: 'cloud_unavailable', message: 'ECONNREFUSED' });
});

test('screen sharing stopped: a notice with the engine text or the default sentence', async () => {
  const { mgr } = manager();
  const notices = [];
  mgr.onNotice = (n) => notices.push(n);
  await quietly(() => mgr._onScreenShare({ state: 'stopped', reason: 'portal_closed' }));
  assert.deepEqual(notices[0], { key: 'screen-share-stopped', title: 'Screen sharing stopped', body: 'Screen sharing was stopped. Ask again and allow it when the desktop asks.' });
  await quietly(() => mgr._onScreenShare({ message: 'The portal said no.' }));
  assert.equal(notices[1].body, 'The portal said no.');
});

test('engine HTTP uses the injected fetch when given; global fetch stays the default (owner finding 6)', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => { calls.push({ url, init }); return { status: 200, text: async () => '{"ok":true}' }; };
  const { mgr } = manager({ fetchImpl });
  Object.assign(mgr, { child: {}, port: 4321, token: 'test-token' });
  try {
    const r = await mgr._request('GET', '/beta/health');
    assert.deepEqual(r, { status: 200, data: { ok: true } });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'http://127.0.0.1:4321/beta/health');
    assert.equal(calls[0].init.method, 'GET');
  } finally { mgr.child = null; }

  const realFetch = global.fetch;
  const seen = [];
  global.fetch = async (url) => { seen.push(url); return { status: 204, text: async () => '' }; };
  const { mgr: plain } = manager();
  Object.assign(plain, { child: {}, port: 4322, token: 'test-token' });
  try {
    assert.deepEqual(await plain._request('POST', '/beta/hangup'), { status: 204, data: {} });
    assert.deepEqual(seen, ['http://127.0.0.1:4322/beta/hangup']);
  } finally { plain.child = null; global.fetch = realFetch; }
});

// Production readiness (29 Dec 2026): a settings file that cannot be opened read as all defaults, and the
// next change of any setting wrote those defaults (with empty keys) over it.
test('saveConfig: a settings file that cannot be read is kept aside before it is replaced', async () => {
  const { mgr, dir } = manager();
  const damaged = '{"version":1,"keys":{"gemini":"AIza-not-a-real-key"},"lite":tr';
  fs.writeFileSync(mgr.configPath, damaged);
  const answer = await quietly(() => mgr.saveConfig({ lite: true }));
  assert.notEqual(answer.ok, false);
  const aside = fs.readdirSync(dir).filter((n) => n.startsWith('voice_beta.json.unreadable-'));
  assert.equal(aside.length, 1);
  assert.equal(fs.readFileSync(path.join(dir, aside[0]), 'utf8'), damaged, 'the old bytes are kept as they were');
  // The new file opens, so a second save keeps no second copy.
  await quietly(() => mgr.saveConfig({ lite: false }));
  assert.equal(fs.readdirSync(dir).filter((n) => n.startsWith('voice_beta.json.unreadable-')).length, 1);
});

test('saveConfig: no settings file yet, or a readable one: nothing is set aside', async () => {
  const { mgr, dir } = manager();
  await quietly(() => mgr.saveConfig({ lite: true }));
  await quietly(() => mgr.saveConfig({ lite: false }));
  assert.deepEqual(fs.readdirSync(dir).filter((n) => n.includes('unreadable')), []);
});
