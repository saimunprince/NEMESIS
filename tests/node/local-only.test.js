// Local-only mode (remediation L01), main process side: electron/services/local-only.js and the places
// that read it (memory embeddings, voice-beta config / payload / provider check / meetings).
// Run: node --test tests/node/local-only.test.js
//
// No test reaches the internet: every outside call is refused before a socket opens, and the tests
// fail when one is attempted (a spy on net.Socket#connect records every connect; fetch stubs record
// every call). Loopback servers stand in for "local".
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const https = require('https');
const net = require('net');

const localOnly = require('../../electron/services/local-only');

function tempDir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-local-only-')); }

/** Records every outgoing socket connect in this process (host, port). */
function connectSpy() {
  const seen = [];
  const original = net.Socket.prototype.connect;
  net.Socket.prototype.connect = function spied(...args) {
    const first = args[0];
    const opts = Array.isArray(first) ? first[0] : first;
    if (opts && typeof opts === 'object') seen.push(String(opts.host || opts.path || ''));
    else if (typeof first === 'number') seen.push(String(args[1] || 'localhost'));
    return original.apply(this, args);
  };
  return { seen, outside: () => seen.filter((h) => h && !localOnly.isLocalHost(h) && !h.includes('\\') && !h.startsWith('/')), restore() { net.Socket.prototype.connect = original; } };
}

function localServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"ok":true}'); });
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

function requestOutcome(make) {
  return new Promise((resolve) => {
    const req = make((res) => { res.resume(); res.on('end', () => resolve({ status: res.statusCode })); });
    req.on('error', (err) => resolve({ error: err }));
    req.end();
  });
}

test('what counts as local: loopback, private, link-local, unique-local, local names', () => {
  for (const host of ['127.0.0.1', '10.0.0.5', '172.16.1.1', '172.31.0.1', '192.168.1.5', '169.254.1.1', '::1', '[::1]', 'fe80::1', 'fd00::5', '::ffff:192.168.1.5', 'localhost', 'jarvis.localhost', 'nas.local', 'router.lan', 'pc.home.arpa', 'box.internal', 'mypc']) {
    assert.equal(localOnly.isLocalHost(host), true, host);
  }
  for (const host of ['8.8.8.8', '172.32.0.1', '100.64.0.1', '2001:4860::8888', '::ffff:8.8.8.8', 'api.anthropic.com', 'generativelanguage.googleapis.com', 'example.com', '', 'bad host']) {
    assert.equal(localOnly.isLocalHost(host), false, host);
  }
  // Numeric hosts are the address they stand for (8.8.8.8 / 127.0.0.1), never a single-label name.
  for (const host of ['134744072', '0x08080808', '8.526344', '010.0.0.1', 'foo.123']) assert.equal(localOnly.isLocalHost(host), false, host);
  for (const host of ['2130706433', '0x7f000001', '0300.0250.1.5']) assert.equal(localOnly.isLocalHost(host), true, host);
  assert.equal(localOnly.isLocalUrl('http://134744072:11434/api/tags'), false);
  assert.equal(localOnly.isLocalUrl('http://192.168.1.5:11434/api/tags'), true);
  assert.equal(localOnly.isLocalUrl('https://api.openai.com/v1'), false);
  assert.equal(localOnly.isLocalUrl('wss://example.supabase.co/realtime'), false);
  assert.equal(localOnly.isLocalUrl('file:///C:/x.html'), true);
  assert.equal(localOnly.isLocalUrl('data:text/plain,hi'), true);
  assert.equal(localOnly.isLocalUrl('jarvis-media://x'), true);
  assert.equal(localOnly.isLocalUrl('not a url'), false);
});

test('the switch is off by default, remembered in the profile, and read back', () => {
  const dir = tempDir();
  try {
    assert.equal(localOnly.load(dir), false);
    assert.equal(localOnly.enabled(), false);
    assert.equal(localOnly.refuses('https://example.com'), false);
    let heard = null;
    const stop = localOnly.onChange((on) => { heard = on; });
    localOnly.set(true);
    stop();
    assert.equal(heard, true);
    assert.equal(localOnly.enabled(), true);
    assert.equal(localOnly.refuses('https://example.com'), true);
    assert.equal(localOnly.refuses('http://127.0.0.1:8080'), false);
    assert.equal(localOnly.load(dir), true, 'read back from local-only.json');
    localOnly.set(false);
    assert.equal(localOnly.load(dir), false);
    // A broken file is off.
    fs.writeFileSync(path.join(dir, localOnly.FILE_NAME), '{nope');
    assert.equal(localOnly.load(dir), false);
  } finally {
    localOnly.load('');
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('guarded fetch: outside URLs refused before the real fetch runs; local ones pass; off = unchanged', async () => {
  const calls = [];
  const fake = async (input, init) => { calls.push({ url: String(input), init }); return { ok: true }; };
  const guarded = localOnly.guardFetch(fake);
  localOnly.load('');
  await guarded('https://api.anthropic.com/v1/models');
  assert.equal(calls.length, 1, 'off: everything goes as before');
  assert.equal(calls[0].init, undefined, 'off: options untouched');
  localOnly.set(true);
  try {
    await assert.rejects(guarded('https://api.anthropic.com/v1/models'), (err) => err.code === localOnly.CODE && err.cause?.code === localOnly.CODE);
    await assert.rejects(guarded(new URL('https://example.supabase.co/rest/v1/x')), (err) => err.code === localOnly.CODE);
    await assert.rejects(guarded({ url: 'https://world.example.com/feed' }), (err) => err.code === localOnly.CODE);
    assert.equal(calls.length, 1, 'no refused call reached the real fetch');
    await guarded('http://192.168.1.5:11434/api/embed', { method: 'POST' });
    assert.equal(calls.length, 2);
    assert.equal(calls[1].init.redirect, 'error', 'no redirect followed while on');
    assert.equal(calls[1].init.method, 'POST');
    await guarded('http://127.0.0.1:1/x', { redirect: 'manual' });
    assert.equal(calls[2].init.redirect, 'manual');
  } finally {
    localOnly.set(false);
  }
});

test('install: Node fetch, http(s).request / get refuse outside hosts with no socket opened; loopback works', async () => {
  const dir = tempDir();
  const server = await localServer();
  const port = server.address().port;
  const spy = connectSpy();
  const fakeNet = { fetch: async () => ({ ok: true }), request: () => ({}) };
  const realFetch = globalThis.fetch;
  try {
    fs.writeFileSync(path.join(dir, localOnly.FILE_NAME), JSON.stringify({ on: true }));
    localOnly.install({ userDataDir: dir, electronNet: fakeNet, log: { log() {}, warn() {} } });
    assert.equal(localOnly.enabled(), true);
    assert.notEqual(globalThis.fetch, realFetch);

    await assert.rejects(globalThis.fetch('https://example.com/'), (err) => err.code === localOnly.CODE);
    await assert.rejects(fakeNet.fetch('https://api.groq.com/openai/v1/models'), (err) => err.code === localOnly.CODE);
    assert.throws(() => fakeNet.request('https://example.com/'), (err) => err.code === localOnly.CODE);
    for (const [label, make] of [
      ['https.request(url)', (cb) => https.request('https://example.com/path', cb)],
      ['https.request(options)', (cb) => https.request({ hostname: 'api.anthropic.com', port: 443, path: '/v1' }, cb)],
      ['http.request(url, options)', (cb) => http.request('http://8.8.8.8/x', { method: 'GET' }, cb)],
      ['http.get(url)', (cb) => http.get('http://93.184.216.34/', cb)],
      ['https.get(options with agent)', (cb) => https.get({ host: 'example.com', agent: new https.Agent() }, cb)],
    ]) {
      const outcome = await requestOutcome(make);
      assert.ok(outcome.error, `${label}: refused`);
      assert.equal(outcome.error.code, localOnly.CODE, `${label}: ${outcome.error.message}`);
    }
    assert.deepEqual(spy.outside(), [], `no socket opened to an outside host: ${spy.seen.join(', ')}`);

    // This PC still works, by address and by name.
    const byIp = await requestOutcome((cb) => http.request(`http://127.0.0.1:${port}/`, cb));
    assert.equal(byIp.status, 200);
    const byName = await requestOutcome((cb) => http.request({ hostname: 'localhost', port, path: '/' }, cb));
    assert.equal(byName.status, 200, byName.error?.message);
    const viaFetch = await globalThis.fetch(`http://127.0.0.1:${port}/`);
    assert.equal(viaFetch.status, 200);
    assert.ok(spy.seen.some((h) => h === '127.0.0.1' || h === 'localhost'), `the connect spy sees real connects: ${spy.seen.join(', ')}`);
    assert.deepEqual(spy.outside(), [], 'still nothing outside');

    // Off again: requests are built exactly as before (the original functions run).
    localOnly.set(false);
    const off = await requestOutcome((cb) => http.request(`http://127.0.0.1:${port}/`, cb));
    assert.equal(off.status, 200);
  } finally {
    localOnly.uninstall();
    spy.restore();
    server.close();
    localOnly.load('');
    fs.rmSync(dir, { recursive: true, force: true });
  }
  assert.equal(globalThis.fetch, realFetch, 'uninstall puts fetch back');
});

test('a local-looking name that resolves outside is refused at lookup', async () => {
  localOnly.set(true);
  try {
    const lookup = localOnly.guardedLookup((host, opts, cb) => cb(null, '8.8.8.8', 4));
    const outcome = await new Promise((resolve) => lookup('printer.lan', {}, (err, address) => resolve({ err, address })));
    assert.equal(outcome.err?.code, localOnly.CODE);
    const fine = localOnly.guardedLookup((host, opts, cb) => cb(null, [{ address: '192.168.1.9', family: 4 }], undefined));
    const ok = await new Promise((resolve) => fine('printer.lan', { all: true }, (err, address) => resolve({ err, address })));
    assert.equal(ok.err, null);
  } finally {
    localOnly.set(false);
  }
});

test('IPC: get / set, bad input refused, a lock blocks changes', async () => {
  const handlers = new Map();
  const ipcMain = { handle: (channel, fn) => handlers.set(channel, fn) };
  const dir = tempDir();
  try {
    localOnly.load(dir);
    localOnly.registerIpc.done = false;
    let locked = false;
    localOnly.registerIpc({ ipcMain, isLocked: () => locked });
    assert.deepEqual(await handlers.get('local-only:get')(), { ok: true, on: false });
    assert.equal((await handlers.get('local-only:set')({}, { on: 'yes' })).code, 'bad_request');
    assert.deepEqual(await handlers.get('local-only:set')({}, { on: true }), { ok: true, on: true });
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, localOnly.FILE_NAME), 'utf8')).on, true);
    locked = true;
    assert.equal((await handlers.get('local-only:set')({}, { on: false })).code, 'locked');
    assert.equal(localOnly.enabled(), true);
  } finally {
    localOnly.registerIpc.done = false;
    localOnly.load('');
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('memory embeddings: an embedding server outside the network gets no text', async () => {
  const { ollamaEmbed } = require('../../electron/services/memory/embeddings');
  const sent = [];
  const fetchImpl = async (url) => { sent.push(url); return { ok: true, status: 200, json: async () => ({ embeddings: [[0.1, 0.2]] }) }; };
  localOnly.set(true);
  try {
    await assert.rejects(ollamaEmbed({ baseUrl: 'https://ollama.example.com', model: 'm', texts: ['secret note'], timeoutMs: 100, fetchImpl }), (err) => err.code === 'local_only' && /not on this PC/.test(err.message));
    assert.deepEqual(sent, []);
    const out = await ollamaEmbed({ baseUrl: 'http://192.168.1.5:11434', model: 'm', texts: ['note'], timeoutMs: 100, fetchImpl });
    assert.equal(out.length, 1);
    assert.deepEqual(sent, ['http://192.168.1.5:11434/api/embed']);
  } finally {
    localOnly.set(false);
  }
  // Off: a public server is used as before (the owner's choice).
  await ollamaEmbed({ baseUrl: 'https://ollama.example.com', model: 'm', texts: ['note'], timeoutMs: 100, fetchImpl });
  assert.equal(sent.length, 2);
});

test('voice settings: never Jarvis Cloud, no keys needed, the engine gets the switch, cloud checks not sent', async () => {
  const { VoiceBetaManager } = require('../../electron/services/voice-beta-manager');
  const dir = tempDir();
  const mgr = new VoiceBetaManager({ userDataDir: dir, getAppGeminiKey: () => '', getCloudState: () => ({ signedIn: true, active: true }) });
  try {
    mgr.saveConfig({ mode: 'cloud', provider: 'anthropic' });
    const before = mgr._enginePayload(mgr._read(), { prompt: 'You are Jarvis.' });
    assert.equal('local_only' in before, false, 'off: the payload is unchanged');
    localOnly.set(true);
    const config = mgr._read();
    assert.equal(mgr._mode(config), 'custom');
    assert.deepEqual(mgr._missing(config), ['ollama']);
    mgr.saveConfig({ provider: 'ollama', ollamaUrl: 'http://192.168.1.5:11434', models: { ollama: 'qwen3:8b' } });
    const ready = mgr.getConfig();
    assert.equal(ready.mode, 'custom');
    assert.deepEqual(ready.missing, []);
    const payload = mgr._enginePayload(mgr._read(), { prompt: 'You are Jarvis.' });
    assert.equal(payload.local_only, true);
    assert.equal(payload.mode, 'custom');
    assert.equal(payload.brain.provider, 'ollama');
    // A cloud provider's key check is refused in main, before the engine is even started.
    let started = false;
    mgr._ensureEngine = async () => { started = true; };
    const checked = await mgr.checkProvider({ provider: 'anthropic', key: 'sk-test' });
    assert.equal(checked.code, 'local_only_refused');
    assert.equal(started, false);
    // An Ollama "Check" outside the network is refused in main too (the engine's switch may be off:
    // it follows the last config, maybe none yet). A LAN Ollama is still asked.
    const asked = [];
    mgr._request = async (_method, route, body) => { asked.push({ route, body }); return { status: 200, data: { ok: true, models: [] } }; };
    for (const url of ['https://ollama.example.com', 'http://134744072:11434', 'http://0x08080808:11434']) {
      const refused = await mgr.checkProvider({ provider: 'ollama', url });
      assert.equal(refused.code, 'local_only_refused', url);
    }
    assert.equal(started, false, 'no engine started for a refused check');
    assert.deepEqual(asked, []);
    await mgr.checkProvider({ provider: 'ollama', url: 'http://192.168.1.5:11434' });
    assert.deepEqual(asked.map((a) => a.body.url), ['http://192.168.1.5:11434']);
    // Meetings are written down offline: the engine is never handed a Gemini key.
    let meetingBody = null;
    mgr._request = async (_method, route, body) => { if (route === '/meeting/transcribe') meetingBody = body; return { status: 200, data: { ok: true, text: '' } }; };
    mgr._cancelIdleStop = () => {};
    mgr.saveConfig({ speech: 'cloud' });
    await mgr.meetingTranscribe({ audio: Buffer.alloc(3200).toString('base64'), rate: 16000 });
    assert.ok(meetingBody, 'the meeting piece reached the (stubbed) engine');
    assert.equal(meetingBody.config.speech, 'offline');
    assert.equal(meetingBody.config.keys.gemini, '');
    // The engine's switch follows every config it gets: the meeting piece carries it too
    // (jarvis-voice/tests/test_local_only.py test_a_meeting_piece_keeps_the_switch_on).
    assert.equal(meetingBody.config.local_only, true);
    localOnly.set(false);
    mgr.saveConfig({ speech: 'offline' }); // off: cloud speech with no key would stop before the engine
    meetingBody = null;
    await mgr.meetingTranscribe({ audio: Buffer.alloc(3200).toString('base64'), rate: 16000 });
    assert.ok(meetingBody, 'off: the meeting piece reached the (stubbed) engine');
    assert.equal('local_only' in meetingBody.config, false, 'off: the meeting payload is unchanged');
  } finally {
    localOnly.set(false);
    localOnly.load('');
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
