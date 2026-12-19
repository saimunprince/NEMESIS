'use strict';
const test = require('node:test');
const assert = require('node:assert');
const ea = require('../../electron/services/engine-auth');

const PORT = 51234;
const TOKEN = 'a'.repeat(64);
const APP = 'http://127.0.0.1:40001';
const ENGINE = { port: PORT, token: TOKEN, appOrigin: APP };
const H = (extra = {}) => ({ Origin: APP, 'Content-Type': 'application/json', 'x-jarvis-voice-token': ea.ENGINE_TOKEN_PLACEHOLDER, ...extra });
const tokenHeaders = (headers) => Object.keys(headers).filter((k) => k.toLowerCase() === ea.TOKEN_HEADER);

test('engine HTTP and WebSocket requests from the app page get the real token', () => {
  for (const url of [`http://127.0.0.1:${PORT}/api/offer`, `http://127.0.0.1:${PORT}/beta/turn`, `http://127.0.0.1:${PORT}/beta/tool-result?x=1`]) {
    const out = ea.injectEngineToken(url, H(), ENGINE);
    assert.strictEqual(out.applied, true, url);
    assert.strictEqual(out.headers['x-jarvis-voice-token'], TOKEN);
    assert.strictEqual(out.headers['Content-Type'], 'application/json');
    assert.strictEqual(tokenHeaders(out.headers).length, 1);
  }
});

test('a page-sent token header in any case is replaced, never duplicated', () => {
  const out = ea.injectEngineToken(`http://127.0.0.1:${PORT}/api/offer`, { origin: APP, 'X-Jarvis-Voice-Token': 'guess' }, ENGINE);
  assert.deepStrictEqual(tokenHeaders(out.headers), ['x-jarvis-voice-token']);
  assert.strictEqual(out.headers['x-jarvis-voice-token'], TOKEN);
  // A request without any token header still gets one (the page no longer needs it).
  const bare = ea.injectEngineToken(`http://127.0.0.1:${PORT}/api/offer`, { Origin: APP }, ENGINE);
  assert.strictEqual(bare.headers['x-jarvis-voice-token'], TOKEN);
});

test('other localhost ports never get the token', () => {
  for (const url of [`http://127.0.0.1:${PORT + 1}/api/offer`, 'http://127.0.0.1:40001/__api/x', 'http://127.0.0.1/api/offer', `http://127.0.0.1:${PORT}1/x`]) {
    const input = H();
    const out = ea.injectEngineToken(url, input, ENGINE);
    assert.strictEqual(out.applied, false, url);
    assert.strictEqual(out.headers, input, 'non-engine requests pass through untouched');
    assert.notStrictEqual(out.headers['x-jarvis-voice-token'], TOKEN);
  }
});

test('remote hosts, other loopback names and other schemes never get the token', () => {
  for (const url of [
    `http://evil.example:${PORT}/api/offer`,
    `https://127.0.0.1:${PORT}/api/offer`,
    `wss://127.0.0.1:${PORT}/ws`,
    `http://localhost:${PORT}/api/offer`,
    `http://127.0.0.2:${PORT}/api/offer`,
    `http://[::1]:${PORT}/api/offer`,
    `http://127.0.0.1:${PORT}@evil.example/api/offer`,
    `http://user:pw@127.0.0.1:${PORT}/api/offer`,
    `http://127.0.0.1.evil.example:${PORT}/x`,
    'not a url',
    '',
  ]) {
    const out = ea.injectEngineToken(url, H(), ENGINE);
    assert.strictEqual(out.applied, false, url);
    assert.notStrictEqual(out.headers['x-jarvis-voice-token'], TOKEN, url);
  }
});

test('engine port but not the app page: no token, and the page header is stripped', () => {
  const url = `http://127.0.0.1:${PORT}/api/offer`;
  for (const origin of [undefined, 'null', 'http://127.0.0.1:40002', 'https://evil.example', 'http://localhost:40001', '']) {
    const headers = H();
    if (origin === undefined) delete headers.Origin; else headers.Origin = origin;
    const out = ea.injectEngineToken(url, headers, ENGINE);
    assert.strictEqual(out.applied, false, String(origin));
    assert.deepStrictEqual(tokenHeaders(out.headers), [], String(origin));
  }
});

test('no engine running or no app origin: nothing is added', () => {
  const url = `http://127.0.0.1:${PORT}/api/offer`;
  assert.strictEqual(ea.injectEngineToken(url, H(), { port: null, token: null, appOrigin: APP }).applied, false);
  assert.strictEqual(ea.injectEngineToken(url, H(), { port: PORT, token: null, appOrigin: APP }).applied, false);
  assert.strictEqual(ea.injectEngineToken(url, H(), { port: PORT, token: TOKEN, appOrigin: '' }).applied, false);
  assert.strictEqual(ea.injectEngineToken(url, H(), {}).applied, false);
  assert.deepStrictEqual(ea.injectEngineToken(url, undefined, ENGINE).headers, {});
});

test('the page only ever sees the placeholder', () => {
  assert.strictEqual(ea.pageToken(TOKEN), ea.ENGINE_TOKEN_PLACEHOLDER);
  assert.strictEqual(ea.pageToken(null), '');
  assert.ok(!/[0-9a-f]{32}/.test(ea.ENGINE_TOKEN_PLACEHOLDER));
});

test('filters cover loopback HTTP and the WebSocket handshake', () => {
  assert.deepStrictEqual([...ea.ENGINE_URL_FILTERS], ['http://127.0.0.1/*', 'ws://127.0.0.1/*']);
  assert.strictEqual(ea.loopbackPort('http://127.0.0.1/x'), 80);
  assert.strictEqual(ea.isEngineUrl(`ws://127.0.0.1:${PORT}/`, String(PORT)), true);
  assert.strictEqual(ea.isEngineUrl(`ws://127.0.0.1:${PORT}/`, 0), false);
});

test('voice-beta:start hands the page the placeholder, not the token', () => {
  const fs = require('fs');
  const path = require('path');
  const services = path.join(__dirname, '../../electron/services');
  // The manager and its parts (voice-beta/): no part may hand out the token either.
  const parts = fs.readdirSync(path.join(services, 'voice-beta')).map((f) => path.join(services, 'voice-beta', f));
  const src = [path.join(services, 'voice-beta-manager.js'), ...parts].map((f) => fs.readFileSync(f, 'utf8')).join('\n');
  assert.ok(src.includes('token: engineAuth.pageToken(this.token)'));
  // Only engineAuth() (main's header step) returns the real token; no reply with a url does.
  const leaks = src.split(/\r?\n/).filter((line) => /token:\s*this\.token/.test(line) && !/return \{ port: this\.port, token: this\.token \}/.test(line));
  assert.deepStrictEqual(leaks, []);
});

test('F6: the page gets the token only on the routes it uses; settings and approvals stay main-only', () => {
  for (const route of ['/beta/config', '/beta/approve', '/beta/forget', '/beta/status', '/work/task', '/usage', '/soul/think', '/beta/turn/../config', '/BETA/TURN', '/beta/turnx']) {
    const out = ea.injectEngineToken(`http://127.0.0.1:${PORT}${route}`, H(), ENGINE);
    assert.strictEqual(out.applied, false, route);
    assert.strictEqual(tokenHeaders(out.headers).length, 0, route);
  }
  for (const route of ea.PAGE_ROUTES) assert.strictEqual(ea.injectEngineToken(`http://127.0.0.1:${PORT}${route}`, H(), ENGINE).applied, true, route);
});
