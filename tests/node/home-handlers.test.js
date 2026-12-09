'use strict';
// B4 smart home: the IPC channels (argument checks, window events). Stand-ins only, no network.
// Run: node --test tests/node/home-handlers.test.js

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { handlers, invoke } = require('./_ipc-electron-stub');
const { registerHome } = require('../../electron/main/ipc/home-handlers');

const CHANNELS = ['home:status', 'home:set-connection', 'home:forget', 'home:set-allow', 'home:test', 'home:state', 'home:action'];

function memoryKeyStore() {
  const files = new Map();
  return {
    readObject: (f) => (files.has(f) ? JSON.parse(JSON.stringify(files.get(f))) : null),
    writeObject: (f, data) => { files.set(f, JSON.parse(JSON.stringify(data))); },
    encryptionAvailable: () => true,
  };
}

function setup({ fetchImpl, isLocked = () => false } = {}) {
  const sent = [];
  const win = { isDestroyed: () => false, webContents: { send: (ch, p) => sent.push({ ch, p }) } };
  const service = registerHome({
    userDataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'home-ipc-')),
    keyStore: memoryKeyStore(),
    isLocked,
    askUser: async () => false,
    getWindow: () => win,
    fetchImpl: fetchImpl || (async () => new Response('[]', { status: 200 })),
    log: { log() {}, warn() {} },
  });
  return { service, sent };
}

test('all channels are registered', () => {
  setup();
  for (const ch of CHANNELS) assert.ok(handlers.has(ch), ch);
});

test('arguments are checked before the service sees them', async () => {
  setup();
  assert.equal((await invoke('home:set-connection', null)).code, 'bad_request');
  assert.equal((await invoke('home:set-connection', { url: 5 })).code, 'bad_request');
  assert.equal((await invoke('home:set-connection', { url: 'http://x'.repeat(100) })).code, 'bad_request');
  assert.equal((await invoke('home:set-allow', { domains: { automation: 'control' } })).code, 'bad_request');
  assert.equal((await invoke('home:set-allow', { domains: { light: 'everything' } })).code, 'bad_request');
  assert.equal((await invoke('home:set-allow', { areas: 'Kitchen' })).code, 'bad_request');
  assert.equal((await invoke('home:state', { domain: 'automation' })).code, 'bad_request');
  assert.equal((await invoke('home:state', { max: 500 })).code, 'bad_request');
  // The brain can never name a Home Assistant service: only the fixed action words pass.
  assert.equal((await invoke('home:action', { entity: 'light.x', action: 'reload_core_config' })).code, 'bad_request');
  assert.equal((await invoke('home:action', { entity: 'light.x', action: 'turn_on', value: 'lots' })).code, 'bad_request');
  assert.equal((await invoke('home:action', { entity: 'light.x', action: 'turn_on', data: { a: 1 } })).code, 'not_configured');
});

test('the allowlist round-trips, and a risky kind cannot be set to control', async () => {
  setup();
  const st = await invoke('home:set-allow', { domains: { lock: 'approve' }, areas: ['Kitchen'] });
  assert.equal(st.ok, true);
  assert.equal(st.allow.domains.lock, 'approve');
  assert.deepEqual(st.allow.areas, ['Kitchen']);
  assert.equal((await invoke('home:set-allow', { domains: { lock: 'control' } })).code, 'allow_invalid');
});

test('saving the address sends a "changed" event to the window; the token is not in it', async () => {
  const { sent } = setup();
  const st = await invoke('home:set-connection', { url: 'http://192.168.1.20:8123', token: 'abc.def' });
  assert.equal(st.ok, true);
  assert.equal(st.url, 'http://192.168.1.20:8123');
  assert.equal(st.urlWarning, false);
  assert.ok(sent.some((m) => m.ch === 'home:event' && m.p.type === 'changed'));
  assert.ok(!JSON.stringify(st).includes('abc.def'));
  const far = await invoke('home:set-connection', { url: 'http://ha.example.com:8123', token: 'abc.def' });
  assert.equal(far.urlWarning, true);
});

test('locked: status hides the address, and calls are refused', async () => {
  let locked = false;
  setup({ isLocked: () => locked });
  await invoke('home:set-connection', { url: 'http://192.168.1.20:8123', token: 'abc' });
  locked = true;
  const st = await invoke('home:status');
  assert.equal(st.locked, true);
  assert.equal(st.url, '');
  assert.equal((await invoke('home:state', {})).code, 'locked');
  assert.equal((await invoke('home:action', { entity: 'light.x', action: 'turn_on' })).code, 'locked');
});

test('the renderer tool offers exactly the actions main knows (services/tools/home.ts HOME_ACTIONS)', () => {
  const { ALL_ACTIONS, DOMAINS } = require('../../electron/services/home-assistant');
  const src = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'renderer', 'services', 'tools', 'home.ts'), 'utf8');
  const block = /export const HOME_ACTIONS = \[([\s\S]*?)\] as const;/.exec(src);
  assert.ok(block, 'HOME_ACTIONS not found');
  assert.deepEqual([...block[1].matchAll(/'([a-z_]+)'/g)].map((m) => m[1]), ALL_ACTIONS);
  const domains = /export const HOME_DOMAINS = \[([^\]]*)\] as const;/.exec(src);
  assert.deepEqual([...domains[1].matchAll(/'([a-z_]+)'/g)].map((m) => m[1]).sort(), Object.keys(DOMAINS).sort());
});
