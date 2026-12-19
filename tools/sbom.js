'use strict';
/**
 * Software bill of materials (CycloneDX 1.6 JSON) for what the installer carries.
 *
 *   node tools/sbom.js            write docs/sbom/*.cdx.json
 *   node tools/sbom.js --check    exit 1 if a lock file changed since the SBOM was written (no network, no node_modules)
 *
 * Written here rather than downloaded: the CycloneDX generators for npm do not read a pnpm tree, and
 * this needs nothing new (js-yaml is already a dependency; Python metadata comes from the runtimes'
 * own interpreters). Development tool only: tools/ is not in the installer.
 *
 * Sources (the lock files are the truth; the installed trees only add licences and edges):
 *   node.cdx.json             pnpm-lock.yaml. Components reachable from package.json `dependencies`
 *                             have scope "required" (electron-builder packs them into app.asar), so
 *                             do the devDependencies the interface imports (Vite bundles them into
 *                             dist/next) and the `electron` package itself (its binary is the app's
 *                             runtime in every installer); everything else reachable only from
 *                             `devDependencies` has scope "excluded" (build and test tools, not
 *                             shipped). sha512 from the lock's integrity.
 *                             Licence from the installed package.json under node_modules/.pnpm.
 *   python-voice.cdx.json     jarvis-voice/requirements.lock.txt (tools/py-lock.js); licence and
 *   python-computer.cdx.json  jarvis-computer/requirements.lock.txt   dependency edges from the
 *                             installed runtime venv (voice-runtime/, computer-runtime/). A package
 *                             the lock lists only for another system (its marker) is not installed
 *                             here, so it has no licence in the file; its marker is a property.
 *   python-wake.cdx.json      wake-runtime/venv as installed (the wake runtime has no requirements
 *                             file or lock; tools/setup-runtimes.js names its two packages).
 *                             All three Python SBOMs also list pip, setuptools and wheel, which
 *                             `uv venv --seed` puts into each venv (not in a lock; they ship).
 *   python-interpreter.cdx.json  the CPython in python-runtime/python that prepare-dist stages into
 *                             the installer: its version, the C libraries inside it (OpenSSL, SQLite,
 *                             zlib, expat, mpdecimal, Tcl/Tk, as the interpreter reports them) and
 *                             its own site-packages.
 *
 * The output is reproducible: no timestamp, a serial number derived from the content, and the
 * sha256 of each source lock (line endings normalised) recorded as a property, which --check and
 * tests/node/ci-config.test.js compare.
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'docs', 'sbom');
const SPEC = '1.6';
const TOOL = { type: 'application', name: 'tools/sbom.js', description: 'Jarvis SBOM writer (in this repository)' };

const PY_RUNTIMES = {
  voice: { lock: 'jarvis-voice/requirements.lock.txt', venv: 'voice-runtime/venv', file: 'python-voice.cdx.json' },
  computer: { lock: 'jarvis-computer/requirements.lock.txt', venv: 'computer-runtime/venv', file: 'python-computer.cdx.json' },
  wake: { lock: null, venv: 'wake-runtime/venv', file: 'python-wake.cdx.json' },
};

function sha256Text(file) {
  const text = fs.readFileSync(path.join(ROOT, file), 'utf8').replace(/\r\n/g, '\n');
  return crypto.createHash('sha256').update(text).digest('hex');
}

function serialFor(obj) {
  const h = crypto.createHash('sha256').update(JSON.stringify(obj)).digest('hex');
  const variant = ((parseInt(h[16], 16) & 0x3) | 0x8).toString(16);
  return `urn:uuid:${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${variant}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

// SPDX identifiers met in this tree. A licence string made only of these (with AND / OR / WITH and
// brackets) is written as an SPDX expression; anything else ("BSD", "GPLv3+", "Apache 2.0") is kept
// as the package wrote it, as a name, so nothing is guessed.
const SPDX_IDS = new Set(['0BSD', 'Apache-2.0', 'BlueOak-1.0.0', 'BSD-2-Clause', 'BSD-3-Clause', 'CC-BY-4.0', 'CC0-1.0', 'CNRI-Python',
  'GPL-2.0-only', 'GPL-2.0-or-later', 'GPL-3.0-only', 'GPL-3.0-or-later', 'ISC', 'LGPL-2.1-only', 'LGPL-2.1-or-later', 'LGPL-3.0-only',
  'LGPL-3.0-or-later', 'MIT', 'MIT-0', 'MIT-CMU', 'MPL-2.0', 'OFL-1.1', 'PSF-2.0', 'Python-2.0', 'TCL', 'Unlicense', 'WTFPL', 'Zlib']);
function licences(raw) {
  let text = String(raw || '').trim();
  if (!text) return undefined;
  // A whole licence text in the field (tiktoken: "MIT License\n\nCopyright ..."): its first line names it.
  if (text.includes('\n')) text = text.split('\n')[0].trim();
  if (!text || text.length > 120) return undefined;
  const tokens = text.replace(/[()]/g, ' ').split(/\s+/).filter((t) => t && !/^(AND|OR|WITH)$/.test(t));
  if (tokens.length && tokens.every((t) => SPDX_IDS.has(t))) return [{ expression: text }];
  return [{ license: { name: text } }];
}

function bom({ name, version, description, components, dependencies, properties }) {
  const body = { components, dependencies };
  return {
    bomFormat: 'CycloneDX',
    specVersion: SPEC,
    serialNumber: serialFor({ name, version, properties, body }),
    version: 1,
    metadata: {
      tools: { components: [TOOL] },
      component: { type: 'application', 'bom-ref': `jarvis:${name}`, name, version, description },
      properties,
    },
    components,
    dependencies,
  };
}

// ─── Node (pnpm-lock.yaml) ───────────────────────────────────────────────────

/** "name@1.2.3(peer@4)" or "1.2.3(peer@4)" → without the peer suffix. */
const stripPeers = (s) => String(s).replace(/\(.*$/, '');
function splitKey(key) {
  const k = stripPeers(key);
  const at = k.lastIndexOf('@');
  return { name: k.slice(0, at), version: k.slice(at + 1) };
}
function npmPurl(name, version) {
  return `pkg:npm/${name.startsWith('@') ? `%40${name.slice(1)}` : name}@${version}`;
}

/** name@version → its package.json, found under node_modules/.pnpm (long names there are hashed). */
function installedNpm() {
  const index = new Map();
  const store = path.join(ROOT, 'node_modules', '.pnpm');
  if (!fs.existsSync(store)) return index;
  const read = (dir) => {
    try {
      const pj = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
      if (pj.name && pj.version) index.set(`${pj.name}@${pj.version}`, pj);
    } catch { /* not a package */ }
  };
  for (const d of fs.readdirSync(store, { withFileTypes: true })) {
    if (!d.isDirectory()) continue;
    const nm = path.join(store, d.name, 'node_modules');
    let entries = [];
    try { entries = fs.readdirSync(nm, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      if (e.isSymbolicLink()) continue; // a dependency link, not this folder's own package
      if (e.name.startsWith('@')) {
        for (const s of fs.readdirSync(path.join(nm, e.name), { withFileTypes: true })) if (!s.isSymbolicLink()) read(path.join(nm, e.name, s.name));
      } else if (e.isDirectory()) read(path.join(nm, e.name));
    }
  }
  return index;
}

function closure(starts, edges) {
  const seen = new Set();
  const stack = [...starts];
  while (stack.length) {
    const k = stack.pop();
    if (seen.has(k)) continue;
    seen.add(k);
    for (const d of edges.get(k) || []) stack.push(d);
  }
  return seen;
}

/**
 * Package names the new interface imports (src/renderer, tests and test helpers left out). Vite
 * bundles them into dist/next, which the installer ships, so a devDependency imported here ships
 * too, as bundled code. The closure of these is an upper bound (Vite drops what is not used).
 */
function rendererImports(dir = path.join(ROOT, 'src', 'renderer')) {
  const names = new Set();
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { if (!['test', 'tests', '__tests__', 'node_modules'].includes(e.name)) walk(p); continue; }
      if (!/\.(tsx?|mts|css)$/.test(e.name) || /\.(test|spec)\.|\.d\.ts$|^vite\.config|^setupTests/.test(e.name)) continue;
      const text = fs.readFileSync(p, 'utf8');
      if (/from\s*['"]vitest['"]/.test(text)) continue; // a test helper (fake IPC and the like)
      for (const m of text.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*|@import\s+)['"]([^'"\s]+)['"]/g)) {
        const s = m[1];
        if (/^(\.|\/|node:)/.test(s)) continue;
        names.add(s.startsWith('@') ? s.split('/').slice(0, 2).join('/') : s.split('/')[0]);
      }
    }
  };
  if (fs.existsSync(dir)) walk(dir);
  return names;
}

/**
 * Chromium and Node versions inside the installed Electron binary, read by running it as plain Node
 * (ELECTRON_RUN_AS_NODE: no window, no app, no profile). null when it is not installed here or is a
 * different version from the lock's.
 */
function electronVersions(version) {
  try {
    const bin = require('electron');
    const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
    const r = spawnSync(bin, ['-p', 'JSON.stringify(process.versions)'], { encoding: 'utf8', env, timeout: 30000 });
    const v = JSON.parse(r.stdout);
    return v.electron === version && v.chrome && v.node ? { chrome: v.chrome, node: v.node } : null;
  } catch { return null; }
}

function nodeBom() {
  const yaml = require('js-yaml');
  const lock = yaml.load(fs.readFileSync(path.join(ROOT, 'pnpm-lock.yaml'), 'utf8'));
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const importer = lock.importers['.'];
  const edges = new Map();
  for (const [key, snap] of Object.entries(lock.snapshots || {})) {
    const { name, version } = splitKey(key);
    const id = `${name}@${version}`;
    const set = edges.get(id) || new Set();
    for (const group of [snap?.dependencies, snap?.optionalDependencies]) {
      for (const [dn, dv] of Object.entries(group || {})) set.add(`${dn}@${stripPeers(dv)}`);
    }
    edges.set(id, set);
  }
  const roots = (group) => Object.entries(importer[group] || {}).map(([n, v]) => `${n}@${stripPeers(v.version)}`);
  const prod = closure([...roots('dependencies'), ...roots('optionalDependencies')], edges);
  const dev = closure(roots('devDependencies'), edges);
  const imported = rendererImports();
  const bundledRoots = Object.entries(importer.devDependencies || {}).filter(([n]) => imported.has(n)).map(([n, v]) => `${n}@${stripPeers(v.version)}`);
  const bundled = closure(bundledRoots, edges);
  const installed = installedNpm();
  // The Electron runtime is a devDependency, but electron-builder puts its binary (Chromium and Node
  // inside) into every installer, so it ships. Only the package itself: its own dependencies
  // (@electron/get, extract-zip, ...) download that binary on the build machine and do not ship.
  const electronDev = importer.devDependencies?.electron || importer.dependencies?.electron;
  const runtimeId = electronDev ? `electron@${stripPeers(electronDev.version)}` : null;
  const runtimeVersions = runtimeId ? electronVersions(splitKey(runtimeId).version) : null;

  const components = [];
  let noLicence = 0;
  for (const [key, meta] of Object.entries(lock.packages || {})) {
    const { name, version } = splitKey(key);
    const id = `${name}@${version}`;
    if (!prod.has(id) && !dev.has(id)) continue; // not reachable from this project (should not happen)
    const ref = npmPurl(name, version);
    const scoped = name.startsWith('@');
    const c = {
      type: 'library',
      'bom-ref': ref,
      ...(scoped ? { group: name.split('/')[0], name: name.split('/')[1] } : { name }),
      version,
      scope: prod.has(id) || bundled.has(id) || id === runtimeId ? 'required' : 'excluded',
      purl: ref,
    };
    const shipped = [
      id === runtimeId && 'Electron runtime in the installer (the app binary, with Chromium and Node inside)',
      prod.has(id) && 'app.asar node_modules',
      bundled.has(id) && 'renderer bundle dist/next (Vite)',
    ].filter(Boolean);
    c.properties = [{ name: 'jarvis:shipped', value: shipped.length ? shipped.join('; ') : 'no (build and test tools)' }];
    if (id === runtimeId && runtimeVersions) {
      c.properties.push({ name: 'jarvis:bundled-chromium', value: runtimeVersions.chrome }, { name: 'jarvis:bundled-node', value: runtimeVersions.node });
    }
    const lic = licences(installed.get(id)?.license);
    if (lic) c.licenses = lic; else noLicence += 1;
    const integrity = meta?.resolution?.integrity;
    if (integrity && integrity.startsWith('sha512-')) c.hashes = [{ alg: 'SHA-512', content: Buffer.from(integrity.slice(7), 'base64').toString('hex') }];
    components.push(c);
  }
  components.sort((a, b) => a['bom-ref'].localeCompare(b['bom-ref']));
  const refs = new Set(components.map((c) => c['bom-ref']));
  const refOf = (id) => { const { name, version } = splitKey(id); return npmPurl(name, version); };
  const dependencies = [
    { ref: 'jarvis:node', dependsOn: [...new Set([...roots('dependencies'), ...roots('optionalDependencies')].map(refOf))].filter((r) => refs.has(r)).sort() },
    ...components.map((c) => {
      const id = `${c.group ? `${c.group}/` : ''}${c.name}@${c.version}`;
      return { ref: c['bom-ref'], dependsOn: [...(edges.get(id) || [])].map(refOf).filter((r) => refs.has(r)).sort() };
    }),
  ];
  const required = components.filter((c) => c.scope === 'required').length;
  return {
    file: 'node.cdx.json',
    doc: bom({
      name: 'node',
      version: pkg.version,
      description: 'Jarvis Electron app: npm packages from pnpm-lock.yaml. scope required = shipped (the Electron runtime itself, packed into app.asar, or bundled into dist/next by Vite; property jarvis:shipped says which); excluded = build and test tools only.',
      components,
      dependencies,
      properties: [
        { name: 'jarvis:source', value: 'pnpm-lock.yaml' },
        { name: 'jarvis:source-sha256', value: sha256Text('pnpm-lock.yaml') },
        { name: 'jarvis:components-required', value: String(required) },
        { name: 'jarvis:components-excluded', value: String(components.length - required) },
        { name: 'jarvis:renderer-bundled-roots', value: bundledRoots.map((k) => splitKey(k).name).sort().join(' ') },
        ...(runtimeId ? [{ name: 'jarvis:runtime', value: splitKey(runtimeId).name }] : []),
        { name: 'jarvis:components-without-licence', value: String(noLicence) },
      ],
    }),
  };
}

// ─── Python (lock files + installed runtimes) ────────────────────────────────

const normPy = (n) => String(n).toLowerCase().replace(/[-_.]+/g, '-');

/** name → { version, marker, hashes } from a uv-compiled lock. */
function parseLock(file) {
  const out = new Map();
  for (const line of fs.readFileSync(path.join(ROOT, file), 'utf8').split(/\r?\n/)) {
    const m = line.match(/^([A-Za-z0-9][A-Za-z0-9._-]*)==([^\s;\\]+)\s*(?:;\s*([^\\]+?))?\s*\\?$/);
    if (m) out.set(normPy(m[1]), { name: m[1], version: m[2], marker: m[3] ? m[3].trim() : '' });
  }
  return out;
}

const PY_DUMP = `
import json, importlib.metadata as md
try:
    from packaging.requirements import Requirement
except Exception:
    Requirement = None
out = []
for d in md.distributions():
    m = d.metadata
    req = []
    for r in (d.requires or []):
        if Requirement:
            try:
                q = Requirement(r)
                if q.marker is not None and not q.marker.evaluate({'extra': ''}):
                    continue
                req.append(q.name)
                continue
            except Exception:
                pass
        if ';' not in r:
            req.append(r.split('[')[0].split('(')[0].split('=')[0].split('<')[0].split('>')[0].split('!')[0].split('~')[0].strip())
    out.append({'name': m['Name'], 'version': d.version, 'expr': m.get('License-Expression') or '', 'license': m.get('License') or '',
                'classifiers': [c for c in (m.get_all('Classifier') or []) if c.startswith('License ::')], 'requires': req})
print(json.dumps(out))
`;

function venvPython(dir) {
  const c = [path.join(dir, 'Scripts', 'python.exe'), path.join(dir, 'bin', 'python3'), path.join(dir, 'bin', 'python')];
  return c.find((f) => fs.existsSync(f)) || null;
}

function installedPy(venv) {
  const py = venvPython(path.join(ROOT, venv));
  if (!py) return null;
  // -I: isolated (no PYTHONPATH, no user site), so only the runtime's own packages are read.
  const r = spawnSync(py, ['-I', '-c', PY_DUMP], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`${venv}: metadata dump failed: ${r.stderr}`);
  const map = new Map();
  for (const d of JSON.parse(r.stdout)) map.set(normPy(d.name), d);
  return map;
}

function pyLicence(d) {
  if (!d) return undefined;
  if (d.expr) return licences(d.expr);
  // A copyright line in the licence field (pymsgbox) names no licence: the classifier does.
  const lic = /^\s*copyright\b/i.test(d.license || '') ? undefined : licences(d.license);
  if (lic) return lic;
  const cls = (d.classifiers || []).map((c) => c.split('::').pop().trim()).filter(Boolean);
  if (cls.length) return [{ license: { name: cls.join(' / ') } }];
  return undefined;
}

// Put in by `uv venv --seed`, not by the requirements, so not in the locks. They are in the venv and
// electron-builder copies the venv whole, so they ship and are listed (property jarvis:origin).
const SEED = new Set(['pip', 'setuptools', 'wheel']);
const SEED_ORIGIN = 'seeded into the venv by `uv venv --seed`; not in the lock; ships with the venv';

function pythonBom(which) {
  const rt = PY_RUNTIMES[which];
  const lock = rt.lock ? parseLock(rt.lock) : null;
  const inst = installedPy(rt.venv);
  if (!lock && !inst) return null;
  const seeded = inst ? [...inst.keys()].filter((n) => SEED.has(n) && !lock?.has(n)) : [];
  const names = lock ? [...lock.keys(), ...seeded] : [...inst.keys()];
  const components = [];
  let noLicence = 0;
  let notInstalled = 0;
  for (const n of names.sort()) {
    const l = lock?.get(n);
    const d = inst?.get(n);
    const name = l?.name || d.name;
    const version = l?.version || d.version;
    const ref = `pkg:pypi/${normPy(name)}@${version}`;
    const c = { type: 'library', 'bom-ref': ref, name, version, scope: 'required', purl: ref };
    const lic = pyLicence(d && d.version === version ? d : null);
    if (lic) c.licenses = lic; else noLicence += 1;
    const props = [];
    if (!l && SEED.has(n)) props.push({ name: 'jarvis:origin', value: SEED_ORIGIN });
    if (l?.marker) props.push({ name: 'jarvis:marker', value: l.marker });
    if (lock && (!d || d.version !== version)) { props.push({ name: 'jarvis:installed-here', value: d ? `no (${d.version} installed)` : 'no' }); notInstalled += 1; }
    if (props.length) c.properties = props;
    components.push(c);
  }
  const refs = new Map(components.map((c) => [normPy(c.name), c['bom-ref']]));
  const dependencies = components.map((c) => {
    const d = inst?.get(normPy(c.name));
    return { ref: c['bom-ref'], dependsOn: [...new Set((d?.requires || []).map(normPy).filter((r) => refs.has(r)).map((r) => refs.get(r)))].sort() };
  });
  const properties = [
    { name: 'jarvis:source', value: rt.lock || `${rt.venv} (installed; no lock file)` },
    ...(rt.lock ? [{ name: 'jarvis:source-sha256', value: sha256Text(rt.lock) }] : []),
    { name: 'jarvis:licences-from', value: inst ? `${rt.venv} on ${require('../electron/platform').current().os}` : 'none (runtime not built here)' },
    { name: 'jarvis:components-without-licence', value: String(noLicence) },
    ...(lock ? [{ name: 'jarvis:components-not-installed-here', value: String(notInstalled) }] : []),
    { name: 'jarvis:components-seeded', value: String(components.filter((c) => (c.properties || []).some((p) => p.name === 'jarvis:origin')).length) },
    { name: 'jarvis:interpreter', value: 'not listed here: python-interpreter.cdx.json (the staged CPython the venv runs on)' },
  ];
  return {
    file: rt.file,
    doc: bom({
      name: `python-${which}`,
      version: '1.0.0',
      description: `Jarvis ${which} Python runtime (${rt.venv}), copied into the installer as it is.`,
      components,
      dependencies,
      properties,
    }),
  };
}

// ─── The staged CPython (python-runtime/python) ──────────────────────────────

// tools/prepare-dist.js copies python-runtime/python (a link to the uv-managed CPython in the dev
// tree) to release/stage/python-runtime/python, and electron-builder.yml ships that folder; all three
// venvs run on it. Versions are read from the interpreter itself (-I, no site packages of the user).
const INTERP_DIR = 'python-runtime/python';
const INTERP_DUMP = `
import json, platform, sysconfig, importlib, importlib.metadata as md
out = {'python': platform.python_version(), 'impl': platform.python_implementation(), 'libs': {}, 'site': []}
def probe(name, fn):
    try:
        out['libs'][name] = str(fn())
    except Exception:
        pass
probe('openssl', lambda: importlib.import_module('ssl').OPENSSL_VERSION.split()[1])
probe('sqlite', lambda: importlib.import_module('sqlite3').sqlite_version)
probe('zlib', lambda: importlib.import_module('zlib').ZLIB_RUNTIME_VERSION)
probe('expat', lambda: importlib.import_module('pyexpat').EXPAT_VERSION.split('_', 1)[1])
probe('mpdecimal', lambda: importlib.import_module('_decimal').__libmpdec_version__)
probe('tcl', lambda: importlib.import_module('tkinter').Tcl().eval('info patchlevel'))
probe('tk', lambda: importlib.import_module('_tkinter').TK_VERSION)
for d in md.distributions(path=[sysconfig.get_paths()['purelib']]):
    out['site'].append({'name': d.metadata['Name'], 'version': d.version, 'expr': d.metadata.get('License-Expression') or '',
                        'license': d.metadata.get('License') or '',
                        'classifiers': [c for c in (d.metadata.get_all('Classifier') or []) if c.startswith('License ::')]})
print(json.dumps(out))
`;
// Libraries compiled into the interpreter. Their licence is the upstream project's (not read from a
// file; property jarvis:licence-from says so). The interpreter reports no version for libffi, bzip2
// or xz (liblzma), which are inside it too: named in a property, not listed as components.
const INTERP_LIBS = {
  openssl: { name: 'openssl', licence: (v) => (/^[3-9]\./.test(v) ? [{ expression: 'Apache-2.0' }] : [{ license: { name: 'OpenSSL License' } }]) },
  sqlite: { name: 'sqlite', licence: () => [{ license: { name: 'Public Domain (SQLite)' } }] },
  zlib: { name: 'zlib', licence: () => [{ expression: 'Zlib' }] },
  expat: { name: 'expat', licence: () => [{ expression: 'MIT' }] },
  mpdecimal: { name: 'mpdecimal', licence: () => [{ expression: 'BSD-2-Clause' }] },
  tcl: { name: 'tcl', licence: () => [{ expression: 'TCL' }] },
  tk: { name: 'tk', licence: () => [{ expression: 'TCL' }], note: 'major.minor only: the full Tk patch level needs a window' },
};

function interpreterBom() {
  const dir = path.join(ROOT, INTERP_DIR);
  const py = [path.join(dir, 'python.exe'), path.join(dir, 'bin', 'python3'), path.join(dir, 'bin', 'python')].find((f) => fs.existsSync(f));
  if (!py) return null;
  const r = spawnSync(py, ['-I', '-c', INTERP_DUMP], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`${INTERP_DIR}: probe failed: ${r.stderr}`);
  const info = JSON.parse(r.stdout);
  let real = dir;
  try { real = fs.realpathSync(dir); } catch { /* keep the link */ }
  const build = (() => { try { return fs.readFileSync(path.join(real, 'BUILD'), 'utf8').trim(); } catch { return ''; } })();
  const licText = (() => { try { return fs.readFileSync(path.join(real, 'LICENSE.txt'), 'utf8'); } catch { return ''; } })();
  const cpRef = `pkg:generic/cpython@${info.python}`;
  const cp = {
    type: 'application',
    'bom-ref': cpRef,
    name: 'cpython',
    version: info.python,
    scope: 'required',
    purl: cpRef,
    properties: [
      { name: 'jarvis:shipped', value: 'resources/python-runtime/python (tools/prepare-dist.js stages python-runtime/python)' },
      { name: 'jarvis:distribution', value: path.basename(real) },
      ...(build ? [{ name: 'jarvis:build', value: build }] : []),
      { name: 'jarvis:bundled-not-listed', value: 'libffi, bzip2, xz (liblzma): inside the interpreter; it reports no version for them' },
    ],
  };
  if (/PYTHON SOFTWARE FOUNDATION LICENSE VERSION 2/.test(licText)) {
    cp.licenses = [{ expression: 'PSF-2.0' }];
    cp.properties.push({ name: 'jarvis:licence-from', value: 'LICENSE.txt of the interpreter (it also lists the licences of code incorporated into Python)' });
  }
  const components = [cp];
  const libRefs = [];
  for (const [key, spec] of Object.entries(INTERP_LIBS)) {
    const v = info.libs[key];
    if (!v) continue;
    const ref = `pkg:generic/${spec.name}@${v}`;
    libRefs.push(ref);
    components.push({
      type: 'library', 'bom-ref': ref, name: spec.name, version: v, scope: 'required', purl: ref, licenses: spec.licence(v),
      properties: [
        { name: 'jarvis:shipped', value: 'compiled into or beside the CPython above' },
        { name: 'jarvis:licence-from', value: 'upstream project licence (not read from a file here)' },
        ...(spec.note ? [{ name: 'jarvis:version-note', value: spec.note }] : []),
      ],
    });
  }
  const siteRefs = [];
  for (const d of info.site.sort((a, b) => a.name.localeCompare(b.name))) {
    const ref = `pkg:pypi/${normPy(d.name)}@${d.version}`;
    siteRefs.push(ref);
    const c = { type: 'library', 'bom-ref': ref, name: d.name, version: d.version, scope: 'required', purl: ref,
      properties: [{ name: 'jarvis:shipped', value: "the interpreter's own site-packages (comes with the uv-managed CPython)" }] };
    const lic = pyLicence(d);
    if (lic) c.licenses = lic;
    components.push(c);
  }
  const dependencies = [
    { ref: 'jarvis:python-interpreter', dependsOn: [cpRef, ...siteRefs].sort() },
    { ref: cpRef, dependsOn: libRefs.sort() },
    ...components.slice(1).map((c) => ({ ref: c['bom-ref'], dependsOn: [] })),
  ];
  return {
    file: 'python-interpreter.cdx.json',
    doc: bom({
      name: 'python-interpreter',
      version: info.python,
      description: 'The CPython the three Python runtimes run on, staged into the installer by tools/prepare-dist.js; the C libraries inside it; its own site-packages.',
      components,
      dependencies,
      properties: [
        { name: 'jarvis:source', value: `${INTERP_DIR} (installed interpreter; no lock file)` },
        { name: 'jarvis:licences-from', value: `${INTERP_DIR} on ${require('../electron/platform').current().os}` },
        { name: 'jarvis:platform-note', value: 'written on one system; Linux and macOS builds stage that system\'s uv-managed CPython, whose bundled library versions can differ' },
      ],
    }),
  };
}

// ─── main ────────────────────────────────────────────────────────────────────

/** Recorded lock hashes vs the lock files now: [{ file, recorded, now }] for each SBOM that is stale. */
function stale() {
  const out = [];
  const check = (file, source) => {
    const p = path.join(OUT, file);
    if (!fs.existsSync(p)) { out.push({ file, recorded: null, now: sha256Text(source) }); return; }
    const doc = JSON.parse(fs.readFileSync(p, 'utf8'));
    const recorded = (doc.metadata.properties || []).find((x) => x.name === 'jarvis:source-sha256')?.value || null;
    const now = sha256Text(source);
    if (recorded !== now) out.push({ file, recorded, now });
  };
  check('node.cdx.json', 'pnpm-lock.yaml');
  for (const rt of Object.values(PY_RUNTIMES)) if (rt.lock) check(rt.file, rt.lock);
  return out;
}

if (require.main === module) {
  if (process.argv.includes('--check')) {
    const s = stale();
    for (const x of s) console.error(`${x.file}: written for a different lock (run node tools/sbom.js)`);
    if (!s.length) console.log('SBOMs match the lock files');
    process.exit(s.length ? 1 : 0);
  }
  fs.mkdirSync(OUT, { recursive: true });
  for (const made of [nodeBom(), ...Object.keys(PY_RUNTIMES).map(pythonBom), interpreterBom()]) {
    if (!made) continue;
    fs.writeFileSync(path.join(OUT, made.file), `${JSON.stringify(made.doc, null, 2)}\n`);
    const props = Object.fromEntries(made.doc.metadata.properties.map((p) => [p.name, p.value]));
    console.log(`wrote docs/sbom/${made.file}: ${made.doc.components.length} components`, JSON.stringify(props));
  }
}

/** The node SBOM's components by full name: { shipped: Set<"name@version">, devOnlyNames: Set<name> }. */
function npmScopes(doc = JSON.parse(fs.readFileSync(path.join(OUT, 'node.cdx.json'), 'utf8'))) {
  const full = (c) => (c.group ? `${c.group}/${c.name}` : c.name);
  const shipped = new Set(doc.components.filter((c) => c.scope === 'required').map((c) => `${full(c)}@${c.version}`));
  const shippedNames = new Set([...shipped].map((k) => splitKey(k).name));
  const devOnlyNames = new Set(doc.components.filter((c) => c.scope === 'excluded').map(full).filter((n) => !shippedNames.has(n)));
  return { shipped, devOnlyNames };
}

module.exports = { stale, parseLock, splitKey, licences, serialFor, npmScopes, SPEC };
