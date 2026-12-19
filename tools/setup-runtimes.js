'use strict';
/**
 * Builds the Python runtimes the ported services expect, in the DEV layout
 * (repo root; see services/python-runtime.js, voice-runtime.js, computer-runtime.js):
 *
 *   python-runtime/python/        bundled CPython 3.11 (copied from uv's managed install)
 *   voice-runtime/venv/           jarvis-voice engine  (pinned list, --no-deps, like the reference)
 *   computer-runtime/venv/        jarvis-computer sidecar (gui-agents --no-deps + its real deps)
 *   wake-runtime/venv/            wake word (SpeechRecognition + PyAudio)
 *
 * Idempotent. Needs `uv` on PATH. Usage: node tools/setup-runtimes.js [voice|computer|wake|python]
 *
 * One package source per runtime (remediation P1 cross-platform): the voice engine installs
 * jarvis-voice/requirements.txt, the sidecar jarvis-computer/requirements-nodeps.txt (with
 * --no-deps) and jarvis-computer/requirements.txt. Differences between Windows, Linux and macOS
 * are environment markers inside those files, not lists in this script. What is still decided
 * here per system (the import check, the PyAudio note, the macOS voice-runtime limits) comes
 * from planRuntimes(), which is pure and tested on any OS (tests/node/platform-setup-runtimes.test.js).
 */
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { current } = require('../electron/platform');

const ROOT = path.resolve(__dirname, '..');
const PY = '3.11';

const VOICE_REQS = path.join(ROOT, 'jarvis-voice', 'requirements.txt');
const COMPUTER_NODEPS = path.join(ROOT, 'jarvis-computer', 'requirements-nodeps.txt');
const COMPUTER_REQS = path.join(ROOT, 'jarvis-computer', 'requirements.txt');

/**
 * What this system needs, from the resolver's os and arch and the kernel release (`os.release()`;
 * Darwin 23 is macOS 14). Pure: { win, voice, computer, wake }.
 *   voice.blocked     a sentence when the voice runtime cannot be installed here, else ''
 *   computer.check    the import line run after the install
 *   wake.pyaudioHelp  what to say when PyAudio does not build
 */
function planRuntimes({ os: osName, arch, release = '' }) {
  const win = osName === 'windows';
  const mac = osName === 'macos';
  let voiceBlocked = '';
  if (mac && arch === 'x64') {
    // PY-05: no x86_64 macOS wheel for onnxruntime 1.24.4 (and no source package), cryptography
    // 50.0.2 or loudness 0.2.0 (read from PyPI on 10 Dec 2026; the same three, and only those,
    // in a uv 0.12.19 dry run at macOS 14 on 19 Dec 2026). The owner has not chosen between an
    // Intel pin set and "Apple Silicon only".
    voiceBlocked = 'The voice engine cannot be installed on an Intel Mac: onnxruntime 1.24.4, cryptography 50.0.2 and loudness 0.2.0 have no x86_64 macOS wheel (PY-05). Use an Apple Silicon Mac, or wait for an Intel pin set.';
  } else if (mac && arch === 'arm64') {
    const major = Number(String(release).split('.')[0]) || 0;
    // uv 0.12.19 dry run, 19 Dec 2026: every pin resolves for aarch64-apple-darwin at macOS 14;
    // at macOS 13 av 17.1.0 has no wheel (onnxruntime's arm64 wheel is tagged macosx_14_0 too).
    if (major && major < 23) voiceBlocked = 'The voice engine needs macOS 14 or newer on Apple Silicon: the av and onnxruntime wheels are built for macOS 14 (PY-05). Update macOS, then run this again.';
  }
  // pyautogui opens the display when imported, so off Windows the check imports its parts instead
  // (the setup must also pass over SSH and in CI, where there is no display). On macOS the parts
  // are PyObjC's Quartz and AppKit (pyautogui's macOS backend), never Xlib (PY-04, CI-06).
  const check = win
    ? 'import gui_agents, pyautogui, pywinauto, openai, anthropic; print("computer venv ok")'
    : mac
      ? 'import gui_agents, pyscreeze, Quartz, AppKit, openai, anthropic; print("computer venv ok")'
      : 'import gui_agents, pyscreeze, Xlib, openai, anthropic; print("computer venv ok")';
  // PyAudio has no ready-made package off Windows: it compiles against PortAudio's headers.
  // On Linux the wake word falls back to pw-record / parecord / arecord; macOS has no such
  // fallback (PY-17), so there the missing PyAudio means no wake word.
  const pyaudioHelp = mac
    ? 'PyAudio not built: on macOS the wake word has no other microphone path. Install PortAudio (brew install portaudio) and run `node tools/setup-runtimes.js wake` again.'
    : 'PyAudio not built (PortAudio headers missing): the wake word will use the system recorder instead (pw-record, parecord or arecord).';
  return {
    win,
    voice: { requirements: VOICE_REQS, blocked: voiceBlocked },
    computer: { nodeps: COMPUTER_NODEPS, requirements: COMPUTER_REQS, check },
    wake: { pyaudioRequired: win, pyaudioHelp },
  };
}

function main() {
  const desc = current();
  const plan = planRuntimes({ os: desc.os, arch: desc.arch, release: os.release() });
  const win = plan.win;
  const only = new Set(process.argv.slice(2));
  const want = (n) => only.size === 0 || only.has(n);

  // Everything runs WITHOUT a shell: cmd.exe would turn `openai>=1.50,<3` into redirections and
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
    const exe = out('uv', ['python', 'find', PY]);
    // Windows: python.exe sits in the install folder itself. Mac/Linux: it is in <prefix>/bin, and
    // services/python-runtime.js expects python-runtime/python/bin, so link the prefix.
    const home = win ? path.dirname(exe) : path.dirname(path.dirname(exe));
    const dest = path.join(ROOT, 'python-runtime', 'python');
    if (!fs.existsSync(path.join(dest, win ? 'python.exe' : 'bin/python3'))) {
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      try { fs.rmSync(dest, { recursive: true, force: true }); } catch { /* none */ }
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

  // 2. computer: gui-agents without its 700 MB of unused deps, then the deps it really imports
  if (want('computer')) {
    const root = path.join(ROOT, 'computer-runtime');
    const py = ensureVenv(root);
    run('uv', ['pip', 'install', '--python', py, '--no-deps', '-r', plan.computer.nodeps]);
    // Platform-only packages (pywin32 and pywinauto on Windows, PyObjC on macOS) are environment
    // markers in the file, so the same list serves every system.
    run('uv', ['pip', 'install', '--python', py, '-r', plan.computer.requirements]);
    run(py, ['-c', plan.computer.check]);
    writeRuntimeJson(root, { tesseract: false });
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
      run(py, ['-c', 'import speech_recognition; print("wake venv ok")']);
      writeRuntimeJson(root, { pyaudio });
    }
  }

  console.log('\nruntimes ready');
}

if (require.main === module) main();

module.exports = { planRuntimes, VOICE_REQS, COMPUTER_NODEPS, COMPUTER_REQS };
