'use strict';
// Road routing (OpenRouteService adapter, electron/services/geo/openrouteservice.js): the adapter
// against recorded-shape answers, the geo service's routing provider (its own key in geo.json, not
// configured / Local-only / not_supported said honestly, legs, cache, rate limit), the IPC channels
// and the engine's map.find_route through the bridge. Placeholder key, no network.
// Run: node --test tests/node/geo-routing.test.js

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { handlers, invoke } = require('./_ipc-electron-stub');
const { openrouteservice, routeUrl, parseRoute, checkRoutingAdapter, PROFILES } = require('../../electron/services/geo/openrouteservice');
const { createGeoService, ROUTERS } = require('../../electron/services/geo/service');
const { registerGeo } = require('../../electron/main/ipc/geo-handlers');

const FIX = path.join(__dirname, 'fixtures', 'geo');
const fixture = (name) => JSON.parse(fs.readFileSync(path.join(FIX, name), 'utf8'));
const MAP_KEY = 'FIXTUREKEY0123456789';
const ROUTE_KEY = 'PLACEHOLDER_ROUTING_KEY_0123456789';
const quiet = { log() {}, warn() {} };
const made = [];
process.on('exit', () => { for (const d of made) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* harmless */ } } });
const tmpDir = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-route-')); made.push(d); return d; };

// Gulshan → Banani junction → Dhanmondi, [lat, lng], the stops the recorded legs were asked for.
const STOPS = [[23.7925, 90.4078], [23.7808, 90.4125], [23.7461, 90.3786]];

function memoryKeyStore() {
  const files = new Map();
  return {
    readObject: (f) => (files.has(f) ? JSON.parse(JSON.stringify(files.get(f))) : null),
    writeObject: (f, data) => { files.set(f, JSON.parse(JSON.stringify(data))); },
    encryptionAvailable: () => true,
    files,
  };
}

/** Answers ORS legs by their start point; remembers every URL. */
function legFetch({ status } = {}) {
  const asked = [];
  const fn = async (url) => {
    asked.push(url);
    if (status) return { error: `Request failed with status code ${status}`, status };
    const u = new URL(url);
    if (u.hostname !== 'api.openrouteservice.org') return { error: 'unexpected host', status: 404 };
    const start = u.searchParams.get('start');
    if (start === '90.4078,23.7925') return { success: true, status: 200, data: fixture('ors-directions-leg1.json'), headers: {} };
    if (start === '90.4125,23.7808') return { success: true, status: 200, data: fixture('ors-directions-leg2.json'), headers: {} };
    return { error: 'Request failed with status code 404', status: 404, data: fixture('ors-error-no-route.json') };
  };
  fn.asked = asked;
  return fn;
}

function service({ map = 'maptiler', routing = { provider: 'openrouteservice', key: ROUTE_KEY }, local = false, fetchImpl = legFetch(), now } = {}) {
  const dir = tmpDir();
  const keyStore = memoryKeyStore();
  keyStore.writeObject(path.join(dir, 'geo.json'), { provider: map || '', key: map ? MAP_KEY : '', ...(routing ? { routing } : {}) });
  const localOnly = { on: local, enabled() { return this.on; }, onChange: () => () => {} };
  const s = createGeoService({ userDataDir: dir, keyStore, localOnly, fetchImpl, log: quiet, ...(now ? { now } : null) });
  return { s, fetchImpl, keyStore, dir, localOnly };
}

// ── the adapter ─────────────────────────────────────────────────────────────

test('OpenRouteService adapter: shape, profiles, no bundled key', () => {
  assert.equal(checkRoutingAdapter(openrouteservice), openrouteservice);
  assert.deepEqual([...openrouteservice.modes], ['driving', 'walking', 'cycling']);
  assert.deepEqual(PROFILES, { driving: 'driving-car', walking: 'foot-walking', cycling: 'cycling-regular' });
  assert.equal(ROUTERS.openrouteservice, openrouteservice);
  assert.throws(() => checkRoutingAdapter({ id: 'x' }), /missing/);
  const src = fs.readFileSync(path.join(__dirname, '..', '..', 'electron', 'services', 'geo', 'openrouteservice.js'), 'utf8');
  assert.doesNotMatch(src, /api_key=[A-Za-z0-9]{16,}/, 'no key in the source');
  assert.ok(openrouteservice.keyPattern.test(ROUTE_KEY));
  assert.ok(!openrouteservice.keyPattern.test('short'));
  assert.ok(!openrouteservice.keyPattern.test('has space in it 0123456789'));
});

test('adapter contract: one GET per leg, [lng,lat] order, the key only toward OpenRouteService', () => {
  const urls = routeUrl({ points: STOPS, mode: 'walking' }, ROUTE_KEY);
  assert.equal(urls.length, 2);
  const u = new URL(urls[0]);
  assert.equal(u.origin, 'https://api.openrouteservice.org');
  assert.equal(u.pathname, '/v2/directions/foot-walking');
  assert.equal(u.searchParams.get('api_key'), ROUTE_KEY);
  assert.equal(u.searchParams.get('start'), '90.4078,23.7925');
  assert.equal(u.searchParams.get('end'), '90.4125,23.7808');
  assert.equal(new URL(urls[1]).searchParams.get('start'), '90.4125,23.7808');
  assert.equal(routeUrl({ points: STOPS, mode: 'straight' }, ROUTE_KEY), null, 'a straight line is not a road route');
  assert.equal(routeUrl({ points: [[1, 2]] }, ROUTE_KEY), null);
  assert.equal(routeUrl({ points: [[95, 0], [0, 0]] }, ROUTE_KEY), null);
  assert.equal(routeUrl({ points: Array.from({ length: 26 }, (_, i) => [0, i]) }, ROUTE_KEY), null);
  const test = new URL(openrouteservice.testUrl(ROUTE_KEY));
  assert.equal(test.pathname, '/v2/directions/driving-car');
});

test('adapter contract: recorded legs → one route with distance, duration, [lat,lng] line and bbox', () => {
  const [r] = parseRoute([fixture('ors-directions-leg1.json'), fixture('ors-directions-leg2.json')], { mode: 'driving' });
  assert.equal(r.distanceM, 6954.6);
  assert.equal(r.durationS, 993.7);
  assert.equal(r.legs, 2);
  assert.equal(r.mode, 'driving');
  assert.equal(r.points.length, 8, 'the shared point between legs is kept once');
  assert.deepEqual(r.points[0], [23.7925, 90.4078]);
  assert.deepEqual(r.points.at(-1), [23.7461, 90.3786]);
  assert.deepEqual(r.bbox, [90.3786, 23.7461, 90.4125, 23.7925]);
  // A long line is thinned to what the panel keeps, ends kept.
  const long = fixture('ors-directions-leg1.json');
  long.features[0].geometry.coordinates = Array.from({ length: 3000 }, (_, i) => [90 + i / 10000, 23 + i / 10000]);
  const [t] = parseRoute([long]);
  assert.equal(t.points.length, 500);
  assert.deepEqual(t.points[0], [23, 90]);
  assert.deepEqual(t.points.at(-1), [23.2999, 90.2999]);
  // Error bodies, broken shapes and bad points: no route, never half a route.
  assert.deepEqual(parseRoute([fixture('ors-error-no-route.json')]), []);
  assert.deepEqual(parseRoute([fixture('ors-directions-leg1.json'), { features: [] }]), []);
  assert.deepEqual(parseRoute([{ features: [{ geometry: { type: 'LineString', coordinates: [[500, 0], ['x', 1]] }, properties: { summary: { distance: 1, duration: 1 } } }] }]), []);
  assert.deepEqual(parseRoute([{ features: [{ geometry: { type: 'LineString', coordinates: [[0, 0], [1, 1]] }, properties: { summary: { distance: -5, duration: 1 } } }] }]), []);
});

// ── the service ─────────────────────────────────────────────────────────────

test('route with a routing provider: legs fetched, joined, cached, key never in the answer', async () => {
  const { s, fetchImpl } = service();
  const st = s.status();
  assert.equal(st.features.route, true, 'the map can route once a routing provider is ready');
  assert.equal(st.routing.provider, 'openrouteservice');
  assert.equal(st.routing.configured, true);
  assert.equal(st.routing.hasKey, true);
  assert.ok(!JSON.stringify(st).includes(ROUTE_KEY), 'status never carries the key');
  const r = await s.route({ points: STOPS, mode: 'driving' });
  assert.equal(r.ok, true);
  assert.equal(r.provider, 'openrouteservice');
  assert.equal(r.untrusted, true);
  assert.match(r.attribution, /openrouteservice\.org/);
  assert.equal(r.results[0].distanceM, 6954.6);
  assert.equal(r.results[0].durationS, 993.7);
  assert.ok(!JSON.stringify(r).includes(ROUTE_KEY));
  assert.equal(fetchImpl.asked.length, 2);
  const again = await s.route({ points: STOPS, mode: 'driving' });
  assert.equal(again.cached, true);
  assert.equal(fetchImpl.asked.length, 2, 'cached: no second fetch');
});

test('route without a routing provider: not_supported with MapTiler, said honestly; no fetch', async () => {
  const { s, fetchImpl } = service({ routing: null });
  assert.equal(s.status().features.route, false);
  assert.equal(s.status().routing.configured, false);
  assert.equal(s.status().routing.reason, 'no_provider');
  const r = await s.route({ points: STOPS, mode: 'driving' });
  assert.equal(r.code, 'not_supported');
  assert.match(r.message, /MapTiler has no road routing/);
  assert.match(r.message, /Routing provider/);
  // Neither provider: not configured, as before.
  const none = service({ map: null, routing: null });
  assert.equal((await none.s.route({ points: STOPS })).code, 'not_configured');
  assert.equal(fetchImpl.asked.length + none.fetchImpl.asked.length, 0);
});

test('routing provider not usable: no key, Local-only mode; each says why and fetches nothing', async () => {
  const nokey = service({ routing: { provider: 'openrouteservice', key: '' } });
  assert.equal(nokey.s.status().routing.reason, 'no_key');
  assert.equal(nokey.s.status().features.route, false);
  const a = await nokey.s.route({ points: STOPS });
  assert.deepEqual([a.code, a.reason], ['not_configured', 'no_key']);
  assert.match(a.message, /routing provider needs your key/);

  const local = service({ local: true });
  assert.equal(local.s.status().routing.reason, 'local_only');
  const b = await local.s.route({ points: STOPS });
  assert.deepEqual([b.code, b.reason], ['not_configured', 'local_only']);
  assert.equal((await local.s.testRouting()).reason, 'local_only');

  // Routing works without a map provider (they are separate choices).
  const routeOnly = service({ map: null });
  assert.equal((await routeOnly.s.route({ points: STOPS.slice(0, 2) })).ok, true);
  assert.equal(nokey.fetchImpl.asked.length + local.fetchImpl.asked.length, 0);
});

test('route answers: no road near a point, refused key, limit, unsupported mode', async () => {
  const far = await service().s.route({ points: [[0, 90], [0.1, 90.1]] });
  assert.equal(far.code, 'no_route');
  const refused = await service({ fetchImpl: legFetch({ status: 403 }) }).s.route({ points: STOPS });
  assert.equal(refused.code, 'key_rejected');
  assert.match(refused.message, /routing provider refused the key/);
  assert.equal((await service({ fetchImpl: legFetch({ status: 429 }) }).s.route({ points: STOPS })).code, 'provider_limit');
  assert.equal((await service().s.route({ points: STOPS, mode: 'straight' })).code, 'not_supported');
});

test('route rate limit: one token per leg, all or none, refills over time', async () => {
  let t = 1_000_000;
  const { s, fetchImpl } = service({ now: () => t });
  const many = Array.from({ length: 25 }, (_, i) => [23.7 + i / 1000, 90.4]);
  const first = await s.route({ points: many }); // 24 legs out of a burst of 25 (they find no road, but were asked)
  assert.equal(fetchImpl.asked.length > 0, true);
  assert.notEqual(first.code, 'rate_limited');
  const before = fetchImpl.asked.length;
  const second = await s.route({ points: STOPS }); // 2 legs, 1 token left
  assert.equal(second.code, 'rate_limited');
  assert.equal(fetchImpl.asked.length, before, 'refused before any fetch');
  t += 3000; // 40 a minute: two more tokens
  assert.equal((await s.route({ points: STOPS })).ok, true);
});

test('settings: routing provider and key kept apart from the map provider and its key', async () => {
  const { s, keyStore, dir } = service({ routing: null });
  const file = path.join(dir, 'geo.json');
  assert.equal((await s.setRouting({ provider: 'osrm' })).code, 'bad_request');
  assert.equal((await s.setRouting({ provider: 'openrouteservice', key: 'bad key!' })).code, 'bad_key');
  const st = await s.setRouting({ provider: 'openrouteservice', key: ` ${ROUTE_KEY} ` });
  assert.equal(st.routing.configured, true);
  let rec = keyStore.readObject(file);
  assert.deepEqual(rec.routing, { provider: 'openrouteservice', key: ROUTE_KEY });
  assert.equal(rec.key, MAP_KEY, 'the map key is untouched');
  // Choosing again without a key keeps the saved one; a map provider change keeps routing.
  await s.setRouting({ provider: 'openrouteservice' });
  await s.setProvider({ provider: 'maptiler', key: 'ANOTHERMAPKEY123456' });
  rec = keyStore.readObject(file);
  assert.equal(rec.routing.key, ROUTE_KEY);
  assert.equal(rec.key, 'ANOTHERMAPKEY123456');
  // Forgetting the map keeps routing; removing routing deletes its key.
  await s.forget();
  rec = keyStore.readObject(file);
  assert.deepEqual([rec.provider, rec.key, rec.routing.provider], ['', '', 'openrouteservice']);
  const off = await s.setRouting({ provider: 'none' });
  assert.equal(off.routing.provider, '');
  assert.deepEqual(keyStore.readObject(file).routing, { provider: '', key: '' });
});

test('test key: one short route toward OpenRouteService', async () => {
  const fetchImpl = async (url) => { fetchImpl.asked.push(url); return { success: true, status: 200, data: fixture('ors-directions-leg1.json'), headers: {} }; };
  fetchImpl.asked = [];
  const { s } = service({ fetchImpl });
  assert.deepEqual(await s.testRouting(), { ok: true, provider: 'openrouteservice' });
  assert.equal(new URL(fetchImpl.asked[0]).hostname, 'api.openrouteservice.org');
  assert.equal((await service({ routing: null }).s.testRouting()).reason, 'no_provider');
  assert.equal((await service({ fetchImpl: legFetch({ status: 401 }) }).s.testRouting()).code, 'key_rejected');
});

// ── IPC ─────────────────────────────────────────────────────────────────────

function setupIpc(geo) {
  handlers.clear();
  const sent = [];
  const win = { isDestroyed: () => false, webContents: { send: (ch, p) => sent.push({ ch, p }) } };
  registerGeo({ service: geo, getWindow: () => win, log: quiet });
  return { sent };
}

test('IPC: geo:set-routing and geo:test-routing are checked, allowlisted and reach the service', async () => {
  const { s } = service({ routing: null });
  const { sent } = setupIpc(s);
  const preload = fs.readFileSync(path.join(__dirname, '..', '..', 'electron', 'preload.js'), 'utf8');
  for (const ch of ['geo:set-routing', 'geo:test-routing']) {
    assert.ok(handlers.has(ch), ch);
    assert.ok(preload.includes(`'${ch}',`), `${ch} allowlisted`);
  }
  for (const args of [{ provider: 'osrm' }, { provider: 'openrouteservice', key: 'x'.repeat(500) }, {}]) {
    assert.equal((await invoke('geo:set-routing', args)).code, 'bad_request', JSON.stringify(args));
  }
  const st = await invoke('geo:set-routing', { provider: 'openrouteservice', key: ROUTE_KEY });
  assert.equal(st.routing.configured, true);
  assert.ok(sent.some((m) => m.ch === 'geo:event' && m.p.type === 'changed'));
  const r = await invoke('geo:route', { points: STOPS, mode: 'cycling' });
  assert.equal(r.ok, true);
  assert.equal(r.results[0].mode, 'cycling');
});

// ── the engine's map.find_route, through the bridge ─────────────────────────

test('engine map.find_route through the bridge: road distance and time when routing is set; not_supported when not', async () => {
  const { createWorkspaceEngineBridge } = require('../../electron/services/workspaces/engine-bridge');
  const { createFakeApp, startTestSite } = require('./_workspace-fake-app');
  const site = await startTestSite();
  const app = createFakeApp(site.base);
  test.after(() => { site.server.close(); try { app.workspaces.shutdown(); fs.rmSync(app.dir, { recursive: true, force: true }); } catch { /* ignore */ } });
  assert.equal((await app.bridge.run('workspace.create', { title: 'Trip', template: 'research' })).ok, true);
  const bridgeFor = (geo) => createWorkspaceEngineBridge({ getWorkspaces: () => app.workspaces, getGeo: () => geo, log: quiet });
  const on = await bridgeFor(service().s).run('map.find_route', { points: STOPS, mode: 'walking' });
  assert.equal(on.ok, true);
  // jarvis_voice/geomap.py keeps distanceM / durationS of each route (test_workspace_tools.py).
  assert.equal(on.routes[0].distanceM, 6954.6);
  assert.equal(on.routes[0].durationS, 993.7);
  const off = await bridgeFor(service({ routing: null }).s).run('map.find_route', { points: STOPS });
  assert.deepEqual([off.ok, off.code], [false, 'not_supported']);
});

test('no process.platform in the routing adapter', () => {
  assert.ok(!fs.readFileSync(path.join(__dirname, '..', '..', 'electron', 'services', 'geo', 'openrouteservice.js'), 'utf8').includes('process.platform'));
});
