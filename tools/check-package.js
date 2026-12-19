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
 *   - app.asar holding node_modules/<name>/package.json at any depth for a package that only build
 *     and test tools use: scope "excluded" and never "required" in docs/sbom/node.cdx.json
 *     (rolldown, app-builder-lib, @vitest/spy, node-gyp, ...), plus a short list of well-known
 *     tools not in this tree today (rollup, esbuild, webpack, jest, ...)
 *   - resources/jarvis-voice or resources/jarvis-computer holding requirements-dev.txt, .coverage
 *     data or htmlcov/
 *   - a coverage or pip-audit package inside a shipped runtime venv (voice, computer, wake)
 * Reports, without failing: engine test folders that ship today (resources/jarvis-*\/tests), so the
 * number is visible until electron-builder.yml leaves them out (owned by the packaging stream).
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

  for (const eng of ['jarvis-voice', 'jarvis-computer']) {
    const base = path.join(res, eng);
    if (!fs.existsSync(base)) { problems.push(`resources/${eng} missing`); continue; }
    const stack = [base];
    let testFiles = 0;
    while (stack.length) {
      const d = stack.pop();
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        const rel = path.relative(res, p).split(path.sep).join('/');
        if (e.isDirectory()) {
          if (e.name === 'htmlcov') problems.push(`${rel}/ must not ship`);
          stack.push(p);
        } else {
          if (e.name === 'requirements-dev.txt' || /^\.coverage/.test(e.name)) problems.push(`${rel} must not ship`);
          if (/\/tests\//.test(`/${rel}`)) testFiles += 1;
        }
      }
    }
    if (testFiles) notes.push(`resources/${eng}/tests: ${testFiles} test files ship (not a tool; left to the packaging stream)`);
  }

  for (const rt of ['voice-runtime', 'computer-runtime', 'wake-runtime']) {
    const venv = path.join(res, rt, 'venv');
    if (!fs.existsSync(venv)) { notes.push(`resources/${rt}/venv not present`); continue; }
    for (const sp of sitePackages(venv)) {
      for (const n of fs.readdirSync(sp)) if (/^(coverage|pip_audit|pip-audit)([-_.]|$)/i.test(n)) problems.push(`${rt}: ${n} is a development tool`);
    }
  }
  return { problems, notes, entries: list.length };
}

if (require.main === module) {
  const dir = process.argv[2] ? path.resolve(process.argv[2]) : findUnpacked();
  if (!dir || !fs.existsSync(dir)) { console.error('No unpacked build found. Build one (electron-builder --dir) or pass its folder.'); process.exit(2); }
  const { problems, notes, entries } = check(dir);
  console.log(`${dir}: app.asar ${entries} entries`);
  for (const n of notes) console.log(`note: ${n}`);
  for (const p of problems) console.error(`FAIL: ${p}`);
  console.log(problems.length ? `${problems.length} problem(s)` : 'no development tools found in the package');
  process.exit(problems.length ? 1 : 0);
}

module.exports = { asarList, asarPackages, devOnlyNames, check, KNOWN_DEV_TOOLS };
