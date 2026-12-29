'use strict';
/**
 * Hardware monitor: polls `systeminformation` and raises alerts through the notification centre.
 *
 * Rules (pure, exported for tests):
 *   battery   ≤15 % and not charging (urgent at ≤7 %)
 *   disk      any fixed disk ≥95 % used
 *   cpu       load ≥90 % for 5 consecutive checks
 *   memory    ≥92 % used
 *   temp      CPU ≥90 °C, only when the machine reports a temperature
 *
 * Each rule has its own notify key, so the centre's per-key cooldown keeps repeats away.
 * Nothing here throws: a missing field or a failing probe just skips that rule.
 */

const BATTERY_LOW = 15;
const BATTERY_CRITICAL = 7;
const DISK_FULL = 95;
const CPU_HIGH = 90;
const CPU_STREAK = 5;
const MEM_HIGH = 92;
const TEMP_HIGH = 90;
const PROBE_TIMEOUT_MS = 20000;

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
// The alerts' words, in the interface language (notice-strings.js).
const say = (key, vars) => require('./notice-strings').notice(key, vars);

function batteryRule(b) {
  if (!b || typeof b !== 'object' || b.hasBattery === false) return null;
  const pct = num(b.percent);
  if (pct == null || pct <= 0) return null; // 0 is what desktops without a battery often report
  if (b.isCharging === true || b.acConnected === true) return null;
  if (pct > BATTERY_LOW) return null;
  const urgent = pct <= BATTERY_CRITICAL;
  return {
    key: 'hw:battery',
    title: say(urgent ? 'hw.battery.critical' : 'hw.battery.low'),
    body: say('hw.battery.body', { pct: Math.round(pct) }),
    priority: urgent ? 'urgent' : 'normal',
  };
}

const SKIP_TYPES = new Set(['cdfs', 'udf', 'iso9660', 'tmpfs', 'devtmpfs', 'squashfs', 'overlay', 'ramfs', 'autofs', 'devfs', 'efivarfs']);

function isFixedDisk(d) {
  if (!d || typeof d !== 'object') return false;
  const size = num(d.size);
  if (size == null || size < 1024 ** 3) return false; // tiny boot/recovery partitions and sticks
  if (d.rw === false) return false;
  if (SKIP_TYPES.has(String(d.type || '').toLowerCase())) return false;
  const mount = String(d.mount || '');
  if (/^\/(snap|boot|run|dev|proc|sys)(\/|$)/.test(mount)) return false;
  if (mount.startsWith('/System/Volumes/') && mount !== '/System/Volumes/Data') return false;
  return true;
}

function diskRule(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const d of list) {
    if (!isFixedDisk(d)) continue;
    const use = num(d.use);
    if (use == null || use < DISK_FULL) continue;
    const name = String(d.mount || d.fs || '?').slice(0, 60);
    out.push({
      key: `hw:disk:${name}`,
      title: say('hw.disk.title'),
      body: say('hw.disk.body', { name, pct: Math.round(use) }),
      priority: 'normal',
    });
  }
  return out;
}

/** Returns the new streak and an alert once the streak reaches CPU_STREAK. */
function cpuRule(load, streak = 0) {
  const pct = num(load && typeof load === 'object' ? load.currentLoad : load);
  if (pct == null) return { streak, alert: null };
  if (pct < CPU_HIGH) return { streak: 0, alert: null };
  const next = streak + 1;
  if (next < CPU_STREAK) return { streak: next, alert: null };
  return {
    streak: next,
    alert: { key: 'hw:cpu', title: say('hw.cpu.title'), body: say('hw.cpu.body', { pct: Math.round(pct) }), priority: 'normal' },
  };
}

function memoryRule(m) {
  if (!m || typeof m !== 'object') return null;
  const total = num(m.total);
  if (!total) return null;
  const available = num(m.available);
  const used = available != null ? total - available : num(m.active) ?? num(m.used);
  if (used == null) return null;
  const pct = (used / total) * 100;
  if (pct < MEM_HIGH) return null;
  return { key: 'hw:memory', title: say('hw.memory.title'), body: say('hw.memory.body', { pct: Math.round(pct) }), priority: 'normal' };
}

function tempRule(t) {
  if (!t || typeof t !== 'object') return null;
  const vals = [num(t.main), num(t.max)].filter((v) => v != null && v > 0);
  if (!vals.length) return null;
  const c = Math.max(...vals);
  if (c < TEMP_HIGH) return null;
  // Urgent: heat can damage the PC, so it passes quiet hours and sounds the alarm.
  return { key: 'hw:temp', title: say('hw.temp.title'), body: say('hw.temp.body', { c: Math.round(c) }), priority: 'urgent' };
}

function createHardwareMonitor({ si, notify, intervalMs = 60000, log = console, isEnabled = () => true, timers = { setInterval, clearInterval } } = {}) {
  let timer = null;
  let running = false;
  let cpuStreak = 0;

  function warn(msg) {
    try { (log.warn || log.log || (() => {})).call(log, `[Hardware] ${msg}`); } catch { /* ignore */ }
  }

  function getSi() {
    try { return typeof si === 'function' ? si() : si; } catch { return null; }
  }

  async function probe(lib, name) {
    if (!lib || typeof lib[name] !== 'function') return null;
    let t;
    try {
      return await Promise.race([
        Promise.resolve().then(() => lib[name]()),
        new Promise((resolve) => { t = setTimeout(() => resolve(null), PROBE_TIMEOUT_MS); t.unref?.(); }),
      ]);
    } catch {
      return null;
    } finally {
      clearTimeout(t);
    }
  }

  function send(alert) {
    if (!alert) return;
    try { Promise.resolve(notify(alert)).catch(() => {}); } catch (err) { warn(`notify failed: ${err?.message || err}`); }
  }

  /** One pass over all rules. Returns the alerts raised (also when alerts are switched off, for tests/diagnostics). */
  async function check() {
    if (running) return [];
    running = true;
    try {
      const lib = getSi();
      const [battery, disks, load, mem, temp] = await Promise.all([
        probe(lib, 'battery'), probe(lib, 'fsSize'), probe(lib, 'currentLoad'), probe(lib, 'mem'), probe(lib, 'cpuTemperature'),
      ]);
      const alerts = [];
      try { const a = batteryRule(battery); if (a) alerts.push(a); } catch { /* skip */ }
      try { alerts.push(...diskRule(disks)); } catch { /* skip */ }
      try { const r = cpuRule(load, cpuStreak); cpuStreak = r.streak; if (r.alert) alerts.push(r.alert); } catch { /* skip */ }
      try { const a = memoryRule(mem); if (a) alerts.push(a); } catch { /* skip */ }
      try { const a = tempRule(temp); if (a) alerts.push(a); } catch { /* skip */ }
      let enabled = true;
      try { enabled = isEnabled() !== false; } catch { /* default on */ }
      if (enabled) for (const a of alerts) send(a);
      return alerts;
    } catch (err) {
      warn(`check failed: ${err?.message || err}`);
      return [];
    } finally {
      running = false;
    }
  }

  function start() {
    if (timer) return;
    timer = timers.setInterval(() => { check().catch(() => {}); }, Math.max(1000, Number(intervalMs) || 60000));
    try { timer?.unref?.(); } catch { /* ignore */ }
  }

  function stop() {
    if (timer) { try { timers.clearInterval(timer); } catch { /* ignore */ } timer = null; }
  }

  return { start, stop, check };
}

module.exports = {
  createHardwareMonitor, batteryRule, diskRule, cpuRule, memoryRule, tempRule, isFixedDisk,
  THRESHOLDS: { BATTERY_LOW, BATTERY_CRITICAL, DISK_FULL, CPU_HIGH, CPU_STREAK, MEM_HIGH, TEMP_HIGH },
};
