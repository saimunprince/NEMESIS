'use strict';
// Clean-room pilot (docs/cleanroom/pilot.md, section "weather"): black-box tests of the public
// API of electron/services/weather.js. Network is a fake fetch; the clock is a fake `now`.
// Run: node --test tests/node/cleanroom-weather.test.js
const test = require('node:test');
const assert = require('node:assert/strict');

const { createWeather, shapeForecast, cleanCoords, USER_AGENT, ENDPOINT } = require('../../electron/services/weather');

const MIN = 60_000;
const T0 = Date.UTC(2026, 11, 23, 12, 0, 0);

function point(iso, temp, extra = {}) {
  return {
    time: iso,
    data: {
      instant: { details: { air_temperature: temp, relative_humidity: 70, wind_speed: 3.2, wind_from_direction: 180, cloud_area_fraction: 40 } },
      ...extra,
    },
  };
}

function forecast(n = 3) {
  const timeseries = [];
  for (let i = 0; i < n; i += 1) {
    timeseries.push(point(new Date(T0 + i * 3_600_000).toISOString(), 20 + i, {
      next_1_hours: { summary: { symbol_code: 'cloudy' }, details: { precipitation_amount: 0.1 } },
      next_6_hours: { summary: { symbol_code: 'rain' }, details: { precipitation_amount: 2.5 } },
    }));
  }
  return { properties: { meta: { updated_at: new Date(T0 - 10 * MIN).toISOString() }, timeseries } };
}

function headers(map = {}) {
  const lower = Object.fromEntries(Object.entries(map).map(([k, v]) => [k.toLowerCase(), v]));
  return { get: (name) => (name.toLowerCase() in lower ? lower[name.toLowerCase()] : null) };
}

function reply({ status = 200, body = forecast(), hdrs = {} } = {}) {
  return { status, ok: status >= 200 && status < 300, headers: headers(hdrs), json: async () => (typeof body === 'function' ? body() : body) };
}

function harness(responder) {
  const calls = [];
  let clock = T0;
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return responder(calls.length, url, init);
  };
  const w = createWeather({ fetchImpl, now: () => clock, logger: { warn() {} } });
  return { w, calls, advance: (ms) => { clock += ms; }, at: () => clock };
}

test('createWeather needs a fetch function', () => {
  assert.throws(() => createWeather({}), TypeError);
  assert.throws(() => createWeather(), TypeError);
});

test('exports: endpoint and an identifying user agent', () => {
  assert.equal(ENDPOINT, 'https://api.met.no/weatherapi/locationforecast/2.0/compact');
  assert.equal(typeof USER_AGENT, 'string');
  assert.ok(USER_AGENT.length > 0);
});

test('cleanCoords: rounds to 2 decimals, accepts numeric strings, rejects out of range / non-numbers', () => {
  assert.deepEqual(cleanCoords(22.35678, 90.33333), { lat: 22.36, lon: 90.33 });
  assert.deepEqual(cleanCoords('22.3', '-90.1'), { lat: 22.3, lon: -90.1 });
  assert.deepEqual(cleanCoords(90, 180), { lat: 90, lon: 180 });
  assert.equal(cleanCoords(91, 0), null);
  assert.equal(cleanCoords(0, -181), null);
  assert.equal(cleanCoords('abc', 0), null);
  assert.equal(cleanCoords(NaN, 0), null);
  assert.equal(cleanCoords(undefined, 0), null);
});

test('bad coordinates: { ok:false, error:"bad_coords" } and no request', async () => {
  const h = harness(() => reply());
  assert.deepEqual(await h.w.get(100, 0), { ok: false, error: 'bad_coords' });
  assert.deepEqual(await h.w.get('x', 'y'), { ok: false, error: 'bad_coords' });
  assert.equal(h.calls.length, 0);
});

test('request: endpoint with lat/lon at 2 decimals, user agent and JSON accept header', async () => {
  const h = harness(() => reply());
  await h.w.get(22.356789, 90.333333);
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].url, `${ENDPOINT}?lat=22.36&lon=90.33`);
  const hdr = h.calls[0].init.headers;
  assert.equal(hdr['User-Agent'], USER_AGENT);
  assert.equal(hdr.Accept, 'application/json');
  assert.equal(hdr['If-Modified-Since'], undefined);
  assert.ok(h.calls[0].init.signal, 'a timeout signal is passed');
});

test('success: answer shape and point shape', async () => {
  const h = harness(() => reply({ hdrs: { Expires: new Date(T0 + 60 * MIN).toUTCString(), 'Last-Modified': 'Wed, 23 Dec 2026 11:50:00 GMT' } }));
  const r = await h.w.get(22.36, 90.33);
  assert.equal(r.ok, true);
  assert.equal(r.cached, false);
  assert.equal(r.fetchedAt, T0);
  assert.equal(r.expires, T0 + 60 * MIN);
  assert.equal(r.updatedAt, T0 - 10 * MIN);
  assert.equal(r.series.length, 3);
  assert.deepEqual(r.series[0], { t: T0, temp: 20, rh: 70, wind: 3.2, dir: 180, cloud: 40, sym: 'cloudy', p1: 0.1, p6: 2.5 });
});

test('shapeForecast: max 36 points, skips bad time / missing temperature, symbol falls back to 6h, nulls for missing numbers', () => {
  const series = [];
  series.push({ time: 'not a time', data: { instant: { details: { air_temperature: 1 } } } });
  series.push({ time: new Date(T0).toISOString(), data: { instant: { details: { relative_humidity: 5 } } } });
  series.push({
    time: new Date(T0).toISOString(),
    data: { instant: { details: { air_temperature: 5, wind_speed: 'fast' } }, next_6_hours: { summary: { symbol_code: 'x'.repeat(60) } } },
  });
  for (let i = 0; i < 50; i += 1) series.push(point(new Date(T0 + i * 3_600_000).toISOString(), i));
  const out = shapeForecast({ properties: { timeseries: series } });
  assert.equal(out.series.length, 36);
  assert.equal(out.updatedAt, null);
  const first = out.series[0];
  assert.equal(first.temp, 5);
  assert.equal(first.wind, null);
  assert.equal(first.rh, null);
  assert.equal(first.sym, 'x'.repeat(40));
  assert.equal(first.p1, null);
  assert.equal(first.p6, null);
  assert.equal(out.series[1].sym, '');
});

test('shapeForecast: garbage or no usable points → null', () => {
  assert.equal(shapeForecast(null), null);
  assert.equal(shapeForecast({}), null);
  assert.equal(shapeForecast({ properties: { timeseries: 'no' } }), null);
  assert.equal(shapeForecast({ properties: { timeseries: [{ time: 'x' }] } }), null);
});

test('cache: a second ask before Expires is answered from memory (cached:true, no request)', async () => {
  const h = harness(() => reply({ hdrs: { Expires: new Date(T0 + 60 * MIN).toUTCString() } }));
  await h.w.get(22.36, 90.33);
  h.advance(59 * MIN);
  const r = await h.w.get('22.36', '90.33');
  assert.equal(r.cached, true);
  assert.equal(r.ok, true);
  assert.equal(h.calls.length, 1);
});

test('cache: places rounding to the same 2-decimal point share one entry', async () => {
  const h = harness(() => reply());
  await h.w.get(22.361, 90.331);
  const r = await h.w.get(22.359, 90.329);
  assert.equal(r.cached, true);
  assert.equal(h.calls.length, 1);
});

test('cache lifetime: no Expires → 30 min; clamped to at least 10 min and at most 3 h', async () => {
  const none = harness(() => reply());
  assert.equal((await none.w.get(1, 1)).expires, T0 + 30 * MIN);
  const short = harness(() => reply({ hdrs: { Expires: new Date(T0 + 1 * MIN).toUTCString() } }));
  assert.equal((await short.w.get(1, 1)).expires, T0 + 10 * MIN);
  const long = harness(() => reply({ hdrs: { Expires: new Date(T0 + 10 * 60 * MIN).toUTCString() } }));
  assert.equal((await long.w.get(1, 1)).expires, T0 + 180 * MIN);
});

test('revalidation: after expiry If-Modified-Since is sent; 304 keeps the data with a new expiry', async () => {
  const lm = 'Wed, 23 Dec 2026 11:50:00 GMT';
  const h = harness((n) => (n === 1
    ? reply({ hdrs: { 'Last-Modified': lm } })
    : reply({ status: 304, body: () => { throw new Error('no body'); } })));
  const first = await h.w.get(10, 10);
  h.advance(31 * MIN);
  const second = await h.w.get(10, 10);
  assert.equal(h.calls.length, 2);
  assert.equal(h.calls[1].init.headers['If-Modified-Since'], lm);
  assert.equal(second.ok, true);
  assert.equal(second.cached, false);
  assert.deepEqual(second.series, first.series);
  assert.equal(second.fetchedAt, first.fetchedAt);
  assert.equal(second.expires, h.at() + 30 * MIN);
});

test('network failure with nothing cached: error "network", retryAt +5 min, then "retry_later" without a request', async () => {
  const h = harness(() => { throw new Error('ECONNRESET'); });
  const r = await h.w.get(5, 5);
  assert.deepEqual(r, { ok: false, error: 'network', retryAt: T0 + 5 * MIN });
  h.advance(4 * MIN);
  assert.deepEqual(await h.w.get(5, 5), { ok: false, error: 'retry_later', retryAt: T0 + 5 * MIN });
  assert.equal(h.calls.length, 1);
  h.advance(2 * MIN);
  await h.w.get(5, 5);
  assert.equal(h.calls.length, 2);
});

test('timeout: an abort / timeout error reads "timeout"', async () => {
  const h = harness(() => { const e = new Error('slow'); e.name = 'TimeoutError'; throw e; });
  assert.equal((await h.w.get(5, 5)).error, 'timeout');
  const h2 = harness(() => { const e = new Error('slow'); e.name = 'AbortError'; throw e; });
  assert.equal((await h2.w.get(5, 5)).error, 'timeout');
});

test('HTTP 403 / 429: "http_<status>" and a 30 min pause; other HTTP errors 5 min', async () => {
  for (const status of [403, 429]) {
    const h = harness(() => reply({ status }));
    assert.deepEqual(await h.w.get(5, 5), { ok: false, error: `http_${status}`, retryAt: T0 + 30 * MIN });
  }
  const h = harness(() => reply({ status: 500 }));
  assert.deepEqual(await h.w.get(5, 5), { ok: false, error: 'http_500', retryAt: T0 + 5 * MIN });
});

test('unusable body: "bad_data" (also when JSON parsing throws)', async () => {
  const h = harness(() => reply({ body: { properties: {} } }));
  assert.equal((await h.w.get(5, 5)).error, 'bad_data');
  const h2 = harness(() => reply({ body: () => { throw new SyntaxError('bad json'); } }));
  assert.equal((await h2.w.get(5, 5)).error, 'bad_data');
});

test('a 304 with nothing cached is treated as an HTTP error', async () => {
  const h = harness(() => reply({ status: 304 }));
  assert.equal((await h.w.get(5, 5)).error, 'http_304');
});

test('failure with old data: old data is returned with stale:true and the reason; during the pause stale without reason', async () => {
  const h = harness((n) => (n === 1 ? reply() : reply({ status: 503 })));
  const first = await h.w.get(7, 7);
  h.advance(31 * MIN);
  const r = await h.w.get(7, 7);
  assert.equal(r.ok, true);
  assert.equal(r.stale, true);
  assert.equal(r.error, 'http_503');
  assert.deepEqual(r.series, first.series);
  h.advance(1 * MIN);
  const again = await h.w.get(7, 7);
  assert.equal(again.ok, true);
  assert.equal(again.stale, true);
  assert.equal(again.error, undefined);
  assert.equal(h.calls.length, 2);
});

test('concurrent asks for one place share one request', async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const h = harness(async () => { await gate; return reply(); });
  const a = h.w.get(3, 3);
  const b = h.w.get(3, 3);
  release();
  const [ra, rb] = await Promise.all([a, b]);
  assert.equal(h.calls.length, 1);
  assert.equal(ra.ok, true);
  assert.equal(rb.ok, true);
});

test('at most 8 places are remembered: the one written longest ago is dropped (a cache read does not count)', async () => {
  const h = harness(() => reply());
  for (let i = 0; i < 8; i += 1) await h.w.get(i, i);
  assert.equal((await h.w.get(0, 0)).cached, true); // a read: place 0 is still the oldest write
  assert.equal(h.calls.length, 8);
  await h.w.get(8, 8); // evicts place 0
  assert.equal(h.calls.length, 9);
  assert.equal((await h.w.get(1, 1)).cached, true);
  assert.equal((await h.w.get(0, 0)).cached, false);
  assert.equal(h.calls.length, 10);
});
