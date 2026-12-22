'use strict';
/**
 * Geo cache (docs/JARVIS_WORKSPACE_PLAN.md Phase E): an in-memory LRU with a time limit per entry
 * and a byte cap for the whole cache, so map tiles and answers are not fetched twice and the cache
 * never grows past its cap (Phase H names the tile cache size as a limit).
 *
 * Memory only: nothing the provider sent is written to disk.
 */

/**
 * @param {object} [o]
 * @param {number} [o.maxBytes]    total size cap (default 64 MB)
 * @param {number} [o.maxEntries]  entry cap (default 5000)
 * @param {() => number} [o.now]
 */
function createGeoCache({ maxBytes = 64 * 1024 * 1024, maxEntries = 5000, now = () => Date.now() } = {}) {
  const map = new Map(); // key -> { value, bytes, expires }
  let bytes = 0;
  let hits = 0;
  let misses = 0;

  const sizeOf = (value) => {
    if (value && typeof value.bytes === 'number') return value.bytes;
    if (Buffer.isBuffer(value)) return value.length;
    if (value && Buffer.isBuffer(value.body)) return value.body.length + 200;
    try { return Buffer.byteLength(JSON.stringify(value) || '', 'utf8'); } catch { return 1024; }
  };

  function drop(key) {
    const e = map.get(key);
    if (!e) return;
    bytes -= e.bytes;
    map.delete(key);
  }

  function get(key) {
    const e = map.get(key);
    if (!e) { misses += 1; return undefined; }
    if (e.expires <= now()) { drop(key); misses += 1; return undefined; }
    // Most recently used goes to the end.
    map.delete(key);
    map.set(key, e);
    hits += 1;
    return e.value;
  }

  function set(key, value, ttlMs) {
    const size = sizeOf(value);
    if (size > maxBytes / 4) return false; // one huge answer never empties the cache
    drop(key);
    map.set(key, { value, bytes: size, expires: now() + Math.max(1, ttlMs) });
    bytes += size;
    while ((bytes > maxBytes || map.size > maxEntries) && map.size) drop(map.keys().next().value);
    return true;
  }

  function clear() { map.clear(); bytes = 0; }

  return { get, set, clear, stats: () => ({ entries: map.size, bytes, maxBytes, hits, misses }) };
}

module.exports = { createGeoCache };
