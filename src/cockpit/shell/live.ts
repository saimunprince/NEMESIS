// What the PC-side live windows show, asked for only while one is open. Read-only. Used by Electron's main process and the Vite dev server.
import { execFile } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as si from 'systeminformation';
import * as win from './winread';
import * as wpc from './winpc';

const Win = process.platform === 'win32';

const busy = new Map<string, Promise<unknown>>();
/** What the desktop itself stands on, and shells with whatever runs in them: never offered to be closed. */
const Keep = /^(systemd|gnome-(shell|session|terminal-)|plasmashell|kwin|ksmserver|kded|sway$|hyprland|xorg|mutter|\(|dbus|cosmic-(comp|session|panel|applet|osd|bg|settings-d|greeter|notif|workspaces|launcher|app-l|idle)|xdg-|xwayland|pipewire|wireplumber|pulse|gnome-keyring|ssh|gpg|login|greetd|fcitx|ibus|(ba|z|fi|da)?sh$|sudo|tmux|screen$)/i;
const owned = (pid: number) => { try { return fs.statSync('/proc/' + pid).uid === process.getuid?.(); } catch { return false; } };
/** Asks a program of the owner's to close, as a menu's Quit does (SIGTERM, so it can save). Only its first process is asked; its helpers go with it. */
export async function end(name: string): Promise<{ ok: boolean } | null> {
  if (Win) return wpc.end(name); if (process.platform !== 'linux' || Keep.test(name)) return null; const l = (await si.processes()).list.filter(p => p.name === name && owned(p.pid)), all = new Set(l.map(p => p.pid)); if (!l.length || all.has(process.pid)) return { ok: false };
  let ok = false; for (const p of l) if (!all.has(p.parentPid)) try { process.kill(p.pid, 'SIGTERM'); ok = true; } catch { /* gone already */ } return { ok };
}
async function apps() {
  if (Win) { const [r, mine] = await Promise.all([win.apps(), wpc.windowed().catch(() => new Map<string, number[]>())]); return r && { ...r, apps: r.apps.map(a => ({ ...a, mine: mine.has(a.name) })), total: os.totalmem() }; }
  const p = await si.processes(); const by = new Map<string, { name: string; cpu: number; mem: number; n: number; mine: boolean }>();
  for (const x of p.list) { if (!x.pid || /^(System Idle Process|Idle|ps)$/i.test(x.name)) continue; const name = x.name.replace(/\.exe$/i, ''); const g = by.get(name) ?? { name, cpu: 0, mem: 0, n: 0, mine: owned(x.pid) && !Keep.test(name) }; if (x.pid === process.pid) g.mine = false; g.cpu += x.cpu || 0; g.mem += (x.memRss || 0) * 1024; g.n++; by.set(name, g); }
  return { count: p.all, total: os.totalmem(), apps: [...by.values()].sort((a, b) => b.cpu - a.cpu || b.mem - a.mem).slice(0, 80) };
}
/** Linux: the card with the default route, from the kernel's own files. systeminformation holds the whole program up for seconds when there are many (Docker's). */
function card() {
  const get = (f: string) => { try { return fs.readFileSync(f, 'utf8').trim(); } catch { return ''; } };
  const name = get('/proc/net/route').split('\n').slice(1).map(l => l.split('\t')).filter(c => c[1] === '00000000').sort((a, b) => Number(a[6]) - Number(b[6]))[0]?.[0]; if (!name) return null;
  const ip = os.networkInterfaces()[name]?.find(a => a.family === 'IPv4')?.address ?? '';
  return { name, kind: fs.existsSync(`/sys/class/net/${name}/wireless`) ? 'wireless' : 'wired', ip, speed: Math.max(0, Number(get(`/sys/class/net/${name}/speed`)) || 0) };
}
async function network() {
  if (Win) return win.card();
  if (process.platform === 'linux') return card();
  const l = await si.networkInterfaces(); const all = Array.isArray(l) ? l : [l]; const n = all.find(x => x.default && !x.internal) ?? all.find(x => x.operstate === 'up' && !x.internal && x.ip4) ?? null;
  return n ? { name: n.ifaceName || n.iface, kind: n.type, ip: n.ip4, speed: n.speed ?? 0 } : null;
}
let fixed: Promise<{ os: string; cpu: string }> | null = null;
async function device() {
  fixed ??= Win ? Promise.resolve({ os: `${os.version()} ${os.release()}`, cpu: (os.cpus()[0]?.model ?? '').trim() }) : Promise.all([si.osInfo(), si.cpu()]).then(([o, c]) => ({ os: `${o.distro} ${o.release}`.trim(), cpu: `${c.manufacturer} ${c.brand}`.trim() }));
  return { ...await fixed, name: os.hostname(), threads: os.cpus().length, uptime: os.uptime(), used: os.totalmem() - os.freemem(), total: os.totalmem() };
}
/** Each processor thread's load since the last look, 0..1. Cheap enough to ask a few times a second. */
let ticks = os.cpus().map(c => c.times), loads: number[] = [], ticksAt = 0;
async function cores() {
  if (Date.now() - ticksAt < 200 && loads.length) return loads; ticksAt = Date.now(); const now = os.cpus().map(c => c.times);
  loads = now.map((b, i) => { const a = ticks[i] ?? b, idle = b.idle - a.idle, all = b.user - a.user + b.nice - a.nice + b.sys - a.sys + b.irq - a.irq + idle; return all > 0 ? Math.min(1, Math.max(0, 1 - idle / all)) : 0; });
  ticks = now; return loads;
}
/** Linux: which programs have a connection open to another machine, and to which addresses, as `ss` lists them. No names are looked up: that would send the addresses out. */
export function talkers(out: string) {
  const by = new Map<string, { name: string; n: number; to: string[] }>();
  for (const l of out.split('\n')) {
    const m = /\s(\S+):(\d+)\s+(\S+):(\d+)(?:\s+users:\(\("([^"]+)")?/.exec(l); if (!m) continue; const to = m[3].replace(/^\[(?:::ffff:)?|\]$|%.*$/g, ''); if (/^127\.|^::1$/.test(to)) continue;
    const name = m[5] ?? '', g = by.get(name) ?? { name, n: 0, to: [] }; g.n++; if (!g.to.includes(to)) g.to.push(to); by.set(name, g);
  }
  return { apps: [...by.values()].sort((a, b) => b.n - a.n || a.name.localeCompare(b.name)).slice(0, 60) };
}
const talk = () => Win ? wpc.talk() : process.platform !== 'linux' ? Promise.resolve(null) : new Promise(res => execFile('ss', ['-Htnp', 'state', 'established'], { timeout: 4000 }, (e, out) => res(e ? null : talkers(String(out)))));
/** What waits for a connection, by port: the program where this account may see it, and whether another machine could reach it (a firewall may still stop that). */
export function doors(out: string) {
  const by = new Map<number, { port: number; name: string; wide: boolean }>();
  for (const l of out.split('\n')) { const m = /^LISTEN\s+\d+\s+\d+\s+(\S+):(\d+)\s+\S+(?:\s+users:\(\("([^"]+)")?/.exec(l); if (!m) continue; const port = Number(m[2]), g = by.get(port) ?? { port, name: '', wide: false }; g.name ||= m[3] ?? ''; g.wide ||= !/^(127\.|\[::1\]|\[::ffff:127\.)/.test(m[1]); by.set(port, g); }
  return { doors: [...by.values()].sort((a, b) => Number(b.wide) - Number(a.wide) || a.port - b.port).slice(0, 200) };
}
const listening = () => Win ? wpc.listening() : process.platform !== 'linux' ? Promise.resolve(null) : new Promise(res => execFile('ss', ['-Hltnp'], { timeout: 4000 }, (e, out) => res(e ? null : doors(String(out)))));
/** Linux: how many updates wait (Debian's kind only, from the lists already here), which system services failed, and whether the PC asks for a restart. */
async function health() {
  if (Win) return wpc.health(); if (process.platform !== 'linux') return null; const run = (cmd: string, args: string[]) => new Promise<string | null>(res => execFile(cmd, args, { timeout: 15000, maxBuffer: 8e6, env: { ...process.env, LC_ALL: 'C' } }, (e, out) => res(e ? null : String(out))));
  const [apt, bad] = await Promise.all([run('apt', ['list', '--upgradable']), run('systemctl', ['--failed', '--no-legend', '--plain'])]);
  return { updates: apt === null ? null : apt.split('\n').filter(l => /^\S+\/\S/.test(l)).length, failed: bad === null ? null : bad.split('\n').map(l => l.trim().split(/\s+/)[0]).filter(Boolean).map(s => s.replace(/\.service$/, '')), restart: fs.existsSync('/var/run/reboot-required') };
}
const topics: Record<string, () => Promise<unknown>> = { apps, network, device, cores, talk, listening, health };
/** One reading of a topic. A second call while the first still runs shares its answer. */
export function live(topic: string): Promise<unknown> {
  const f = Object.prototype.hasOwnProperty.call(topics, topic) ? topics[topic] : null; if (!f) return Promise.resolve(null);
  let p = busy.get(topic); if (!p) { p = f().catch(() => null).finally(() => busy.delete(topic)); busy.set(topic, p); } return p;
}
