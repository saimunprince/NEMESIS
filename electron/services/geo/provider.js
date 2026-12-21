'use strict';
/**
 * The geo provider interface (docs/JARVIS_WORKSPACE_PLAN.md Phase E, docs/DECISIONS.md 0010).
 *
 * An adapter is a plain object. It never fetches by itself and never keeps the key: the geo
 * service (service.js) gives it the key, fetches what it asks for (main process only, with cache
 * and rate limit) and hands the answer back to it to read. That keeps every adapter testable
 * against recorded answers, and keeps the network rules in one place.
 *
 *   id, name                 'maptiler', 'MapTiler'
 *   needsKey                 true: nothing works until the user enters a key
 *   attribution              the text the provider requires on the map, always shown
 *   termsUrl                 where the user reads the provider's terms
 *   features                 { tiles, geocode, reverse, search, route }: what this adapter does
 *   styles                   [{ id, label }]: the map styles it offers, first is the default
 *   tileHost                 the host under jarvis-tiles:// (jarvis-tiles://<tileHost>/...)
 *   styleUrl(styleId)        the page's style URL (jarvis-tiles://..., no key in it) or ''
 *   upstreamUrl(path, query, key)   the provider URL for a jarvis-tiles path, or null (refused)
 *   rewriteJson(value, key)  a style / TileJSON answer with every provider URL turned into a
 *                            jarvis-tiles URL and the key taken out
 *   geocodeUrl(args, key) / parseGeocode(data)       place name → places
 *   reverseUrl(args, key)  / parseReverse(data)      point → places
 *   searchUrl(args, key)   / parseSearch(data)       text near a point → places
 *   routeUrl(args, key)    / parseRoute(data)        points → a route; routeUrl gives null when
 *                                                    the provider has no routing (not_supported)
 *
 * A place is { id, name, label, lat, lng, kind, bbox? } with text cut to size and control
 * characters removed: it comes from outside and is shown as text, never as HTML.
 */

const FEATURES = Object.freeze(['tiles', 'geocode', 'reverse', 'search', 'route']);
const REQUIRED = Object.freeze([
  'id', 'name', 'needsKey', 'attribution', 'features', 'styles', 'tileHost', 'styleUrl', 'upstreamUrl', 'rewriteJson',
  'geocodeUrl', 'parseGeocode', 'reverseUrl', 'parseReverse', 'searchUrl', 'parseSearch', 'routeUrl', 'parseRoute',
]);

/** Throws when `adapter` does not have the interface's shape (checked once, at start-up and in tests). */
function checkAdapter(adapter) {
  if (!adapter || typeof adapter !== 'object') throw new Error('geo adapter: not an object');
  for (const k of REQUIRED) if (!(k in adapter)) throw new Error(`geo adapter ${adapter.id || '?'}: missing ${k}`);
  for (const f of FEATURES) if (typeof adapter.features[f] !== 'boolean') throw new Error(`geo adapter ${adapter.id}: feature ${f} must be true or false`);
  if (!Array.isArray(adapter.styles) || !adapter.styles.length) throw new Error(`geo adapter ${adapter.id}: no styles`);
  if (!/^[a-z][a-z0-9-]{1,30}$/.test(adapter.tileHost)) throw new Error(`geo adapter ${adapter.id}: bad tileHost`);
  return adapter;
}

const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;

/** Outside text → one clean line of at most `max` characters. */
function cleanText(value, max = 200) {
  if (value === undefined || value === null) return '';
  return String(value).replace(CONTROL, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

const finite = (n) => typeof n === 'number' && Number.isFinite(n);
const validLat = (n) => finite(n) && n >= -90 && n <= 90;
const validLng = (n) => finite(n) && n >= -180 && n <= 180;

/** A place from loose parts, or null when its point is not a real point. */
function place({ id, name, label, lat, lng, kind, bbox }) {
  if (!validLat(lat) || !validLng(lng)) return null;
  const out = {
    id: cleanText(id, 120),
    name: cleanText(name, 120),
    label: cleanText(label || name, 300),
    lat: Math.round(lat * 1e6) / 1e6,
    lng: Math.round(lng * 1e6) / 1e6,
    kind: cleanText(kind, 40),
  };
  if (Array.isArray(bbox) && bbox.length === 4 && bbox.every(finite)) out.bbox = bbox.map((n) => Math.round(n * 1e6) / 1e6);
  return out;
}

module.exports = { FEATURES, REQUIRED, checkAdapter, cleanText, place, validLat, validLng };
