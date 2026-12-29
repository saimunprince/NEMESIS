'use strict';
/**
 * Checks an unpacked build (release/win-unpacked, release/linux-unpacked, ...) for development tools
 * that must not ship. Used by the CI "Package build check" job after `electron-builder --dir`; can be
 * run on any local build. Reads files only.
 *
 *   node tools/check-package.js [<unpacked folder>]      default: the first release/*-unpacked
 *
 * Fails (exit 1) on:
 *   - app.asar holding a top-level node_modules/<name> that is only a devDependency in package.json
 *     (vite, vitest, typescript, electron-builder, ...) or the folders tests/, tools/, coverage/,
 *     .venv-dev/, src/
 *   - app.asar without the interface or the cockpit (`requiredMissing` below): dist/next/index.html,
 *     dist/cockpit/page/index.html, electron/cockpit-preload.js and every dist/cockpit/shell/<name>.cjs
 *     that src/cockpit/vite.shell.config.mts builds. A build made without `pnpm ui:build` (or with a
 *     `files` list that lost dist/ or electron/) packs fine and then shows no window.
 *   - app.asar holding node_modules/<name>/package.json at any depth for a package that only build
 *     and test tools use: scope "excluded" and never "required" in docs/sbom/node.cdx.json
 *     (rolldown, app-builder-lib, @vitest/spy, node-gyp, ...), plus a short list of well-known
 *     tools not in this tree today (rollup, esbuild, webpack, jest, ...)
 *   - resources/jarvis-voice or resources/jarvis-computer holding requirements-dev.txt, .coverage
 *     data, htmlcov/, .pytest_cache/ or the engine test folder tests/ (electron-builder.yml leaves
 *     them out)
 *   - a coverage or pip-audit package inside a shipped runtime venv (voice, computer, wake)
 *   - resources/computer-runtime/venv holding a package that jarvis-computer/requirements.lock.txt
 *     does not name (pip, setuptools and wheel aside), or a top-level file or folder in its
 *     site-packages that no installed package's RECORD lists (left behind by a removed package,
 *     e.g. comtypes/gen). tools/setup-runtimes.js syncs the venv to the lock and makes it again
 *     when the lock changes; this catches a venv built some other way.
 *
 * Licences (docs/qa/LICENSE_AND_DISTRIBUTION_AUDIT.md; `licenceProblems` below), fails on:
 *   - resources/licenses/THIRD_PARTY_NOTICES.txt missing, or not naming a Python package of a
 *     shipped runtime (name and version) or an npm package in app.asar (name)
 *   - the Claude Code CLI anywhere in the package (a file named claude.exe, or the SDK's _bundled/)
 *   - a GPL (not LGPL) package: a .dist-info whose licence is GPL / AGPL only, an npm package.json
 *     in app.asar whose licence is GPL only (jszip's "MIT OR GPL" is a choice, fine), or a package
 *     tools/package-rules.js FORBIDDEN_PY names (sherpa-onnx with espeak-ng, mouseinfo, pymsgbox)
 *   - anything else tools/package-rules.js leaves out of a runtime (offline models, espeak-ng
 *     data, the FLAC programs, ...), and an x264 / x265 DLL that is not our stand-in (Windows).
 *     On Linux and macOS PyAV's x264 / x265 libraries are reported as an open item, not a failure:
 *     no stand-in exists for them yet (LIC-06).
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');

/** File names in an asar archive (header only: 4-byte pickle sizes, then the JSON index). */
function asarList(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const head = Buffer.alloc(16);
    fs.readSync(fd, head, 0, 16, 0);
    const jsonLen = head.readUInt32LE(12);
    const json = Buffer.alloc(jsonLen);
    fs.readSync(fd, json, 0, jsonLen, 16);
    const index = JSON.parse(json.toString('utf8'));
    const out = [];
    const walk = (node, prefix) => {
      for (const [name, child] of Object.entries(node.files || {})) {
        const p = prefix ? `${prefix}/${name}` : name;
        if (child.files) { out.push(`${p}/`); walk(child, p); } else out.push(p);
      }
    };
    walk(index, '');
    return out;
  } finally {
    fs.closeSync(fd);
  }
}

function findUnpacked() {
  const rel = path.join(ROOT, 'release');
  if (!fs.existsSync(rel)) return null;
  const d = fs.readdirSync(rel).find((n) => /-unpacked$/.test(n));
  return d ? path.join(rel, d) : null;
}

function resourcesOf(dir) {
  const mac = fs.existsSync(dir) ? fs.readdirSync(dir).find((n) => n.endsWith('.app')) : null;
  return mac ? path.join(dir, mac, 'Contents', 'Resources') : path.join(dir, 'resources');
}

function sitePackages(venv) {
  const lib = path.join(venv, 'Lib', 'site-packages');
  if (fs.existsSync(lib)) return [lib];
  const posix = path.join(venv, 'lib');
  if (!fs.existsSync(posix)) return [];
  return fs.readdirSync(posix).filter((n) => /^python3/.test(n)).map((n) => path.join(posix, n, 'site-packages')).filter((p) => fs.existsSync(p));
}

const SEED = new Set(['pip', 'setuptools', 'wheel']);
// Written into every venv by uv/virtualenv itself, not by a package.
const VENV_OWN = new Set(['__pycache__', '_virtualenv.py', '_virtualenv.pth']);
const normName = (n) => n.toLowerCase().replace(/[-_.]+/g, '-');

/** Normalised names a uv-compiled lock pins ("name==version" lines). */
function lockNames(text) {
  const out = new Set();
  for (const line of text.split(/\r?\n/)) {
    const m = /^([A-Za-z0-9][A-Za-z0-9._-]*)==/.exec(line);
    if (m) out.add(normName(m[1]));
  }
  return out;
}

/**
 * What a venv holds beyond its lock: packages (by their .dist-info) the lock does not name, and
 * top-level site-packages entries no installed package's RECORD lists. Reads files only.
 */
function venvExtras(venv, names) {
  const out = [];
  for (const sp of sitePackages(venv)) {
    const entries = fs.readdirSync(sp);
    const owned = new Set();
    for (const n of entries.filter((e) => e.endsWith('.dist-info'))) {
      owned.add(n);
      const pkg = normName(n.replace(/-[^-]+\.dist-info$/, ''));
      if (!names.has(pkg) && !SEED.has(pkg)) out.push(`package ${pkg} is not in the lock`);
      const record = path.join(sp, n, 'RECORD');
      if (!fs.existsSync(record)) continue;
      for (const line of fs.readFileSync(record, 'utf8').split(/\r?\n/)) {
        const first = line.split(',')[0].split(/[\\/]/)[0];
        if (first && first !== '..') owned.add(first);
      }
    }
    for (const e of entries) if (!owned.has(e) && !VENV_OWN.has(e)) out.push(`${e} belongs to no installed package`);
  }
  return out;
}

// Well-known build and test tools, flagged even when they are not in this project's tree today
// (Vite 8 uses rolldown, not rollup or esbuild; a future tool change or a copied dev tree could bring
// them). Never flagged if the SBOM says a package of that name ships.
const KNOWN_DEV_TOOLS = ['rollup', 'esbuild', 'rolldown', 'vite', 'vitest', 'jest', 'mocha', 'webpack', 'typescript',
  'electron-builder', 'app-builder-lib', 'dmg-builder', '@electron/rebuild', 'node-gyp', '@vitejs/plugin-react', 'istanbul-lib-coverage', 'c8', 'nyc'];

/**
 * Names that only build and test tools use: every package name the node SBOM lists with scope
 * "excluded" and never with scope "required" (tools/sbom.js npmScopes), plus KNOWN_DEV_TOOLS.
 */
function devOnlyNames(sbomDoc) {
  const { npmScopes, splitKey } = require('./sbom.js');
  const { shipped, devOnlyNames: fromSbom } = npmScopes(sbomDoc);
  const shippedNames = new Set([...shipped].map((k) => splitKey(k).name));
  return new Set([...fromSbom, ...KNOWN_DEV_TOOLS.filter((n) => !shippedNames.has(n))]);
}

/** Package names of every node_modules/<name>/package.json in the archive, nested ones included. */
function asarPackages(list) {
  const out = new Map(); // name -> first path seen
  for (const p of list) {
    const m = p.match(/(?:^|\/)node_modules\/((?:@[^/]+\/)?[^/]+)\/package\.json$/);
    if (m && !out.has(m[1])) out.set(m[1], p);
  }
  return out;
}

/** The entry names of the cockpit's PC side, read from its Vite config (`const names = [...]`); null when unreadable. */
function cockpitShellNames(root = ROOT) {
  let text = '';
  try { text = fs.readFileSync(path.join(root, 'src', 'cockpit', 'vite.shell.config.mts'), 'utf8'); } catch { return null; }
  const m = /const names = \[([^\]]*)\]/.exec(text);
  const names = m ? [...m[1].matchAll(/'([\w-]+)'/g)].map((x) => x[1]) : [];
  return names.length ? names : null;
}

/**
 * What the app loads at run time and app.asar must therefore hold: the interface page, and the
 * cockpit's page, preload and PC side (electron/services/cockpit-ui.js reads dist/cockpit and
 * ../cockpit-preload.js). `list`: the archive's file names. Returns the missing ones as sentences.
 */
function requiredMissing(list, shellNames = cockpitShellNames()) {
  const have = new Set(list);
  const out = [];
  const need = (p, why) => { if (!have.has(p)) out.push(`app.asar: ${p} is missing (${why})`); };
  need('dist/next/index.html', 'the interface; run pnpm ui:build before packaging');
  need('dist/cockpit/page/index.html', 'the cockpit page; pnpm ui:build ends with cockpit:build');
  need('electron/cockpit-preload.js', 'the cockpit preload; electron-builder.yml files must keep electron/**');
  if (!shellNames) out.push('src/cockpit/vite.shell.config.mts: the list of cockpit shell entries (const names = [...]) could not be read');
  for (const n of shellNames || []) need(`dist/cockpit/shell/${n}.cjs`, 'the cockpit PC side; pnpm ui:build ends with cockpit:build');
  return out;
}

function check(dir, pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')), devNames = null) {
  const problems = [];
  const notes = [];
  const res = resourcesOf(dir);
  const asar = path.join(res, 'app.asar');
  if (!fs.existsSync(asar)) return { problems: [`no app.asar under ${res}`], notes, entries: 0 };
  const list = asarList(asar);
  const devOnly = Object.keys(pkg.devDependencies || {}).filter((n) => !(n in (pkg.dependencies || {})));
  const top = new Set(list.filter((p) => /^node_modules\/(@[^/]+\/)?[^/]+\/$/.test(p)).map((p) => p.slice('node_modules/'.length, -1)));
  for (const n of devOnly) if (top.has(n)) problems.push(`app.asar: node_modules/${n} is a devDependency`);
  // Packages that come in through other packages, at any depth (a copied dev tree, a wrong filter).
  let names = devNames;
  if (!names) {
    try { names = devOnlyNames(); } catch (e) { problems.push(`docs/sbom/node.cdx.json unreadable (${e.message}); run node tools/sbom.js`); names = new Set(); }
  }
  for (const [n, p] of asarPackages(list)) {
    if (names.has(n) && !(devOnly.includes(n) && top.has(n) && p === `node_modules/${n}/package.json`)) problems.push(`app.asar: ${p} is a build or test tool (only development packages use ${n})`);
  }
  for (const f of ['tests/', 'tools/', 'coverage/', '.venv-dev/', 'src/']) if (list.includes(f)) problems.push(`app.asar: ${f} must not ship`);
  problems.push(...requiredMissing(list));

  for (const eng of ['jarvis-voice', 'jarvis-computer']) {
    const base = path.join(res, eng);
    if (!fs.existsSync(base)) { problems.push(`resources/${eng} missing`); continue; }
    if (fs.existsSync(path.join(base, 'tests'))) problems.push(`resources/${eng}/tests/ must not ship`);
    const stack = [base];
    while (stack.length) {
      const d = stack.pop();
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        const rel = path.relative(res, p).split(path.sep).join('/');
        if (e.isDirectory()) {
          if (e.name === 'htmlcov' || e.name === '.pytest_cache') problems.push(`${rel}/ must not ship`);
          stack.push(p);
        } else if (e.name === 'requirements-dev.txt' || /^\.coverage/.test(e.name)) {
          problems.push(`${rel} must not ship`);
        }
      }
    }
  }

  for (const rt of ['voice-runtime', 'computer-runtime', 'wake-runtime']) {
    const venv = path.join(res, rt, 'venv');
    if (!fs.existsSync(venv)) { notes.push(`resources/${rt}/venv not present`); continue; }
    for (const sp of sitePackages(venv)) {
      for (const n of fs.readdirSync(sp)) if (/^(coverage|pip_audit|pip-audit)([-_.]|$)/i.test(n)) problems.push(`${rt}: ${n} is a development tool`);
    }
    if (rt === 'computer-runtime') {
      const names = lockNames(fs.readFileSync(path.join(ROOT, 'jarvis-computer', 'requirements.lock.txt'), 'utf8'));
      for (const x of venvExtras(venv, names)) problems.push(`${rt}: ${x} (run node tools/setup-runtimes.js computer)`);
    }
  }
  const lic = licenceProblems(res, { asar, list });
  problems.push(...lic.problems);
  notes.push(...lic.notes);
  return { problems, notes, entries: list.length };
}

// ─── licences ────────────────────────────────────────────────────────────────

/** The bytes of one packed file of an asar archive (null when it is unpacked or missing). */
function asarRead(file, entry) {
  const fd = fs.openSync(file, 'r');
  try {
    const head = Buffer.alloc(16);
    fs.readSync(fd, head, 0, 16, 0);
    const headerSize = head.readUInt32LE(4);
    const jsonLen = head.readUInt32LE(12);
    const json = Buffer.alloc(jsonLen);
    fs.readSync(fd, json, 0, jsonLen, 16);
    let node = JSON.parse(json.toString('utf8'));
    for (const part of entry.split('/')) {
      node = node && node.files ? node.files[part] : null;
      if (!node) return null;
    }
    if (node.unpacked || node.offset === undefined) return null;
    const buf = Buffer.alloc(node.size);
    fs.readSync(fd, buf, 0, node.size, 8 + headerSize + Number(node.offset));
    return buf;
  } finally {
    fs.closeSync(fd);
  }
}

/** Which system an unpacked build is for, from its layout (not from the machine running this). */
function packageOs(res) {
  if (/\.app[\\/]Contents[\\/]Resources[\\/]?$/.test(res)) return 'macos';
  let siblings = [];
  try { siblings = fs.readdirSync(path.join(res, '..')); } catch { /* none */ }
  return siblings.some((n) => /\.exe$/i.test(n)) ? 'windows' : 'linux';
}

/** Every file under `dir`, as paths relative to it with forward slashes. */
function walkFiles(dir) {
  const out = [];
  const stack = [''];
  while (stack.length) {
    const rel = stack.pop();
    let entries = [];
    try { entries = fs.readdirSync(path.join(dir, rel), { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) { out.push(`${r}/`); stack.push(r); } else out.push(r);
    }
  }
  return out;
}

/**
 * Licence problems of a package's resources folder (see the header). `asar` / `list`: app.asar and
 * its file list (optional, for the npm checks). Returns { problems, notes }.
 */
function licenceProblems(res, { asar = null, list = null, os = null } = {}) {
  const rules = require('./package-rules');
  const { metadata } = require('./gen-notices');
  const { isStub } = require('./pe-stub');
  const problems = [];
  const notes = [];
  const sysOs = os || packageOs(res);

  const noticesFile = path.join(res, 'licenses', 'THIRD_PARTY_NOTICES.txt');
  const notices = fs.existsSync(noticesFile) ? fs.readFileSync(noticesFile, 'utf8') : null;
  if (!notices) problems.push('resources/licenses/THIRD_PARTY_NOTICES.txt missing (tools/prepare-dist.js writes it; electron-builder.yml copies release/stage/licenses)');

  for (const rt of ['voice-runtime', 'computer-runtime', 'wake-runtime']) {
    const base = path.join(res, rt);
    if (!fs.existsSync(base)) continue;
    const hits = new Map(); // rule glob -> { rule, count, first }
    for (const rel of walkFiles(base)) {
      const clean = rel.replace(/\/$/, '');
      const rule = rules.excludedBy(rt, clean);
      if (rule && !rule.replaced) {
        const h = hits.get(rule.glob) || { rule, count: 0, first: clean };
        h.count += 1;
        hits.set(rule.glob, h);
        continue;
      }
      if (/(^|\/)espeak-ng-data$/.test(clean)) problems.push(`${rt}/${clean}/: espeak-ng data (GPL-3.0-or-later) must not ship`);
      const base2 = path.basename(clean);
      if (/^libx26[45][-.]/i.test(base2) && !rel.endsWith('/')) {
        const file = path.join(base, clean);
        if (/\.dll$/i.test(base2)) {
          if (!isStub(fs.readFileSync(file))) problems.push(`${rt}/${clean}: the GPL encoder itself, not the stand-in (run node tools/prepare-dist.js; electron-builder.yml copies release/stage/voice-runtime-overlay)`);
        } else if (sysOs === 'windows') {
          problems.push(`${rt}/${clean}: a GPL encoder library`);
        } else {
          notes.push(`open (LIC-06): ${rt}/${clean} is PyAV's GPL encoder; no stand-in exists for ${sysOs} yet`);
        }
      }
      const m = /(^|\/)([^/]+)\.dist-info\/$/.exec(rel);
      if (m) {
        const meta = metadata(path.join(base, clean));
        const norm = String(meta.name).toLowerCase().replace(/[-_.]+/g, '-');
        if (rules.FORBIDDEN_PY[norm]) problems.push(`${rt}: ${meta.name} ${meta.version} must not ship (${rules.FORBIDDEN_PY[norm]})`);
        else if (rules.gplOnly(meta.licence)) problems.push(`${rt}: ${meta.name} ${meta.version} is GPL (${meta.licence})`);
        if (notices && meta.name && !notices.includes(`${meta.name} ${meta.version}`)) problems.push(`notices: ${rt} ${meta.name} ${meta.version} is not in THIRD_PARTY_NOTICES.txt`);
      }
    }
    for (const h of hits.values()) problems.push(`${rt}/${h.first}${h.count > 1 ? ` and ${h.count - 1} more` : ''}: must not ship (${h.rule.why}; electron-builder.yml filter "${h.rule.glob}")`);
  }

  // The Claude Code CLI: Anthropic's proprietary program, fetched on the user's yes, never shipped.
  for (const rel of walkFiles(res)) {
    if (/(^|\/)claude\.exe$/i.test(rel) || /(^|\/)claude_agent_sdk\/_bundled\/./.test(rel)) problems.push(`${rel}: the Claude Code CLI must not ship (electron/services/addons/brain-cli.js fetches it)`);
  }

  if (asar && list) {
    for (const p of list) {
      const mm = p.match(/(?:^|\/)node_modules\/((?:@[^/]+\/)?[^/]+)\/package\.json$/);
      if (!mm) continue;
      let pj = null;
      try { pj = JSON.parse(String(asarRead(asar, p) || '')); } catch { pj = null; }
      if (!pj) continue;
      const licence = typeof pj.license === 'string' ? pj.license : (pj.license && pj.license.type) || '';
      if (rules.gplOnly(licence)) problems.push(`app.asar: ${pj.name}@${pj.version} is GPL (${licence})`);
      if (notices && pj.name && !notices.includes(`${pj.name} `)) problems.push(`notices: app.asar ${pj.name}@${pj.version} is not in THIRD_PARTY_NOTICES.txt`);
    }
  }
  return { problems: [...new Set(problems)], notes: [...new Set(notes)] };
}

if (require.main === module) {
  const dir = process.argv[2] ? path.resolve(process.argv[2]) : findUnpacked();
  if (!dir || !fs.existsSync(dir)) { console.error('No unpacked build found. Build one (electron-builder --dir) or pass its folder.'); process.exit(2); }
  const { problems, notes, entries } = check(dir);
  console.log(`${dir}: app.asar ${entries} entries`);
  for (const n of notes) console.log(`note: ${n}`);
  for (const p of problems) console.error(`FAIL: ${p}`);
  console.log(problems.length ? `${problems.length} problem(s)` : 'no development tools and no licence problems found in the package; the interface and the cockpit are in it');
  process.exit(problems.length ? 1 : 0);
}

module.exports = { requiredMissing, cockpitShellNames, asarList, asarPackages, devOnlyNames, check, lockNames, venvExtras, KNOWN_DEV_TOOLS, licenceProblems, asarRead, packageOs };
