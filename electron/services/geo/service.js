'use strict';
/**
 * Geo service (docs/JARVIS_WORKSPACE_PLAN.md Phase E, docs/DECISIONS.md 0010), main process only.
 *
 *   - The provider and its key are the user's: chosen and typed in Settings → Map provider, kept
 *     in the OS-encrypted key store (`geo.json`, key-store.js). There is no bundled key, and no
 *     silent use of the public OpenStreetMap tile servers or Nominatim.
 *   - The key never reaches the page. Tiles, styles, sprites and glyphs reach MapLibre through
 *     jarvis-tiles:// (tile(), served by main.js); geocode, reverse geocode and search are IPC
 *     calls (geo-handlers.js). Every answer that names provider URLs is rewritten first.
 *   - All network calls go through safe-fetch (https, public addresses, size cap, time-out), a
 *     memory cache and a rate limit.
 *   - Without a provider or key, and while Local-only mode is on, every call answers
 *     { ok:false, code:'not_configured', reason } and status() says why, so the panel shows a
 *     "not configured" state instead of a blank map.
 */
const path = require('path');
const { saveObject } = require('../durable-save');
const { checkAdapter, validLat, validLng } = require('./provider');
const { maptiler } = require('./maptiler');
const { createGeoCache } = require('./cache');
const { createRateLimiter } = require('./rate-limit');

const FILE = 'geo.json';
const PROVIDERS = Object.freeze({ maptiler: checkAdapter(maptiler) });
const TTL = { tile: 24 * 3600 * 1000, json: 3600 * 1000, answer: 10 * 60 * 1000 };
const MAX_TILE_BYTES = 4 * 1024 * 1024;
const MAX_JSON_BYTES = 2 * 1024 * 1024;

const MESSAGES = {
  no_provider: 'No map provider is chosen. Choose one in Settings → Map provider.',
  no_key: 'The map provider needs your key. Enter it in Settings → Map provider.',
  local_only: 'Local-only mode is on, so the map provider on the internet is not contacted.',
  locked: 'Unlock Jarvis to use the map.',
};

function defaultFetch() {
  const { safeFetch } = require('../safe-fetch');
  return (url, { raw = false } = {}) => safeFetch({ url, method: 'GET', headers: { accept: raw ? '*/*' : 'application/json' } }, { raw, maxBytes: raw ? MAX_TILE_BYTES : MAX_JSON_BYTES, timeoutMs: 15000, maxRedirects: 2 });
}

/**
 * @param {object} o
 * @param {string} o.userDataDir
 * @param {object} o.keyStore            key-store.js (readObject / writeObject[Durable] / encryptionAvailable)
 * @param {{ enabled: () => boolean }} [o.localOnly]   services/local-only.js
 * @param {(url: string, opts: { raw?: boolean }) => Promise<object>} [o.fetchImpl]  safe-fetch shaped
 * @param {() => boolean} [o.isLocked]
 * @param {() => number} [o.now]
 */
function createGeoService({ userDataDir, keyStore, localOnly = require('../local-only'), fetchImpl, isLocked = () => false, now = () => Date.now(), providers = PROVIDERS, log = console } = {}) {
  if (!keyStore) throw new Error('geo: keyStore is required');
  const file = userDataDir ? path.join(String(userDataDir), FILE) : FILE;
  const fetcher = fetchImpl || defaultFetch();
  const cache = createGeoCache({ now });
  const limits = {
    tile: createRateLimiter({ perSecond: 60, burst: 150, now }),
    api: createRateLimiter({ perSecond: 4, burst: 8, now }),
  };
  const counts = { requests: 0, failed: 0, refused: 0 };
  const listeners = new Set();
  const warn = (msg) => { try { (log.warn || log.log).call(log, `[Geo] ${msg}`); } catch { /* no log */ } };
  const emit = (event) => { for (const fn of [...listeners]) { try { fn(event); } catch { /* listener gone */ } } };

  function load() {
    try {
      const rec = keyStore.readObject(file);
      return rec && typeof rec === 'object' ? rec : {};
    } catch { return {}; }
  }
  const locked = () => { try { return Boolean(isLocked()); } catch { return true; } };
  const localOn = () => { try { return Boolean(localOnly && localOnly.enabled && localOnly.enabled()); } catch { return false; } };

  /** The usable provider and key, or the reason there is none. */
  function active() {
    const rec = load();
    const adapter = providers[rec.provider] || null;
    if (!adapter) return { reason: 'no_provider' };
    const key = typeof rec.key === 'string' ? rec.key : '';
    if (adapter.needsKey && !key) return { reason: 'no_key', adapter };
    if (localOn()) return { reason: 'local_only', adapter };
    return { adapter, key };
  }

  const notConfigured = (reason) => ({ ok: false, code: 'not_configured', reason, message: MESSAGES[reason] || MESSAGES.no_provider });

  function status() {
    const rec = load();
    const a = active();
    let secure = true;
    try { secure = keyStore.encryptionAvailable ? Boolean(keyStore.encryptionAvailable()) : true; } catch { secure = false; }
    const adapter = providers[rec.provider] || null;
    return {
      ok: true,
      locked: locked(),
      secure,
      configured: !a.reason,
      reason: a.reason || '',
      localOnly: localOn(),
      provider: adapter ? adapter.id : '',
      hasKey: Boolean(rec.key),
      providers: Object.values(providers).map((p) => ({ id: p.id, name: p.name, needsKey: p.needsKey, features: { ...p.features }, termsUrl: p.termsUrl || '' })),
      features: adapter ? { ...adapter.features } : { tiles: false, geocode: false, reverse: false, search: false, route: false },
      styles: adapter ? adapter.styles.map((s) => ({ id: s.id, label: s.label, url: adapter.styleUrl(s.id) })) : [],
      attribution: adapter ? adapter.attribution : '',
    };
  }

  /** Settings: choose a provider and (optionally) a new key. An empty provider turns the map off. */
  async function setProvider({ provider, key } = {}) {
    if (locked()) return { ok: false, code: 'locked', message: MESSAGES.locked };
    const rec = load();
    if (provider === '' || provider === 'none') {
      const out = await saveObject(keyStore, file, { provider: '', key: '', updatedAt: now() }, { ifUnreadable: 'replace' });
      if (!out.ok) return out;
      cache.clear();
      emit({ type: 'changed' });
      return status();
    }
    const adapter = providers[provider];
    if (!adapter) return { ok: false, code: 'bad_request', message: 'Unknown map provider.' };
    let nextKey = rec.provider === provider && typeof rec.key === 'string' ? rec.key : '';
    if (typeof key === 'string' && key.trim()) {
      const k = key.trim();
      if (adapter.keyPattern && !adapter.keyPattern.test(k)) return { ok: false, code: 'bad_key', message: 'That does not look like a key for this provider.' };
      nextKey = k;
    }
    const out = await saveObject(keyStore, file, { provider, key: nextKey, updatedAt: now() }, { ifUnreadable: typeof key === 'string' && key.trim() ? 'replace' : 'refuse' });
    if (!out.ok) return out;
    cache.clear();
    emit({ type: 'changed' });
    return status();
  }

  async function forget() {
    if (locked()) return { ok: false, code: 'locked', message: MESSAGES.locked };
    const out = await saveObject(keyStore, file, { provider: '', key: '', updatedAt: now() }, { ifUnreadable: 'replace' });
    if (!out.ok) return out;
    cache.clear();
    emit({ type: 'changed' });
    return status();
  }

  // ── network ──────────────────────────────────────────────────────────────

  /** GET through safe-fetch: { ok, status, data, headers } or { ok:false, code, status? }. */
  async function get(url, { raw = false } = {}) {
    counts.requests += 1;
    let res;
    try { res = await fetcher(url, { raw }); } catch (err) { res = { error: String(err && err.message ? err.message : err), code: err && err.code }; }
    if (res && res.success) return { ok: true, status: res.status, data: res.data, headers: res.headers || {} };
    counts.failed += 1;
    const st = res && res.status;
    if (st === 401 || st === 403) return { ok: false, code: 'key_rejected', status: st, message: 'The map provider refused the key.' };
    if (st === 429) return { ok: false, code: 'provider_limit', status: st, message: 'The map provider says the limit for this key is reached.' };
    if (st === 404) return { ok: false, code: 'not_found', status: st };
    if (res && res.code === 'local_only_refused') return notConfigured('local_only');
    return { ok: false, code: 'network', status: st || 0, message: 'The map provider could not be reached.' };
  }

  /** One provider question (geocode / reverse / search / route), cached and rate limited. */
  async function ask(kind, args) {
    if (locked()) return { ok: false, code: 'locked', message: MESSAGES.locked };
    const a = active();
    if (a.reason) return notConfigured(a.reason);
    const { adapter, key } = a;
    if (!adapter.features[kind]) return { ok: false, code: 'not_supported', message: `${adapter.name} does not offer this.` };
    const url = adapter[`${kind}Url`](args, key);
    if (!url) return { ok: false, code: 'not_supported', message: `${adapter.name} does not offer this.` };
    const cacheKey = `${adapter.id}:${kind}:${url.replace(/([?&])key=[^&]*/g, '$1')}`;
    const hit = cache.get(cacheKey);
    if (hit) return { ...hit, cached: true };
    if (!limits.api.take()) { counts.refused += 1; return { ok: false, code: 'rate_limited', message: 'Too many map searches at once. Try again in a moment.' }; }
    const res = await get(url);
    if (!res.ok) return res;
    const parse = adapter[`parse${kind[0].toUpperCase()}${kind.slice(1)}`];
    let results;
    try { results = parse(res.data); } catch (err) { warn(`${kind} answer could not be read: ${err && err.message}`); return { ok: false, code: 'bad_answer', message: 'The map provider sent an answer that could not be read.' }; }
    const out = { ok: true, provider: adapter.id, attribution: adapter.attribution, untrusted: true, results: results || [] };
    cache.set(cacheKey, out, TTL.answer);
    return out;
  }

  const geocode = (args) => ask('geocode', args);
  const search = (args) => ask('search', args);
  const route = (args) => ask('route', args);
  function reverse(args = {}) {
    if (!validLat(args.lat) || !validLng(args.lng)) return Promise.resolve({ ok: false, code: 'bad_request', message: 'Not a point on the map.' });
    return ask('reverse', args);
  }

  /** A key check for Settings: one small request that needs a valid key. */
  async function test() {
    if (locked()) return { ok: false, code: 'locked', message: MESSAGES.locked };
    const a = active();
    if (a.reason) return notConfigured(a.reason);
    if (typeof a.adapter.testUrl !== 'function') return { ok: true, provider: a.adapter.id };
    const res = await get(a.adapter.testUrl(a.key));
    return res.ok ? { ok: true, provider: a.adapter.id } : res;
  }

  /**
   * jarvis-tiles://<tileHost>/<path>?<query> → { status, headers, body } for main.js's protocol
   * handler. The key is added here and taken out of every JSON answer.
   */
  async function tile(rawUrl) {
    const fail = (status, text) => ({ status, headers: { 'content-type': 'text/plain; charset=utf-8', 'access-control-allow-origin': '*' }, body: Buffer.from(text) });
    let u;
    try { u = new URL(String(rawUrl)); } catch { return fail(400, 'bad url'); }
    if (u.protocol !== 'jarvis-tiles:') return fail(400, 'bad scheme');
    if (locked()) return fail(403, MESSAGES.locked);
    const a = active();
    if (a.reason) return fail(503, MESSAGES[a.reason] || 'not configured');
    const { adapter, key } = a;
    if (u.hostname !== adapter.tileHost) return fail(404, 'unknown provider');
    const upstream = adapter.upstreamUrl(u.pathname, u.search, key);
    if (!upstream) return fail(404, 'not served');
    const cacheKey = `${adapter.id}:tile:${u.pathname}${u.search}`;
    const hit = cache.get(cacheKey);
    if (hit) return hit;
    if (!limits.tile.take()) { counts.refused += 1; return fail(429, 'slow down'); }
    const res = await get(upstream, { raw: true });
    if (!res.ok) return fail(res.status || (res.code === 'not_configured' ? 503 : 502), res.code);
    let body = Buffer.isBuffer(res.data) ? res.data : Buffer.from(res.data || '');
    let type = String(res.headers['content-type'] || 'application/octet-stream');
    const isJson = /json/i.test(type) || /\.json$/i.test(u.pathname);
    if (isJson) {
      try {
        const text = JSON.stringify(adapter.rewriteJson(JSON.parse(body.toString('utf8')), key));
        body = Buffer.from(text, 'utf8');
        type = 'application/json; charset=utf-8';
      } catch {
        return fail(502, 'bad answer');
      }
    }
    // A last guard: the key never leaves in a body that could be read as text.
    if (isJson && key && body.includes(key)) return fail(502, 'refused');
    const headers = { 'content-type': type, 'access-control-allow-origin': '*', 'cache-control': 'max-age=3600' };
    if (res.headers['content-encoding'] === undefined && /pbf|x-protobuf/i.test(type)) headers['content-type'] = 'application/x-protobuf';
    const out = { status: 200, headers, body };
    cache.set(cacheKey, { ...out, bytes: body.length + 200 }, isJson ? TTL.json : TTL.tile);
    return out;
  }

  // Local-only mode turning on or off changes what the panel may show.
  let offLocal = () => {};
  try { if (localOnly && typeof localOnly.onChange === 'function') offLocal = localOnly.onChange(() => { cache.clear(); emit({ type: 'changed' }); }) || (() => {}); } catch { /* no hook */ }

  return {
    status, setProvider, forget, test, geocode, reverse, search, route, tile,
    on: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
    stats: () => ({ ...counts, cache: cache.stats(), tileLimit: limits.tile.stats(), apiLimit: limits.api.stats() }),
    stop: () => { offLocal(); listeners.clear(); cache.clear(); },
  };
}

module.exports = { createGeoService, PROVIDERS, FILE, MESSAGES };
