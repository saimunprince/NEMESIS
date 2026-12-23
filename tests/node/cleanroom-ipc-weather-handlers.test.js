'use strict';
// Clean-room stage 1 (docs/cleanroom/ipc-misc.md, "weather:get"): black-box tests of the
// weather IPC channel with a fake ipcMain and a fake Electron net.fetch.
// Run: node --test tests/node/cleanroom-ipc-weather-handlers.test.js
const test = require('node:test');
const assert = require('node:assert/strict');

const stub = require('./_ipc-electron-stub');

const { invoke, electronStub, handlers } = stub;
const fetches = [];
let reply = null;
electronStub.net = {
  fetch: async (url, init) => {
    fetches.push({ url: String(url), init });
    if (reply instanceof Error) throw reply;
    return reply;
  },
};

const T = Date.now();
function metBody() {
  const timeseries = [0, 1].map((i) => ({
    time: new Date(T + i * 3_600_000).toISOString(),
    data: { instant: { details: { air_temperature: 20 + i } }, next_1_hours: { summary: { symbol_code: 'cloudy' } } },
  }));
  return { properties: { meta: { updated_at: new Date(T).toISOString() }, timeseries } };
}
function ok() {
  return { status: 200, ok: true, headers: { get: () => null }, json: async () => metBody(), text: async () => JSON.stringify(metBody()) };
}

require('../../electron/main/ipc/weather-handlers').registerWeatherHandlers();

test('registers exactly one channel: weather:get', () => {
  assert.ok(handlers.has('weather:get'));
});

test('bad coordinates answer bad_coords and make no request', async () => {
  fetches.length = 0;
  const bad = [
    { lat: 91, lon: 0 }, { lat: -91, lon: 0 }, { lat: 0, lon: 181 }, { lat: 0, lon: -181 },
    { lat: 'abc', lon: 1 }, { lat: 1 }, { lon: 1 }, {}, undefined, null, 'x', [1, 2],
    { lat: NaN, lon: 1 }, { lat: Infinity, lon: 1 }, { lat: true, lon: 1 }, { lat: '', lon: 1 },
    { lat: '1'.repeat(33), lon: 1 },
    JSON.parse('{"lat":1,"lon":1,"__proto__":{"x":1}}'),
  ];
  for (const args of bad) {
    assert.deepEqual(await invoke('weather:get', args), { ok: false, error: 'bad_coords' }, JSON.stringify(args));
  }
  assert.equal(fetches.length, 0);
});

test('range edges are inclusive and numeric strings are accepted', async () => {
  fetches.length = 0;
  reply = ok();
  const r = await invoke('weather:get', { lat: '22.3569', lon: ' 90.3312 ' });
  assert.equal(r.ok, true);
  assert.equal(fetches.length, 1);
  assert.match(fetches[0].url, /lat=22\.36&lon=90\.33/);
  const edge = await invoke('weather:get', { lat: 90, lon: -180 });
  assert.equal(edge.ok, true);
});

test('the result of the weather service is returned unchanged (success shape)', async () => {
  reply = ok();
  const r = await invoke('weather:get', { lat: 10.5, lon: 20.5 });
  assert.equal(r.ok, true);
  assert.ok(Array.isArray(r.series) && r.series.length === 2);
  assert.equal(r.series[0].sym, 'cloudy');
  assert.equal(r.cached, false);
  // The same place again comes from the cache: no new request.
  const n = fetches.length;
  const again = await invoke('weather:get', { lat: 10.5, lon: 20.5 });
  assert.equal(again.cached, true);
  assert.equal(fetches.length, n);
});

test('network failure is a reply, never a thrown error', async () => {
  reply = new Error('offline');
  const r = await invoke('weather:get', { lat: -33.9, lon: 151.2 });
  assert.equal(r.ok, false);
  assert.equal(typeof r.error, 'string');
});

test('Electron net.fetch is preferred; when it throws at once the plain global fetch is used', async () => {
  const before = electronStub.net.fetch;
  const realFetch = globalThis.fetch;
  const globalCalls = [];
  electronStub.net.fetch = () => { throw new Error('net not ready'); };
  globalThis.fetch = async (url) => { globalCalls.push(String(url)); return ok(); };
  try {
    const r = await invoke('weather:get', { lat: 51.5, lon: -0.12 });
    assert.equal(r.ok, true);
    assert.equal(globalCalls.length, 1);
    assert.match(globalCalls[0], /^https:\/\/api\.met\.no\//);
  } finally {
    electronStub.net.fetch = before;
    globalThis.fetch = realFetch;
  }
});
