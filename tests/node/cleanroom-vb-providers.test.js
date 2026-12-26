'use strict';
// Clean-room black-box tests for electron/services/voice-beta/providers.js (docs/cleanroom/voice-beta.md, section 3).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { VoiceBetaManager } = require('../../electron/services/voice-beta-manager');
const { parameterBillions, ProvidersPart } = require('../../electron/services/voice-beta/providers');
const localOnly = require('../../electron/services/local-only');

const dirs = [];
test.after(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); localOnly.set(false); });
const fakeKey = (tag) => ['test', tag, 'k3y', '0000'].join('-');

function manager(opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-cr-vb-prov-'));
  dirs.push(dir);
  const mgr = new VoiceBetaManager({ userDataDir: dir, ...opts });
  const calls = [];
  mgr._ensureEngine = async () => { calls.push(['ensure']); };
  mgr._cancelIdleStop = () => { calls.push(['cancelIdle']); };
  mgr._request = async (method, route, body) => { calls.push([method, route, body]); return { status: 200, data: { ok: true, models: ['m'] } }; };
  return { mgr, calls };
}
const quietly = async (fn) => {
  const { log, warn } = console;
  console.log = () => {}; console.warn = () => {};
  try { return await fn(); } finally { console.log = log; console.warn = warn; }
};
const jsonResponse = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

test('exports and parameterBillions', () => {
  assert.equal(typeof ProvidersPart, 'function');
  assert.equal(parameterBillions('4.0B'), 4);
  assert.equal(parameterBillions('671M'), 0.671);
  assert.equal(parameterBillions('8x7B'), 56);
  assert.equal(parameterBillions(' 8 x 7 b '), 56);
  assert.equal(parameterBillions('0B'), null);
  assert.equal(parameterBillions('big'), null);
  assert.equal(parameterBillions(null), null);
});

test('checkProvider: bad provider and missing keys never start the engine', async () => {
  const { mgr, calls } = manager();
  assert.deepEqual(await mgr.checkProvider({ provider: 'nope' }), { ok: false, code: 'bad_provider' });
  assert.deepEqual(await mgr.checkProvider({ provider: 'anthropic' }), { ok: false, code: 'anthropic_key_missing' });
  assert.deepEqual(await mgr.checkProvider({ provider: 'geminiBackup' }), { ok: false, code: 'gemini_key_missing' });
  assert.deepEqual(await mgr.checkProvider({ provider: 'ollama' }), { ok: false, code: 'ollama_url_missing' });
  assert.deepEqual(await mgr.checkProvider({ provider: 'ollama', url: 'ftp://x' }), { ok: false, code: 'ollama_bad_url' });
  assert.equal(calls.length, 0);
});

test('checkProvider: a typed key goes to the engine model list; the engine answer is returned as is', async () => {
  const { mgr, calls } = manager();
  const key = fakeKey('a');
  const out = await mgr.checkProvider({ provider: 'anthropic', key: ` ${key} ` });
  assert.deepEqual(out, { ok: true, models: ['m'] });
  assert.deepEqual(calls, [['cancelIdle'], ['ensure'], ['POST', '/beta/models', { provider: 'anthropic', key }]]);
});

test('checkProvider: the spare Gemini key is checked as a Gemini key', async () => {
  const { mgr, calls } = manager();
  const spare = fakeKey('spare');
  mgr.saveConfig({ keys: { geminiBackup: spare } });
  await mgr.checkProvider({ provider: 'geminiBackup' });
  assert.deepEqual(calls.at(-1), ['POST', '/beta/models', { provider: 'gemini', key: spare }]);
});

test('checkProvider: Ollama by URL; engine errors become codes', async () => {
  const { mgr, calls } = manager();
  await mgr.checkProvider({ provider: 'ollama', url: 'http://127.0.0.1:11434/v1' });
  assert.deepEqual(calls.at(-1), ['POST', '/beta/models', { provider: 'ollama', url: 'http://127.0.0.1:11434' }]);
  mgr._request = async () => ({ status: 200, data: null });
  assert.deepEqual(await mgr.checkProvider({ provider: 'ollama', url: 'http://127.0.0.1:11434' }), { ok: false, code: 'engine_failed' });
  mgr._ensureEngine = async () => { throw Object.assign(new Error('no python'), { code: 'runtime_missing' }); };
  const out = await mgr.checkProvider({ provider: 'gemini', key: fakeKey('g') });
  assert.equal(out.ok, false);
  assert.equal(out.code, 'runtime_missing');
});

test('checkProvider in Local-only mode: cloud providers and outside Ollama servers are refused', async (t) => {
  const { mgr, calls } = manager();
  localOnly.load('');
  localOnly.set(true);
  t.after(() => localOnly.set(false));
  const cloud = await mgr.checkProvider({ provider: 'gemini', key: fakeKey('g') });
  assert.equal(cloud.ok, false);
  assert.equal(cloud.code, 'local_only_refused');
  assert.equal(typeof cloud.message, 'string');
  const far = await mgr.checkProvider({ provider: 'ollama', url: 'https://ollama.example.com' });
  assert.equal(far.code, 'local_only_refused');
  assert.equal(calls.length, 0);
  await mgr.checkProvider({ provider: 'ollama', url: 'http://192.168.1.20:11434' });
  assert.equal(calls.at(-1)[1], '/beta/models');
});

test('ollamaModels: list, embed models dropped, sizes only when known', async () => {
  const seen = [];
  const { mgr } = manager({
    fetchImpl: async (url, opts) => {
      seen.push({ url, method: opts.method, redirect: opts.redirect, signal: Boolean(opts.signal) });
      return jsonResponse(200, { models: [
        { name: 'qwen3:4b', details: { parameter_size: '4.0B' } },
        { model: 'llama3:8b' },
        { name: 'nomic-embed-text' },
        { name: 'qwen3:4b' },
        { name: 'bad name!' },
      ] });
    },
  });
  const out = await mgr.ollamaModels({ url: 'http://127.0.0.1:11434/' });
  assert.deepEqual(out, { ok: true, url: 'http://127.0.0.1:11434', models: ['qwen3:4b', 'llama3:8b'], sizes: { 'qwen3:4b': 4 } });
  assert.deepEqual(seen, [{ url: 'http://127.0.0.1:11434/api/tags', method: 'GET', redirect: 'error', signal: true }]);
});

test('ollamaModels: no sizes key without sizes; error codes', async () => {
  let reply = () => jsonResponse(200, { models: [{ name: 'a:1' }] });
  const { mgr } = manager({ fetchImpl: async () => reply() });
  assert.deepEqual(await mgr.ollamaModels({}), { ok: false, code: 'ollama_url_missing' });
  assert.deepEqual(await mgr.ollamaModels({ url: 'http://u:p@h' }), { ok: false, code: 'ollama_bad_url' });
  assert.deepEqual(await mgr.ollamaModels({ url: 'http://h:1' }), { ok: true, url: 'http://h:1', models: ['a:1'] });
  reply = () => jsonResponse(500, {});
  assert.equal((await mgr.ollamaModels({ url: 'http://h:1' })).code, 'ollama_http');
  reply = () => jsonResponse(200, { hello: 1 });
  assert.equal((await mgr.ollamaModels({ url: 'http://h:1' })).code, 'ollama_not_ollama');
  reply = () => { throw new Error('ECONNREFUSED'); };
  assert.equal((await mgr.ollamaModels({ url: 'http://h:1' })).code, 'ollama_unreachable');
  reply = () => { throw Object.assign(new Error('aborted'), { name: 'AbortError' }); };
  assert.equal((await mgr.ollamaModels({ url: 'http://h:1' })).code, 'ollama_timeout');
  mgr.saveConfig({ ollamaUrl: 'http://10.0.0.2:11434' });
  reply = () => jsonResponse(200, { models: [] });
  assert.deepEqual(await mgr.ollamaModels({}), { ok: true, url: 'http://10.0.0.2:11434', models: [] });
});

test('webSearch: empty query answers text for the brain without searching', async () => {
  const { mgr } = manager();
  let searched = false;
  mgr._searchRaw = async () => { searched = true; return { ok: true }; };
  const out = await mgr.webSearch({ query: '   ' });
  assert.equal(out.ok, false);
  assert.equal(typeof out.text, 'string');
  assert.ok(out.text.length > 0);
  assert.equal(searched, false);
});

test('webSearch: success and failure shapes', async () => {
  const { mgr } = manager();
  mgr._searchRaw = async (q) => ({ ok: true, mode: 'custom', via: 'gemini', text: `found ${q}`, sources: [] });
  const ok = await quietly(() => mgr.webSearch({ query: 'weather' }));
  assert.equal(ok.ok, true);
  assert.equal(ok.via, 'gemini');
  assert.match(ok.text, /found weather/);
  mgr._searchRaw = async () => ({ ok: false, mode: 'custom', code: 'search_no_key' });
  const bad = await quietly(() => mgr.webSearch({ query: 'weather' }));
  assert.equal(bad.ok, false);
  assert.equal(bad.code, 'search_no_key');
  assert.equal(typeof bad.text, 'string');
});

test('_searchRaw on Jarvis Cloud: sign-in needed, gateway URL turned into http', async () => {
  let access = { ok: false, code: 'cloud_signin' };
  const fetched = [];
  const { mgr } = manager({
    getCloudAccess: async () => access,
    fetchImpl: async (url, opts) => { fetched.push(url); return jsonResponse(200, { ok: true, text: 'news', sources: [] }); },
  });
  mgr.saveConfig({ mode: 'cloud' });
  assert.deepEqual(await mgr._searchRaw('q'), { ok: false, code: 'cloud_signin', mode: 'cloud' });
  access = { ok: false, code: 'cloud_unavailable' };
  assert.deepEqual(await mgr._searchRaw('q'), { ok: false, code: 'search_network', mode: 'cloud' });
  access = { ok: true, gateway: 'wss://gw.example.test/', token: ['t', 'o', 'k'].join('') };
  const out = await mgr._searchRaw('q');
  assert.equal(out.mode, 'cloud');
  assert.ok(fetched.length >= 1);
  assert.ok(fetched[0].startsWith('https://gw.example.test'), fetched[0]);
});

test('_searchRaw on own keys: a throw becomes search_network with mode', async () => {
  const { mgr } = manager({ fetchImpl: async () => { throw new Error('offline'); } });
  mgr.saveConfig({ mode: 'custom', keys: { gemini: fakeKey('g') } });
  const out = await quietly(() => mgr._searchRaw('q'));
  assert.equal(out.ok, false);
  assert.equal(out.mode, 'custom');
});
