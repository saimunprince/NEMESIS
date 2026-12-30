'use strict';
// Pins the test, CI, lock and SBOM set-up of the remediation plan's P2 "tests and CI" and
// "dependencies and packaging" items (docs/REMEDIATION_PLAN.md; record in docs/history/PRODUCTION_READINESS.md,
// "Remediation wave, 19 Dec 2026"). Reads files only: no network, no build, no app start.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const yaml = require('js-yaml');

const ROOT = path.join(__dirname, '..', '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const pkg = JSON.parse(read('package.json'));
const ci = yaml.load(read('.github/workflows/ci.yml'));
const steps = (job) => ci.jobs[job].steps || [];
const runOf = (s) => String(s.run || '');

// ─── T01 and the scripts ─────────────────────────────────────────────────────

test('T01: test:all runs every suite, the interface typecheck and the interface tests included', () => {
  const all = pkg.scripts['test:all'];
  for (const part of ['node --test', 'tools/check-ipc.js', 'tsc -p src/renderer/tsconfig.json', 'vitest run --config src/renderer/vite.config.mts', 'run-py-tests.js voice', 'run-py-tests.js computer']) {
    assert.ok(all.includes(part), `test:all must run ${part}`);
  }
  assert.doesNotMatch(all, /--coverage/, 'coverage stays in ui:coverage / py:coverage');
});

test('the lock, SBOM and package-check tools have scripts', () => {
  assert.strictEqual(pkg.scripts['py:lock'], 'node tools/py-lock.js');
  assert.strictEqual(pkg.scripts.sbom, 'node tools/sbom.js');
  assert.strictEqual(pkg.scripts['sbom:check'], 'node tools/sbom.js --check');
  assert.strictEqual(pkg.scripts['package:check'], 'node tools/check-package.js');
});

// ─── CI jobs ─────────────────────────────────────────────────────────────────

test('CI keeps the Windows, Linux and secret-scan jobs', () => {
  for (const job of ['node', 'python', 'linux', 'secrets']) assert.ok(ci.jobs[job], job);
  assert.ok(steps('node').some((s) => /pnpm ui:test/.test(runOf(s))), 'interface tests in CI');
});

test('a failing Linux computer test fails the job (Ubuntu and Arch), under a virtual display', () => {
  for (const job of ['linux', 'arch']) {
    const s = steps(job).filter((x) => /run-py-tests\.js computer/.test(runOf(x)));
    assert.strictEqual(s.length, 1, `${job}: one computer test step`);
    assert.notStrictEqual(s[0]['continue-on-error'], true, `${job}: computer tests must not be continue-on-error`);
    assert.match(runOf(s[0]), /xvfb-run -a/, `${job}: under xvfb`);
  }
});

test('Arch job: archlinux container, builds and runs the unit suites as a normal user', () => {
  const job = ci.jobs.arch;
  assert.match(String(job.container), /^archlinux(:|$)/);
  const all = steps('arch').map(runOf).join('\n');
  assert.match(all, /pacman -Syu/);
  for (const part of ['run-node-tests.js', 'check-ipc.js', 'pnpm ui:test', 'pnpm ui:build', 'setup-runtimes.js', 'run-py-tests.js voice']) assert.ok(all.includes(part), part);
  for (const s of steps('arch').filter((x) => /node --test|run-node-tests|run-py-tests|ui:test/.test(runOf(x)))) assert.match(runOf(s), /runuser -u builder/, s.name);
});

test('macOS workflow: started by hand only, Apple Silicon runner, build and unit tests; only the unproven HUD runtime may be non-blocking', () => {
  // MACOS_SUPPORT.md work list step 3: it must cost nothing until the owner runs it.
  assert.strictEqual(ci.jobs.macos, undefined, 'the macOS job is not in ci.yml (it would run on every push)');
  const mac = yaml.load(read('.github/workflows/macos.yml'));
  // js-yaml reads the `on:` key as the boolean true.
  const on = mac.on ?? mac[true];
  assert.deepStrictEqual(Object.keys(on), ['workflow_dispatch']);
  const job = mac.jobs.macos;
  assert.strictEqual(String(job['runs-on']), 'macos-14');
  const all = job.steps.map(runOf).join('\n');
  for (const part of ['pnpm install --frozen-lockfile', 'run-node-tests.js', 'check-ipc.js', 'tsc -p src/renderer/tsconfig.json', 'pnpm ui:test', 'pnpm ui:build', 'mac-resolve-check.js', 'setup-runtimes.js voice', 'run-py-tests.js voice']) assert.ok(all.includes(part), part);
  for (const s of job.steps) {
    if (s['continue-on-error'] === true) assert.match(runOf(s), /computer/, `only the computer runtime steps may be continue-on-error (${s.name})`);
  }
});

test('package build check: an unpacked Linux build, then the development-tools check', () => {
  const all = steps('package').map(runOf).join('\n');
  assert.match(all, /pnpm install --frozen-lockfile(?! --ignore-scripts)/);
  assert.match(all, /prepare-dist\.js/);
  assert.match(all, /build-linux\.js --linux dir/);
  assert.match(all, /check-package\.js release\/linux-unpacked/);
  assert.doesNotMatch(all, /--publish|publish always/, 'nothing is published');
});

test('Electron smoke job: virtual display, the CI smoke tool, screenshot kept', () => {
  const all = steps('smoke').map(runOf).join('\n');
  assert.match(all, /xvfb-run -a .*node tools\/ci-smoke\.js/);
  assert.match(all, /pnpm ui:build/);
  assert.ok(steps('smoke').some((s) => /upload-artifact/.test(String(s.uses))));
});

test('the provenance overlap check runs in CI: the node job checks out full history', () => {
  // tests/node/provenance-overlap.test.js skips itself when the reference commit is not in the clone.
  const checkout = steps('node').find((s) => /^actions\/checkout@/.test(String(s.uses)));
  assert.ok(checkout, 'node job checks out');
  assert.strictEqual((checkout.with || {})['fetch-depth'], 0, 'node job fetch-depth: 0');
});

test('the SBOM freshness check runs in CI', () => {
  assert.ok(steps('node').some((s) => runOf(s).includes('node tools/sbom.js --check')));
});

test('every Python file in the test folders is a discovered test, a helper, or a listed real-device script', () => {
  const doc = read('docs/TESTING_STRATEGY.md');
  for (const dir of ['jarvis-voice/tests', 'jarvis-computer/tests']) {
    for (const f of fs.readdirSync(path.join(ROOT, dir)).filter((n) => n.endsWith('.py'))) {
      if (/^test.*\.py$/.test(f) || f.startsWith('_')) continue; // unittest's pattern; helpers and __init__
      assert.ok(doc.includes(`${dir.split('/')[0]}/tests/${f}`), `${dir}/${f} is not run by unittest: list it as real-device in docs/TESTING_STRATEGY.md or rename it test_*.py`);
    }
  }
});

// ─── Python lock files ───────────────────────────────────────────────────────

/** name → version of the exact pins in a requirements file (comments and markers dropped). */
function pins(file) {
  const out = new Map();
  for (const raw of read(file).split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim();
    const m = line.match(/^([A-Za-z0-9][A-Za-z0-9._-]*)\s*==\s*([^\s;]+)/);
    if (m) out.set(m[1].toLowerCase().replace(/[-_.]+/g, '-'), m[2]);
  }
  return out;
}
function names(file) {
  const out = new Set();
  for (const raw of read(file).split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim();
    const m = line.match(/^([A-Za-z0-9][A-Za-z0-9._-]*)/);
    if (m) out.add(m[1].toLowerCase().replace(/[-_.]+/g, '-'));
  }
  return out;
}

test('every lock entry is an exact pin with at least one sha256', () => {
  const { blocks } = require('../../tools/py-lock.js');
  for (const lock of ['jarvis-voice/requirements.lock.txt', 'jarvis-computer/requirements.lock.txt']) {
    const b = blocks(read(lock));
    assert.ok(b.size > 0, lock);
    for (const [name, lines] of b) {
      assert.match(lines[0], /^[A-Za-z0-9][A-Za-z0-9._-]*==\S+/, `${lock}: ${name} pinned`);
      assert.ok(lines.slice(1).some((l) => /--hash=sha256:[0-9a-f]{64}/.test(l)), `${lock}: ${name} has a hash`);
    }
  }
});

test('the voice lock holds exactly the names and versions of jarvis-voice/requirements.txt', () => {
  const req = pins('jarvis-voice/requirements.txt');
  const lock = pins('jarvis-voice/requirements.lock.txt');
  assert.deepStrictEqual([...lock.entries()].sort(), [...req.entries()].sort());
});

// The computer lock is checked against the ranges of requirements.txt, not by name only (wave 2):
// a range moved past the locked version (or a platform marker changed) makes this fail until
// `node tools/py-lock.js computer` is run again. PEP 440 subset: release numbers, the operators
// == != >= <= > < ~= and a trailing .* on == / !=; a pre-release suffix sorts before its release.

/** [release numbers, pre-release?] of a version such as 2.15.0, 13.1 or 2026.11.30. */
function parseVersion(v) {
  const m = String(v).trim().match(/^v?(\d+(?:\.\d+)*)(.*)$/i);
  if (!m) return null;
  return { rel: m[1].split('.').map(Number), pre: /^(a|b|c|rc|alpha|beta|pre|preview|dev)/i.test(m[2].replace(/^[-_.]/, '')) };
}
function compareVersions(a, b) {
  const x = parseVersion(a);
  const y = parseVersion(b);
  const n = Math.max(x.rel.length, y.rel.length);
  for (let i = 0; i < n; i += 1) {
    const d = (x.rel[i] || 0) - (y.rel[i] || 0);
    if (d) return Math.sign(d);
  }
  if (x.pre !== y.pre) return x.pre ? -1 : 1;
  return 0;
}
/** Does `version` meet one specifier (`op`, `want`)? */
function meets(version, op, want) {
  if ((op === '==' || op === '!=') && want.endsWith('.*')) {
    const prefix = parseVersion(want.slice(0, -2)).rel;
    const same = prefix.every((p, i) => (parseVersion(version).rel[i] || 0) === p);
    return op === '==' ? same : !same;
  }
  const c = compareVersions(version, want);
  switch (op) {
    case '==': case '===': return c === 0;
    case '!=': return c !== 0;
    case '>=': return c >= 0;
    case '<=': return c <= 0;
    case '>': return c > 0;
    case '<': return c < 0;
    case '~=': {
      const rel = parseVersion(want).rel;
      const upTo = rel.slice(0, Math.max(1, rel.length - 1));
      return c >= 0 && upTo.every((p, i) => (parseVersion(version).rel[i] || 0) === p);
    }
    default: throw new Error(`unknown specifier ${op}`);
  }
}
const normName = (n) => n.toLowerCase().replace(/[-_.]+/g, '-');
/** The one system a marker limits a line to ('win32' | 'darwin' | 'linux'), or '' for every system. */
function markerSystem(marker) {
  const m = String(marker || '').match(/(platform_system|sys_platform)\s*==\s*['"]([^'"]+)['"]/);
  if (!m) return '';
  return { windows: 'win32', darwin: 'darwin', linux: 'linux' }[m[2].toLowerCase()] || m[2].toLowerCase();
}
/** name → { specs: [[op, version]], system } of a requirements file with ranges. */
function requirementRanges(text) {
  const out = new Map();
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim();
    const m = line.match(/^([A-Za-z0-9][A-Za-z0-9._-]*)(?:\[[^\]]*\])?\s*([^;]*)(?:;(.*))?$/);
    if (!m) continue;
    const specs = m[2].split(',').map((x) => x.trim()).filter(Boolean).map((x) => {
      const sm = x.match(/^(===|==|!=|>=|<=|~=|>|<)\s*(\S+)$/);
      assert.ok(sm, `cannot read the specifier "${x}" of ${m[1]}`);
      return [sm[1], sm[2]];
    });
    out.set(normName(m[1]), { specs, system: markerSystem(m[3]) });
  }
  return out;
}
/** name → { version, system } of a compiled lock (first line of each block). */
function lockEntries(text) {
  const out = new Map();
  for (const raw of text.split(/\r?\n/)) {
    const m = raw.match(/^([A-Za-z0-9][A-Za-z0-9._-]*)==([^\s;\\]+)\s*(?:;([^\\]*))?/);
    if (m) out.set(normName(m[1]), { version: m[2], system: markerSystem(m[3]) });
  }
  return out;
}
/** Problems of a lock against requirement ranges: missing, out of range, or for another system. */
function rangeProblems(reqText, lockText) {
  const lock = lockEntries(lockText);
  const problems = [];
  for (const [name, req] of requirementRanges(reqText)) {
    const entry = lock.get(name);
    if (!entry) { problems.push(`${name}: not in the lock`); continue; }
    for (const [op, want] of req.specs) if (!meets(entry.version, op, want)) problems.push(`${name}: locked ${entry.version} does not meet ${op}${want}`);
    if (req.system !== entry.system) problems.push(`${name}: requirement is for "${req.system || 'every system'}", the lock for "${entry.system || 'every system'}"`);
  }
  return problems;
}

test('version ranges: the comparison the lock check relies on', () => {
  assert.strictEqual(meets('2.15.0', '>=', '0.40'), true);
  assert.strictEqual(meets('0.39.9', '>=', '0.40'), false);
  assert.strictEqual(meets('3.0', '<', '3'), false);
  assert.strictEqual(meets('2.54.0', '<', '3'), true);
  assert.strictEqual(meets('1.26', '>=', '1.26'), true);
  assert.strictEqual(meets('0.6.9', '>=', '0.6.8'), true);
  assert.strictEqual(meets('3.0rc1', '<', '3'), true, 'a pre-release sorts before its release');
  assert.strictEqual(meets('2.2.4', '~=', '2.2'), true);
  assert.strictEqual(meets('3.0', '~=', '2.2'), false);
  assert.strictEqual(meets('1.4.2', '==', '1.4.*'), true);
  assert.strictEqual(meets('1.5', '!=', '1.4.*'), true);
  // A stale lock is caught: a range raised past the lock, a marker changed, a name added.
  const lock = "openai==2.54.0 \\\n    --hash=sha256:aa\npywin32==312 ; sys_platform == 'win32' \\\n    --hash=sha256:bb\n";
  assert.deepStrictEqual(rangeProblems('openai>=1.50,<3\npywin32>=306; platform_system == "Windows"\n', lock), []);
  assert.match(rangeProblems('openai>=3\n', lock).join('\n'), /locked 2\.54\.0 does not meet >=3/);
  assert.match(rangeProblems('pywin32>=306\n', lock).join('\n'), /for "every system", the lock for "win32"/);
  assert.match(rangeProblems('tiktoken>=0.7\n', lock).join('\n'), /tiktoken: not in the lock/);
});

test('the computer lock covers every requirement', () => {
  const lock = pins('jarvis-computer/requirements.lock.txt');
  for (const n of names('jarvis-computer/requirements.txt')) assert.ok(lock.has(n), `lock lacks ${n}`);
  // Each locked version is inside its requirement's range, for the same system (not names only).
  assert.deepStrictEqual(rangeProblems(read('jarvis-computer/requirements.txt'), read('jarvis-computer/requirements.lock.txt')), []);
});

test('the locks hold no development tool', () => {
  // A lock is the same list as requirements.txt with hashes, read only by tools/setup-runtimes.js;
  // the builder filter leaves every requirement file out (dev-deps-excluded.test.js).
  assert.doesNotMatch(read('jarvis-voice/requirements.lock.txt'), /^(coverage|pip-audit)==/m);
  assert.doesNotMatch(read('jarvis-computer/requirements.lock.txt'), /^(coverage|pip-audit)==/m);
});

// ─── SBOM ────────────────────────────────────────────────────────────────────

const SBOMS = ['node', 'python-voice', 'python-computer', 'python-wake'];
const sbom = (n) => JSON.parse(read(`docs/sbom/${n}.cdx.json`));

test('each SBOM is CycloneDX 1.6 with unique references and resolvable dependency edges', () => {
  for (const n of SBOMS) {
    const b = sbom(n);
    assert.strictEqual(b.bomFormat, 'CycloneDX', n);
    assert.strictEqual(b.specVersion, '1.6', n);
    assert.match(b.serialNumber, /^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/, n);
    assert.ok(b.components.length > 0, n);
    const refs = new Set(b.components.map((c) => c['bom-ref']));
    assert.strictEqual(refs.size, b.components.length, `${n}: duplicate bom-ref`);
    refs.add(b.metadata.component['bom-ref']);
    for (const c of b.components) {
      assert.ok(['required', 'optional', 'excluded'].includes(c.scope), `${n}: ${c.name} scope`);
      assert.ok(c.purl.startsWith(n === 'node' ? 'pkg:npm/' : 'pkg:pypi/'), `${n}: ${c.purl}`);
    }
    for (const d of b.dependencies) {
      assert.ok(refs.has(d.ref), `${n}: edge from unknown ${d.ref}`);
      for (const t of d.dependsOn) assert.ok(refs.has(t), `${n}: edge to unknown ${t}`);
    }
    assert.doesNotMatch(JSON.stringify(b), /"timestamp"/, `${n}: no timestamp (reproducible)`);
  }
});

test('the SBOMs were written from the current lock files', () => {
  const { stale } = require('../../tools/sbom.js');
  assert.deepStrictEqual(stale(), [], 'run: node tools/sbom.js');
});

test('node SBOM: every production dependency ships; build tools do not; the renderer bundle counts as shipped', () => {
  const b = sbom('node');
  const byName = new Map(b.components.map((c) => [(c.group ? `${c.group}/` : '') + c.name, c]));
  for (const name of Object.keys(pkg.dependencies)) assert.strictEqual(byName.get(name)?.scope, 'required', name);
  for (const name of ['electron-builder', 'vitest', 'typescript', '@vitest/coverage-v8']) assert.strictEqual(byName.get(name)?.scope, 'excluded', name);
  for (const name of ['react', 'three']) {
    assert.strictEqual(byName.get(name)?.scope, 'required', name);
    assert.match(byName.get(name).properties.find((p) => p.name === 'jarvis:shipped').value, /dist\/next/);
  }
  for (const c of b.components.filter((x) => x.hashes)) assert.match(c.hashes[0].content, /^[0-9a-f]{128}$/);
});

test('python SBOMs list exactly the lock entries', () => {
  for (const [n, lock] of [['python-voice', 'jarvis-voice/requirements.lock.txt'], ['python-computer', 'jarvis-computer/requirements.lock.txt']]) {
    const fromLock = pins(lock);
    const fromSbom = new Map(sbom(n).components.map((c) => [c.name.toLowerCase().replace(/[-_.]+/g, '-'), c.version]));
    // pip, setuptools and wheel ship in every venv (tools/sbom.js SEED) but are not in the locks.
    for (const seed of ['pip', 'setuptools', 'wheel']) {
      if (!fromLock.has(seed)) { assert.ok(fromSbom.has(seed), `${n} lists the venv's ${seed}`); fromSbom.delete(seed); }
    }
    assert.deepStrictEqual([...fromSbom.entries()].sort(), [...fromLock.entries()].sort(), n);
  }
});

test('SBOM licence field: SPDX expression only when every identifier is known, else the name as written', () => {
  const { licences } = require('../../tools/sbom.js');
  assert.deepStrictEqual(licences('MIT'), [{ expression: 'MIT' }]);
  assert.deepStrictEqual(licences('(MIT OR GPL-3.0-or-later)'), [{ expression: '(MIT OR GPL-3.0-or-later)' }]);
  assert.deepStrictEqual(licences('BSD'), [{ license: { name: 'BSD' } }]);
  assert.deepStrictEqual(licences('GPLv3+'), [{ license: { name: 'GPLv3+' } }]);
  assert.deepStrictEqual(licences('MIT License\n\nCopyright (c) 2022'), [{ license: { name: 'MIT License' } }]);
  assert.strictEqual(licences(''), undefined);
});

// ─── Package check ───────────────────────────────────────────────────────────

/** Writes an asar file holding the given paths (empty files), in the archive's header layout. */
function writeAsar(file, paths) {
  const root = { files: {} };
  for (const p of paths) {
    const parts = p.split('/').filter(Boolean);
    let node = root;
    parts.forEach((part, i) => {
      const last = i === parts.length - 1 && !p.endsWith('/');
      node.files[part] = node.files[part] || (last ? { size: 0, offset: '0' } : { files: {} });
      node = node.files[part];
    });
  }
  const json = Buffer.from(JSON.stringify(root));
  const padded = json.length + ((4 - (json.length % 4)) % 4);
  const head = Buffer.alloc(16);
  head.writeUInt32LE(4, 0);
  head.writeUInt32LE(padded + 8, 4);
  head.writeUInt32LE(padded + 4, 8);
  head.writeUInt32LE(json.length, 12);
  fs.writeFileSync(file, Buffer.concat([head, json, Buffer.alloc(padded - json.length)]));
}

// What the cockpit needs in app.asar (tools/check-package.js requiredMissing).
const COCKPIT_FILES = ['electron/cockpit-preload.js', 'dist/cockpit/page/index.html', ...require('../../tools/check-package.js').cockpitShellNames().map((n) => `dist/cockpit/shell/${n}.cjs`)];

function fakeBuild(dir, { asar = [], extra = [], cockpit = COCKPIT_FILES } = {}) {
  const res = path.join(dir, 'resources');
  fs.mkdirSync(res, { recursive: true });
  writeAsar(path.join(res, 'app.asar'), ['package.json', 'electron/main.js', 'dist/next/index.html', 'node_modules/ws/package.json', ...cockpit, ...asar]);
  for (const f of ['jarvis-voice/requirements.txt', 'jarvis-computer/requirements.txt', 'voice-runtime/venv/Lib/site-packages/numpy/__init__.py', ...extra]) {
    fs.mkdirSync(path.dirname(path.join(res, f)), { recursive: true });
    fs.writeFileSync(path.join(res, f), '');
  }
  // The generated third-party notices (tools/gen-notices.js via prepare-dist); check-package fails without them.
  fs.mkdirSync(path.join(res, 'licenses'), { recursive: true });
  fs.writeFileSync(path.join(res, 'licenses', 'THIRD_PARTY_NOTICES.txt'), 'THIRD-PARTY NOTICES\n');
}

test('check-package: a clean build passes; dev dependencies, dev files and dev tools in a runtime fail', () => {
  const { check, asarList } = require('../../tools/check-package.js');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-pkgcheck-'));
  try {
    const clean = path.join(tmp, 'clean');
    fakeBuild(clean);
    assert.ok(asarList(path.join(clean, 'resources', 'app.asar')).includes('electron/main.js'));
    assert.deepStrictEqual(check(clean, pkg).problems, []);

    const bad = path.join(tmp, 'bad');
    fakeBuild(bad, {
      asar: ['node_modules/vitest/package.json', 'node_modules/@vitest/coverage-v8/package.json', 'tests/node/x.test.js'],
      extra: ['jarvis-voice/requirements-dev.txt', 'jarvis-computer/.coverage', 'computer-runtime/venv/Lib/site-packages/pip_audit/__init__.py'],
    });
    const p = check(bad, pkg).problems.join('\n');
    for (const want of ['node_modules/vitest', 'node_modules/@vitest/coverage-v8', 'tests/', 'requirements-dev.txt', '.coverage', 'pip_audit']) assert.ok(p.includes(want), `${want} not reported:\n${p}`);

    const tests = path.join(tmp, 'tests');
    fakeBuild(tests, { extra: ['jarvis-voice/tests/test_x.py', 'jarvis-computer/tests/test_y.py', 'jarvis-voice/.pytest_cache/README.md'] });
    const r = check(tests, pkg).problems.join('\n');
    for (const want of ['resources/jarvis-voice/tests/', 'resources/jarvis-computer/tests/', 'jarvis-voice/.pytest_cache/']) assert.ok(r.includes(want), `${want} not reported:\n${r}`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('check-package: a package without the cockpit page, its PC side or its preload fails', () => {
  const { check, cockpitShellNames, requiredMissing } = require('../../tools/check-package.js');
  // The names come from the cockpit's own build config; the ones cockpit-ui.js loads are among them.
  const names = cockpitShellNames();
  for (const n of ['live', 'readings', 'winhelp', 'backdrop', 'shape', 'pc']) assert.ok(names.includes(n), `${n} is a cockpit shell entry`);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-pkgcheck-cockpit-'));
  try {
    const none = path.join(tmp, 'none');
    fakeBuild(none, { cockpit: [] });
    const p = check(none, pkg).problems.join('\n');
    for (const want of ['dist/cockpit/page/index.html is missing', 'electron/cockpit-preload.js is missing', 'dist/cockpit/shell/pc.cjs is missing']) assert.ok(p.includes(want), `${want} not reported:\n${p}`);
    const part = path.join(tmp, 'part');
    fakeBuild(part, { cockpit: COCKPIT_FILES.filter((f) => f !== 'dist/cockpit/shell/live.cjs') });
    assert.deepStrictEqual(check(part, pkg).problems, ['app.asar: dist/cockpit/shell/live.cjs is missing (the cockpit PC side; pnpm ui:build ends with cockpit:build)']);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  assert.ok(requiredMissing(COCKPIT_FILES).some((x) => x.includes('dist/next/index.html')), 'the interface page is required too');
  // The packaging config still takes both folders whole (dist/cockpit is under dist/, the preload under electron/).
  const files = yaml.load(read('electron-builder.yml')).files;
  for (const f of ['electron/**', 'dist/**']) assert.ok(files.includes(f), `electron-builder.yml files: ${f}`);
  for (const f of files.filter((x) => x.startsWith('!'))) assert.doesNotMatch(f, /cockpit/, 'no files rule leaves the cockpit out');
});

test('the cockpit is built, type-checked and tested in CI; the installer is built on Windows and checked', () => {
  assert.match(pkg.scripts['ui:build'], /pnpm run cockpit:build$/, 'ui:build ends with the cockpit build');
  assert.ok(pkg.scripts['test:all'].includes('tsc -p src/cockpit/tsconfig.json'), 'test:all type-checks the cockpit');
  assert.ok(fs.readdirSync(path.join(ROOT, 'tests', 'node')).some((n) => /^cockpit-.*\.test\.js$/.test(n)), 'cockpit tests are in the Node test folder CI runs');
  for (const job of ['node', 'arch']) {
    const all = steps(job).map(runOf).join('\n');
    assert.match(all, /pnpm run cockpit:check/, `${job}: cockpit typecheck`);
    assert.match(all, /pnpm ui:build/, `${job}: cockpit build (in ui:build)`);
    assert.match(all, /node tools\/run-node-tests\.js/, `${job}: cockpit tests (in the Node tests)`);
  }
  assert.match(yaml.load(read('.github/workflows/macos.yml')).jobs.macos.steps.map(runOf).join('\n'), /pnpm run cockpit:check/);
  const inst = ci.jobs.installer;
  assert.strictEqual(String(inst['runs-on']), 'windows-latest');
  const all = steps('installer').map(runOf).join('\n');
  assert.match(all, /pnpm install --frozen-lockfile(?! --ignore-scripts)/);
  assert.match(all, /setup-runtimes\.js/);
  assert.match(all, /pnpm dist --publish never/, 'the installer is built and never published');
  assert.match(all, /check-package\.js release\/win-unpacked/);
  // Unsigned and secret-free: no step of the job reads a secret, and the installer itself is not uploaded.
  assert.doesNotMatch(JSON.stringify(inst), /secrets\./, 'the installer job uses no secret');
  const up = steps('installer').filter((s) => /upload-artifact/.test(String(s.uses)));
  assert.strictEqual(up.length, 1);
  assert.doesNotMatch(String(up[0].with.path), /\.exe|\*/, 'only the summary file is uploaded');
});

test('CI workflows: every action is pinned to a commit SHA, work branches are triggered, the audit and the scans block', () => {
  for (const file of ['.github/workflows/ci.yml', '.github/workflows/macos.yml']) {
    const uses = read(file).split(/\r?\n/).filter((l) => /^\s*(- )?uses:/.test(l));
    assert.ok(uses.length > 0, file);
    for (const l of uses) assert.match(l, /uses: [\w.-]+\/[\w.-]+@[0-9a-f]{40} # v\d+\.\d+\.\d+$/, `${file}: ${l.trim()}`);
  }
  const on = ci.on ?? ci[true];
  assert.ok('pull_request' in on && 'workflow_dispatch' in on);
  for (const b of ['main', 'cockpit-link', 'production-readiness-*']) assert.ok(on.push.branches.includes(b), b);
  for (const [name, job] of Object.entries(ci.jobs)) {
    assert.notStrictEqual(job['continue-on-error'], true, name);
    for (const s of job.steps) assert.notStrictEqual(s['continue-on-error'], true, `${name}: ${s.name || s.uses} must block`);
    for (const n of [].concat(job.needs || [])) assert.ok(ci.jobs[n], `${name} needs ${n}`);
  }
  assert.ok(steps('node').some((s) => runOf(s).includes('node tools/audit-shipped.js --level high')), 'dependency audit');
  assert.ok(steps('secrets').some((s) => /^gitleaks\/gitleaks-action@/.test(String(s.uses))), 'secret scan');
  assert.deepStrictEqual(ci.permissions, { contents: 'read' });
});

test('check-package: build and test tools that come in through other packages are flagged at any depth', () => {
  // Wave 2 check of the tests-and-CI leftover: names come from the node SBOM (scope "excluded" and
  // never "required") plus KNOWN_DEV_TOOLS, so a dev-only package nested under a shipped one fails.
  const { check, devOnlyNames } = require('../../tools/check-package.js');
  const names = devOnlyNames();
  for (const n of ['rolldown', '@vitest/spy', 'typescript', 'electron-builder']) assert.ok(names.has(n), `${n} is known as dev-only`);
  for (const n of ['ws', 'js-yaml']) assert.ok(!names.has(n), `${n} ships, so it is never flagged`);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-pkgcheck-nested-'));
  try {
    const nested = path.join(tmp, 'nested');
    fakeBuild(nested, { asar: ['node_modules/ws/node_modules/rolldown/package.json', 'node_modules/js-yaml/node_modules/@vitest/spy/package.json', 'node_modules/ws/node_modules/js-yaml/package.json'] });
    const p = check(nested, pkg).problems.join('\n');
    assert.match(p, /node_modules\/ws\/node_modules\/rolldown\/package\.json is a build or test tool/);
    assert.match(p, /node_modules\/js-yaml\/node_modules\/@vitest\/spy\/package\.json is a build or test tool/);
    assert.doesNotMatch(p, /js-yaml\/package\.json is a build/, 'a shipped package nested elsewhere is fine');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ─── CI smoke tool ───────────────────────────────────────────────────────────

test('ci-smoke: CI only, throwaway profile, judged by the harness lines', () => {
  const { judge, allowed, PROFILE } = require('../../tools/ci-smoke.js');
  assert.notStrictEqual(PROFILE, 'jarvis', 'never the real profile');
  assert.strictEqual(allowed({}, ['node', 'ci-smoke.js']), false);
  assert.strictEqual(allowed({ CI: 'true' }, ['node', 'ci-smoke.js']), true);
  const good = '[Main] Renderer loaded: http://127.0.0.1:1/\n[Smoke] screenshot /home/r/.config/jarvis-ci-smoke/logs/smoke.png { width: 1 }\n';
  assert.strictEqual(judge(good, 0).ok, true);
  assert.strictEqual(judge(good, 0).screenshot, '/home/r/.config/jarvis-ci-smoke/logs/smoke.png');
  assert.strictEqual(judge(good, 1).ok, false, 'non-zero exit');
  assert.strictEqual(judge('[Main] Renderer loaded: x\n', 0).ok, false, 'no closing screenshot');
  assert.strictEqual(judge('[Main] Renderer loaded: x\n[Smoke] screenshot failed: capturePage timed out\n', 0).ok, false, 'failed screenshot');
  assert.strictEqual(judge(`${good}[Main] Renderer gone: crashed\n`, 0).ok, false, 'crashed page');
});

// The CI unit-test steps go through tools/run-node-tests.js (it names failing tests in the job's
// annotations): it has to run the same whole suite as `pnpm test`.
test('tools/run-node-tests.js runs every tests/node/*.test.js file, as pnpm test does', () => {
  const fs2 = require('fs');
  const path2 = require('path');
  const rootDir = path2.join(__dirname, '..', '..');
  const src = fs2.readFileSync(path2.join(rootDir, 'tools', 'run-node-tests.js'), 'utf8');
  assert.match(src, /\['--test', 'tests\/node\/\*\.test\.js'\]/);
  const pkg = JSON.parse(fs2.readFileSync(path2.join(rootDir, 'package.json'), 'utf8'));
  assert.match(pkg.scripts.test, /node --test "tests\/node\/\*\.test\.js"/);
  const { failureAnnotations } = require('../../tools/run-node-tests.js');
  const lines = failureAnnotations('✔ fine (1ms)\n\n✖ failing tests:\n\ntest at tests\\node\\x.test.js:5:1\n✖ adds up (2.5ms)\n  AssertionError: 1 !== 2\n      at here\n');
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^::error title=adds up \(tests\\node\\x\.test\.js:5:1\)::\s*AssertionError: 1 !== 2%0A/);
});
