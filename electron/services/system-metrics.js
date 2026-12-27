'use strict';
/**
 * System metrics for the command centre (IPC `system:metrics`): what this PC is doing right now.
 *
 * Every number is measured here, cheaply and without starting a helper process:
 *   cpu      difference of `os.cpus()` times between two samples (null until there are two)
 *   memory   `os.totalmem()` / `os.freemem()`
 *   disk     `fs.statfs` of the drive that holds the user's home folder
 *   app      Electron's own `app.getAppMetrics()`: the Jarvis app's processes only (the Python
 *            engines are separate processes and are not counted)
 *   battery  an injected async probe (systeminformation), cached for BATTERY_TTL_MS; it runs in
 *            the background, so the first sample has `battery: null` and later ones the value
 *   gpu      an injected async probe (systeminformation `graphics()`): the adapter's name, and its
 *            load only where the driver reports one (NVIDIA). The probe starts a helper process
 *            (about 1 s on Windows), so it runs once in the background; it is repeated every
 *            GPU_TTL_MS only on a PC whose driver did report a load
 *   network  online or not, as Chromium reports it
 *   activeApp  the focused app's name from the awareness service (never a window title, and
 *              nothing for a private window)
 *
 * What cannot be measured this way is `null`, and the page shows "Unavailable" for it. Network
 * throughput is not read here (the cockpit panels get it from services/system-readings.js, only
 * while they are shown): the first source tried (systeminformation `networkStats()`) took 1.4 to
 * 3.8 s of a helper process per reading on the development PC, too much for a number at rest.
 * Nothing is estimated.
 *
 * Pure apart from the injected sources, so tests drive it with fakes.
 */

const BATTERY_TTL_MS = 60_000;
const BATTERY_TIMEOUT_MS = 8_000;
const APP_NAME_MAX = 80;
const GPU_TTL_MS = 15_000;
const GPU_TIMEOUT_MS = 10_000;
const GPU_NAME_MAX = 80;

const finite = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const pct = (v) => (v == null ? null : Math.max(0, Math.min(100, Math.round(v * 10) / 10)));

/** Sum of the per-core times: `{ idle, total }` in ms. */
function cpuTimes(cpus) {
  let idle = 0;
  let total = 0;
  for (const core of Array.isArray(cpus) ? cpus : []) {
    const t = core && core.times;
    if (!t) continue;
    idle += Number(t.idle) || 0;
    total += (Number(t.user) || 0) + (Number(t.nice) || 0) + (Number(t.sys) || 0) + (Number(t.irq) || 0) + (Number(t.idle) || 0);
  }
  return { idle, total };
}

/** Busy share between two `cpuTimes` readings, 0-100, or null when no time passed. */
function cpuPercent(before, after) {
  if (!before || !after) return null;
  const total = after.total - before.total;
  const idle = after.idle - before.idle;
  if (!(total > 0) || idle < 0) return null;
  return pct((1 - idle / total) * 100);
}

function readBattery(raw) {
  if (!raw || typeof raw !== 'object' || raw.hasBattery !== true) return null;
  const percent = finite(raw.percent);
  if (percent == null) return null;
  return { percent: Math.max(0, Math.min(100, Math.round(percent))), charging: raw.isCharging === true || raw.acConnected === true };
}

/** The adapter doing the work: the busiest one that reports a load, else the first with a name. */
function readGpu(raw) {
  const list = raw && Array.isArray(raw.controllers) ? raw.controllers.filter((c) => c && typeof c === 'object') : [];
  if (!list.length) return null;
  const clean = (c) => (typeof c.model === 'string' ? c.model.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, GPU_NAME_MAX) : '');
  let best = null;
  for (const c of list) {
    const load = finite(c.utilizationGpu);
    if (load != null && (!best || load > best.percent)) best = { name: clean(c), percent: Math.max(0, Math.min(100, Math.round(load))) };
  }
  if (best) return best;
  const named = list.map(clean).find(Boolean);
  return named ? { name: named, percent: null } : null;
}

/** The hottest adapter temperature the driver reports (°C), or null: most drivers report none. */
function readGpuTemperature(raw) {
  const list = raw && Array.isArray(raw.controllers) ? raw.controllers : [];
  const temps = list.map((c) => finite(c && c.temperatureGpu)).filter((v) => v != null && v > 0 && v < 200);
  return temps.length ? Math.round(Math.max(...temps)) : null;
}

function readApp(metrics) {
  if (!Array.isArray(metrics) || metrics.length === 0) return null;
  let cpu = 0;
  let memoryKb = 0;
  for (const m of metrics) {
    cpu += finite(m && m.cpu && m.cpu.percentCPUUsage) || 0;
    memoryKb += finite(m && m.memory && m.memory.workingSetSize) || 0;
  }
  return { cpuPercent: Math.max(0, Math.round(cpu * 10) / 10), memoryBytes: Math.round(memoryKb * 1024), processes: metrics.length };
}

function readActiveApp(focus) {
  if (!focus || typeof focus !== 'object' || focus.private === true) return null;
  const name = typeof focus.app === 'string' ? focus.app.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, APP_NAME_MAX) : '';
  return name || null;
}

/**
 * @param {object} deps
 * @param {object} deps.os            `os` (cpus, totalmem, freemem, homedir)
 * @param {(path: string) => Promise<{bsize:number, blocks:number, bavail:number}>} [deps.statfs]
 * @param {() => object[]} [deps.appMetrics]     Electron `app.getAppMetrics`
 * @param {() => Promise<object>} [deps.battery] systeminformation `battery()`
 * @param {() => boolean} [deps.online]          Electron `net.isOnline`
 * @param {() => object|null} [deps.focus]       awareness focus `{ app, private }`
 * @param {() => number} [deps.now]
 */
function createSystemMetrics(deps = {}) {
  const os = deps.os;
  const now = deps.now || Date.now;
  let lastCpu = null;
  let battery = { at: 0, value: undefined, pending: null };

  // Never awaited, like the GPU probe below: the first sample used to wait for it (up to
  // BATTERY_TIMEOUT_MS). A sample answers with what is known (null until the first probe is back)
  // and the probe fills it in for later ones.
  function batteryNow() {
    if (typeof deps.battery !== 'function') return null;
    const t = now();
    if (battery.value !== undefined && t - battery.at < BATTERY_TTL_MS) return battery.value;
    if (!battery.pending) {
      // The probe can be slow (it asks the OS): refresh in the background, answer with what is known.
      let timer;
      const timeout = new Promise((resolve) => { timer = setTimeout(() => resolve(undefined), BATTERY_TIMEOUT_MS); });
      battery.pending = Promise.race([Promise.resolve().then(() => deps.battery()), timeout])
        .then((raw) => { battery = { at: now(), value: raw === undefined ? null : readBattery(raw), pending: null }; })
        .catch(() => { battery = { at: now(), value: null, pending: null }; })
        .finally(() => clearTimeout(timer));
    }
    return battery.value === undefined ? null : battery.value;
  }

  // Never awaited: a sample answers with what is known and the probe fills it in for later ones.
  let gpu = { at: 0, value: null, temperatureC: null, pending: false, done: false };
  function gpuNow() {
    if (typeof deps.gpu !== 'function') return null;
    const repeat = gpu.value && gpu.value.percent != null; // only a driver that reports load is asked again
    if (!gpu.pending && (!gpu.done || (repeat && now() - gpu.at >= GPU_TTL_MS))) {
      gpu.pending = true;
      let timer;
      const timeout = new Promise((resolve) => { timer = setTimeout(() => resolve(undefined), GPU_TIMEOUT_MS); });
      Promise.race([Promise.resolve().then(() => deps.gpu()), timeout])
        .then((raw) => { gpu = { at: now(), value: raw === undefined ? null : readGpu(raw), temperatureC: raw === undefined ? null : readGpuTemperature(raw), pending: false, done: true }; })
        .catch(() => { gpu = { at: now(), value: null, temperatureC: null, pending: false, done: true }; })
        .finally(() => clearTimeout(timer));
    }
    return gpu.value;
  }

  async function disk() {
    if (typeof deps.statfs !== 'function') return null;
    try {
      const home = os.homedir();
      const s = await deps.statfs(home);
      const total = Number(s.bsize) * Number(s.blocks);
      const free = Number(s.bsize) * Number(s.bavail);
      if (!(total > 0) || !(free >= 0)) return null;
      return { totalBytes: total, freeBytes: free };
    } catch {
      return null;
    }
  }

  async function sample() {
    const cpus = (() => { try { return os.cpus(); } catch { return []; } })();
    const reading = cpuTimes(cpus);
    const cpu = cpuPercent(lastCpu, reading);
    lastCpu = reading;

    const total = finite(os.totalmem());
    const free = finite(os.freemem());
    let app = null;
    try { app = typeof deps.appMetrics === 'function' ? readApp(deps.appMetrics()) : null; } catch { app = null; }
    let online = null;
    try { online = typeof deps.online === 'function' ? Boolean(deps.online()) : null; } catch { online = null; }
    let activeApp = null;
    try { activeApp = typeof deps.focus === 'function' ? readActiveApp(deps.focus()) : null; } catch { activeApp = null; }

    return {
      ok: true,
      at: now(),
      cpu: { percent: cpu, cores: cpus.length || null },
      memory: total && free != null ? { totalBytes: total, usedBytes: Math.max(0, total - free) } : null,
      disk: await disk(),
      battery: batteryNow(),
      gpu: gpuNow(),
      network: online == null ? null : { online },
      app,
      activeApp,
    };
  }

  /** The same cached adapter reading as `sample().gpu`, with its temperature (services/system-readings.js). */
  function gpuReading() {
    const value = gpuNow();
    return value ? { ...value, temperatureC: gpu.temperatureC } : null;
  }

  return { sample, gpuReading };
}

module.exports = { createSystemMetrics, cpuTimes, cpuPercent, readBattery, readApp, readActiveApp, readGpu, readGpuTemperature, BATTERY_TTL_MS, GPU_TTL_MS };
