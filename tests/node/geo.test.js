'use strict';
// Phase E (geographic map): the provider interface, the MapTiler adapter against recorded answers,
// the geo service (key in main, not-configured states, cache, rate limit, jarvis-tiles), the map
// state in the Workspace Controller, and the geo IPC channels' checks. No network.
// Run: node --test tests/node/geo.test.js

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { handlers, invoke } = require('./_ipc-electron-stub');
const { ShimDatabase } = require('./_memory-sqlite-shim');
const { checkAdapter, cleanText, REQUIRED } = require('../../electron/services/geo/provider');
const { maptiler, upstreamUrl, pageUrl } = require('../../electron/services/geo/maptiler');
const { createGeoService, PROVIDERS } = require('../../electron/services/geo/service');
const { createGeoCache } = require('../../electron/services/geo/cache');
const { createRateLimiter } = require('../../electron/services/geo/rate-limit');
const { registerTileProtocol, TILE_SCHEME, TILE_SCHEME_PRIVILEGES } = require('../../electron/services/geo/tile-protocol');
const { createWorkspaceController } = require('../../electron/services/workspaces/controller');
const { TYPES } = require('../../electron/services/workspaces/events');
const { registerGeo, CHANNELS } = require('../../electron/main/ipc/geo-handlers');

const FIX = path.join(__dirname, 'fixtures', 'geo');
const fixture = (name) => JSON.parse(fs.readFileSync(path.join(FIX, name), 'utf8'));
const KEY = 'FIXTUREKEY0123456789';
const quiet = { log() {}, warn() {} };
const made = [];
process.on('exit', () => { for (const d of made) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* harmless */ } } });
const tmpDir = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-geo-')); made.push(d); return d; };

function memoryKeyStore(initial) {
  const files = new Map();
  const ks = {
    readObject: (f) => (files.has(f) ? JSON.parse(JSON.stringify(files.get(f))) : null),
    writeObject: (f, data) => { files.set(f, JSON.parse(JSON.stringify(data))); },
    encryptionAvailable: () => true,
    files,
  };
  return ks;
}

/** A fetch stand-in that answers from recorded files by URL and remembers every URL asked. */
function recordedFetch(routes = {}) {
  const asked = [];
  const fn = async (url, { raw } = {}) => {
    asked.push(url);
    for (const [pattern, answer] of Object.entries(routes)) {
      if (url.includes(pattern)) {
        const a = typeof answer === 'function' ? answer(url) : answer;
        if (a.status && a.status >= 400) return { error: `Request failed with status code ${a.status}`, status: a.status };
        const body = a.json !== undefined ? JSON.stringify(a.json) : a.body;
        return { success: true, status: 200, data: raw ? Buffer.from(body) : (a.json !== undefined ? a.json : body), headers: { 'content-type': a.type || 'application/json' } };
      }
    }
    return { error: 'Request failed with status code 404', status: 404 };
  };
  fn.asked = asked;
  return fn;
}

function service({ provider = 'maptiler', key = KEY, local = false, routes, now, locked = false } = {}) {
  const dir = tmpDir();
  const keyStore = memoryKeyStore();
  if (provider !== null) keyStore.writeObject(path.join(dir, 'geo.json'), { provider, key });
  const localOnly = { on: local, enabled() { return this.on; }, onChange: () => () => {} };
  const fetchImpl = recordedFetch(routes || {
    '/geocoding/dhaka.json': { json: fixture('maptiler-geocode-dhaka.json') },
    '/geocoding/90.3786,23.7461.json': { json: fixture('maptiler-reverse.json') },
    '/maps/streets-v2/style.json': { json: fixture('maptiler-style-streets.json') },
    '/tiles/v3/tiles.json': { json: fixture('maptiler-tilejson.json') },
    '/tiles/v3/5/23/14.pbf': { body: 'PBFBYTES', type: 'application/x-protobuf' },
  });
  const s = createGeoService({ userDataDir: dir, keyStore, localOnly, fetchImpl, isLocked: () => locked, log: quiet, ...(now ? { now } : null) });
  return { s, fetchImpl, keyStore, localOnly, dir };
}

// ── the provider interface and the MapTiler adapter ─────────────────────────

test('MapTiler has the whole provider interface; a broken adapter is refused', () => {
  assert.equal(checkAdapter(maptiler), maptiler);
  for (const k of REQUIRED) assert.ok(k in maptiler, k);
  assert.deepEqual(Object.keys(PROVIDERS), ['maptiler']);
  assert.throws(() => checkAdapter({ ...maptiler, parseGeocode: undefined, id: 'x' }) && checkAdapter({ id: 'x' }), /missing/);
  assert.throws(() => checkAdapter({ ...maptiler, features: { ...maptiler.features, route: 'yes' } }), /route/);
  assert.equal(maptiler.features.route, false, 'MapTiler has no routing service: said truthfully');
});

test('adapter contract: recorded geocode answer → clean places, bad points dropped', () => {
  const places = maptiler.parseGeocode(fixture('maptiler-geocode-dhaka.json'));
  assert.equal(places.length, 2);
  assert.deepEqual(places[0], {
    id: 'municipality.1543215', name: 'Dhaka', label: 'Dhaka, Dhaka Division, Bangladesh',
    lat: 23.7104, lng: 90.40744, kind: 'municipality', bbox: [90.32933, 23.66164, 90.50982, 23.89919],
  });
  assert.equal(places[1].kind, 'region');
  assert.equal(maptiler.parseGeocode(null).length, 0);
  assert.equal(maptiler.parseGeocode({ features: 'nope' }).length, 0);
  const rev = maptiler.parseReverse(fixture('maptiler-reverse.json'));
  assert.equal(rev[0].name, 'Mirpur Road');
  assert.equal(cleanText('a\u0007b\u202e c  ', 10), 'a b c');
});

test('adapter contract: request URLs carry the key only toward MapTiler', () => {
  const g = new URL(maptiler.geocodeUrl({ query: 'Dhaka', limit: 3, language: 'bn', proximity: { lat: 23.7, lng: 90.4 } }, KEY));
  assert.equal(g.origin, 'https://api.maptiler.com');
  assert.equal(g.pathname, '/geocoding/Dhaka.json');
  assert.equal(g.searchParams.get('key'), KEY);
  assert.equal(g.searchParams.get('limit'), '3');
  assert.equal(g.searchParams.get('language'), 'bn');
  assert.equal(g.searchParams.get('proximity'), '90.4,23.7');
  const r = new URL(maptiler.reverseUrl({ lat: 23.7461, lng: 90.3786 }, KEY));
  assert.equal(r.pathname, '/geocoding/90.3786,23.7461.json');
  assert.equal(maptiler.routeUrl({ points: [[1, 2], [3, 4]] }, KEY), null);
  assert.equal(maptiler.styleUrl('streets-v2'), 'jarvis-tiles://maptiler/maps/streets-v2/style.json');
  assert.equal(maptiler.styleUrl('../../x'), '');
});

test('jarvis-tiles paths: only map resources, no traversal, the page\'s own key ignored', () => {
  const u = new URL(upstreamUrl('/tiles/v3/5/23/14.pbf', '?key=PAGEKEY&mtsid=1', KEY));
  assert.equal(u.searchParams.getAll('key').join(), KEY);
  assert.equal(u.searchParams.get('mtsid'), '1');
  assert.equal(upstreamUrl('/fonts/Noto%20Sans%20Regular/0-255.pbf', '', KEY).startsWith('https://api.maptiler.com/fonts/Noto%20Sans%20Regular/0-255.pbf?key='), true);
  assert.equal(upstreamUrl('/geocoding/x.json', '', KEY), null, 'geocoding goes over IPC, not the tile route');
  assert.equal(upstreamUrl('/maps/../account', '', KEY), null);
  assert.equal(upstreamUrl('/maps/%2e%2e/x', '', KEY), null);
  assert.equal(upstreamUrl('/maps', '', KEY), null);
  assert.equal(pageUrl('https://api.maptiler.com/fonts/{fontstack}/{range}.pbf?key=K'), 'jarvis-tiles://maptiler/fonts/{fontstack}/{range}.pbf');
  assert.equal(pageUrl('https://example.com/x'), 'https://example.com/x');
});

test('style and TileJSON answers lose every key and point at jarvis-tiles', () => {
  const style = maptiler.rewriteJson(fixture('maptiler-style-streets.json'), KEY);
  const text = JSON.stringify(style);
  assert.ok(!text.includes(KEY));
  assert.ok(!text.includes('api.maptiler.com'));
  assert.equal(style.sources.maptiler_planet.url, 'jarvis-tiles://maptiler/tiles/v3/tiles.json');
  assert.equal(style.sources.hillshade.tiles[0], 'jarvis-tiles://maptiler/tiles/terrain-rgb-v2/{z}/{x}/{y}.webp?mtsid=abc');
  assert.equal(style.glyphs, 'jarvis-tiles://maptiler/fonts/{fontstack}/{range}.pbf');
  assert.equal(style.sprite, 'jarvis-tiles://maptiler/maps/streets-v2/sprite');
});

// ── cache and rate limit ─────────────────────────────────────────────────────

test('cache: time limit, LRU order and byte cap', () => {
  let t = 0;
  const c = createGeoCache({ maxBytes: 900, now: () => t });
  c.set('a', Buffer.alloc(200), 100);
  c.set('b', Buffer.alloc(200), 100);
  assert.ok(c.get('a'));
  c.set('c', Buffer.alloc(200), 100);
  c.set('d', Buffer.alloc(200), 100);
  c.set('e', Buffer.alloc(200), 100); // over 900 bytes: the least recently used (b) goes
  assert.equal(c.get('b'), undefined);
  assert.ok(c.get('a'));
  t = 500;
  assert.equal(c.get('a'), undefined, 'expired');
  assert.equal(c.set('huge', Buffer.alloc(600), 100), false, 'one answer never fills the cache');
});

test('rate limiter: a burst, then refill over time', () => {
  let t = 0;
  const r = createRateLimiter({ perSecond: 2, burst: 2, now: () => t });
  assert.ok(r.take()); assert.ok(r.take()); assert.equal(r.take(), false);
  t = 500;
  assert.ok(r.take());
  assert.equal(r.stats().refused, 1);
});

// ── the geo service ─────────────────────────────────────────────────────────

test('not configured: no provider, no key, Local-only mode, each says why and fetches nothing', async () => {
  const none = service({ provider: null });
  assert.equal(none.s.status().configured, false);
  assert.equal(none.s.status().reason, 'no_provider');
  assert.deepEqual(none.s.status().styles, []);
  const g = await none.s.geocode({ query: 'dhaka' });
  assert.equal(g.code, 'not_configured');
  assert.equal(g.reason, 'no_provider');

  const nokey = service({ key: '' });
  assert.equal(nokey.s.status().reason, 'no_key');
  assert.equal((await nokey.s.search({ query: 'dhaka' })).reason, 'no_key');
  const t = await nokey.s.tile('jarvis-tiles://maptiler/maps/streets-v2/style.json');
  assert.equal(t.status, 503);

  const local = service({ local: true });
  const st = local.s.status();
  assert.equal(st.configured, false);
  assert.equal(st.reason, 'local_only');
  assert.equal(st.localOnly, true);
  assert.equal((await local.s.reverse({ lat: 23.7461, lng: 90.3786 })).reason, 'local_only');
  assert.equal((await local.s.tile('jarvis-tiles://maptiler/tiles/v3/5/23/14.pbf')).status, 503);
  for (const x of [none, nokey, local]) assert.equal(x.fetchImpl.asked.length, 0);
});

test('configured: geocode and reverse from recorded answers, cached, marked untrusted', async () => {
  const { s, fetchImpl } = service();
  const st = s.status();
  assert.equal(st.configured, true);
  assert.equal(st.provider, 'maptiler');
  assert.equal(st.hasKey, true);
  assert.ok(!JSON.stringify(st).includes(KEY), 'the key never goes back to the window');
  assert.match(st.attribution, /MapTiler.*OpenStreetMap/);
  assert.equal(st.styles[0].url, 'jarvis-tiles://maptiler/maps/streets-v2/style.json');

  const g = await s.geocode({ query: 'dhaka' });
  assert.equal(g.ok, true);
  assert.equal(g.untrusted, true);
  assert.equal(g.results[0].name, 'Dhaka');
  assert.ok(!JSON.stringify(g).includes(KEY));
  const again = await s.geocode({ query: 'dhaka' });
  assert.equal(again.cached, true);
  assert.equal(fetchImpl.asked.length, 1);

  const r = await s.reverse({ lat: 23.7461, lng: 90.3786 });
  assert.equal(r.results[0].label, 'Mirpur Road, Dhanmondi, Dhaka, Bangladesh');
  assert.equal((await s.reverse({ lat: 200, lng: 0 })).code, 'bad_request');
  assert.equal((await s.route({ points: [[1, 2], [3, 4]] })).code, 'not_supported');
});

test('provider answers: refused key, limit reached, no network', async () => {
  const { s } = service({ routes: { '/geocoding/a.json': { status: 401 }, '/geocoding/b.json': { status: 429 }, '/geocoding/c.json': { status: 500 } } });
  assert.equal((await s.geocode({ query: 'a' })).code, 'key_rejected');
  assert.equal((await s.geocode({ query: 'b' })).code, 'provider_limit');
  assert.equal((await s.geocode({ query: 'c' })).code, 'network');
});

test('provider calls are rate limited', async () => {
  const { s } = service({ now: () => 0, routes: { '/geocoding/': { json: { features: [] } } } });
  const codes = [];
  for (let i = 0; i < 12; i += 1) codes.push((await s.geocode({ query: `q${i}` })).ok ? 'ok' : (await s.geocode({ query: `q${i}` })).code);
  assert.ok(codes.includes('rate_limited'));
});

test('jarvis-tiles: style rewritten without the key, tiles passed through and cached', async () => {
  const { s, fetchImpl } = service();
  const style = await s.tile('jarvis-tiles://maptiler/maps/streets-v2/style.json');
  assert.equal(style.status, 200);
  assert.match(style.headers['content-type'], /json/);
  assert.equal(style.headers['access-control-allow-origin'], '*');
  const text = style.body.toString('utf8');
  assert.ok(!text.includes(KEY));
  assert.ok(text.includes('jarvis-tiles://maptiler/tiles/v3/tiles.json'));
  assert.ok(fetchImpl.asked[0].includes(`key=${KEY}`), 'main adds the key on the way out');

  const tj = await s.tile('jarvis-tiles://maptiler/tiles/v3/tiles.json');
  assert.ok(!tj.body.toString().includes(KEY));
  const t1 = await s.tile('jarvis-tiles://maptiler/tiles/v3/5/23/14.pbf');
  assert.equal(t1.status, 200);
  assert.equal(t1.body.toString(), 'PBFBYTES');
  await s.tile('jarvis-tiles://maptiler/tiles/v3/5/23/14.pbf');
  assert.equal(fetchImpl.asked.filter((u) => u.includes('14.pbf')).length, 1, 'cached');
  assert.equal((await s.tile('jarvis-tiles://other/tiles/v3/1/1/1.pbf')).status, 404);
  assert.equal((await s.tile('jarvis-tiles://maptiler/account/keys')).status, 404);
  assert.equal((await s.tile('https://api.maptiler.com/maps/x')).status, 400);
});

test('locked: no provider call and no tile', async () => {
  const { s, fetchImpl } = service({ locked: true });
  assert.equal((await s.geocode({ query: 'dhaka' })).code, 'locked');
  assert.equal((await s.tile('jarvis-tiles://maptiler/maps/streets-v2/style.json')).status, 403);
  assert.equal(fetchImpl.asked.length, 0);
});

test('settings: choose provider, enter key, keep it, forget it', async () => {
  const { s, keyStore, dir } = service({ provider: null });
  const file = path.join(dir, 'geo.json');
  const events = [];
  s.on((e) => events.push(e));
  assert.equal((await s.setProvider({ provider: 'nope' })).code, 'bad_request');
  assert.equal((await s.setProvider({ provider: 'maptiler', key: 'bad key!' })).code, 'bad_key');
  let st = await s.setProvider({ provider: 'maptiler' });
  assert.equal(st.reason, 'no_key');
  st = await s.setProvider({ provider: 'maptiler', key: `  ${KEY}  ` });
  assert.equal(st.configured, true);
  assert.equal(keyStore.readObject(file).key, KEY);
  st = await s.setProvider({ provider: 'maptiler' }); // no new key: the saved one stays
  assert.equal(st.hasKey, true);
  st = await s.forget();
  assert.equal(st.configured, false);
  assert.equal(keyStore.readObject(file).key, '');
  assert.ok(events.length >= 3 && events.every((e) => e.type === 'changed'));
});

test('tile protocol: privileged before ready, served through the service', async () => {
  assert.equal(TILE_SCHEME, 'jarvis-tiles');
  assert.deepEqual(TILE_SCHEME_PRIVILEGES.privileges, { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true });
  const registered = {};
  const fakeProtocol = { handle: (scheme, fn) => { registered[scheme] = fn; } };
  const { s } = service();
  let svc = null;
  registerTileProtocol(fakeProtocol, () => svc, { log: quiet });
  const h = registered['jarvis-tiles'];
  assert.equal((await h({ url: 'jarvis-tiles://maptiler/maps/streets-v2/style.json', method: 'GET' })).status, 503, 'not built yet');
  svc = s;
  const res = await h({ url: 'jarvis-tiles://maptiler/maps/streets-v2/style.json', method: 'GET' });
  assert.equal(res.status, 200);
  assert.ok(!(await res.text()).includes(KEY));
  assert.equal((await h({ url: 'jarvis-tiles://maptiler/maps/streets-v2/style.json', method: 'POST' })).status, 405);
});

test('main.js registers the scheme before ready and lets the page load it', () => {
  const main = fs.readFileSync(path.join(__dirname, '..', '..', 'electron', 'main.js'), 'utf8');
  const priv = main.indexOf('TILE_SCHEME_PRIVILEGES');
  assert.ok(priv > 0 && priv < main.indexOf('app.whenReady()'));
  assert.match(main, /connect-src[^"]*jarvis-tiles:/);
  assert.match(main, /img-src[^']*jarvis-tiles:/);
  assert.match(main, /registerTileProtocol\(protocol/);
});

// ── map state in the Workspace Controller ───────────────────────────────────

function counter() {
  let n = 0;
  return (prefix) => { n += 1; return `${prefix}_${n.toString(16).padStart(16, '0')}`; };
}
function controller() {
  let t = 1_000_000;
  const c = createWorkspaceController({ dir: tmpDir(), driver: ShimDatabase, idGen: counter(), now: () => { t += 1; return t; }, log: quiet });
  const events = [];
  c.on((e) => events.push(e));
  return { c, events };
}

test('map state: saved per workspace, read back whole, copied with the workspace', () => {
  const { c, events } = controller();
  const ws = c.restore().workspaces[0].id;
  assert.equal(c.mapGet({ workspaceId: ws }).map, null);
  const layers = { markers: [{ id: 'm1', lat: 23.7, lng: 90.4, label: 'Office' }], areas: [], routes: [], history: ['dhaka'] };
  const saved = c.mapSave({ workspaceId: ws, provider: 'maptiler', style: 'streets-v2', center: { lat: 23.7, lng: 90.4 }, zoom: 12, bearing: 10, pitch: 20, layers });
  assert.equal(saved.ok, true);
  const back = c.mapGet({ workspaceId: ws }).map;
  assert.deepEqual(back.center, { lat: 23.7, lng: 90.4 });
  assert.equal(back.zoom, 12);
  assert.deepEqual(back.layers, layers);
  assert.equal(events.at(-1).type, 'map-saved');
  assert.ok(TYPES.includes('map-saved'));
  // Saved again: replaced, not added.
  c.mapSave({ workspaceId: ws, style: 'hybrid', zoom: 3 });
  assert.equal(c.mapGet({ workspaceId: ws }).map.style, 'hybrid');
  assert.equal(c.mapGet({ workspaceId: ws }).map.center, null);
  const dup = c.duplicate({ id: ws });
  assert.equal(c.mapGet({ workspaceId: dup.workspace.id }).map.style, 'hybrid');
  assert.equal(c.mapSave({ workspaceId: ws, zoom: 99 }).code, 'bad_request');
  assert.equal(c.mapSave({ workspaceId: ws, center: { lat: 91, lng: 0 } }).code, 'bad_request');
  assert.equal(c.mapSave({ workspaceId: ws, layers: { __proto__x: 1, constructor: 1 } }).code, 'bad_request');
  assert.equal(c.mapSave({ workspaceId: 'w_0000000000000999' }).code, 'not_found');
});

test('saved places and routes: per workspace or for all, listed, deleted', () => {
  const { c } = controller();
  const ws = c.restore().workspaces[0].id;
  const other = c.create({ title: 'Trip' }).workspace.id;
  const a = c.locationSave({ workspaceId: ws, name: 'Office', lat: 23.75, lng: 90.39, note: 'third floor' });
  const g = c.locationSave({ name: 'Home', lat: 23.8, lng: 90.41 });
  c.locationSave({ workspaceId: other, name: 'Hotel', lat: 21.4, lng: 92.0 });
  assert.equal(a.location.id.startsWith('l_'), true);
  assert.deepEqual(c.locationsList({ workspaceId: ws }).locations.map((l) => l.name).sort(), ['Home', 'Office']);
  assert.equal(c.locationsList({}).locations.length, 3);
  assert.equal(c.locationSave({ name: 'x', lat: 100, lng: 0 }).code, 'bad_request');
  assert.equal(c.locationDelete({ id: g.location.id }).ok, true);
  assert.equal(c.locationDelete({ id: g.location.id }).code, 'not_found');

  const r = c.routeSave({ workspaceId: ws, name: 'Commute', points: [[23.75, 90.39], [23.8, 90.41]], mode: 'straight', distanceM: 5800 });
  assert.equal(r.ok, true);
  assert.deepEqual(c.routesList({ workspaceId: ws }).routes[0].points, [[23.75, 90.39], [23.8, 90.41]]);
  assert.equal(c.routeSave({ name: 'x', points: [[1, 2]] }).code, 'bad_request');
  assert.equal(c.routeSave({ name: 'x', points: [[1, 2], [3, 4]], mode: 'teleport' }).code, 'bad_request');
  assert.equal(c.routeDelete({ id: r.route.id }).ok, true);
  assert.equal(c.routesList({}).routes.length, 0);
});

// ── IPC channels ────────────────────────────────────────────────────────────

function setupIpc({ locked = false, geo } = {}) {
  const { c } = controller();
  const sent = [];
  const win = { isDestroyed: () => false, webContents: { send: (ch, p) => sent.push({ ch, p }) } };
  const s = geo || service().s;
  registerGeo({ service: s, getController: () => c, isLocked: () => locked, getWindow: () => win, log: quiet });
  return { c, s, sent };
}

test('every geo channel is registered and in the preload allowlist', () => {
  setupIpc();
  const preload = fs.readFileSync(path.join(__dirname, '..', '..', 'electron', 'preload.js'), 'utf8');
  for (const ch of CHANNELS) {
    assert.ok(handlers.has(ch), ch);
    assert.ok(preload.includes(`'${ch}',`), `${ch} allowlisted`);
  }
});

test('IPC checks: wrong types, sizes and shapes are refused before the service', async () => {
  setupIpc();
  const badArgs = [
    ['geo:set-provider', { provider: 'osm' }],
    ['geo:set-provider', { provider: 'maptiler', key: 'x'.repeat(500) }],
    ['geo:search', { query: '' }],
    ['geo:search', { query: 'x'.repeat(300) }],
    ['geo:search', { query: 'a', limit: 50 }],
    ['geo:search', { query: 'a', near: { lat: 'x', lng: 1 } }],
    ['geo:reverse', { lat: 95, lng: 0 }],
    ['geo:search', { query: 'a', bbox: [1, 2, 3] }],
    ['geo:route', { points: [[1, 2]] }],
    ['geo:map-get', { workspaceId: 'nope' }],
    ['geo:map-save', { workspaceId: 'w_0000000000000001', zoom: 'far' }],
    ['geo:map-save', { workspaceId: 'w_0000000000000001', layers: JSON.parse('{"__proto__": {"x": 1}}') }],
    ['geo:location-save', { name: '', lat: 1, lng: 2 }],
    ['geo:location-delete', { id: 'w_0000000000000001' }],
    ['geo:route-save', { name: 'r', points: [[1, 2], [3, 'x']] }],
    ['geo:route-delete', { id: 'l_0000000000000001' }],
    ['geo:status', 'text'],
  ];
  for (const [ch, args] of badArgs) {
    const res = await invoke(ch, args);
    assert.equal(res.code, 'bad_request', `${ch} ${JSON.stringify(args)}`);
  }
});

test('IPC: status, search and map state go through; locked refuses all but status', async () => {
  const { c } = setupIpc();
  const ws = c.restore().workspaces[0].id;
  const st = await invoke('geo:status');
  assert.equal(st.configured, true);
  const g = await invoke('geo:search', { query: 'dhaka' });
  assert.equal(g.results[0].name, 'Dhaka');
  assert.equal((await invoke('geo:map-save', { workspaceId: ws, style: 'streets-v2', center: { lat: 1, lng: 2 }, zoom: 4, layers: { markers: [] } })).ok, true);
  assert.equal((await invoke('geo:map-get', { workspaceId: ws })).map.zoom, 4);
  const loc = await invoke('geo:location-save', { workspaceId: ws, name: 'Here', lat: 1, lng: 2 });
  assert.equal((await invoke('geo:locations', { workspaceId: ws })).locations[0].id, loc.location.id);

  setupIpc({ locked: true });
  assert.equal((await invoke('geo:search', { query: 'dhaka' })).code, 'locked');
  assert.equal((await invoke('geo:map-get', { workspaceId: ws })).code, 'locked');
  assert.equal((await invoke('geo:status')).ok, true);
});

test('IPC: a provider change reaches the window as geo:event', async () => {
  const { sent } = setupIpc({ geo: service({ provider: null }).s });
  await invoke('geo:set-provider', { provider: 'maptiler', key: KEY });
  assert.ok(sent.some((m) => m.ch === 'geo:event' && m.p.type === 'changed'));
});

test('no process.platform in the geo code', () => {
  for (const f of ['service.js', 'maptiler.js', 'provider.js', 'cache.js', 'rate-limit.js', 'tile-protocol.js']) {
    assert.ok(!fs.readFileSync(path.join(__dirname, '..', '..', 'electron', 'services', 'geo', f), 'utf8').includes('process.platform'), f);
  }
});

test('MapTiler: the style sprite (/sprites/...) is served through the tile scheme', () => {
  const { upstreamUrl } = require('../../electron/services/geo/maptiler');
  const url = upstreamUrl('/sprites/general/sprite.json', '', 'K123456789');
  assert.ok(url && url.startsWith('https://api.maptiler.com/sprites/general/sprite.json?'), url);
  assert.equal(upstreamUrl('/sprites/../maps/x', '', 'K123456789'), null);
});

test('Face Lock turning on or off is told to open map panels (they re-read the status)', () => {
  const { s } = service();
  const seen = [];
  s.on((e) => seen.push(e));
  s.lockChanged();
  assert.deepEqual(seen, [{ type: 'changed' }]);
  s.stop();
});
