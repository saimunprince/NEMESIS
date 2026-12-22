'use strict';
/**
 * Development-only tools: Python coverage and dependency audits. Nothing here is part of the app
 * or the installer (tools/ is not in electron-builder.yml `files`).
 *
 *   node tools/dev-tools.js setup          .venv-dev/ (pip-audit, coverage) from the requirements-dev files
 *   node tools/dev-tools.js py-coverage    voice + computer suites under coverage.py (branch), html in coverage/py-*
 *   node tools/dev-tools.js audit          pnpm audit --prod, pnpm audit, pip-audit (voice list + the three shipped venvs)
 *
 * The shipped Python runtimes (voice-runtime/venv, computer-runtime/venv, wake-runtime/venv) are copied
 * into the installer as they are, so the dev tools are NEVER installed into them:
 *   - .venv-dev/                 its own venv (repo root, gitignored, not in the installer) with pip-audit + coverage
 *   - .venv-dev/coverage-lib/    coverage.py alone (it has no dependencies), put on PYTHONPATH only while the
 *                                tests run under the runtime's own interpreter, so the code is measured with
 *                                exactly the packages that ship and nothing of pip-audit's can shadow them.
 * tools/setup-runtimes.js installs only requirements.txt; tests/node/dev-deps-excluded.test.js guards that.
 */
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const win = require('../electron/platform').current().os === 'windows';
const DEV = path.join(ROOT, '.venv-dev');
const COV_LIB = path.join(DEV, 'coverage-lib');
const DEV_REQS = ['jarvis-voice/requirements-dev.txt', 'jarvis-computer/requirements-dev.txt'].map((f) => path.join(ROOT, f));
const PY = '3.11';

function venvPython(dir) {
  const c = [path.join(dir, 'Scripts', 'python.exe'), path.join(dir, 'bin', 'python3'), path.join(dir, 'bin', 'python')];
  return c.find((f) => fs.existsSync(f)) || null;
}
function which(name) {
  const r = spawnSync(win ? 'where' : 'which', [name], { encoding: 'utf8' });
  return (r.stdout || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean)[0] || null;
}
function run(cmd, args, opts = {}) {
  console.log(`\n$ ${path.basename(cmd)} ${args.join(' ')}`);
  const r = spawnSync(cmd, args, { stdio: 'inherit', shell: false, cwd: ROOT, ...opts });
  if (r.error) console.error(r.error.message);
  return r.status ?? 1;
}
function must(status, what) {
  if (status !== 0) { console.error(`${what} failed (${status})`); process.exit(status || 1); }
}
/** coverage==X.Y.Z from the requirements-dev files (both must agree). */
function pinned(name) {
  const found = new Set();
  for (const file of DEV_REQS) {
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      const m = line.match(new RegExp(`^\\s*${name}==([\\w.]+)\\s*(#.*)?$`, 'i'));
      if (m) found.add(m[1]);
    }
  }
  if (found.size !== 1) { console.error(`${name}: expected one exact pin across ${DEV_REQS.length} requirements-dev files, found ${[...found].join(', ') || 'none'}`); process.exit(2); }
  return [...found][0];
}

function setup() {
  const uv = which('uv');
  if (!uv) { console.error('uv not found on PATH'); process.exit(1); }
  if (!venvPython(DEV)) must(run(uv, ['venv', DEV, '--python', PY]), 'uv venv');
  const py = venvPython(DEV);
  must(run(uv, ['pip', 'install', '--python', py, ...DEV_REQS.flatMap((f) => ['-r', f])]), 'install dev tools');
  must(run(uv, ['pip', 'install', '--python', py, '--no-deps', '--target', COV_LIB, '--upgrade', `coverage==${pinned('coverage')}`]), 'install coverage-lib');
  must(run(py, ['-c', 'import pip_audit, coverage; print("dev venv ok", coverage.__version__)']), 'import check');
}

/** The venv's site-packages: Lib/site-packages on Windows, lib/pythonX.Y/site-packages elsewhere. */
function sitePackages(venv) {
  const winSite = path.join(venv, 'Lib', 'site-packages');
  if (fs.existsSync(winSite)) return winSite;
  const lib = path.join(venv, 'lib');
  let names = [];
  try { names = fs.readdirSync(lib).filter((n) => /^python3\.\d+$/.test(n)); } catch { return null; }
  const site = names.map((n) => path.join(lib, n, 'site-packages')).find((d) => fs.existsSync(d));
  return site || null;
}

function devPython() {
  const py = venvPython(DEV);
  if (!py || !fs.existsSync(path.join(COV_LIB, 'coverage'))) {
    console.error('The dev tools are not set up yet. Run: pnpm py:dev-setup');
    process.exit(2);
  }
  return py;
}

const SUITES = {
  voice: { venv: 'voice-runtime', source: 'jarvis-voice', tests: ['-m', 'unittest', 'discover', '-s', 'jarvis-voice/tests', '-t', 'jarvis-voice'] },
  computer: { venv: 'computer-runtime', source: 'jarvis-computer', tests: ['-m', 'unittest', 'discover', '-s', 'jarvis-computer/tests'] },
};

function pyCoverage(names) {
  devPython();
  let failed = 0;
  for (const name of names) {
    const s = SUITES[name];
    if (!s) { console.error(`Unknown suite "${name}". Use: ${Object.keys(SUITES).join(', ')}`); process.exit(2); }
    const py = venvPython(path.join(ROOT, s.venv, 'venv'));
    if (!py) { console.error(`The ${s.venv} Python runtime is not built yet. Run: pnpm engines:setup`); process.exit(2); }
    const out = path.join(ROOT, 'coverage', `py-${name}`);
    fs.mkdirSync(out, { recursive: true });
    const data = path.join(out, '.coverage');
    const env = { ...process.env, PYTHONPATH: [COV_LIB, process.env.PYTHONPATH].filter(Boolean).join(path.delimiter) };
    const opts = { env };
    const omit = `--omit=${s.source}/tests/*,${s.source}/bench/*`;
    const status = run(py, ['-m', 'coverage', 'run', '--branch', `--data-file=${data}`, `--source=${s.source}`, omit, ...s.tests], opts);
    if (status !== 0) { console.error(`${name} tests failed (${status})`); failed++; }
    run(py, ['-m', 'coverage', 'html', `--data-file=${data}`, '-d', out, '--title', `Jarvis ${name} engine`], opts);
    run(py, ['-m', 'coverage', 'json', `--data-file=${data}`, '-o', path.join(out, 'coverage.json')], opts);
    run(py, ['-m', 'coverage', 'report', `--data-file=${data}`, '--skip-covered', '--sort=cover'], opts);
  }
  process.exit(failed ? 1 : 0);
}

function audit() {
  const results = [];
  const pnpm = win ? 'pnpm.cmd' : 'pnpm';
  const shell = win; // pnpm is a .cmd shim on Windows
  for (const args of [['audit', '--prod'], ['audit']]) {
    console.log(`\n$ pnpm ${args.join(' ')}`);
    const r = spawnSync(pnpm, args, { stdio: 'inherit', cwd: ROOT, shell });
    results.push([`pnpm ${args.join(' ')}`, r.status]);
  }
  const py = devPython();
  const pa = (label, args) => results.push([label, run(py, ['-m', 'pip_audit', '--progress-spinner', 'off', ...args])]);
  // The voice list is fully pinned and installed with --no-deps, so it can be audited as written.
  pa('pip-audit jarvis-voice/requirements.txt', ['-r', 'jarvis-voice/requirements.txt', '--no-deps', '--disable-pip']);
  // jarvis-computer/requirements.txt uses ranges (BL-04), and wake has no file; audit what the
  // installer really ships: the three runtime venvs.
  for (const v of ['voice-runtime', 'computer-runtime', 'wake-runtime']) {
    const dir = sitePackages(path.join(ROOT, v, 'venv'));
    if (!dir) { results.push([`pip-audit ${v}`, 'not built']); continue; }
    pa(`pip-audit ${v}/venv`, ['--path', dir]);
  }
  console.log('\nSummary');
  for (const [what, status] of results) console.log(`  ${status === 0 ? 'clean' : status === 'not built' ? 'skipped (not built)' : `findings or error (exit ${status})`}  ${what}`);
  process.exit(results.some(([, s]) => s !== 0 && s !== 'not built') ? 1 : 0);
}

const [cmd, ...rest] = process.argv.slice(2);
if (cmd === 'setup') setup();
else if (cmd === 'py-coverage') pyCoverage(rest.length ? rest : Object.keys(SUITES));
else if (cmd === 'audit') audit();
else { console.error('Usage: node tools/dev-tools.js setup | py-coverage [voice|computer] | audit'); process.exit(2); }
