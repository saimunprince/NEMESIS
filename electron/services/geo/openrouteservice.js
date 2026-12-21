'use strict';
/**
 * OpenRouteService routing adapter: road routes for the map, with the user's own key.
 *
 * MapTiler (the map provider) has no routing, so routing is a second, separate choice in
 * Settings → Map provider ("Routing provider"). The key is the user's, kept in the same key store
 * as the map key (geo.json); there is no bundled key. Like the map adapters it never fetches: the
 * geo service builds the request with it, fetches through safe-fetch (main process only, cache,
 * rate limit, Local-only mode honoured) and hands the answers back to parseRoute.
 *
 * Endpoint (GET, so safe-fetch's GET-only rule holds; the key is the `api_key` query parameter):
 *   https://api.openrouteservice.org/v2/directions/<profile>?api_key=<key>&start=<lng,lat>&end=<lng,lat>
 * The GET form takes two points only, so a route through more points is asked leg by leg
 * (routeUrl gives one URL per leg) and parseRoute joins the legs into one route.
 * Answer: a GeoJSON FeatureCollection; features[0].geometry is a LineString of [lng, lat] and
 * features[0].properties.summary has distance (metres) and duration (seconds).
 *
 * Attribution: the OpenRouteService terms ask for "© openrouteservice.org by HeiGIT" and the
 * OpenStreetMap credit wherever a route is shown; the panel shows it next to the route.
 */
const { cleanText } = require('./provider');

const API = 'https://api.openrouteservice.org';
const PROFILES = Object.freeze({ driving: 'driving-car', walking: 'foot-walking', cycling: 'cycling-regular' });
const MAX_LEGS = 24; // geo:route takes at most 25 points
const MAX_LINE_POINTS = 500; // what the map panel keeps per route (state.ts MAX_POINTS)

const finite = (n) => typeof n === 'number' && Number.isFinite(n);
const okLat = (n) => finite(n) && n >= -90 && n <= 90;
const okLng = (n) => finite(n) && n >= -180 && n <= 180;
const coord = (p) => `${Number(p[1])},${Number(p[0])}`; // [lat, lng] → "lng,lat"

/**
 * { points: [[lat, lng], ...], mode } → one directions URL per leg, or null when the points or the
 * mode cannot be routed ('straight' is not a road route).
 */
function routeUrl({ points, mode = 'driving' } = {}, key) {
  const profile = PROFILES[mode || 'driving'];
  if (!profile || !Array.isArray(points) || points.length < 2 || points.length > MAX_LEGS + 1) return null;
  if (!points.every((p) => Array.isArray(p) && okLat(p[0]) && okLng(p[1]))) return null;
  const urls = [];
  for (let i = 0; i + 1 < points.length; i += 1) {
    const u = new URL(`${API}/v2/directions/${profile}`);
    u.searchParams.set('api_key', key);
    u.searchParams.set('start', coord(points[i]));
    u.searchParams.set('end', coord(points[i + 1]));
    urls.push(u.href);
  }
  return urls;
}

/** At most `max` points, evenly picked, first and last always kept. */
function thin(line, max) {
  if (line.length <= max) return line;
  const out = [];
  const step = (line.length - 1) / (max - 1);
  for (let i = 0; i < max; i += 1) out.push(line[Math.round(i * step)]);
  return out;
}

/** One leg's answer → { distanceM, durationS, line: [[lat, lng], ...] } or null. */
function readLeg(data) {
  const f = data && Array.isArray(data.features) ? data.features[0] : null;
  if (!f || !f.geometry || f.geometry.type !== 'LineString' || !Array.isArray(f.geometry.coordinates)) return null;
  const summary = (f.properties && f.properties.summary) || {};
  const distanceM = Number(summary.distance);
  const durationS = Number(summary.duration);
  // A zero-length leg (same start and end) has an empty summary: distance and duration are 0.
  const dist = Number.isFinite(distanceM) && distanceM >= 0 ? distanceM : summary.distance === undefined ? 0 : NaN;
  const dur = Number.isFinite(durationS) && durationS >= 0 ? durationS : summary.duration === undefined ? 0 : NaN;
  if (!Number.isFinite(dist) || !Number.isFinite(dur)) return null;
  const line = [];
  for (const c of f.geometry.coordinates.slice(0, 200000)) {
    if (!Array.isArray(c)) continue;
    const lng = Number(c[0]);
    const lat = Number(c[1]);
    if (okLat(lat) && okLng(lng)) line.push([Math.round(lat * 1e6) / 1e6, Math.round(lng * 1e6) / 1e6]);
  }
  if (line.length < 2) return null;
  return { distanceM: dist, durationS: dur, line };
}

/**
 * The leg answers, in order → [{ distanceM, durationS, points, legs, mode }] (one route), or []
 * when any leg could not be read (no half routes).
 */
function parseRoute(answers, { mode = 'driving' } = {}) {
  const list = Array.isArray(answers) ? answers : [answers];
  const legs = list.map(readLeg);
  if (!legs.length || legs.some((l) => !l)) return [];
  const line = [];
  for (const l of legs) line.push(...(line.length ? l.line.slice(1) : l.line));
  const lats = line.map((p) => p[0]);
  const lngs = line.map((p) => p[1]);
  return [{
    distanceM: Math.round(legs.reduce((n, l) => n + l.distanceM, 0) * 10) / 10,
    durationS: Math.round(legs.reduce((n, l) => n + l.durationS, 0) * 10) / 10,
    points: thin(line, MAX_LINE_POINTS),
    bbox: [Math.min(...lngs), Math.min(...lats), Math.max(...lngs), Math.max(...lats)],
    legs: legs.length,
    mode: cleanText(PROFILES[mode] ? mode : 'driving', 20),
  }];
}

const openrouteservice = Object.freeze({
  id: 'openrouteservice',
  name: 'OpenRouteService',
  needsKey: true,
  attribution: '© openrouteservice.org by HeiGIT © OpenStreetMap contributors',
  termsUrl: 'https://openrouteservice.org/terms-of-service/',
  modes: Object.freeze(Object.keys(PROFILES)),
  routeUrl,
  parseRoute,
  /** For "Test key": a short route in Heidelberg (OpenRouteService's own example), needs a valid key. */
  testUrl: (key) => routeUrl({ points: [[49.41461, 8.681495], [49.420318, 8.687872]], mode: 'driving' }, key)[0],
  keyPattern: /^[A-Za-z0-9_=-]{20,200}$/,
});

/** Throws when a routing adapter does not have the shape the geo service uses. */
function checkRoutingAdapter(a) {
  if (!a || typeof a !== 'object') throw new Error('routing adapter: not an object');
  for (const k of ['id', 'name', 'needsKey', 'attribution', 'modes', 'routeUrl', 'parseRoute']) if (!(k in a)) throw new Error(`routing adapter ${a.id || '?'}: missing ${k}`);
  if (typeof a.routeUrl !== 'function' || typeof a.parseRoute !== 'function') throw new Error(`routing adapter ${a.id}: routeUrl and parseRoute must be functions`);
  return a;
}

module.exports = { openrouteservice, checkRoutingAdapter, routeUrl, parseRoute, PROFILES, API };
