'use strict';
/**
 * Runs a Python test suite with the runtime's own interpreter, found relative to the repo
 * (no machine-specific paths).  node tools/run-py-tests.js voice|computer [extra unittest args]
 */
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const SUITES = {
  voice: { venv: 'voice-runtime', args: ['-m', 'unittest', 'discover', '-s', 'jarvis-voice/tests', '-t', 'jarvis-voice'] },
  computer: { venv: 'computer-runtime', args: ['-m', 'unittest', 'discover', '-s', 'jarvis-computer/tests'] },
};

function pythonFor(venv) {
  const dir = path.join(ROOT, venv, 'venv');
  const candidates = [path.join(dir, 'Scripts', 'python.exe'), path.join(dir, 'bin', 'python3'), path.join(dir, 'bin', 'python')];
  return candidates.find((file) => fs.existsSync(file)) || null;
}

const name = process.argv[2] || 'voice';
const suite = SUITES[name];
if (!suite) { console.error(`Unknown suite "${name}". Use: ${Object.keys(SUITES).join(', ')}`); process.exit(2); }
const python = pythonFor(suite.venv);
if (!python) {
  console.error(`The ${suite.venv} Python runtime is not built yet. Run: pnpm engines:setup`);
  process.exit(2);
}
const result = spawnSync(python, [...suite.args, ...process.argv.slice(3)], { cwd: ROOT, stdio: 'inherit' });
process.exit(result.status ?? 1);
