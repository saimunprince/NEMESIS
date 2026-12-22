'use strict';
/**
 * Hashed lock files for the two Python runtimes that ship (remediation plan P2 "dependencies and
 * packaging": one dependency source per runtime with a reproducible lock).
 *
 *   node tools/py-lock.js            write jarvis-voice/requirements.lock.txt and jarvis-computer/requirements.lock.txt
 *   node tools/py-lock.js voice      only the voice lock (or: computer)
 *   node tools/py-lock.js --check    exit 1 if a requirements file changed since its lock was made
 *                                    (compares the "Inputs sha256" header line; no uv, no network)
 *
 * Needs `uv` on PATH and the package index (or uv's cache). Development tool only: tools/ is not in
 * the installer, and nothing here installs anything into the runtimes.
 *
 * How each lock is made (uv pip compile, --universal so one file covers Windows, Linux and macOS
 * through environment markers; --python-version 3.11, the runtimes' Python; --generate-hashes):
 *
 *   voice     jarvis-voice/requirements.txt is already a complete, exact list that the setup installs
 *             with --no-deps (six packages are left out on purpose; see the file's header). The lock
 *             is that list with --no-deps, so it holds exactly the same names and versions, plus the
 *             sha256 of every file the index has for each of them.
 *   computer  jarvis-computer/requirements.txt uses ranges (finding BL-04). gui-agents is installed
 *             with --no-deps (its own list asks for ~700 MB the sidecar never imports); it lives in
 *             requirements-nodeps.txt (older layout: a line of requirements.txt). So the lock is
 *             two resolutions joined: (a) requirements.txt resolved WITH its
 *             dependencies, held to the versions installed in computer-runtime/venv today (a
 *             constraint file made from `uv pip freeze` of that venv, so the lock records what ships
 *             rather than whatever is newest); (b) gui-agents alone, --no-deps. Packages that only
 *             other systems need (python3-xlib on Linux, pyobjc on macOS) are not in the Windows venv,
 *             so the resolver picks them freely; they are marked by their markers in the file.
 *
 * Install from a lock (both): uv pip install --no-deps --require-hashes -r <lock>
 * (--no-deps because each lock is already the whole set; --require-hashes refuses any file whose
 * hash is not in the lock.) tools/setup-runtimes.js installs the computer runtime from its lock this
 * way, and stops when `staleLocks()` says the lock no longer matches its inputs (INS-07). The voice
 * runtime is still installed from jarvis-voice/requirements.txt, which holds the same exact pins.
 */
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const PY = '3.11';
const win = require('../electron/platform').current().os === 'windows';
const COMPILE = ['pip', 'compile', '--generate-hashes', '--universal', '--python-version', PY, '--no-header', '--no-annotate', '--quiet'];

function which(name) {
  const r = spawnSync(win ? 'where' : 'which', [name], { encoding: 'utf8' });
  return (r.stdout || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean)[0] || null;
}

function uv(args) {
  const bin = which('uv');
  if (!bin) { console.error('uv not found on PATH'); process.exit(1); }
  const r = spawnSync(bin, args, { cwd: ROOT, encoding: 'utf8', shell: false });
  if (r.status !== 0) { console.error(`uv ${args.join(' ')} failed (${r.status})\n${r.stderr}`); process.exit(r.status || 1); }
  return r.stdout;
}

function venvPython(dir) {
  const c = [path.join(dir, 'Scripts', 'python.exe'), path.join(dir, 'bin', 'python3'), path.join(dir, 'bin', 'python')];
  return c.find((f) => fs.existsSync(f)) || null;
}

// The files each lock is made from. Their sha256 is written into the lock's header, so a changed
// range, a removed requirement or a new one is caught without uv or the network
// (`node tools/py-lock.js --check`, CI node job; tests/node/ci-config.test.js).
const INPUTS = {
  voice: { lock: 'jarvis-voice/requirements.lock.txt', files: ['jarvis-voice/requirements.txt'] },
  computer: { lock: 'jarvis-computer/requirements.lock.txt', files: ['jarvis-computer/requirements.txt', 'jarvis-computer/requirements-nodeps.txt'] },
};
const INPUTS_LINE = /^# Inputs sha256: ([0-9a-f]{64})\b/m;

/** sha256 over each input file that exists (path, then text with LF line endings). */
function inputsSha(which, root = ROOT) {
  const h = require('crypto').createHash('sha256');
  for (const rel of INPUTS[which].files) {
    const p = path.join(root, rel);
    if (!fs.existsSync(p)) continue;
    h.update(`${rel}\n`).update(fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n')).update('\n');
  }
  return h.digest('hex');
}

/** Locks whose recorded inputs differ from the files now: [{ which, lock, recorded, now }]. */
function staleLocks(root = ROOT) {
  const out = [];
  for (const which of Object.keys(INPUTS)) {
    const p = path.join(root, INPUTS[which].lock);
    const recorded = fs.existsSync(p) ? (fs.readFileSync(p, 'utf8').match(INPUTS_LINE) || [])[1] || null : null;
    const now = inputsSha(which, root);
    if (recorded !== now) out.push({ which, lock: INPUTS[which].lock, recorded, now });
  }
  return out;
}

function header(which, lines) {
  return [
    '# GENERATED by `node tools/py-lock.js` (uv pip compile --generate-hashes --universal --python-version 3.11).',
    '# Do not edit by hand: change requirements.txt, then run the tool again.',
    '# Install: uv pip install --no-deps --require-hashes -r <this file>',
    `# Inputs sha256: ${inputsSha(which)} (${INPUTS[which].files.join(' + ')}, LF line endings; checked by \`node tools/py-lock.js --check\`)`,
    ...lines.map((l) => `# ${l}`),
    '',
  ].join('\n');
}

/** Requirement blocks of a compiled file, keyed by the lower-case name: "name==ver ; marker \\\n    --hash=..." */
function blocks(text) {
  const out = new Map();
  let cur = null;
  for (const line of text.split(/\r?\n/)) {
    if (/^[A-Za-z0-9]/.test(line)) {
      cur = line.split(/[=<>!~; ]/)[0].toLowerCase();
      out.set(cur, [line]);
    } else if (cur && /^\s+--hash=/.test(line)) out.get(cur).push(line);
    else if (!line.trim() || line.startsWith('#')) cur = null;
  }
  return out;
}

function lockVoice() {
  const req = path.join('jarvis-voice', 'requirements.txt');
  const text = uv([...COMPILE, req, '--no-deps']);
  const out = path.join(ROOT, 'jarvis-voice', 'requirements.lock.txt');
  fs.writeFileSync(out, header('voice', [
    'Source: jarvis-voice/requirements.txt (already exact; installed --no-deps). Same names and versions, with hashes.',
  ]) + text.replace(/\r\n/g, '\n'));
  console.log(`wrote ${path.relative(ROOT, out)} (${blocks(text).size} packages)`);
}

function lockComputer() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-pylock-'));
  try {
    // The --no-deps part: jarvis-computer/requirements-nodeps.txt (since 19 Dec 2026), or, in the
    // older layout, the gui-agents line of requirements.txt.
    const reqLines = fs.readFileSync(path.join(ROOT, 'jarvis-computer', 'requirements.txt'), 'utf8').split(/\r?\n/);
    const nodepsFile = path.join(ROOT, 'jarvis-computer', 'requirements-nodeps.txt');
    const nodepsLines = fs.existsSync(nodepsFile) ? fs.readFileSync(nodepsFile, 'utf8').split(/\r?\n/) : [];
    const isAgents = (l) => /^gui-agents\b/i.test(l.trim());
    const agents = [...nodepsLines, ...reqLines.filter(isAgents)].map((l) => l.replace(/#.*/, '').trim()).filter(Boolean);
    if (!agents.length || agents.some((l) => !/==/.test(l))) { console.error('jarvis-computer: the --no-deps packages must be exact (name==version)'); process.exit(2); }
    const rest = path.join(tmp, 'computer.in');
    fs.writeFileSync(rest, reqLines.filter((l) => !isAgents(l)).join('\n'));

    const args = [...COMPILE, rest];
    const venvPy = venvPython(path.join(ROOT, 'computer-runtime', 'venv'));
    let held = 'no computer-runtime/venv found: newest versions inside the ranges';
    if (venvPy) {
      const freeze = uv(['pip', 'freeze', '--python', venvPy]).split(/\r?\n/)
        .filter((l) => /==/.test(l) && !/^(pip|setuptools|wheel|gui-agents)==/i.test(l));
      const cons = path.join(tmp, 'constraints.txt');
      fs.writeFileSync(cons, freeze.join('\n'));
      args.push('-c', cons);
      held = `held to the ${freeze.length} packages installed in computer-runtime/venv (uv pip freeze, pip/setuptools/wheel left out)`;
    }
    const deps = blocks(uv(args));
    const solo = blocks(uv([...COMPILE, '--no-deps', writeTmp(tmp, 'agents.in', agents.join('\n'))]));
    for (const [k, v] of solo) deps.set(k, v);
    const body = [...deps.keys()].sort().map((k) => deps.get(k).join('\n')).join('\n') + '\n';
    const out = path.join(ROOT, 'jarvis-computer', 'requirements.lock.txt');
    fs.writeFileSync(out, header('computer', [
      'Source: jarvis-computer/requirements.txt and requirements-nodeps.txt. Two resolutions joined (see tools/py-lock.js):',
      `  requirements.txt with dependencies, ${held};`,
      `  ${agents.join(', ')} alone, --no-deps (gui-agents' own dependency list is ~700 MB the sidecar never imports).`,
    ]) + body);
    console.log(`wrote ${path.relative(ROOT, out)} (${deps.size} packages)`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function writeTmp(dir, name, text) {
  const f = path.join(dir, name);
  fs.writeFileSync(f, `${text.trim()}\n`);
  return f;
}

if (require.main === module) {
  if (process.argv.includes('--check')) {
    const s = staleLocks();
    for (const x of s) console.error(`${x.lock}: made from different inputs (${INPUTS[x.which].files.join(', ')} changed); run: node tools/py-lock.js ${x.which}`);
    if (!s.length) console.log('Python locks match their requirement files');
    process.exit(s.length ? 1 : 0);
  }
  const only = new Set(process.argv.slice(2));
  const want = (n) => only.size === 0 || only.has(n);
  if (want('voice')) lockVoice();
  if (want('computer')) lockComputer();
}

module.exports = { blocks, inputsSha, staleLocks, INPUTS };
