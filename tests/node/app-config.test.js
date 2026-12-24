'use strict';
// Tests for electron/services/app-config.js: the owner's remote settings and their clean-up rules.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createAppConfig } = require('../../electron/services/app-config');

// The smoke-test override would replace the server's values; keep these tests on the real path.
delete process.env.AXE_SMOKE;
delete process.env.AXE_SMOKE_APP_CONFIG;

const quietLog = { warn() {}, log() {}, error() {} };
const project = { url: 'https://proj.supabase.co', key: 'anon' };

function tempFile(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-app-config-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, 'nested', 'app-config.json');
}

function fakeFetch(t, rows, status = 200) {
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), headers: init.headers });
    return { ok: status === 200, status, json: async () => rows };
  };
  t.after(() => { globalThis.fetch = original; });
  return calls;
}

/** Fetch the given rows and return the cleaned values. */
async function cleaned(t, rows) {
  fakeFetch(t, rows);
  const config = createAppConfig({ cacheFile: tempFile(t), getProject: () => project, log: quietLog });
  assert.equal(await config.refresh(), true);
  return config;
}

test('refresh: reads app_config with the public key and keeps only known keys', async (t) => {
  const calls = fakeFetch(t, [{ key: 'channel_url', value: 'https://t.me/x' }, { key: 'secret', value: 'nope' }, null]);
  const cacheFile = tempFile(t);
  const config = createAppConfig({ cacheFile, getProject: () => project, log: quietLog });
  assert.equal(await config.refresh(), true);
  assert.equal(calls[0].url, 'https://proj.supabase.co/rest/v1/app_config?select=key,value');
  assert.deepEqual(calls[0].headers, { apikey: 'anon' });
  assert.equal(config.get('channel_url'), 'https://t.me/x');
  assert.equal(config.get('secret'), undefined);
  // Written to the cache (folder created) and read back by the next launch.
  assert.deepEqual(JSON.parse(fs.readFileSync(cacheFile, 'utf8')), { channel_url: 'https://t.me/x' });
  const next = createAppConfig({ cacheFile, getProject: () => null, log: quietLog });
  assert.equal(next.get('channel_url'), 'https://t.me/x');
  assert.equal(await next.refresh(), false); // no project configured
});

test('refresh: HTTP error or network failure keeps the old values', async (t) => {
  const cacheFile = tempFile(t);
  fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
  fs.writeFileSync(cacheFile, JSON.stringify({ licence_required: true }));
  fakeFetch(t, [], 503);
  const config = createAppConfig({ cacheFile, getProject: () => project, log: quietLog });
  assert.equal(await config.refresh(), false);
  assert.equal(config.get('licence_required'), true);
  globalThis.fetch = async () => { throw new TypeError('fetch failed'); };
  assert.equal(await config.refresh(), false);
  assert.equal(config.get('licence_required'), true);
});

test('clean support: valid email and WhatsApp number', async (t) => {
  const config = await cleaned(t, [{ key: 'support', value: { email: ' help@shop.com ', whatsapp: { number: '+880 1700-000000' } } }]);
  assert.deepEqual(config.support(), { email: 'help@shop.com', whatsapp: { number: '8801700000000', display: '+8801700000000' } });
});

test('clean support: bad email and too short / too long numbers are dropped; display kept', async (t) => {
  let config = await cleaned(t, [{ key: 'support', value: { email: 'not-an-email', whatsapp: { number: '1234567' } } }]);
  assert.deepEqual(config.support(), { email: '', whatsapp: null });
  config = await cleaned(t, [{ key: 'support', value: { whatsapp: { number: '1'.repeat(16) } } }]);
  assert.equal(config.support().whatsapp, null);
  config = await cleaned(t, [{ key: 'support', value: { whatsapp: { number: '12345678', display: ' Call us ' } } }]);
  assert.deepEqual(config.support().whatsapp, { number: '12345678', display: 'Call us' });
  config = await cleaned(t, [{ key: 'support', value: null }]);
  assert.deepEqual(config.support(), { email: '', whatsapp: null });
});

test('support(): default when the owner set nothing', async (t) => {
  const config = await cleaned(t, []);
  assert.deepEqual(config.support(), { email: '', whatsapp: null });
});

test('clean payment: objects kept as-is, anything else null', async (t) => {
  const payment = { price: '5', methods: [{ id: 'bkash', number: '1' }] };
  let config = await cleaned(t, [{ key: 'payment', value: payment }]);
  assert.deepEqual(config.get('payment'), payment);
  config = await cleaned(t, [{ key: 'payment', value: 'free' }]);
  assert.equal(config.get('payment'), null);
});

test('clean licence_required: only a real true locks the app', async (t) => {
  for (const [value, expected] of [[true, true], ['true', false], [1, false], [null, false], [false, false]]) {
    const config = await cleaned(t, [{ key: 'licence_required', value }]);
    assert.equal(config.get('licence_required'), expected, `value ${JSON.stringify(value)}`);
  }
});

test('clean channel_url: https only', async (t) => {
  let config = await cleaned(t, [{ key: 'channel_url', value: '  HTTPS://Example.com/c ' }]);
  assert.equal(config.get('channel_url'), 'HTTPS://Example.com/c');
  for (const value of ['http://example.com', 'javascript:alert(1)', '', null, 42]) {
    config = await cleaned(t, [{ key: 'channel_url', value }]);
    assert.equal(config.get('channel_url'), '', `value ${JSON.stringify(value)}`);
  }
});

test('clean plans: keeps plans with a safe id, null when none survive', async (t) => {
  let config = await cleaned(t, [{ key: 'plans', value: { version: 2, plans: [{ id: 'pro' }, { id: 'Bad Id' }, null, { id: 'x'.repeat(41) }, { id: 'team_1' }], voice: { defaultLane: 'a' } } }]);
  assert.deepEqual(config.get('plans'), { version: 2, plans: [{ id: 'pro' }, { id: 'team_1' }], voice: { defaultLane: 'a' } });
  for (const value of [null, [], { plans: 'x' }, { plans: [{ id: 'NO' }] }]) {
    config = await cleaned(t, [{ key: 'plans', value }]);
    assert.equal(config.get('plans'), null, `value ${JSON.stringify(value)}`);
  }
});

test('forPage: hands the page support, channel and payment flags', async (t) => {
  const config = await cleaned(t, [
    { key: 'support', value: { whatsapp: { number: '8801700000000' } } },
    { key: 'channel_url', value: 'https://t.me/x' },
    { key: 'payment', value: { price: '5', methods: [{ id: 'bkash', number: '1' }] } },
  ]);
  const page = config.forPage();
  assert.equal(page.supportEmail, '');
  assert.equal(page.hasSupport, true);
  assert.equal(page.channelUrl, 'https://t.me/x');
  assert.equal(page.hasPayment, true);
  assert.equal(page.payment.methods[0].id, 'bkash');
  const empty = (await cleaned(t, [])).forPage();
  assert.deepEqual(empty, { supportEmail: '', hasSupport: false, channelUrl: '', payment: null, hasPayment: false, feedbackVoice: false });
});

test('a broken cache file is ignored on start', (t) => {
  const cacheFile = tempFile(t);
  fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
  fs.writeFileSync(cacheFile, '{not json');
  const config = createAppConfig({ cacheFile, getProject: () => null, log: quietLog });
  assert.equal(config.get('support'), undefined);
  assert.deepEqual(config.support(), { email: '', whatsapp: null });
});

test('feedback_voice: on only when the owner set exactly true', async (t) => {
  assert.equal((await cleaned(t, [{ key: 'feedback_voice', value: true }])).forPage().feedbackVoice, true);
  for (const value of ['true', 1, { on: true }, false, null]) {
    const config = await cleaned(t, [{ key: 'feedback_voice', value }]);
    assert.equal(config.get('feedback_voice'), false);
    assert.equal(config.forPage().feedbackVoice, false);
  }
});

test('refresh: Local-only mode does not contact the server and keeps the cached values', async (t) => {
  const localOnly = require('../../electron/services/local-only');
  const calls = fakeFetch(t, [{ key: 'channel_url', value: 'https://t.me/new' }]);
  localOnly.load('');
  localOnly.set(true);
  t.after(() => localOnly.set(false));
  const config = createAppConfig({ cacheFile: tempFile(t), getProject: () => project, log: quietLog });
  assert.equal(await config.refresh(), false);
  assert.equal(calls.length, 0);
});

test('BL-02: the smoke override of app_config works only in a development build', async (t) => {
  const saved = { smoke: process.env.AXE_SMOKE, given: process.env.AXE_SMOKE_APP_CONFIG };
  t.after(() => {
    if (saved.smoke === undefined) delete process.env.AXE_SMOKE; else process.env.AXE_SMOKE = saved.smoke;
    if (saved.given === undefined) delete process.env.AXE_SMOKE_APP_CONFIG; else process.env.AXE_SMOKE_APP_CONFIG = saved.given;
  });
  process.env.AXE_SMOKE = '1';
  process.env.AXE_SMOKE_APP_CONFIG = JSON.stringify({ payment: { provider: 'test-override' } });
  const cacheFile = tempFile(t);
  fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
  fs.writeFileSync(cacheFile, JSON.stringify({ payment: { provider: 'from-server' } }));
  // Installed build: the variables are ignored, the server's (cached) values stand.
  const installed = createAppConfig({ cacheFile, getProject: () => null, log: quietLog, isPackaged: true });
  assert.deepEqual(installed.get('payment'), { provider: 'from-server' });
  // No build flag given: treated as installed (safe side).
  const unknown = createAppConfig({ cacheFile, getProject: () => null, log: quietLog });
  assert.deepEqual(unknown.get('payment'), { provider: 'from-server' });
  // Development build: the override applies.
  const dev = createAppConfig({ cacheFile, getProject: () => null, log: quietLog, isPackaged: false });
  assert.deepEqual(dev.get('payment'), { provider: 'test-override' });
});
