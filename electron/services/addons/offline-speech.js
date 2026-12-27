'use strict';
/**
 * The offline speech pack: listening, speaking and the wake word on this PC with no internet
 * (jarvis-voice/jarvis_voice/offline_voice.py, wake_word_bg.py). Off by default; the cloud speech
 * path needs none of it.
 *
 * Why it is not in the installer (docs/qa/LICENSE_AND_DISTRIBUTION_AUDIT.md, Y-3, M-1 to M-7):
 *   - sherpa-onnx's native library is built with espeak-ng (GPL-3.0-or-later) linked in, and the
 *     two voices carry espeak-ng's data (GPL-3.0-or-later);
 *   - the English voice (Piper "Lessac") was trained on recordings released for research use, and
 *     the wake-word model on GigaSpeech, whose access terms are non-commercial.
 * So the user fetches them from their original publishers, with each licence shown first:
 *   pack "offline-speech"      sherpa-onnx + sherpa-onnx-core wheels from PyPI (pip, the hashes of
 *                              jarvis-voice/requirements.lock.txt, offline-speech.lock.txt beside this
 *                              file), and the models of offline-models.js marked pack "offline-speech"
 *                              from the sherpa-onnx GitHub releases (pinned sha256, checked in a scratch
 *                              folder before anything reaches the models folder);
 *   pack "offline-ears-small"  the more accurate Whisper small ears (needs the pack above).
 *
 * Installed under <userData>/addons/offline-speech/ (site-packages/ and models/). The engine gets
 * JARVIS_VOICE_ADDON_SITE and JARVIS_OFFLINE_MODELS (voice-beta-manager), the wake word the same
 * folders (main.js wakePython). A development tree whose voice runtime still has sherpa-onnx and
 * the models (voice-runtime/models/offline) keeps using those: nothing to download.
 */
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const { MODELS } = require('./offline-models');
const { downloadTo, fileSha256, DownloadError } = require('./download');

const ALLOW_HOSTS = ['github.com', 'objects.githubusercontent.com', 'release-assets.githubusercontent.com'];
const LOCK_FILE = path.join(__dirname, 'offline-speech.lock.txt');
const WHEELS = ['sherpa-onnx', 'sherpa-onnx-core'];

const PROGRAM_LICENCE = {
  name: 'sherpa-onnx and sherpa-onnx-core 1.13.8 (k2-fsa), from PyPI',
  spdx: 'Apache-2.0; built with espeak-ng (GPL-3.0-or-later)',
  terms: 'The espeak-ng part is free software under the GNU GPL version 3 or later; its source is at https://github.com/espeak-ng/espeak-ng.',
};

const PACKS = Object.freeze({
  'offline-speech': { wheels: true, requires: null },
  'offline-ears-small': { wheels: false, requires: 'offline-speech' },
});

const modelsOf = (pack) => MODELS.filter((m) => m.pack === pack);

/** The lines of a uv-compiled lock that pin `names` (with their hashes): pip --require-hashes input. */
function lockSubset(lockText, names = WHEELS) {
  const out = [];
  let on = false;
  for (const line of String(lockText).replace(/\r\n/g, '\n').split('\n')) {
    if (/^[A-Za-z0-9]/.test(line)) on = names.some((n) => line.startsWith(`${n}==`));
    if (on && line.trim() && !line.trim().startsWith('#')) out.push(line);
  }
  return `${out.join('\n')}\n`;
}

function root(userDataDir) { return path.join(userDataDir, 'addons', 'offline-speech'); }
function siteDir(userDataDir) { return path.join(root(userDataDir), 'site-packages'); }
function modelsDir(userDataDir) { return path.join(root(userDataDir), 'models'); }
function markerFile(userDataDir, pack) { return path.join(root(userDataDir), `${pack}.json`); }

/** Files of a model are all there (sizes only; the hashes were checked when it was downloaded). */
function modelPresent(dir, model) {
  return Object.keys(model.files).every((rel) => fs.existsSync(path.join(dir, rel)))
    && (model.dirs || []).every((rel) => fs.existsSync(path.join(dir, rel)));
}

/** Is `pack` downloaded into the data folder? */
function installed(userDataDir, pack) {
  const spec = PACKS[pack];
  if (!spec || !fs.existsSync(markerFile(userDataDir, pack))) return false;
  if (spec.wheels && !fs.existsSync(path.join(siteDir(userDataDir), 'sherpa_onnx', '__init__.py'))) return false;
  return modelsOf(pack).every((m) => modelPresent(modelsDir(userDataDir), m));
}

/** A development tree's own copy (voice-runtime with sherpa-onnx and models/offline), or null. */
function bundledCopy({ voiceRuntimeRoot, pack }) {
  if (!voiceRuntimeRoot) return null;
  const models = path.join(voiceRuntimeRoot, 'models', 'offline');
  if (!modelsOf(pack).every((m) => modelPresent(models, m))) return null;
  if (PACKS[pack]?.wheels) {
    const win = path.join(voiceRuntimeRoot, 'venv', 'Lib', 'site-packages', 'sherpa_onnx');
    let posix = false;
    try {
      const lib = path.join(voiceRuntimeRoot, 'venv', 'lib');
      posix = fs.readdirSync(lib).some((d) => fs.existsSync(path.join(lib, d, 'site-packages', 'sherpa_onnx')));
    } catch { /* no posix venv */ }
    if (!fs.existsSync(win) && !posix) return null;
  }
  return { models };
}

/** The system tar (Windows: System32\tar.exe, which reads .tar.bz2). */
function tarCommand(desc, env = process.env) {
  if (desc.os === 'windows') {
    const system = path.join(env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
    if (fs.existsSync(system)) return system;
  }
  return 'tar';
}

function run(cmd, args, { env, signal, onLine } = {}) {
  return new Promise((resolve, reject) => {
    let child;
    try { child = spawn(cmd, args, { env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }); } catch (err) { reject(err); return; }
    let tail = '';
    const keep = (d) => {
      tail = (tail + d.toString()).slice(-2000);
      if (onLine) for (const l of d.toString().split(/\r?\n/)) if (l.trim()) onLine(l.trim());
    };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    const onAbort = () => { try { child.kill(); } catch { /* gone */ } };
    signal?.addEventListener?.('abort', onAbort, { once: true });
    child.on('error', (err) => { signal?.removeEventListener?.('abort', onAbort); reject(err); });
    child.on('close', (code) => {
      signal?.removeEventListener?.('abort', onAbort);
      if (signal?.aborted) reject(new DownloadError('cancelled', 'Cancelled'));
      else if (code === 0) resolve(tail);
      else reject(Object.assign(new Error(`${path.basename(cmd)} exited with ${code}: ${tail.split('\n').filter(Boolean).slice(-3).join(' | ')}`), { code: 'tool_failed' }));
    });
  });
}

/** pip-installs the two wheels into site-packages (hash-checked, binary only, no dependencies). */
async function installWheels({ userDataDir, launch, env, signal, onProgress }) {
  if (!launch || !launch.python) throw Object.assign(new Error('The voice runtime is not installed'), { code: 'runtime_missing' });
  const base = root(userDataDir);
  fs.mkdirSync(base, { recursive: true });
  const partial = `${siteDir(userDataDir)}.partial`;
  fs.rmSync(partial, { recursive: true, force: true });
  const lock = path.join(base, 'offline-speech.lock.txt');
  fs.writeFileSync(lock, fs.readFileSync(LOCK_FILE, 'utf8'));
  onProgress?.({ step: 'program', name: 'sherpa-onnx', got: 0, total: 0 });
  await run(launch.python, ['-m', 'pip', 'install', '--no-deps', '--only-binary=:all:', '--require-hashes', '--no-input',
    '--disable-pip-version-check', '--no-cache-dir', '--no-warn-script-location', '--target', partial, '-r', lock], {
    env: { ...env, PIP_NO_INPUT: '1', PYTHONNOUSERSITE: '1' },
    signal,
  });
  if (!fs.existsSync(path.join(partial, 'sherpa_onnx', '__init__.py'))) throw Object.assign(new Error('pip finished but sherpa-onnx is not there'), { code: 'tool_failed' });
  fs.rmSync(siteDir(userDataDir), { recursive: true, force: true });
  fs.renameSync(partial, siteDir(userDataDir));
  fs.rmSync(lock, { force: true });
}

async function verifyModel(dir, model) {
  const bad = [];
  for (const [rel, expected] of Object.entries(model.files)) {
    const file = path.join(dir, rel);
    if (!fs.existsSync(file)) { bad.push(`${rel}: missing`); continue; }
    if ((await fileSha256(file)) !== expected) bad.push(`${rel}: sha256 does not match`);
  }
  for (const rel of model.dirs || []) if (!fs.existsSync(path.join(dir, rel))) bad.push(`${rel}/: missing`);
  return bad;
}

const integrity = (message) => Object.assign(new Error(message), { code: 'integrity' });

/** An archive entry that could land outside the folder it is unpacked into. */
function unsafeEntry(name) {
  const entry = String(name).replace(/\\/g, '/');
  return entry.startsWith('/') || /^[A-Za-z]:/.test(entry) || entry.split('/').includes('..');
}

/**
 * Downloads and checks one model, and only then puts it into the pack's models folder.
 *
 * The download's own sha256 is compared first with the pinned one (a single file: its hash in
 * `files`; an archive: `archiveSha256`, where offline-models.js has one): a download that does not
 * match is deleted and never unpacked. An archive is unpacked only inside the scratch folder; its
 * pinned files are checked there, and the model folder is moved into place when all of them match.
 */
async function installModel({ userDataDir, model, desc, signal, onProgress, download = downloadTo, tar = null, runTool = run }) {
  const dir = modelsDir(userDataDir);
  fs.mkdirSync(dir, { recursive: true });
  if (!(await verifyModel(dir, model)).length) return;
  const work = fs.mkdtempSync(path.join(dir, '.download-'));
  try {
    const file = path.join(work, path.basename(new URL(model.url).pathname));
    const got = await download(model.url, file, {
      allowHosts: ALLOW_HOSTS,
      hash: 'sha256',
      maxBytes: 2 * 1024 * 1024 * 1024,
      signal,
      onProgress: (bytes, total) => onProgress?.({ step: 'model', name: model.name, got: bytes, total }),
    });
    const archive = file.endsWith('.tar.bz2');
    const pinned = archive ? model.archiveSha256 : model.files[model.name];
    if (pinned) {
      const digest = got && typeof got.digestHex === 'string' ? got.digestHex : await fileSha256(file);
      if (digest !== pinned) {
        fs.rmSync(file, { force: true });
        throw integrity(`${model.name}: the download's sha256 does not match`);
      }
    }
    const stage = path.join(work, 'unpacked');
    fs.mkdirSync(stage);
    if (archive) {
      const cmd = tar || tarCommand(desc);
      const entries = [];
      await runTool(cmd, ['-tjf', file], { signal, onLine: (line) => entries.push(line) });
      const outside = entries.find(unsafeEntry);
      if (outside !== undefined) {
        fs.rmSync(file, { force: true });
        throw integrity(`${model.name}: the archive holds a path outside its folder`);
      }
      await runTool(cmd, ['-xjf', file, '-C', stage], { signal });
    } else {
      fs.mkdirSync(path.dirname(path.join(stage, model.name)), { recursive: true });
      fs.copyFileSync(file, path.join(stage, model.name));
    }
    for (const rel of model.trim || []) fs.rmSync(path.join(stage, rel), { recursive: true, force: true });
    const bad = await verifyModel(stage, model);
    if (bad.length) throw integrity(`${model.name}: ${bad.join('; ')}`);
    // Only the model's own folder (or file) is kept; anything else in the archive goes with the scratch folder.
    const target = path.join(dir, model.name);
    fs.rmSync(target, { recursive: true, force: true });
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.renameSync(path.join(stage, model.name), target);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

/** Installs a whole pack. `launch`: the voice runtime's Python (voice-runtime.js resolveLaunch). */
async function install(pack, opts) {
  const spec = PACKS[pack];
  if (!spec) throw Object.assign(new Error(`unknown pack ${pack}`), { code: 'unknown' });
  if (spec.requires && !installed(opts.userDataDir, spec.requires)) throw Object.assign(new Error('Install the offline speech pack first'), { code: 'requires' });
  fs.rmSync(markerFile(opts.userDataDir, pack), { force: true });
  if (spec.wheels) await installWheels(opts);
  for (const model of modelsOf(pack)) {
    if (opts.signal?.aborted) throw new DownloadError('cancelled', 'Cancelled');
    await installModel({ ...opts, model });
  }
  fs.writeFileSync(markerFile(opts.userDataDir, pack), `${JSON.stringify({ pack, installedAt: new Date().toISOString(), models: modelsOf(pack).map((m) => m.name) }, null, 2)}\n`);
}

/** Removes a pack (the main pack takes the small ears with it: they cannot run alone). */
function remove(pack, { userDataDir }) {
  const packs = pack === 'offline-speech' ? ['offline-ears-small', 'offline-speech'] : [pack];
  for (const p of packs) {
    fs.rmSync(markerFile(userDataDir, p), { force: true });
    for (const m of modelsOf(p)) fs.rmSync(path.join(modelsDir(userDataDir), m.name), { recursive: true, force: true });
    if (PACKS[p]?.wheels) fs.rmSync(siteDir(userDataDir), { recursive: true, force: true });
  }
}

function sizeMb(pack) {
  return modelsOf(pack).reduce((n, m) => n + (m.sizeMb || 0), 0) + (PACKS[pack]?.wheels ? 15 : 0);
}

/** What the consent card lists: the program (if any) and each model, with licence and terms. */
function licences(pack) {
  return [...(PACKS[pack]?.wheels ? [PROGRAM_LICENCE] : []), ...modelsOf(pack).map((m) => m.licence)].filter(Boolean);
}

module.exports = {
  PACKS, ALLOW_HOSTS, LOCK_FILE, WHEELS, PROGRAM_LICENCE,
  lockSubset, root, siteDir, modelsDir, installed, bundledCopy, install, remove, sizeMb, licences, modelsOf, tarCommand, installModel, verifyModel, unsafeEntry,
};
