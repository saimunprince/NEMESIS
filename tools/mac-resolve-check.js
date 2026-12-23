'use strict';
/**
 * macOS resolution check for the Python runtimes (PY-05), runnable on any OS with `uv` on PATH.
 *
 *   node tools/mac-resolve-check.js          check every target below, print a summary
 *   node tools/mac-resolve-check.js --json   the same summary as JSON
 *
 * It asks uv whether every pinned package has a ready-made wheel for a Mac, without a Mac:
 * `uv pip compile --no-deps --only-binary :all: --python-platform <target> --python-version 3.11`,
 * with MACOSX_DEPLOYMENT_TARGET set to the macOS version being checked. Nothing is installed.
 *
 * The supported Mac (owner decision, docs/MACOS_SUPPORT.md section 5) is Apple Silicon: the voice
 * engine on macOS 14 or newer, the app on macOS 13 or newer. Only those targets fail the run; the
 * others (Apple Silicon on macOS 13 for the voice engine, Intel) are printed so the reason they are
 * not supported stays visible.
 *
 * A pass here means "the index has a wheel for every pin"; it does not mean anything was installed
 * or run on a Mac. Development tool only (tools/ is not in the installer).
 */
const { spawnSync } = require('child_process');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const PY = '3.11';

// Packages that publish a source package only and are pure Python (no compiler needed): allowed to
// come from source. Any other package without a wheel fails the check.
const PURE_SDIST_ONLY = ['docopt'];

const TARGETS = [
  { name: 'voice, Apple Silicon, macOS 14', file: 'jarvis-voice/requirements.txt', platform: 'aarch64-apple-darwin', macos: '14.0', supported: true },
  { name: 'voice, Apple Silicon, macOS 13', file: 'jarvis-voice/requirements.txt', platform: 'aarch64-apple-darwin', macos: '13.0', supported: false },
  { name: 'voice, Intel, macOS 14', file: 'jarvis-voice/requirements.txt', platform: 'x86_64-apple-darwin', macos: '14.0', supported: false },
  { name: 'screen HUD, Apple Silicon, macOS 13', file: 'jarvis-computer/requirements.lock.txt', platform: 'aarch64-apple-darwin', macos: '13.0', supported: true },
];

/** The uv argument list for one target. Pure. */
function compileArgs(target, py = PY) {
  const args = ['pip', 'compile', '--no-deps', '--only-binary', ':all:'];
  for (const name of PURE_SDIST_ONLY) args.push('--no-binary', name);
  args.push('--python-platform', target.platform, '--python-version', py, '--no-header', '--quiet', target.file);
  return args;
}

/** The package uv names as having no usable wheel, from its error text, or ''. Pure. */
function missingWheel(stderr) {
  const m = /Because ([A-Za-z0-9_.-]+)==([^\s]+) has no usable wheels/.exec(String(stderr || ''));
  return m ? `${m[1]}==${m[2]}` : '';
}

/** Exit code for a list of results: 1 when a supported target failed, else 0. Pure. */
function exitCode(results) {
  return results.some((r) => r.supported && !r.ok) ? 1 : 0;
}

function runTarget(target, spawn = spawnSync) {
  const r = spawn('uv', compileArgs(target), {
    cwd: ROOT, encoding: 'utf8', shell: false, env: { ...process.env, MACOSX_DEPLOYMENT_TARGET: target.macos },
  });
  if (r.error) return { ...target, ok: false, detail: `uv could not run: ${r.error.code || r.error.message}` };
  if (r.status === 0) return { ...target, ok: true, detail: 'every pin has a wheel' };
  const pkg = missingWheel(r.stderr);
  return { ...target, ok: false, detail: pkg ? `no wheel: ${pkg} (uv stops at the first one)` : String(r.stderr || '').trim().split(/\r?\n/).slice(-3).join(' ') };
}

function main() {
  const results = TARGETS.map((t) => runTarget(t));
  if (process.argv.includes('--json')) console.log(JSON.stringify(results, null, 2));
  else {
    for (const r of results) console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.name}${r.supported ? '' : ' (not supported)'}: ${r.detail}`);
    console.log('\nA wheel for every pin is not an install: nothing was run on a Mac.');
  }
  process.exit(exitCode(results));
}

if (require.main === module) main();

module.exports = { TARGETS, PURE_SDIST_ONLY, compileArgs, missingWheel, exitCode, runTarget };
