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
 */
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const PY = '3.11';
const only = new Set(process.argv.slice(2));
const want = (n) => only.size === 0 || only.has(n);
const win = process.platform === 'win32';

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
  run('uv', ['pip', 'install', '--python', py, '--no-deps', 'gui-agents==0.3.2']);
  run('uv', [
    'pip', 'install', '--python', py,
    'openai>=1.50,<3', 'anthropic>=0.40', 'backoff>=2.2', 'numpy>=1.26,<3', 'pillow>=10', 'pyautogui>=0.9.54',
    'pyperclip>=1.8', 'pytesseract>=0.3.13', 'tiktoken>=0.7',
    // UI Automation is Windows only; elsewhere the planner works from the screenshot.
    ...(win ? ['pywin32>=306', 'pywinauto>=0.6.8'] : []),
  ]);
  // pyautogui opens the display when imported, so off Windows the check imports its parts instead
  // (the setup must also pass over SSH and in CI, where there is no display).
  run(py, ['-c', `import gui_agents, ${win ? 'pyautogui, pywinauto' : 'pyscreeze, Xlib'}, openai, anthropic; print("computer venv ok")`]);
  writeRuntimeJson(root, { tesseract: false });
}

// 3. wake word: what python-embedded shipped
if (want('wake')) {
  const root = path.join(ROOT, 'wake-runtime');
  const py = ensureVenv(root);
  if (win) {
    run('uv', ['pip', 'install', '--python', py, 'SpeechRecognition==3.17.0', 'PyAudio==0.2.14']);
    run(py, ['-c', 'import speech_recognition, pyaudio; print("wake venv ok")']);
    writeRuntimeJson(root);
  } else {
    // PyAudio has no ready-made package off Windows: it compiles against PortAudio's headers
    // (Debian/Ubuntu: portaudio19-dev; macOS: brew install portaudio). Without them the wake word
    // still works on Linux, reading the microphone through pw-record / parecord / arecord.
    run('uv', ['pip', 'install', '--python', py, 'SpeechRecognition==3.17.0']);
    console.log(`\n$ uv pip install PyAudio==0.2.14 (optional)`);
    const r = spawnSync(UV, ['pip', 'install', '--python', py, 'PyAudio==0.2.14'], { encoding: 'utf8', shell: false, cwd: ROOT });
    const pyaudio = r.status === 0;
    console.log(pyaudio ? 'PyAudio installed' : 'PyAudio not built (PortAudio headers missing): the wake word will use the system recorder instead');
    run(py, ['-c', 'import speech_recognition; print("wake venv ok")']);
    writeRuntimeJson(root, { pyaudio });
  }
}

console.log('\nruntimes ready');
