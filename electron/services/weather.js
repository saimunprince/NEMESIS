'use strict';
// Written from docs/cleanroom/pilot.md (clean-room, 23 Dec 2026).
//
// City-level hourly forecast from the Norwegian Meteorological Institute's public API.
// Their terms: say who is calling, do not call again before the Expires time, revalidate with
// the previous Last-Modified, and keep coordinates short. This module keeps all four.

const MET_ORIGIN = 'https://api.met.no';
const ENDPOINT = `${MET_ORIGIN}/weatherapi/locationforecast/2.0/compact`;
const USER_AGENT = 'JarvisAI/3 (+https://jarvis.local)';

const MIN = 60000;
const LIMITS = Object.freeze({
  requestMs: 15000,
  lifetimeDefault: 30 * MIN,
  lifetimeFloor: 10 * MIN,
  lifetimeCeiling: 180 * MIN,
  pauseShort: 5 * MIN,
  pauseLong: 30 * MIN,
  points: 36,
  places: 8,
  symbolChars: 40,
  errorChars: 160,
});

// Output field -> name inside MET's `instant.details` block (temperature is handled apart).
const INSTANT_FIELDS = [
  ['rh', 'relative_humidity'],
  ['wind', 'wind_speed'],
  ['dir', 'wind_from_direction'],
  ['cloud', 'cloud_area_fraction'],
];

const num = (x) => ((typeof x === 'number' && Number.isFinite(x)) ? x : null);

/** Rounded { lat, lon } (2 decimals) or null when either is unusable or out of range. */
function cleanCoords(lat, lon) {
  const pair = [Number(lat), Number(lon)];
  if (!pair.every(Number.isFinite)) return null;
  const [y, x] = pair;
  if (Math.abs(y) > 90 || Math.abs(x) > 180) return null;
  return { lat: Math.round(y * 100) / 100, lon: Math.round(x * 100) / 100 };
}

function pointFrom(row) {
  const when = Date.parse(row?.time);
  const now = row?.data?.instant?.details;
  if (!Number.isFinite(when) || !now) return null;
  const temp = num(now.air_temperature);
  if (temp === null) return null;

  const oneHour = row.data.next_1_hours;
  const sixHours = row.data.next_6_hours;
  const point = { t: when, temp };
  for (const [out, src] of INSTANT_FIELDS) point[out] = num(now[src]);
  const symbol = oneHour?.summary?.symbol_code ?? sixHours?.summary?.symbol_code ?? '';
  point.sym = String(symbol).slice(0, LIMITS.symbolChars);
  point.p1 = num(oneHour?.details?.precipitation_amount);
  point.p6 = num(sixHours?.details?.precipitation_amount);
  return point;
}

/** MET body -> { updatedAt, series } with at most 36 points, or null when nothing is usable. */
function shapeForecast(json) {
  const rows = json?.properties?.timeseries;
  if (!Array.isArray(rows)) return null;
  const series = [];
  for (let i = 0; i < rows.length && series.length < LIMITS.points; i += 1) {
    const p = pointFrom(rows[i]);
    if (p) series.push(p);
  }
  if (!series.length) return null;
  const stamp = Date.parse(json.properties.meta?.updated_at);
  return { updatedAt: Number.isFinite(stamp) ? stamp : null, series };
}

function readHeader(res, name) {
  return typeof res?.headers?.get === 'function' ? res.headers.get(name) : null;
}

// How long a fresh answer may be served from memory, from MET's Expires header.
function freshFor(res, startedAt) {
  const until = Date.parse(readHeader(res, 'expires') || '');
  if (Number.isNaN(until)) return LIMITS.lifetimeDefault;
  return Math.max(LIMITS.lifetimeFloor, Math.min(LIMITS.lifetimeCeiling, until - startedAt));
}

function classifyThrow(err) {
  return ['TimeoutError', 'AbortError'].includes(err?.name) ? 'timeout' : 'network';
}

function createWeather({ fetchImpl, now = Date.now, logger } = {}) {
  if (typeof fetchImpl !== 'function') throw new TypeError('weather: a fetch function is required');

  const book = new Map(); // "lat,lon" -> place record; insertion order is write order
  const inflight = new Map();

  function note(text) {
    try { logger?.warn?.(text); } catch { /* logging is best effort */ }
  }

  function store(key, rec) {
    book.delete(key);
    book.set(key, rec);
    if (book.size > LIMITS.places) book.delete(book.keys().next().value);
    return rec;
  }

  const answer = (rec, extra) => ({
    ok: true,
    updatedAt: rec.forecast.updatedAt,
    fetchedAt: rec.fetchedAt,
    expires: rec.expires,
    series: rec.forecast.series,
    ...extra,
  });

  async function revalidate(key, where) {
    const prior = book.get(key);
    const startedAt = now();

    const giveUp = (reason, pauseMs) => {
      note(`[Weather] ${reason}`);
      const retryAt = startedAt + pauseMs;
      if (prior?.forecast) {
        store(key, { ...prior, retryAt });
        return answer(prior, { stale: true, error: reason });
      }
      store(key, { forecast: null, fetchedAt: 0, expires: 0, lastModified: '', retryAt });
      return { ok: false, error: reason, retryAt };
    };

    const ask = new URL(ENDPOINT);
    ask.searchParams.set('lat', String(where.lat));
    ask.searchParams.set('lon', String(where.lon));
    const headers = { Accept: 'application/json', 'User-Agent': USER_AGENT };
    if (prior?.lastModified) headers['If-Modified-Since'] = prior.lastModified;

    let res;
    try {
      res = await fetchImpl(ask.toString(), { method: 'GET', headers, signal: AbortSignal.timeout(LIMITS.requestMs) });
    } catch (err) {
      return giveUp(classifyThrow(err), LIMITS.pauseShort);
    }

    const code = res.status;
    if (code === 304 && prior?.forecast) {
      const kept = store(key, { ...prior, expires: startedAt + freshFor(res, startedAt), retryAt: 0 });
      return answer(kept, { cached: false });
    }
    if (code < 200 || code > 299) {
      return giveUp(`http_${code}`, code === 403 || code === 429 ? LIMITS.pauseLong : LIMITS.pauseShort);
    }

    let forecast;
    try { forecast = shapeForecast(await res.json()); } catch { forecast = null; }
    if (!forecast) return giveUp('bad_data', LIMITS.pauseShort);

    const fresh = store(key, {
      forecast,
      fetchedAt: startedAt,
      expires: startedAt + freshFor(res, startedAt),
      lastModified: String(readHeader(res, 'last-modified') || ''),
      retryAt: 0,
    });
    return answer(fresh, { cached: false });
  }

  async function get(lat, lon) {
    const where = cleanCoords(lat, lon);
    if (!where) return { ok: false, error: 'bad_coords' };
    const key = `${where.lat},${where.lon}`;
    const at = now();
    const rec = book.get(key);
    if (rec?.forecast && rec.expires > at) return answer(rec, { cached: true });
    if (rec && rec.retryAt > at) {
      return rec.forecast ? answer(rec, { stale: true }) : { ok: false, error: 'retry_later', retryAt: rec.retryAt };
    }
    let job = inflight.get(key);
    if (!job) {
      job = revalidate(key, where)
        .catch((err) => ({ ok: false, error: String(err?.message ?? err).slice(0, LIMITS.errorChars) }))
        .finally(() => inflight.delete(key));
      inflight.set(key, job);
    }
    return job;
  }

  return { get };
}

module.exports = {
  ENDPOINT,
  USER_AGENT,
  cleanCoords,
  createWeather,
  shapeForecast,
};
