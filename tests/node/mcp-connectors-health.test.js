'use strict';
// Wave 0 R10: a connector in the error state keeps none of its tools in front of the brain. They are
// not listed and not callable until a fresh connection works; then they are back.
// The "remote" server is an injected fetch over the local stand-in: no network.
// Run: node --test tests/node/mcp-connectors-health.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createConnectors, RETRY_AFTER_MS } = require('../../electron/services/mcp/connectors');
const standin = require('./_mcp-standin');

function setup(t, opts = {}) {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'connectors-health-'));
  const server = { down: false, requests: 0 };
  const fetchImpl = async (url, init) => {
    server.requests += 1;
    if (server.down) throw new TypeError('fetch failed');
    if (init.method === 'DELETE') return new Response(null, { status: 200 });
    const answer = standin.handle(JSON.parse(init.body));
    if (!answer) return new Response(null, { status: 202 });
    return new Response(JSON.stringify(answer), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  const files = new Map();
  const state = { locked: false };
  const svc = createConnectors({
    userDataDir,
    keyStore: { files, encryptionAvailable: () => true, readObject: (f) => (files.has(f) ? JSON.parse(files.get(f)) : null), writeObject: (f, d) => { files.set(f, JSON.stringify(d)); } },
    isLocked: () => state.locked,
    emit: () => {},
    recordRisk: () => {},
    fetchImpl,
    log: { info() {}, warn() {} },
    ...opts,
  });
  t.after(() => { svc.shutdown(); fs.rmSync(userDataDir, { recursive: true, force: true }); });
  return { svc, server, state };
}

async function added(svc, name = 'Cloud tool') {
  const out = await svc.add({ kind: 'remote', name, url: `https://${name.toLowerCase().replace(/\W+/g, '-')}.example.test/mcp`, token: 'abc' });
  assert.equal(out.ok, true);
  assert.equal(out.connector.status.state, 'connected');
  return out.connector.id;
}

const stateOf = (svc, id) => svc.list().connectors.find((c) => c.id === id).status.state;
const offered = (svc) => svc.forEngine().map((c) => c.id);

test('the wait before a broken connector is tried again is half a minute', () => {
  assert.equal(RETRY_AFTER_MS, 30_000);
});

test('a connector whose call failed is in the error state: its tools are not listed and not callable', { timeout: 30_000 }, async (t) => {
  const { svc, server } = setup(t);
  const id = await added(svc);
  const other = await added(svc, 'Other tool');
  assert.deepEqual(offered(svc).sort(), [id, other].sort());
  assert.ok(svc.forEngine().find((c) => c.id === id).tools.length > 0);

  server.down = true;
  const failed = await svc.call(id, 'echo', { text: 'x' });
  assert.equal(failed.ok, false);
  assert.equal(stateOf(svc, id), 'error');
  server.down = false;

  assert.deepEqual(offered(svc), [other], 'only the healthy connector is offered');
  const before = server.requests;
  const refused = await svc.call(id, 'echo', { text: 'x' });
  assert.deepEqual([refused.ok, refused.code], [false, 'unhealthy']);
  assert.match(refused.text, /not working right now/);
  assert.equal(server.requests, before, 'inside the wait nothing is sent to the server');
  assert.equal(stateOf(svc, id), 'error');
  // The page still shows the connector and its tools, with the error.
  const shown = svc.list().connectors.find((c) => c.id === id);
  assert.ok(shown.tools.length > 0);
  // The healthy one is untouched.
  assert.equal((await svc.call(other, 'echo', { text: 'x' })).ok, true);
});

test('a connector that failed its test is not offered either; Test brings it back', { timeout: 30_000 }, async (t) => {
  const { svc, server } = setup(t);
  const id = await added(svc);
  server.down = true;
  assert.equal((await svc.test(id)).ok, false);
  assert.deepEqual(offered(svc), []);
  server.down = false;
  assert.equal((await svc.test(id)).ok, true);
  assert.deepEqual(offered(svc), [id]);
  assert.equal((await svc.call(id, 'echo', { text: 'x' })).ok, true);
});

test('after the wait a call tries a fresh connection: a server that is back answers, and its tools are listed again', { timeout: 30_000 }, async (t) => {
  const { svc, server } = setup(t, { retryAfterMs: 0 });
  const id = await added(svc);
  server.down = true;
  assert.equal((await svc.call(id, 'echo', { text: 'x' })).ok, false);
  assert.equal(stateOf(svc, id), 'error');

  // Still down: the fresh connection fails, the call is refused, the state stays.
  const still = await svc.call(id, 'echo', { text: 'x' });
  assert.deepEqual([still.ok, still.code], [false, 'unhealthy']);
  assert.equal(stateOf(svc, id), 'error');

  server.down = false;
  const back = await svc.call(id, 'echo', { text: 'hello again' });
  assert.equal(back.ok, true);
  assert.match(back.text, /hello again/);
  assert.equal(stateOf(svc, id), 'connected');
  assert.deepEqual(offered(svc), [id]);
});

test('asking for the list tries a broken connector again in the background; the next list has it', { timeout: 30_000 }, async (t) => {
  const { svc, server } = setup(t, { retryAfterMs: 0 });
  const id = await added(svc);
  server.down = true;
  await svc.call(id, 'echo', { text: 'x' });
  server.down = false;
  assert.deepEqual(offered(svc), [], 'not in this list');
  for (let i = 0; i < 200 && stateOf(svc, id) !== 'connected'; i += 1) await new Promise((r) => setTimeout(r, 10));
  assert.equal(stateOf(svc, id), 'connected');
  assert.deepEqual(offered(svc), [id]);
});

test('locked: a broken connector is not tried again and nothing is offered', { timeout: 30_000 }, async (t) => {
  const { svc, server, state } = setup(t, { retryAfterMs: 0 });
  const id = await added(svc);
  server.down = true;
  await svc.call(id, 'echo', { text: 'x' });
  server.down = false;
  state.locked = true;
  const before = server.requests;
  assert.deepEqual(svc.forEngine(), []);
  assert.equal((await svc.call(id, 'echo', { text: 'x' })).code, 'locked');
  assert.equal(server.requests, before);
});
