'use strict';
// B1 connectors ↔ engine: the switched-on connectors reach the engine payload (no secrets), and
// engine `connector` events run in the connectors service with the result POSTed to /connector/result
// (voice-beta-manager.js _connectorsPayload / _onConnector). A real stand-in MCP server runs over stdio.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { VoiceBetaManager } = require('../../electron/services/voice-beta-manager');
const { createConnectors } = require('../../electron/services/mcp/connectors');

const STANDIN = path.join(__dirname, '_mcp-standin.js');

function memKeyStore() {
  const files = new Map();
  return {
    files,
    encryptionAvailable: () => true,
    readObject: (f) => (files.has(f) ? JSON.parse(files.get(f)) : null),
    writeObject: (f, data) => files.set(f, JSON.stringify(data)),
  };
}

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-conn-bridge-'));
  const state = { locked: false };
  const svc = createConnectors({ userDataDir: dir, keyStore: memKeyStore(), isLocked: () => state.locked, log: { info() {}, warn() {} } });
  const mgr = new VoiceBetaManager({ userDataDir: dir, getAppGeminiKey: () => null });
  const posts = [];
  mgr._request = async (method, route, body) => { posts.push([method, route, body]); return { status: 200, data: { ok: true } }; };
  return { dir, svc, mgr, posts, state };
}

test('payload: connectors only once set, switched on and tested; never a secret or the command line', { timeout: 30_000 }, async () => {
  const { dir, svc, mgr, state } = setup();
  try {
    assert.equal(mgr._enginePayload(mgr._read(), { id: 'jarvis', prompt: 'x' }).connectors, undefined, 'no service: no field');
    mgr.setConnectors(svc);
    assert.equal(mgr._enginePayload(mgr._read(), { id: 'jarvis', prompt: 'x' }).connectors, undefined, 'none added: no field');
    const draft = { kind: 'local', name: 'Stand-in', command: process.execPath, args: [STANDIN], env: [{ name: 'STANDIN_SECRET', value: 'very-secret-1', secret: true }] };
    const added = await svc.add(draft, { confirmLine: svc.preview(draft).commandLine });
    assert.equal(added.test.ok, true, JSON.stringify(added.test));
    const payload = mgr._enginePayload(mgr._read(), { id: 'jarvis', prompt: 'x' });
    assert.equal(payload.connectors.length, 1);
    const [c] = payload.connectors;
    assert.deepEqual([c.id, c.name, c.kind, c.remote, c.policy], [added.connector.id, 'Stand-in', 'local', false, 'ask']);
    assert.ok(c.tools.some((t) => t.name === 'echo' && t.read_only === true));
    const text = JSON.stringify(payload.connectors);
    assert.ok(!text.includes('very-secret-1'));
    assert.ok(!text.includes(STANDIN.replace(/\\/g, '\\\\')), 'the command line stays in the app');
    state.locked = true;
    assert.equal(mgr._enginePayload(mgr._read(), { id: 'jarvis', prompt: 'x' }).connectors, undefined, 'locked: none');
    state.locked = false;
    svc.set(added.connector.id, { enabled: false });
    assert.equal(mgr._enginePayload(mgr._read(), { id: 'jarvis', prompt: 'x' }).connectors, undefined, 'switched off: none');
  } finally {
    svc.shutdown();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('engine connector events run and answer on /connector/result', { timeout: 30_000 }, async () => {
  const { dir, svc, mgr, posts, state } = setup();
  try {
    await mgr._onConnector({ event: 'connector', id: 'c1', connector: 'abcdef', tool: 'echo', args: {} });
    assert.deepEqual(posts.pop(), ['POST', '/connector/result', { id: 'c1', result: { ok: false, code: 'unavailable', text: 'Connectors are not available in this app.' } }]);
    mgr.setConnectors(svc);
    const draft = { kind: 'local', name: 'Stand-in', command: process.execPath, args: [STANDIN], env: [] };
    const added = await svc.add(draft, { confirmLine: svc.preview(draft).commandLine });
    const id = added.connector.id;
    await mgr._onConnector({ event: 'connector', id: 'c2', connector: id, tool: 'echo', args: { text: 'hello' } });
    assert.deepEqual(posts.pop(), ['POST', '/connector/result', { id: 'c2', result: { ok: true, text: 'echo: hello', cut: 0 } }]);
    await mgr._onConnector({ event: 'connector', id: 'c3', connector: id, tool: 'echo', args: ['not', 'an', 'object'] });
    assert.equal(posts.pop()[2].result.text, 'echo: undefined', 'array args are passed on as {}');
    state.locked = true;
    await mgr._onConnector({ event: 'connector', id: 'c4', connector: id, tool: 'echo', args: { text: 'x' } });
    assert.equal(posts.pop()[2].result.code, 'locked');
    await mgr._onConnector({ event: 'connector', id: '../bad id', connector: id, tool: 'echo' });
    assert.equal(posts.length, 0, 'a bad id is ignored');
  } finally {
    svc.shutdown();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
