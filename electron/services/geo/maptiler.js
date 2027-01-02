'use strict';
/**
 * MapTiler adapter (the decisions record 0010: MapTiler first, with the user's own key).
 *
 * Endpoints used (all https://api.maptiler.com, the key as the `key` query parameter):
 *   maps/<style>/style.json and what it names (sprites, glyphs under fonts/, TileJSON and tiles
 *   under tiles/ and maps/) — served to the page through jarvis-tiles://maptiler/<same path>;
 *   geocoding/<query>.json             forward geocoding and search (search adds proximity);
 *   geocoding/<lng>,<lat>.json         reverse geocoding.
 * MapTiler has no routing service, so `route` is not offered (features.route = false): the panel
 * then draws a straight line and says so.
 *
 * Attribution: MapTiler's terms ask for "© MapTiler © OpenStreetMap contributors" on the map; the
 * styles carry it too and the panel always shows it.
 */
const { cleanText, place } = require('./provider');

const API = 'https://api.maptiler.com';
const TILE_HOST = 'maptiler';
const PAGE_BASE = `jarvis-tiles://${TILE_HOST}`;
const STYLES = Object.freeze([
  { id: 'streets-v2', label: 'Streets' },
  { id: 'outdoor-v2', label: 'Outdoor' },
  { id: 'hybrid', label: 'Satellite' },
  { id: 'basic-v2-dark', label: 'Dark' },
]);
const STYLE_IDS = new Set(STYLES.map((s) => s.id));
// Paths the page may ask for: the first part names the kind, every part is plain characters.
const TOP = new Set(['maps', 'tiles', 'fonts', 'sprites', 'resources', 'data']);
const SEGMENT = /^[A-Za-z0-9._,%@~+-]{1,160}$/;
const MAX_QUERY = 200;

function keyed(url, key) {
  const u = new URL(url);
  u.searchParams.set('key', key);
  return u.href;
}

/** `jarvis-tiles://maptiler<path>?<query>` → the MapTiler URL with the key, or null when refused. */
function upstreamUrl(pathname, search, key) {
  const parts = String(pathname || '').split('/').filter(Boolean);
  if (parts.length < 2 || parts.length > 8 || !TOP.has(parts[0])) return null;
  if (parts.some((p) => !SEGMENT.test(p) || p === '.' || p === '..' || /%2f|%5c|%2e%2e/i.test(p))) return null;
  const u = new URL(`${API}/${parts.join('/')}`);
  const q = new URLSearchParams(String(search || '').replace(/^\?/, ''));
  for (const [k, v] of q) if (k !== 'key' && k.length <= 40 && v.length <= 400) u.searchParams.append(k, v);
  u.searchParams.set('key', key);
  return u.href;
}

/** A MapTiler URL → the page's jarvis-tiles URL with no key; other strings unchanged. */
function pageUrl(text) {
  if (typeof text !== 'string' || !text.startsWith(`${API}/`)) return text;
  // Templates such as {z}/{x}/{y} and {fontstack}/{range} must survive: rewrite the text, not a parsed URL.
  const [base, query = ''] = text.slice(API.length).split('?');
  const rest = query.split('&').filter((p) => p && !/^key=/i.test(p)).join('&');
  return `${PAGE_BASE}${base}${rest ? `?${rest}` : ''}`;
}

/** Every string in a style / TileJSON answer that points at MapTiler is turned into a jarvis-tiles URL. */
function rewriteJson(value, key) {
  const walk = (v, depth) => {
    if (depth > 12) return v;
    if (typeof v === 'string') {
      let s = pageUrl(v);
      if (key && typeof s === 'string' && s.includes(key)) s = s.split(key).join('');
      return s;
    }
    if (Array.isArray(v)) return v.map((x) => walk(x, depth + 1));
    if (v && typeof v === 'object') {
      const out = {};
      for (const [k, x] of Object.entries(v)) {
        if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
        out[k] = walk(x, depth + 1);
      }
      return out;
    }
    return v;
  };
  return walk(value, 0);
}

const lang = (l) => (typeof l === 'string' && /^[a-z]{2}$/.test(l) ? l : '');
const q = (s) => encodeURIComponent(String(s || '').slice(0, MAX_QUERY)).replace(/%2F/gi, ' ');

function geocodeUrl({ query, limit = 5, language, proximity } = {}, key) {
  const u = new URL(`${API}/geocoding/${q(query)}.json`);
  u.searchParams.set('limit', String(Math.max(1, Math.min(10, limit | 0 || 5))));
  if (lang(language)) u.searchParams.set('language', lang(language));
  if (proximity) u.searchParams.set('proximity', `${proximity.lng},${proximity.lat}`);
  return keyed(u.href, key);
}

function searchUrl({ query, limit = 8, language, near, bbox } = {}, key) {
  const u = new URL(`${API}/geocoding/${q(query)}.json`);
  u.searchParams.set('limit', String(Math.max(1, Math.min(10, limit | 0 || 8))));
  if (lang(language)) u.searchParams.set('language', lang(language));
  if (near) u.searchParams.set('proximity', `${near.lng},${near.lat}`);
  if (Array.isArray(bbox) && bbox.length === 4) u.searchParams.set('bbox', bbox.join(','));
  return keyed(u.href, key);
}

function reverseUrl({ lat, lng, language } = {}, key) {
  const u = new URL(`${API}/geocoding/${Number(lng)},${Number(lat)}.json`);
  u.searchParams.set('limit', '1');
  if (lang(language)) u.searchParams.set('language', lang(language));
  return keyed(u.href, key);
}

/** A GeoJSON FeatureCollection (MapTiler Geocoding API) → places. */
function parseFeatures(data) {
  const feats = data && Array.isArray(data.features) ? data.features.slice(0, 10) : [];
  const out = [];
  for (const f of feats) {
    const center = Array.isArray(f?.center) ? f.center : f?.geometry?.type === 'Point' ? f.geometry.coordinates : null;
    if (!Array.isArray(center)) continue;
    const p = place({
      id: f.id,
      name: f.text || f.place_name,
      label: f.place_name || f.text,
      lng: Number(center[0]),
      lat: Number(center[1]),
      kind: Array.isArray(f.place_type) ? f.place_type[0] : '',
      bbox: f.bbox,
    });
    if (p) out.push(p);
  }
  return out;
}

const maptiler = Object.freeze({
  id: 'maptiler',
  name: 'MapTiler',
  needsKey: true,
  attribution: '© MapTiler © OpenStreetMap contributors',
  termsUrl: 'https://www.maptiler.com/copyright/',
  features: Object.freeze({ tiles: true, geocode: true, reverse: true, search: true, route: false }),
  styles: STYLES,
  tileHost: TILE_HOST,
  styleUrl: (styleId) => (STYLE_IDS.has(styleId) ? `${PAGE_BASE}/maps/${styleId}/style.json` : ''),
  upstreamUrl,
  rewriteJson,
  geocodeUrl,
  parseGeocode: parseFeatures,
  reverseUrl,
  parseReverse: parseFeatures,
  searchUrl,
  parseSearch: parseFeatures,
  routeUrl: () => null,
  parseRoute: () => null,
  /** For "Test key": a small answer that needs a valid key. */
  testUrl: (key) => keyed(`${API}/maps/streets-v2/style.json`, key),
  keyPattern: /^[A-Za-z0-9_-]{8,128}$/,
  cleanText,
});

module.exports = { maptiler, upstreamUrl, rewriteJson, pageUrl, API, STYLES };
