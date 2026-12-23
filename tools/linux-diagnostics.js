#!/usr/bin/env node
'use strict';
/**
 * Linux diagnostics (pnpm diag:linux): what this desktop offers Jarvis, asked of the machine.
 *
 *   node tools/linux-diagnostics.js           readable report
 *   node tools/linux-diagnostics.js --json    the same as JSON
 *
 * Sections: the session (electron/platform describe()), the backend probes (portals, GI modules,
 * accessibility bus, sound server, keyring on the bus, input routes, global shortcuts, screen
 * capture: electron/platform/probes/linux.js), the capability answers they lead to, and the
 * system packages by package manager: Arch (pacman) with its own section, or Ubuntu / Debian
 * (dpkg). Install commands are printed, never run. Nothing is read from the Jarvis profile, so no
 * key or setting can appear in the output.
 *
 * Every probe is read-only (the bus checks may start the portal or the accessibility bus on demand,
 * as any client asking them would; the Arch section runs `unshare --user true`, which makes and
 * drops an empty user namespace, as electron-builder's install script does). Inside the app the same probes are in Settings > Export diagnostics
 * ("platform-backends"), where the key store's own answer is added.
 */
const fs = require('fs');

const { describe } = require('../electron/platform');
const { which: whichOn } = require('../electron/platform/probes/tools');
const { makeRunner } = require('../electron/platform/probes/run');
const { probeBackends } = require('../electron/platform/backends');
const { resolveCapabilities } = require('../electron/platform/capabilities');
const { NEEDS } = require('../electron/platform/linux-packages');

/** KEY=value pairs of /etc/os-release, quotes removed. Shown for the record; nothing branches on it. */
function parseOsRelease(text) {
  const out = {};
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = /^([A-Z_]+)=(.*)$/.exec(line.trim());
    if (m) out[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
  return out;
}

/** Installed names from `pacman -Q a b c` (missing ones go to stderr). */
function parsePacmanQ(stdout) {
  const set = new Set();
  for (const line of String(stdout || '').split(/\r?\n/)) {
    const m = /^(\S+)\s+\S+/.exec(line.trim());
    if (m) set.add(m[1]);
  }
  return set;
}

/** Installed names from `dpkg-query -W -f='${Package}\t${db:Status-Abbrev}\n' ...`. */
function parseDpkgQuery(stdout) {
  const set = new Set();
  for (const line of String(stdout || '').split(/\r?\n/)) {
    const [name, status] = line.split('\t');
    if (name && /^ii/.test(String(status || ''))) set.add(name.trim().replace(/:\w+$/, ''));
  }
  return set;
}

/** The package manager this system answers to, by the program present: 'pacman' | 'dpkg' | ''. */
function packageManager(which) {
  if (which('pacman')) return 'pacman';
  if (which('dpkg-query')) return 'dpkg';
  return '';
}

/**
 * Each need with the first installed alternative, and the install command for what is missing.
 * `installed` is a Set of package names.
 */
function packageReport(manager, installed) {
  const family = manager === 'pacman' ? 'arch' : 'debian';
  const needs = NEEDS.map((n) => {
    const names = n[family];
    const found = names.find((x) => installed.has(x)) || '';
    return { id: n.id, required: n.required, for: n.for, found, candidates: names };
  });
  const missingRequired = needs.filter((n) => n.required && !n.found).map((n) => n.candidates[0]);
  const missingOptional = needs.filter((n) => !n.required && !n.found);
  let installCommand = '';
  if (missingRequired.length) {
    installCommand = manager === 'pacman'
      ? `sudo pacman -S --needed ${missingRequired.join(' ')}`
      : `sudo apt install ${missingRequired.join(' ')}`;
  }
  return { manager, family, needs, missingRequired, missingOptional: missingOptional.map((n) => n.id), installCommand };
}

async function queryPackages({ run, which }) {
  const manager = packageManager(which);
  if (!manager) return { manager: '', note: 'Neither pacman nor dpkg-query was found; package names are not checked.' };
  const family = manager === 'pacman' ? 'arch' : 'debian';
  const names = [...new Set(NEEDS.flatMap((n) => n[family]))];
  const r = manager === 'pacman'
    ? await run('pacman', ['-Q', ...names], { timeoutMs: 8000 })
    : await run('dpkg-query', ['-W', '-f=${Package}\t${db:Status-Abbrev}\n', ...names], { timeoutMs: 8000 });
  if (r.timedOut) return { manager, note: `${manager} gave no answer in time.` };
  const installed = manager === 'pacman' ? parsePacmanQ(r.stdout) : parseDpkgQuery(r.stdout);
  return packageReport(manager, installed);
}

// The names and folders a Jarvis package may have on Arch. Today both routes (PKGBUILD and
// `pnpm dist:arch`) make jarvis-desktop in /opt/Jarvis; "jarvis" and /opt/jarvis are what the two
// routes made before they were brought together (19 Dec 2026), still asked so an older install is
// seen. The first match wins.
const ARCH_PACKAGES = Object.freeze(['jarvis-desktop', 'jarvis']);
const ARCH_HELPERS = Object.freeze(['/opt/Jarvis/chrome-sandbox', '/opt/jarvis/chrome-sandbox']);

/**
 * Whether unprivileged user namespaces work, the same test electron-builder's after-install script
 * makes (`unshare --user true`); without unshare, the kernel switches are read. true / false, or
 * null when it cannot be told. With them Chromium sandboxes itself and the helper needs no setuid.
 */
async function userNamespaces({ run, readFile }) {
  const r = await run('unshare', ['--user', 'true']);
  if (!r.missing && !r.timedOut) return r.code === 0;
  const read = (p) => { try { return String(readFile(p)).trim(); } catch { return null; } };
  const clone = read('/proc/sys/kernel/unprivileged_userns_clone'); // Arch kernels; absent upstream
  const max = read('/proc/sys/user/max_user_namespaces');
  if (clone === '0' || max === '0') return false;
  if (max !== null && Number(max) > 0) return true;
  return null;
}

/**
 * The Arch section: the Jarvis package itself, if installed, and its sandbox helper's owner and
 * mode. Chromium starts with a root-owned 4755 helper, or with a 0755 one when unprivileged user
 * namespaces work (electron-builder's package sets 0755 after install in that case).
 */
async function archSection({ run, exists, stat, readFile = () => { throw new Error('none'); } }) {
  const out = { jarvisPackage: '', sandbox: null };
  const q = await run('pacman', ['-Q', ...ARCH_PACKAGES]);
  // pacman -Q prints the installed ones and exits 1 when any is missing: read stdout either way.
  const installed = String(q.stdout || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  out.jarvisPackage = ARCH_PACKAGES.map((n) => installed.find((l) => l.split(/\s+/)[0] === n)).find(Boolean) || '';
  const helper = ARCH_HELPERS.find((p) => exists(p));
  if (helper) {
    try {
      const st = stat(helper);
      const mode = (st.mode & 0o7777).toString(8);
      const rootOwned = st.uid === 0;
      const userns = await userNamespaces({ run, readFile });
      const ok = rootOwned && (mode === '4755' || (mode === '755' && userns === true));
      let problem = '';
      if (!rootOwned) problem = 'not owned by root: reinstall the package';
      else if (mode === '755' && userns === false) problem = 'mode 0755 but user namespaces are off, so Chromium needs it setuid: run sudo chmod 4755 on it, or reinstall the package';
      else if (mode === '755' && userns === null) problem = 'mode 0755; whether user namespaces work could not be told, and without them Chromium needs it setuid (4755)';
      else if (!ok) problem = 'needs mode 4755 (or 0755 with user namespaces): reinstall the package';
      out.sandbox = { path: helper, mode, rootOwned, userNamespaces: userns, ok, problem };
    } catch { out.sandbox = { path: helper, error: 'unreadable' }; }
  }
  return out;
}

async function collect({
  // `platform` is for tests (a Node platform name); left out, the resolver reads this machine's.
  platform, env = process.env, run = makeRunner(), exists = fs.existsSync,
  writable = (p) => { try { fs.accessSync(p, fs.constants.W_OK); return true; } catch { return false; } },
  readFile = (p) => fs.readFileSync(p, 'utf8'), stat = fs.statSync,
} = {}) {
  const desc = describe({ platform, env, arch: process.arch });
  const which = (name) => whichOn(name, { env, exists, os: desc.os });
  let osRelease = {};
  try { osRelease = parseOsRelease(readFile('/etc/os-release')); } catch { osRelease = {}; }
  const backends = await probeBackends({ desc, run, which, exists, writable, env });
  // Key storage and Face Lock are answered by Electron's safeStorage inside the app; left out here.
  const secrets = { available: false, backend: '', protected: false };
  const caps = resolveCapabilities({ desc, secrets, which, exists, packaged: false, backends: backends.probes }).capabilities;
  delete caps.secrets;
  delete caps.faceLock;
  const packages = await queryPackages({ run, which });
  const arch = packages.manager === 'pacman' ? await archSection({ run, exists, stat, readFile }) : null;
  return {
    kind: 'jarvis-linux-diagnostics',
    version: 1,
    session: { ...desc, distribution: { id: osRelease.ID || '', like: osRelease.ID_LIKE || '', version: osRelease.VERSION_ID || '', name: osRelease.PRETTY_NAME || '' } },
    probes: backends.probes,
    capabilities: caps,
    packages,
    arch,
  };
}

function render(report) {
  const L = [];
  const s = report.session;
  L.push('Jarvis Linux diagnostics', '');
  L.push(`Distribution: ${s.distribution.name || s.distribution.id || 'unknown'}`);
  L.push(`Session: ${s.sessionType || 'none'}  Desktop: ${s.desktop || 'unknown'}  Environment: ${s.environment}  CPU: ${s.arch}`);
  L.push('', '== Backend probes (asked of the machine) ==');
  for (const [id, r] of Object.entries(report.probes)) {
    if (r.success) L.push(`  [ok]   ${id}: ${summary(id, r.result)}`);
    else L.push(`  [--]   ${id}: ${r.errorCode}. ${r.errorMessage}`);
  }
  L.push('', '== What Jarvis can do here ==');
  for (const [id, a] of Object.entries(report.capabilities)) {
    L.push(`  ${id}: ${a.status}. ${a.reason}${a.fix ? ` Fix: ${a.fix}` : ''}`);
  }
  const p = report.packages;
  L.push('', `== System packages (${p.manager || 'no package manager found'}) ==`);
  if (p.note) L.push(`  ${p.note}`);
  for (const n of p.needs || []) L.push(`  ${n.found ? '[ok]' : n.required ? '[!!]' : '[  ]'} ${n.found || n.candidates.join(' | ')}: ${n.for}${n.required ? '' : ' (optional)'}`);
  if (p.installCommand) L.push('', `  Missing required packages. To install them: ${p.installCommand}`);
  if (report.arch) {
    L.push('', '== Arch ==');
    L.push(`  Jarvis package: ${report.arch.jarvisPackage || 'not installed through pacman'}`);
    if (report.arch.sandbox) {
      const sb = report.arch.sandbox;
      const ns = sb.userNamespaces === true ? ', user namespaces work' : sb.userNamespaces === false ? ', user namespaces off' : '';
      L.push(`  Sandbox helper ${sb.path}: ${sb.error ? sb.error : `mode ${sb.mode}, ${sb.rootOwned ? 'root-owned' : 'NOT root-owned'}${ns}${sb.ok ? '' : ` (${sb.problem})`}`}`);
    }
    L.push('  Build the package: pnpm dist:linux, then makepkg -si in packaging/arch (or pnpm dist:arch).');
  }
  L.push('', 'Nothing here marks a feature as verified: that needs a run by a person (docs/PLATFORM_COMPATIBILITY_MATRIX.md).');
  return L.join('\n');
}

function summary(id, r) {
  if (!r) return '';
  if (id === 'portals') return Object.entries(r.interfaces).map(([k, v]) => `${k}${v == null ? '' : ` v${v}`}`).join(', ');
  if (id === 'gi') return `${r.python}: gi ${r.version || '?'}, ${Object.entries(r.typelibs).map(([k, v]) => `${k} ${v ? 'yes' : 'no'}`).join(', ')}`;
  if (id === 'a11y') return `bus answers, accessibility ${r.enabled === true ? 'on' : r.enabled === false ? 'off' : 'unknown'}`;
  if (id === 'audio') return `${r.server} ${r.version}, monitor sources ${r.monitors ?? '?'}, recorders ${r.recorders.join(', ') || 'none'}`;
  if (id === 'secretService') return `${r.secretService ? 'Secret Service' : ''}${r.kwallet ? ` ${r.kwallet}` : ''}${r.hint ? `. ${r.hint}` : ''}`;
  if (id === 'input') return `route ${r.usable}; ${r.routes.map((x) => `${x.id}: ${x.detail}`).join('; ')}`;
  if (id === 'shortcuts') return `${r.via}${r.version ? ` v${r.version}` : ''}${r.consent ? ', the desktop asks once' : ''}`;
  if (id === 'capture') return `route ${r.route}; Screenshot ${r.screenshotPortal ?? 'none'}, ScreenCast ${r.screencastPortal ?? 'none'}`;
  if (id === 'tray') return `tray host ${r.watcher}`;
  return JSON.stringify(r);
}

async function main(argv = process.argv.slice(2)) {
  if (describe().os !== 'linux') {
    console.error('This is for Linux. On macOS the privacy-permission checks are in Settings > Export diagnostics.');
    return 1;
  }
  const report = await collect();
  console.log(argv.includes('--json') ? JSON.stringify(report, null, 2) : render(report));
  return 0;
}

if (require.main === module) main().then((code) => process.exit(code));

module.exports = { parseOsRelease, parsePacmanQ, parseDpkgQuery, packageManager, packageReport, queryPackages, archSection, userNamespaces, ARCH_PACKAGES, ARCH_HELPERS, collect, render };
