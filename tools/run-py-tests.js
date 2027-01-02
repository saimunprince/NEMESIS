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

/** Text safe inside a workflow command: no line breaks, no percent signs read as escapes. */
function annotationText(text) {
  return String(text).replace(/\x1b\[[0-9;]*m/g, '').replace(/%/g, '%25').replace(/\r/g, '').replace(/\n/g, '%0A').slice(0, 1800);
}

/** unittest's report -> at most 9 '::error' lines, one per failing test, with the end of its traceback. */
function failureAnnotations(output, suiteName) {
  const blocks = String(output).split(/\r?\n={50,}\r?\n/).slice(1);
  const out = [];
  for (const block of blocks) {
    const head = /^(FAIL|ERROR): (.+)$/m.exec(block);
    if (!head) continue;
    const body = block.split(/\r?\n-{50,}\r?\n/)[1] || '';
    const tail = body.split(/\r?\n/).filter((l) => l.trim()).slice(-8).join('\n');
    out.push('::error title=' + annotationText(suiteName + ' ' + head[1] + ': ' + head[2]).slice(0, 200) + '::' + annotationText(tail));
    if (out.length === 9) break;
  }
  if (!out.length) out.push('::error title=' + suiteName + ' tests failed::' + annotationText(String(output).split(/\r?\n/).filter((l) => l.trim()).slice(-12).join('\n')));
  return out;
}
const name = process.argv[2] || 'voice';
const suite = SUITES[name];
if (!suite) { console.error(`Unknown suite "${name}". Use: ${Object.keys(SUITES).join(', ')}`); process.exit(2); }
const python = pythonFor(suite.venv);
if (!python) {
  console.error(`The ${suite.venv} Python runtime is not built yet. Run: pnpm engines:setup`);
  process.exit(2);
}
// On GitHub the job log needs a sign-in to read, but a job's annotations do not. So a failing run
// there also names each failing test (and the last lines of its traceback) as an annotation.
if (process.env.GITHUB_ACTIONS !== 'true') {
  const result = spawnSync(python, [...suite.args, ...process.argv.slice(3)], { cwd: ROOT, stdio: 'inherit' });
  process.exit(result.status ?? 1);
}
const result = spawnSync(python, [...suite.args, ...process.argv.slice(3)], { cwd: ROOT, encoding: 'utf8', maxBuffer: 512 * 1024 * 1024 });
process.stdout.write(result.stdout || '');
process.stderr.write(result.stderr || '');
if (result.error) console.log('::error title=' + name + ' tests could not run::' + annotationText(String(result.error.message)));
if ((result.status ?? 1) !== 0) for (const line of failureAnnotations(String(result.stderr || '') + '\n' + String(result.stdout || ''), name)) console.log(line);
// exitCode, not exit(): on Linux a pipe is written late, and exit() would drop the lines above.
process.exitCode = result.status ?? 1;
