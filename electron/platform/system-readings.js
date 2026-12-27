'use strict';
// Where each system keeps the two readings the cockpit panels need and Node does not give:
// the network byte counters (for a down/up rate) and the list of drives. services/system-readings.js
// asks here instead of which OS this is.
//
//   networkCounters() -> null (no source on this system)
//                      | { method, everyMs, read() -> Promise<{ rxBytes, txBytes } | null> }
//       linux    /proc/net/dev (a file read; loopback left out)
//       windows  netstat -e (a small system program; totals of all interfaces)
//       macos    netstat -ib (link rows; loopback left out)
//     `everyMs` is the shortest gap between two reads: the two programs are not started more often.
//
//   volumes() -> { method, list() -> Promise<[{ name, mount, device? }]> }
//       windows  every drive letter; the caller's fs.statfs drops the ones that do not exist
//       linux    /proc/mounts: local file systems, one entry per device
//       macos    / and the entries of /Volumes
//     Sizes are read by the caller with fs.statfs, so no program is started for the drive list.

const fs = require('fs');
const path = require('path');
const { current } = require('./index');
const { LOCAL_FS, unescapeMount } = require('./adapters/linux/drives');

const FILE_EVERY_MS = 1000;
const PROGRAM_EVERY_MS = 4000;
const PROGRAM_TIMEOUT_MS = 3000;
const MAX_VOLUMES = 32;

const count = (s) => (/^\d+$/.test(String(s)) ? Number(s) : null);

/** /proc/net/dev -> { rxBytes, txBytes } summed over every interface but loopback, or null. */
function parseProcNetDev(text) {
  let rx = 0;
  let tx = 0;
  let seen = 0;
  for (const line of String(text || '').split('\n')) {
    const at = line.indexOf(':');
    if (at < 0) continue;
    const name = line.slice(0, at).trim();
    const f = line.slice(at + 1).trim().split(/\s+/);
    const r = count(f[0]);
    const t = count(f[8]);
    if (!name || name === 'lo' || r == null || t == null) continue;
    rx += r;
    tx += t;
    seen += 1;
  }
  return seen ? { rxBytes: rx, txBytes: tx } : null;
}

/**
 * Windows `netstat -e`: the first row that ends in two whole numbers is the byte row (received,
 * sent). The row's label is translated on a non-English Windows, so it is not read.
 */
function parseNetstatE(text) {
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = /^\s*\D.*?\s(\d+)\s+(\d+)\s*$/.exec(line);
    if (m) return { rxBytes: Number(m[1]), txBytes: Number(m[2]) };
  }
  return null;
}

/**
 * macOS `netstat -ib`: one <Link#n> row per interface. Columns are counted from the right
 * (... Ibytes Opkts Oerrs Obytes Coll) because the Address column is empty for some interfaces.
 */
function parseNetstatIb(text) {
  let rx = 0;
  let tx = 0;
  const seen = new Set();
  for (const line of String(text || '').split('\n')) {
    const f = line.trim().split(/\s+/);
    if (f.length < 9 || !/^<Link#\d+>$/.test(f[2])) continue;
    const name = f[0].replace(/\*$/, '');
    if (/^lo\d*$/.test(name) || seen.has(name)) continue;
    const r = count(f[f.length - 5]);
    const t = count(f[f.length - 2]);
    if (r == null || t == null) continue;
    seen.add(name);
    rx += r;
    tx += t;
  }
  return seen.size ? { rxBytes: rx, txBytes: tx } : null;
}

function runProgram(file, args) {
  const { execFile } = require('child_process');
  return new Promise((resolve, reject) => {
    execFile(file, args, { windowsHide: true, timeout: PROGRAM_TIMEOUT_MS, maxBuffer: 1024 * 1024 }, (err, stdout) => (err ? reject(err) : resolve(String(stdout))));
  });
}

/**
 * @param {object} [o]
 * @param {object} [o.desc]       the resolver's description (tests pass one per OS)
 * @param {Function} [o.readFile] (path) => Promise<string>
 * @param {Function} [o.run]      (file, args) => Promise<string>
 * @param {object} [o.env]
 */
function networkCounters({ desc = current(), readFile = (p) => fs.promises.readFile(p, 'utf8'), run = runProgram, env = process.env } = {}) {
  if (desc.os === 'linux') {
    return { method: 'proc-net-dev', everyMs: FILE_EVERY_MS, read: async () => parseProcNetDev(await readFile('/proc/net/dev')) };
  }
  if (desc.os === 'windows') {
    const file = env.SystemRoot ? path.win32.join(env.SystemRoot, 'System32', 'netstat.exe') : 'netstat.exe';
    return { method: 'netstat-e', everyMs: PROGRAM_EVERY_MS, read: async () => parseNetstatE(await run(file, ['-e'])) };
  }
  if (desc.os === 'macos') {
    return { method: 'netstat-ib', everyMs: PROGRAM_EVERY_MS, read: async () => parseNetstatIb(await run('/usr/sbin/netstat', ['-ib'])) };
  }
  return null;
}

// Mounts that hold the system's own parts, not a drive the user thinks of.
const LINUX_SKIP = /^\/(snap|boot|dev|proc|sys|var\/lib|mnt\/wslg?)(\/|$)|^\/run\/(?!media\/)/;

/** /proc/mounts -> [{ name, mount, device }]: local file systems, the first mount of each device. Pure. */
function parseVolumes(text) {
  const out = [];
  const devices = new Set();
  for (const line of String(text || '').split('\n')) {
    const parts = line.trim().split(/\s+/);
    if (parts.length < 3) continue;
    const device = unescapeMount(parts[0]);
    const mount = unescapeMount(parts[1]);
    if (!LOCAL_FS.has(parts[2].toLowerCase())) continue;
    if (!mount.startsWith('/') || mount.includes('\0') || LINUX_SKIP.test(mount)) continue;
    if (devices.has(device)) continue; // btrfs subvolumes and bind mounts: the same space once
    devices.add(device);
    const clean = mount === '/' ? '/' : mount.replace(/\/+$/, '');
    out.push({ name: clean === '/' ? '/' : path.posix.basename(clean), mount: clean, device });
    if (out.length >= MAX_VOLUMES) break;
  }
  return out;
}

/** / and the entries of /Volumes; the entry that points at / gives the start-up volume its name. */
async function macVolumes({ readdir, realpath }) {
  const out = [{ name: '/', mount: '/' }];
  let names = [];
  try { names = await readdir('/Volumes'); } catch { names = []; }
  for (const name of names) {
    if (typeof name !== 'string' || !name || name.startsWith('.') || name.includes('/')) continue;
    const mount = `/Volumes/${name}`;
    let real = mount;
    try { real = await realpath(mount); } catch { continue; }
    if (real === '/') { out[0].name = name; continue; }
    out.push({ name, mount });
    if (out.length >= MAX_VOLUMES) break;
  }
  return out;
}

/**
 * @param {object} [o]
 * @param {object} [o.desc]
 * @param {Function} [o.readFile] (path) => Promise<string>
 * @param {Function} [o.readdir]  (path) => Promise<string[]>
 * @param {Function} [o.realpath] (path) => Promise<string>
 */
function volumes({
  desc = current(),
  readFile = (p) => fs.promises.readFile(p, 'utf8'),
  readdir = (p) => fs.promises.readdir(p),
  realpath = (p) => fs.promises.realpath(p),
} = {}) {
  if (desc.os === 'windows') {
    const letters = Array.from({ length: 26 }, (_, i) => String.fromCharCode(65 + i));
    return { method: 'drive-letters', list: async () => letters.map((l) => ({ name: `${l}:`, mount: `${l}:\\` })) };
  }
  if (desc.os === 'linux') {
    return { method: 'proc-mounts', list: async () => parseVolumes(await readFile('/proc/mounts')) };
  }
  if (desc.os === 'macos') {
    return { method: 'volumes-folder', list: () => macVolumes({ readdir, realpath }) };
  }
  return { method: 'none', list: async () => [] };
}

module.exports = { networkCounters, volumes, parseProcNetDev, parseNetstatE, parseNetstatIb, parseVolumes, FILE_EVERY_MS, PROGRAM_EVERY_MS };
