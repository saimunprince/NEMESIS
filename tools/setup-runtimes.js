'use strict';
/**
 * Builds the Python runtimes the ported services expect, in the DEV layout
 * (repo root; see services/python-runtime.js, voice-runtime.js, computer-runtime.js):
 *
 *   python-runtime/python/        bundled CPython 3.11 (copied from uv's managed install)
 *   voice-runtime/venv/           jarvis-voice engine  (pinned list, --no-deps, like the reference)
 *   computer-runtime/venv/        jarvis-computer screen HUD (its hashed lock, pip sync --require-hashes)
 *   wake-runtime/venv/            wake word (SpeechRecognition + PyAudio)
 *
 * Idempotent. Needs `uv` on PATH. Usage: node tools/setup-runtimes.js [voice|computer|wake|python]
 *
 * One package source per runtime (remediation P1 cross-platform): the voice engine installs
 * jarvis-voice/requirements.txt (exact pins, --no-deps), the screen HUD jarvis-computer/requirements.lock.txt
 * (INS-07: exact pins with sha256 hashes, pip sync --require-hashes; made by tools/py-lock.js from
 * jarvis-computer/requirements.txt, whose ranges are only the lock's input).
 * A lock that no longer matches its inputs stops the setup instead of installing something untested.
 * Differences between Windows, Linux and macOS are environment markers inside those files, not lists
 * in this script. What is still decided
 * here per system (the import check, the PyAudio note, the macOS voice-runtime limits) comes
 * from planRuntimes(), which is pure and tested on any OS (tests/node/platform-setup-runtimes.test.js).
 */
const { spawnSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { current } = require('../electron/platform');
const { pythonFindArgs, pythonHomeProblem } = require('./python-home');

const ROOT = path.resolve(__dirname, '..');
const PY = '3.11';

const VOICE_REQS = path.join(ROOT, 'jarvis-voice', 'requirements.txt');
const COMPUTER_REQS = path.join(ROOT, 'jarvis-computer', 'requirements.txt');
// INS-07: what the HUD runtime is installed from. requirements.txt (open >= ranges) is only the input
// tools/py-lock.js makes this lock from; installing the ranges gave a different
// runtime on another day than the one tested and listed in the SBOM.
const COMPUTER_LOCK = path.join(ROOT, 'jarvis-computer', 'requirements.lock.txt');

/**
 * What this system needs, from the resolver's os and arch and the kernel release (`os.release()`;
 * Darwin 23 is macOS 14). Pure: { win, voice, computer, wake }.
 *   voice.blocked     a sentence when the voice runtime cannot be installed here, else ''
 *   computer.check    the import line run after the install
 *   wake.pyaudioHelp  what to say when PyAudio does not build
 *   wake.sounddevice  the sounddevice pin installed off Windows (its macOS wheels carry PortAudio; PY-17)
 */
function planRuntimes({ os: osName, arch, release = '' }) {
  const win = osName === 'windows';
  const mac = osName === 'macos';
  let voiceBlocked = '';
  if (mac && arch === 'x64') {
    // PY-05: no x86_64 macOS wheel for onnxruntime 1.24.4 (and no source package), cryptography
    // 50.0.2 or loudness 0.2.0 (read from PyPI on 10 Dec 2026; the same three, and only those,
    // in a uv 0.12.19 dry run at macOS 14 on 19 Dec 2026; tools/mac-resolve-check.js repeats it).
    // Owner decision (docs/MACOS_SUPPORT.md section 5): Apple Silicon only; Intel is not planned.
    voiceBlocked = 'The voice engine runs on Apple Silicon Macs only (macOS 14 or newer); an Intel Mac is not supported: onnxruntime 1.24.4, cryptography 50.0.2 and loudness 0.2.0 have no x86_64 macOS wheel (PY-05).';
  } else if (mac && arch === 'arm64') {
    const major = Number(String(release).split('.')[0]) || 0;
    // uv 0.12.19 dry run, 19 Dec 2026: every pin resolves for aarch64-apple-darwin at macOS 14;
    // at macOS 13 av 17.1.0 has no wheel (onnxruntime's arm64 wheel is tagged macosx_14_0 too).
    if (major && major < 23) voiceBlocked = 'The voice engine needs macOS 14 or newer on Apple Silicon: the av and onnxruntime wheels are built for macOS 14 (PY-05). Update macOS, then run this again.';
  }
  // The HUD imports numpy and Pillow only; neither opens a display, so the same check passes over
  // SSH and in CI on every system (PY-04, CI-06).
  const check = 'import numpy, PIL; print("computer venv ok")';
  // PyAudio has no ready-made package off Windows: it compiles against PortAudio's headers.
  // Off Windows sounddevice is installed as well (PY-17): its macOS wheels carry PortAudio, so a
  // Mac needs no compiler; on Linux it uses the system libportaudio, and the wake word still falls
  // back to pw-record / parecord / arecord.
  const pyaudioHelp = mac
    ? 'PyAudio not built (it needs PortAudio headers): the wake word uses sounddevice instead, whose macOS wheel carries PortAudio.'
    : 'PyAudio not built (PortAudio headers missing): the wake word will use sounddevice with the system PortAudio, or the system recorder (pw-record, parecord or arecord).';
  return {
    win,
    voice: { requirements: VOICE_REQS, blocked: voiceBlocked },
    computer: { lock: COMPUTER_LOCK, requirements: COMPUTER_REQS, check },
    wake: { pyaudioRequired: win, pyaudioHelp, sounddevice: win ? '' : 'sounddevice==0.5.6' },
  };
}

/**
 * The `uv` argument lists that fill the computer runtime (INS-07). Pure. One sync from the hashed
 * lock: `pip sync` installs exactly the lock (no dependency resolution: the lock is already the
 * whole set) and uninstalls every package the lock does not name, so a venv made from an older lock
 * loses what was taken out of it (installing alone never removes anything). --require-hashes refuses
 * a file whose sha256 is not in the lock. uv keeps the venv's seed packages (pip, setuptools).
 */
function computerInstall(plan, py) {
  return [['pip', 'sync', '--python', py, '--require-hashes', plan.computer.lock]];
}

/** sha256 of a lock's text with LF line endings: recorded in runtime.json as the lock the venv was made from. */
function lockDigest(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n')).digest('hex');
}

/**
 * True when an existing computer-runtime/venv was made from another lock, or by an older setup that
 * recorded none (runtime.json `lockSha256`). Such a venv is made again from nothing: `pip sync` takes
 * out the packages a lock no longer names, but not files they generated at run time (comtypes/gen of
 * the removed sidecar, for one). Pure.
 */
function venvFromOtherLock(runtimeJson, digest) {
  return !runtimeJson || runtimeJson.lockSha256 !== digest;
}

/** '' when the computer lock matches its input files, else the sentence to print (no uv, no network). */
function computerLockProblem(root = ROOT) {
  const { staleLocks, INPUTS } = require('./py-lock');
  const stale = staleLocks(root).find((x) => x.which === 'computer');
  if (!stale) return '';
  return `${stale.lock} was made from other inputs than ${INPUTS.computer.files.join(' and ')} (or is missing). `
    + 'Run `node tools/py-lock.js computer` on a machine with the tested runtime, then run this again.';
}

function main() {
  const desc = current();
  const plan = planRuntimes({ os: desc.os, arch: desc.arch, release: os.release() });
  const win = plan.win;
  const only = new Set(process.argv.slice(2));
  const want = (n) => only.size === 0 || only.has(n);

  // Everything runs WITHOUT a shell: cmd.exe would turn `numpy>=1.26,<3` into redirections and
  // mangle `-c "import …; print()"`. So resolve uv to an absolute path once.
  function which(name) {
    const r = spawnSync(win ? 'where' : 'which', [name], { encoding: 'utf8' });
    const first = (r.stdout || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean)[0];
    if (!first) { console.error(`${name} not found on PATH`); process.exit(1); }
    return first;
  }
  const UV = which('uv');

  function run(cmd, args, opts = {}) {
    if (cmd === 'uv') cmd = UV;
    console.log(`\n$ ${cmd} ${args.join(' ')}`);
    const r = spawnSync(cmd, args, { stdio: 'inherit', shell: false, cwd: ROOT, ...opts });
    if (r.status !== 0) {
      console.error(`${cmd} failed (${r.status})`);
      process.exit(r.status || 1);
    }
  }
  function out(cmd, args) {
    if (cmd === 'uv') cmd = UV;
    const r = spawnSync(cmd, args, { encoding: 'utf8', shell: false, cwd: ROOT });
    if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')} failed: ${r.stderr}`);
    return r.stdout.trim();
  }
  function venvPython(root) {
    return path.join(root, 'venv', win ? 'Scripts' : 'bin', win ? 'python.exe' : 'python');
  }
  function ensureVenv(root) {
    if (!fs.existsSync(venvPython(root))) run('uv', ['venv', path.join(root, 'venv'), '--python', PY, '--seed']);
    return venvPython(root);
  }
  function writeRuntimeJson(root, extra = {}) {
    fs.writeFileSync(
      path.join(root, 'runtime.json'),
      JSON.stringify({ layoutVersion: 1, builtAt: new Date().toISOString(), pythonVersion: PY, builtBy: 'tools/setup-runtimes.js', ...extra }, null, 2),
    );
  }

  // 0. uv-managed CPython 3.11 → python-runtime/python (venvLaunch needs a real `home` dir)
  if (want('python') || want('voice') || want('computer')) {
    run('uv', ['python', 'install', PY]);
    // INS-06: uv's own CPython only; a plain `uv python find` answers an active venv first.
    const exe = out('uv', pythonFindArgs(PY));
    // Windows: python.exe sits in the install folder itself. Mac/Linux: it is in <prefix>/bin, and
    // services/python-runtime.js expects python-runtime/python/bin, so link the prefix.
    const home = win ? path.dirname(exe) : path.dirname(path.dirname(exe));
    const found = pythonHomeProblem(home, { win, version: PY });
    if (found) {
      console.error(`\nuv answered ${exe}, which is not a Python to bundle: ${found}. Deactivate any venv and run this again.`);
      process.exit(1);
    }
    const dest = path.join(ROOT, 'python-runtime', 'python');
    // An earlier run may have linked a venv (INS-06): such a link is made again, not kept.
    const kept = pythonHomeProblem(dest, { win, version: PY });
    if (kept) {
      if (fs.existsSync(dest)) console.log(`\n${dest} is not usable (${kept}); linking it again`);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      let link = false;
      try { link = fs.lstatSync(dest).isSymbolicLink(); } catch { /* none */ }
      // A link (junction) is removed itself, never followed into the folder it points at.
      if (link) { try { fs.unlinkSync(dest); } catch { fs.rmdirSync(dest); } }
      else { try { fs.rmSync(dest, { recursive: true, force: true }); } catch { /* none */ } }
      try {
        // A junction needs no admin rights and no copy; the venvs' pyvenv.cfg `home` can point at it.
        fs.symlinkSync(home, dest, win ? 'junction' : 'dir');
        console.log(`\nlinked ${dest} -> ${home}`);
      } catch (err) {
        console.log(`\nlink failed (${err.code || err.message}); copying ${home} -> ${dest}`);
        fs.mkdirSync(dest, { recursive: true });
        fs.cpSync(home, dest, { recursive: true, dereference: true, force: true });
      }
    }
    writeRuntimeJson(path.join(ROOT, 'python-runtime'), { uvPython: exe });
  }

  // 1. voice: exact pins, --no-deps (the reference excludes numba/llvmlite/resampy/opencv/sympy/mpmath on purpose)
  if (want('voice')) {
    if (plan.voice.blocked) {
      console.error(`\n${plan.voice.blocked}`);
      process.exit(1);
    }
    const root = path.join(ROOT, 'voice-runtime');
    const py = ensureVenv(root);
    run('uv', ['pip', 'install', '--python', py, '--no-deps', '-r', path.join(ROOT, 'jarvis-voice', 'requirements.txt')]);
    // selftest-equivalent: the heavy imports must resolve (docx / openpyxl / pptx: Word, Excel and PowerPoint output)
    run(py, ['-c', 'import pipecat, aiortc, google.genai, onnxruntime, soxr, claude_agent_sdk, docx, openpyxl, pptx; print("voice venv ok")']);
    writeRuntimeJson(root, { requirements: 'jarvis-voice/requirements.txt' });
  }

  // 2. computer: the hashed lock (INS-07); the same lock serves every system.
  if (want('computer')) {
    const problem = computerLockProblem();
    if (problem) {
      console.error(`\n${problem}`);
      process.exit(1);
    }
    const root = path.join(ROOT, 'computer-runtime');
    const digest = lockDigest(plan.computer.lock);
    let built = null;
    try { built = JSON.parse(fs.readFileSync(path.join(root, 'runtime.json'), 'utf8')); } catch { /* none yet */ }
    if (fs.existsSync(path.join(root, 'venv')) && venvFromOtherLock(built, digest)) {
      console.log('\ncomputer-runtime/venv was made from another lock: making it again');
      fs.rmSync(path.join(root, 'venv'), { recursive: true, force: true });
    }
    const py = ensureVenv(root);
    for (const args of computerInstall(plan, py)) run('uv', args);
    run(py, ['-c', plan.computer.check]);
    writeRuntimeJson(root, { requirements: 'jarvis-computer/requirements.lock.txt', lockSha256: digest });
  }

  // 3. wake word: what python-embedded shipped
  if (want('wake')) {
    const root = path.join(ROOT, 'wake-runtime');
    const py = ensureVenv(root);
    if (plan.wake.pyaudioRequired) {
      run('uv', ['pip', 'install', '--python', py, 'SpeechRecognition==3.17.0', 'PyAudio==0.2.14']);
      run(py, ['-c', 'import speech_recognition, pyaudio; print("wake venv ok")']);
      writeRuntimeJson(root);
    } else {
      run('uv', ['pip', 'install', '--python', py, 'SpeechRecognition==3.17.0']);
      console.log(`\n$ uv pip install PyAudio==0.2.14 (optional)`);
      const r = spawnSync(UV, ['pip', 'install', '--python', py, 'PyAudio==0.2.14'], { encoding: 'utf8', shell: false, cwd: ROOT });
      const pyaudio = r.status === 0;
      console.log(pyaudio ? 'PyAudio installed' : plan.wake.pyaudioHelp);
      let sounddevice = false;
      if (plan.wake.sounddevice) {
        console.log(`\n$ uv pip install ${plan.wake.sounddevice}`);
        const s = spawnSync(UV, ['pip', 'install', '--python', py, plan.wake.sounddevice], { encoding: 'utf8', shell: false, cwd: ROOT });
        sounddevice = s.status === 0;
        console.log(sounddevice ? 'sounddevice installed' : 'sounddevice could not be installed: the wake word uses PyAudio or the system recorder');
      }
      if (!pyaudio && !sounddevice && plan.wake.pyaudioHelp.includes('sounddevice instead')) {
        console.error('\nNo microphone reader for the wake word: neither PyAudio nor sounddevice installed (PY-17).');
      }
      run(py, ['-c', 'import speech_recognition; print("wake venv ok")']);
      writeRuntimeJson(root, { pyaudio, sounddevice });
    }
  }

  console.log('\nruntimes ready');
}

if (require.main === module) main();

module.exports = { planRuntimes, computerInstall, lockDigest, venvFromOtherLock, computerLockProblem, VOICE_REQS, COMPUTER_REQS, COMPUTER_LOCK };
