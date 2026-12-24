'use strict';
// Written from docs/cleanroom/services-b.md (clean-room, 24 Dec 2026).
//
// Finds the Python that runs the voice engine (jarvis-voice/server.py), the script itself, and
// whether the installer shipped compiled bytecode that matches that Python.

const { existsSync, readFileSync } = require('fs');
const { join, relative, resolve, isAbsolute } = require('path');
const { voiceEngineBlock } = require('../platform/engine-support');
const paths = require('../platform/paths');
const pyRuntime = require('./python-runtime');

const REPO_DIR = join(__dirname, '..', '..');
const OVERRIDE_VAR = 'JARVIS_VOICE_PYTHON';
const SERVER_REL = ['jarvis-voice', 'server.py'];

/** Shape every launch answer the same way. */
function launchOf(python, mode, venv, problem) {
  return { python, env: {}, mode, venvPython: venv, problem };
}

/** Candidate locations, the installed resources folder first when there is one. */
function candidates(...parts) {
  const roots = [REPO_DIR];
  if (process.resourcesPath) roots.unshift(process.resourcesPath);
  return roots.map((r) => join(r, ...parts));
}

const firstThere = (list) => list.find(existsSync) || null;

function findVoiceRuntimeRoot() {
  return firstThere(candidates('voice-runtime'));
}

function resolveServerScript() {
  return firstThere(candidates(...SERVER_REL));
}

// Dev-only fallback: a Voice Lab venv beside the repo or inside it.
function labPythons() {
  const inVenv = paths.venvPython('.venv');
  return [join(REPO_DIR, '..', 'voice-lab', inVenv), join(REPO_DIR, 'voice-lab', inVenv)];
}

function resolveLaunch() {
  const chosen = process.env[OVERRIDE_VAR];
  if (chosen && existsSync(chosen)) return launchOf(chosen, 'override', chosen, null);

  const refusal = voiceEngineBlock();
  if (refusal) return launchOf(null, null, null, refusal);

  const root = findVoiceRuntimeRoot();
  const viaVenv = root ? pyRuntime.venvLaunch(root, 'Voice Runtime') : null;
  if (viaVenv && viaVenv.python) return viaVenv;

  const why = (viaVenv && viaVenv.problem) || 'voice-runtime folder not found';
  const failed = launchOf(null, null, viaVenv ? viaVenv.venvPython : null, why);
  const shipped = Boolean(process.resourcesPath) && !process.defaultApp;
  if (shipped) return failed;

  const lab = firstThere(labPythons());
  return lab ? launchOf(lab, 'lab', lab, null) : failed;
}

function resolvePython() {
  return resolveLaunch().python;
}

/** The installer's bytecode marker, but only when it fits exactly this venv's Python. */
function readShippedBytecode(root) {
  if (!root) return null;
  const text = (file) => readFileSync(file, 'utf8');
  let marker;
  let cfg;
  try {
    const raw = text(join(root, 'bytecode.json'));
    cfg = text(join(root, 'venv', 'pyvenv.cfg'));
    marker = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!marker || marker.format !== 1) return null;
  if (marker.invalidation !== 'unchecked-hash') return null;
  const count = Number(marker.compiled);
  if (!(count > 0)) return null;
  const v = cfg.match(/^version(?:_info)?\s*=\s*(\d+)\.(\d+)/m);
  if (!v || marker.cacheTag !== ['cpython-', v[1], v[2]].join('')) return null;
  return { cacheTag: marker.cacheTag, compiled: count };
}

function liesWithin(dir, file) {
  const rel = relative(resolve(dir), resolve(file));
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
}

const BUILD_COMMAND = '`npm run build:voice-runtime`';
const HOW_TO_FIX = `Run ${BUILD_COMMAND}, or set ${OVERRIDE_VAR}.`;
const NO_SERVER = `server.py: ${SERVER_REL.join('/')} not found.`;

function describeRuntime() {
  const launch = resolveLaunch();
  const server = resolveServerScript();
  const root = findVoiceRuntimeRoot();

  const missing = [];
  if (!launch.python) {
    const reason = launch.problem || 'bundled venv not found';
    const checked = labPythons().join(' | ');
    missing.push(`Python (voice-runtime): ${reason}. ${HOW_TO_FIX} In dev these were also checked: ${checked}`);
  }
  if (!server) missing.push(NO_SERVER);

  const usesShippedVenv = Boolean(launch.python && root && launch.venvPython && liesWithin(root, launch.venvPython));
  const report = { root, server, missing, ok: !missing.length };
  report.python = launch.python;
  report.launchMode = launch.mode;
  report.env = launch.env;
  report.bytecode = usesShippedVenv ? readShippedBytecode(root) : null;
  return report;
}

module.exports = {
  describeRuntime,
  findVoiceRuntimeRoot,
  readShippedBytecode,
  resolveServerScript,
  resolvePython,
  resolveLaunch,
};
