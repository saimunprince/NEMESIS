'use strict';
/**
 * Geographic map (docs/JARVIS_WORKSPACE_PLAN.md Phase E): the window's calls to the geo service
 * (services/geo/service.js, provider and key in main) and to the Workspace Controller for the
 * map's saved state (services/workspaces/controller.js, the only writer of workspace state).
 *
 *   geo:status          → { ok, configured, reason, provider, hasKey, localOnly, providers[], features, styles[], attribution, secure, locked }
 *   geo:set-provider    { provider: ''|'maptiler', key? }        → status | { ok:false, code, message }
 *   geo:forget          → status
 *   geo:test            → { ok, provider } | { ok:false, code }   (one request that needs a valid key)
 *   geo:set-routing     { provider: ''|'none'|'openrouteservice', key? } → status | { ok:false, code, message }
 *   geo:test-routing    → { ok, provider } | { ok:false, code }   (one short route that needs a valid key)
 *   geo:geocode         { query, limit?, language?, proximity? } → { ok, results[], attribution, untrusted }
 *   geo:reverse         { lat, lng, language? }                   → same
 *   geo:search          { query, near?, bbox?, limit?, language? } → same
 *   geo:route           { points[[lat,lng]...], mode? }           → { ok, results[{ distanceM, durationS, points, bbox, legs, mode }], attribution, untrusted },
 *                                                                   or not_supported when no routing provider is set
 *   geo:map-get         { workspaceId }                           → { ok, map | null }
 *   geo:map-save        { workspaceId, provider?, style?, center?, zoom?, bearing?, pitch?, layers?, baseUpdatedAt? } → { ok, map } | { ok: false, code: 'conflict', map }
 *   geo:locations       { workspaceId? }                          → { ok, locations[] }
 *   geo:location-save   { workspaceId?, name, lat, lng, note? }   → { ok, location }
 *   geo:location-delete { id }                                    → { ok, id }
 *   geo:routes          { workspaceId? }                          → { ok, routes[] }
 *   geo:route-save      { workspaceId?, name, points, mode?, distanceM? } → { ok, route }
 *   geo:route-delete    { id }                                    → { ok, id }
 *
 *   event 'geo:event'   { type: 'changed' }   provider, key or Local-only mode changed
 *
 * Without a provider or key, or with Local-only mode on, provider calls answer
 * { ok:false, code:'not_configured', reason: 'no_provider'|'no_key'|'local_only' }.
 * Every refusal is { ok:false, code, message?, field? }: bad_request (checked here), locked,
 * not_ready, and the service's or controller's own codes.
 */
const { ipcMain: electronIpcMain } = require('electron');
const V = require('./validate');
const { jsonValue } = require('./channel-checks');
const { createGeoService } = require('../../services/geo/service');

const bad = (err) => ({ ok: false, code: 'bad_request', field: err.field, message: `invalid input (${err.field}: ${err.code})` });
const WORKSPACE_ID = /^w_[0-9a-f]{16}$/;
const LOCATION_ID = /^l_[0-9a-f]{16}$/;
const ROUTE_ID = /^r_[0-9a-f]{16}$/;
const NAME = /^[a-z0-9-]{0,40}$/;
const PROVIDERS = ['', 'none', 'maptiler'];
const ROUTING_PROVIDERS = ['', 'none', 'openrouteservice'];
const MODES = ['', 'straight', 'driving', 'walking', 'cycling'];
const LANG = /^[a-z]{2}$/;

const wsId = (v, field = 'workspaceId', optional = false) => V.stringArg(v, { field, max: 18, pattern: WORKSPACE_ID, optional });
const lat = (v, field = 'lat') => V.numberArg(v, { field, min: -90, max: 90 });
const lng = (v, field = 'lng') => V.numberArg(v, { field, min: -180, max: 180 });
const point = (v, field) => {
  const o = V.objectArg(v, { field, optional: false, depth: 1 });
  return { lat: lat(o.lat, `${field}.lat`), lng: lng(o.lng, `${field}.lng`) };
};
const optPoint = (v, field) => (v === undefined || v === null ? undefined : point(v, field));
const query = (v) => {
  const s = V.stringArg(v, { field: 'query', min: 1, max: 200 }).trim();
  if (!s) throw new V.ValidationError('required', 'query');
  return s;
};
const language = (v) => V.stringArg(v, { field: 'language', max: 2, pattern: LANG, optional: true });
const limit = (v) => V.numberArg(v, { field: 'limit', min: 1, max: 10, integer: true, optional: true });
const pairs = (v, field, max) => V.arrayArg(v, { field, min: 2, max }).map((p, i) => {
  const a = V.arrayArg(p, { field: `${field}[${i}]`, min: 2, max: 2 });
  return [lat(a[0], `${field}[${i}][0]`), lng(a[1], `${field}[${i}][1]`)];
});
const name = (v, field = 'name') => V.stringArg(v, { field, min: 1, max: 240 });

/** Each channel's argument check: raw → the clean object the service or controller gets. */
const CHECKS = Object.freeze({
  'geo:status': () => ({}),
  'geo:forget': () => ({}),
  'geo:test': () => ({}),
  'geo:set-provider': (a) => ({
    provider: V.enumArg(a.provider, PROVIDERS, { field: 'provider' }),
    key: V.stringArg(a.key, { field: 'key', max: 200, optional: true }),
  }),
  'geo:test-routing': () => ({}),
  'geo:set-routing': (a) => ({
    provider: V.enumArg(a.provider, ROUTING_PROVIDERS, { field: 'provider' }),
    key: V.stringArg(a.key, { field: 'key', max: 200, optional: true }),
  }),
  'geo:geocode': (a) => ({ query: query(a.query), limit: limit(a.limit), language: language(a.language), proximity: optPoint(a.proximity, 'proximity') }),
  'geo:reverse': (a) => ({ lat: lat(a.lat), lng: lng(a.lng), language: language(a.language) }),
  'geo:search': (a) => ({
    query: query(a.query),
    limit: limit(a.limit),
    language: language(a.language),
    near: optPoint(a.near, 'near'),
    bbox: a.bbox === undefined ? undefined : (() => {
      const b = V.arrayArg(a.bbox, { field: 'bbox', min: 4, max: 4 });
      return [lng(b[0], 'bbox[0]'), lat(b[1], 'bbox[1]'), lng(b[2], 'bbox[2]'), lat(b[3], 'bbox[3]')];
    })(),
  }),
  'geo:route': (a) => ({ points: pairs(a.points, 'points', 25), mode: V.enumArg(a.mode, MODES, { field: 'mode', optional: true }) }),
  'geo:map-get': (a) => ({ workspaceId: wsId(a.workspaceId) }),
  'geo:map-save': (a) => ({
    workspaceId: wsId(a.workspaceId),
    provider: V.stringArg(a.provider, { field: 'provider', max: 40, pattern: NAME, optional: true }),
    style: V.stringArg(a.style, { field: 'style', max: 40, pattern: NAME, optional: true }),
    center: a.center === null ? null : optPoint(a.center, 'center'),
    zoom: V.numberArg(a.zoom, { field: 'zoom', min: 0, max: 24, optional: true }),
    bearing: V.numberArg(a.bearing, { field: 'bearing', min: -360, max: 360, optional: true }),
    pitch: V.numberArg(a.pitch, { field: 'pitch', min: 0, max: 85, optional: true }),
    layers: a.layers === undefined ? undefined : jsonValue(a.layers, { field: 'layers', maxChars: 200_000 }),
    // The row's updatedAt this edit started from; a newer row answers code 'conflict' (controller mapSave).
    baseUpdatedAt: V.numberArg(a.baseUpdatedAt, { field: 'baseUpdatedAt', min: 0, max: 9e15, optional: true }),
  }),
  'geo:locations': (a) => ({ workspaceId: wsId(a.workspaceId, 'workspaceId', true) }),
  'geo:location-save': (a) => ({
    workspaceId: wsId(a.workspaceId, 'workspaceId', true),
    name: name(a.name),
    lat: lat(a.lat),
    lng: lng(a.lng),
    note: V.stringArg(a.note, { field: 'note', max: 240, optional: true }),
  }),
  'geo:location-delete': (a) => ({ id: V.stringArg(a.id, { field: 'id', max: 18, pattern: LOCATION_ID }) }),
  'geo:routes': (a) => ({ workspaceId: wsId(a.workspaceId, 'workspaceId', true) }),
  'geo:route-save': (a) => ({
    workspaceId: wsId(a.workspaceId, 'workspaceId', true),
    name: name(a.name),
    points: pairs(a.points, 'points', 1000),
    mode: V.enumArg(a.mode, MODES, { field: 'mode', optional: true }),
    distanceM: V.numberArg(a.distanceM, { field: 'distanceM', min: 0, max: 1e8, optional: true }),
  }),
  'geo:route-delete': (a) => ({ id: V.stringArg(a.id, { field: 'id', max: 18, pattern: ROUTE_ID }) }),
});

/** Channel → [ 'service' | 'controller', method ]. */
const TARGETS = Object.freeze({
  'geo:status': ['service', 'status'],
  'geo:set-provider': ['service', 'setProvider'],
  'geo:forget': ['service', 'forget'],
  'geo:test': ['service', 'test'],
  'geo:set-routing': ['service', 'setRouting'],
  'geo:test-routing': ['service', 'testRouting'],
  'geo:geocode': ['service', 'geocode'],
  'geo:reverse': ['service', 'reverse'],
  'geo:search': ['service', 'search'],
  'geo:route': ['service', 'route'],
  'geo:map-get': ['controller', 'mapGet'],
  'geo:map-save': ['controller', 'mapSave'],
  'geo:locations': ['controller', 'locationsList'],
  'geo:location-save': ['controller', 'locationSave'],
  'geo:location-delete': ['controller', 'locationDelete'],
  'geo:routes': ['controller', 'routesList'],
  'geo:route-save': ['controller', 'routeSave'],
  'geo:route-delete': ['controller', 'routeDelete'],
});
const CHANNELS = Object.freeze(Object.keys(TARGETS));

const compact = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));

/**
 * Builds the geo service and registers its channels. Returns the service.
 * @param {object} o
 * @param {string} o.userDataDir
 * @param {object} o.keyStore                  electron/services/key-store.js
 * @param {() => any} [o.getController]        the Workspace Controller
 * @param {() => boolean} [o.isLocked]
 * @param {() => any} [o.getWindow]
 * @param {object} [o.service]                 tests: a ready service instead of building one
 */
function registerGeo({ userDataDir, keyStore, getController = () => null, isLocked = () => false, getWindow = () => null, ipcMain = electronIpcMain, fetchImpl, localOnly, service: given, log = console } = {}) {
  const service = given || createGeoService({ userDataDir, keyStore, isLocked, log, ...(fetchImpl ? { fetchImpl } : null), ...(localOnly ? { localOnly } : null) });
  const locked = () => { try { return Boolean(isLocked()); } catch { return true; } };
  const failed = (err) => {
    log.warn?.(`[Geo] handler failed: ${err && err.message ? err.message : err}`);
    return { ok: false, code: 'failed', message: 'The map could not do that.' };
  };

  const run = (channel) => V.guard(async (_e, raw) => {
    const args = compact(CHECKS[channel](V.objectArg(raw, { depth: 8 })));
    const [where, method] = TARGETS[channel];
    // Status stays readable while locked (it says `locked`); everything else waits for unlock.
    if (channel !== 'geo:status' && locked()) return { ok: false, code: 'locked' };
    if (where === 'service') return service[method](args);
    let c = null;
    try { c = getController?.() || null; } catch { c = null; }
    if (!c || typeof c[method] !== 'function') return { ok: false, code: 'not_ready' };
    return c[method](args);
  }, bad, failed);

  // Written out one by one: tools/check-ipc.js finds handlers by their literal channel name.
  ipcMain.handle('geo:status', run('geo:status'));
  ipcMain.handle('geo:set-provider', run('geo:set-provider'));
  ipcMain.handle('geo:forget', run('geo:forget'));
  ipcMain.handle('geo:test', run('geo:test'));
  ipcMain.handle('geo:set-routing', run('geo:set-routing'));
  ipcMain.handle('geo:test-routing', run('geo:test-routing'));
  ipcMain.handle('geo:geocode', run('geo:geocode'));
  ipcMain.handle('geo:reverse', run('geo:reverse'));
  ipcMain.handle('geo:search', run('geo:search'));
  ipcMain.handle('geo:route', run('geo:route'));
  ipcMain.handle('geo:map-get', run('geo:map-get'));
  ipcMain.handle('geo:map-save', run('geo:map-save'));
  ipcMain.handle('geo:locations', run('geo:locations'));
  ipcMain.handle('geo:location-save', run('geo:location-save'));
  ipcMain.handle('geo:location-delete', run('geo:location-delete'));
  ipcMain.handle('geo:routes', run('geo:routes'));
  ipcMain.handle('geo:route-save', run('geo:route-save'));
  ipcMain.handle('geo:route-delete', run('geo:route-delete'));

  service.on?.((event) => {
    try {
      const win = getWindow();
      if (win && !win.isDestroyed()) win.webContents.send('geo:event', event);
    } catch { /* the window is gone */ }
  });

  return service;
}

module.exports = { registerGeo, CHANNELS, CHECKS };
