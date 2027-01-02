// The PC's real readings for the cockpit (Hud.cs Readings): processor per core from os.cpus() deltas, the rest from systeminformation.
// Slow calls are cached so a reading never holds up a frame. Used by Electron's main process and by the Vite dev server (/__readings).
import * as fs from 'fs';
import * as os from 'os';
import * as si from 'systeminformation';
import * as win from './winread';

const Win = process.platform === 'win32';

export interface Sample { cpu: number; ram: number; gpu: number; heat: string; cores: number[]; drives: { Letter: string; Used: number; Total: number; Path?: string }[]; down: number; up: number; battery: number; charging: boolean }

let last = os.cpus().map(c => c.times), lastAt = Date.now(), load: number[] = [];
let drives: Sample['drives'] = []; let drivesAt = 0;
let gpu = 0; let heat = '–'; let gpuAt = 0;
let battery = -1; let charging = false; let batteryAt = 0;
let down = 0; let up = 0; let netAt = 0;

/** Two windows may ask right after each other. Between two looks that close the processor's counters hardly move and the answer would be 0 or 100 %, so they share one. */
function cores(): number[] {
  const t = Date.now(); if (load.length && t - lastAt < 600) return load; lastAt = t;
  const now = os.cpus().map(c => c.times); const out: number[] = [];
  for (let i = 0; i < now.length; i++) {
    const a = last[i] ?? now[i], b = now[i];
    const idle = b.idle - a.idle, total = (b.user - a.user) + (b.nice - a.nice) + (b.sys - a.sys) + (b.irq - a.irq) + idle;
    out.push(total > 0 ? Math.min(1, Math.max(0, 1 - idle / total)) : 0);
  }
  last = now; return load = out;
}

/** Windows: one helper that stays open answers all of it (winread.ts); nothing new is started for a look. */
function refreshWin(t: number) {
  if (t - drivesAt > 20000) { drivesAt = t; void win.drives().then(l => { if (l) drives = l; }); }
  if (t - gpuAt > 2500) { gpuAt = t; void win.slow().then(r => { if (r) { gpu = r.gpu; battery = r.battery; charging = r.charging; } }); }
  if (t - netAt > 800) { netAt = t; void win.netRate().then(r => { if (r) { down = r.down; up = r.up; } }); }
}

/** Linux: load and heat as the graphics driver itself reports them (AMD); null when it doesn't. */
function drmGpu() {
  try {
    for (const c of fs.readdirSync('/sys/class/drm')) {
      const d = `/sys/class/drm/${c}/device`; if (!/^card\d+$/.test(c) || !fs.existsSync(`${d}/gpu_busy_percent`)) continue; const load = Number(fs.readFileSync(`${d}/gpu_busy_percent`, 'utf8')) / 100;
      let warm = '–'; try { warm = String(Math.round(Number(fs.readFileSync(`${d}/hwmon/${fs.readdirSync(`${d}/hwmon`)[0]}/temp1_input`, 'utf8')) / 1000)); } catch { /* no sensor */ }
      return { gpu: load, heat: warm };
    }
  } catch { /* not this driver */ } return null;
}

/** Linux: a drive that comes or goes is in the kernel's list at once, so it is not waited for. */
let mounts = '';
function moved() { if (process.platform !== 'linux') return false; try { const now = fs.readFileSync('/proc/mounts', 'utf8').split('\n').filter(l => /^\/dev\//.test(l)).join('\n'), was = mounts; mounts = now; return was !== '' && was !== now; } catch { return false; } }

function refresh(t: number) {
  if (Win) return refreshWin(t);
  if (moved()) drivesAt = 0;
  if (t - drivesAt > 20000) { drivesAt = t; si.fsSize().then(l => {
    const seen = new Set<string>(); drives = [];
    for (const d of l) { if (!d.size || seen.has(d.mount)) continue; seen.add(d.mount);
      const letter = /^[A-Za-z]:/.test(d.mount) ? d.mount[0].toUpperCase() : d.mount === '/' ? '/' : d.mount.split('/').pop() || d.mount;
      if (process.platform !== 'win32' && !(d.mount === '/' || d.mount.startsWith('/home') || d.mount.startsWith('/mnt') || d.mount.startsWith('/media') || d.mount.startsWith('/run/media'))) continue;
      drives.push({ Letter: letter, Used: d.size - d.available, Total: d.size, Path: d.mount }); }
  }).catch(() => { /* keep the last */ }); }
  if (t - gpuAt > 5000) { gpuAt = t; const own = drmGpu(); if (own) { gpu = own.gpu; heat = own.heat; } else si.graphics().then(g => {
    const c = g.controllers.find(x => typeof x.utilizationGpu === 'number') ?? null; gpu = c?.utilizationGpu != null ? c.utilizationGpu / 100 : 0;
    heat = c?.temperatureGpu != null ? String(Math.round(c.temperatureGpu)) : '–';
  }).catch(() => { /* none */ }); }
  if (t - batteryAt > 30000) { batteryAt = t; si.battery().then(b => { battery = b.hasBattery ? Math.round(b.percent) : -1; charging = b.isCharging; }).catch(() => { /* none */ }); }
  if (t - netAt > 1500) { netAt = t; si.networkStats().then(l => { let d = 0, u = 0; for (const n of l) { if (n.rx_sec && n.rx_sec > 0) d += n.rx_sec; if (n.tx_sec && n.tx_sec > 0) u += n.tx_sec; } down = d; up = u; }).catch(() => { /* none */ }); }
}

export function read(): Sample {
  refresh(Date.now()); const c = cores(); const cpu = c.length ? c.reduce((a, b) => a + b, 0) / c.length : 0;
  const ram = 1 - os.freemem() / os.totalmem();
  return { cpu, ram, gpu, heat, cores: c, drives, down, up, battery, charging };
}
