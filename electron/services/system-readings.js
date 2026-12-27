'use strict';
/**
 * Readings for the cockpit panels (IPC `system:readings` and `system:drives`). Nothing here runs
 * on its own timer: a reading is taken when the page asks, and the page asks only while a panel
 * is shown (src/renderer/services/systemReadings.ts).
 *
 *   readings()  cpu      total and one number per logical core: difference of `os.cpus()` times
 *                        between two calls (null on the first call). Its own state, so the home
 *                        screen's `system:metrics` calls do not shorten the interval.
 *               memory   `os.totalmem()` / `os.freemem()`
 *               gpu      system-metrics.js's cached adapter reading (name, load, temperature);
 *                        nothing is probed twice
 *               network  online or not, and the down/up rate from the platform layer's byte
 *                        counters. The counters are read in the background, at most every
 *                        `everyMs` of the source, so a call never waits for them; the rate is
 *                        null until two reads are in, after a pause, and when a counter went back.
 *   drives()    the platform layer's volume list, each sized with `fs.statfs`; cached for
 *               DRIVES_TTL_MS. A volume that does not answer is left out, and one that hung is
 *               not asked again for SLOW_MOUNT_SKIP_MS.
 *
 * What cannot be measured is null. Pure apart from the injected sources.
 */

const { cpuTimes, cpuPercent } = require('./system-metrics');

const DRIVES_TTL_MS = 30_000;
const STATFS_TIMEOUT_MS = 2_000;
const SLOW_MOUNT_SKIP_MS = 10 * 60_000;
const MAX_DRIVES = 16;
const NAME_MAX = 80;

const finite = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const text = (v, max) => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);

/**
 * @param {object} deps
 * @param {object} deps.os                         `os` (cpus, totalmem, freemem)
 * @param {() => object|null} [deps.gpu]           system-metrics.js `gpuReading`
 * @param {() => boolean} [deps.online]            Electron `net.isOnline`
 * @param {object|null} [deps.network]             platform `networkCounters()`
 * @param {object} [deps.volumes]                  platform `volumes()`
 * @param {(path: string) => Promise<object>} [deps.statfs]
 * @param {() => number} [deps.now]
 */
function createSystemReadings(deps = {}) {
  const os = deps.os;
  const now = deps.now || Date.now;
  const source = deps.network && typeof deps.network.read === 'function' ? deps.network : null;
  const everyMs = source ? Math.max(250, Number(source.everyMs) || 1000) : 0;

  let lastCores = null;
  function cpu() {
    const cpus = (() => { try { return os.cpus(); } catch { return []; } })();
    const list = Array.isArray(cpus) ? cpus : [];
    const cores = list.map((c) => cpuTimes([c]));
    const before = lastCores;
    lastCores = cores;
    if (!before || before.length !== cores.length || !cores.length) return { percent: null, cores: null };
    const sum = (rows) => rows.reduce((a, r) => ({ idle: a.idle + r.idle, total: a.total + r.total }), { idle: 0, total: 0 });
    return { percent: cpuPercent(sum(before), sum(cores)), cores: cores.map((c, i) => cpuPercent(before[i], c)) };
  }

  let net = { askedAt: -Infinity, pending: false, last: null, rateAt: -Infinity, down: null, up: null };
  function network() {
    if (!source) return { down: null, up: null };
    const t = now();
    if (!net.pending && t - net.askedAt >= everyMs) {
      net.pending = true;
      net.askedAt = t;
      Promise.resolve().then(() => source.read())
        .then((c) => {
          const at = now();
          const rx = finite(c && c.rxBytes);
          const tx = finite(c && c.txBytes);
          const prev = net.last;
          net.last = rx == null || tx == null ? null : { at, rx, tx };
          net.down = null;
          net.up = null;
          net.rateAt = at;
          // A long gap is not "now"; a counter that went back was reset or wrapped: no number for that step.
          if (!net.last || !prev || !(at > prev.at) || at - prev.at > everyMs * 4 || rx < prev.rx || tx < prev.tx) return;
          const seconds = (at - prev.at) / 1000;
          net.down = Math.round((rx - prev.rx) / seconds);
          net.up = Math.round((tx - prev.tx) / seconds);
        })
        .catch(() => { net.last = null; net.down = null; net.up = null; })
        .finally(() => { net.pending = false; });
    }
    if (t - net.rateAt > everyMs * 4) return { down: null, up: null };
    return { down: net.down, up: net.up };
  }

  function readings() {
    const total = finite(os.totalmem());
    const free = finite(os.freemem());
    let gpu = null;
    try { gpu = typeof deps.gpu === 'function' ? deps.gpu() : null; } catch { gpu = null; }
    let online = null;
    try { online = typeof deps.online === 'function' ? Boolean(deps.online()) : null; } catch { online = null; }
    const rate = network();
    return {
      ok: true,
      at: now(),
      cpu: cpu(),
      memory: total && free != null ? { totalBytes: total, usedBytes: Math.max(0, total - free) } : null,
      gpu: gpu ? { name: text(gpu.name, NAME_MAX), percent: finite(gpu.percent), temperatureC: finite(gpu.temperatureC) } : null,
      network: { online, downBytesPerSec: rate.down, upBytesPerSec: rate.up },
    };
  }

  const slow = new Map(); // mount -> when its statfs last hung
  async function size(volume) {
    const mount = String(volume && volume.mount || '');
    if (!mount || (slow.has(mount) && now() - slow.get(mount) < SLOW_MOUNT_SKIP_MS)) return null;
    let timer;
    const hung = Symbol('hung');
    try {
      const s = await Promise.race([
        deps.statfs(mount),
        new Promise((resolve) => { timer = setTimeout(() => resolve(hung), STATFS_TIMEOUT_MS); timer.unref?.(); }),
      ]);
      if (s === hung) { slow.set(mount, now()); return null; }
      const totalBytes = Number(s.bsize) * Number(s.blocks);
      const freeBytes = Number(s.bsize) * Number(s.bavail);
      if (!(totalBytes > 0) || !(freeBytes >= 0)) return null;
      return { name: text(volume.name, NAME_MAX) || mount.slice(0, NAME_MAX), mount, totalBytes, freeBytes: Math.min(freeBytes, totalBytes) };
    } catch {
      return null; // no such drive letter, an empty card reader, no permission
    } finally {
      clearTimeout(timer);
    }
  }

  let cache = { at: -Infinity, value: null, pending: null };
  function drives() {
    if (cache.value && now() - cache.at < DRIVES_TTL_MS) return Promise.resolve(cache.value);
    if (cache.pending) return cache.pending;
    cache.pending = (async () => {
      try {
        if (!deps.volumes || typeof deps.volumes.list !== 'function' || typeof deps.statfs !== 'function') return { ok: false, code: 'unavailable' };
        const list = await deps.volumes.list();
        const sized = (await Promise.all((Array.isArray(list) ? list : []).map(size))).filter(Boolean).slice(0, MAX_DRIVES);
        const value = { ok: true, at: now(), drives: sized };
        cache = { at: value.at, value, pending: null };
        return value;
      } catch {
        return { ok: false, code: 'unavailable' };
      } finally {
        cache.pending = null;
      }
    })();
    return cache.pending;
  }

  return { readings, drives };
}

module.exports = { createSystemReadings, DRIVES_TTL_MS, STATFS_TIMEOUT_MS, SLOW_MOUNT_SKIP_MS };
