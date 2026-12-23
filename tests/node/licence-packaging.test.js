'use strict';
// Licence clean-up of the package (docs/qa/LICENSE_AND_DISTRIBUTION_AUDIT.md, 23 Dec 2026):
// electron-builder.yml leaves out what tools/package-rules.js lists, prepare-dist stages the
// generated notices and the x264/x265 stand-ins, and tools/check-package.js fails a package that
// still holds a GPL part, the Claude Code CLI, or no notices. Reads files only; no build.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const yaml = require('js-yaml');

const ROOT = path.join(__dirname, '..', '..');
const builder = yaml.load(fs.readFileSync(path.join(ROOT, 'electron-builder.yml'), 'utf8'));
const rules = require('../../tools/package-rules');
const { buildStub, isStub, readExports, peHeaders } = require('../../tools/pe-stub');
const { licenceProblems } = require('../../tools/check-package');

const entry = (from) => (builder.extraResources || []).find((e) => e && e.from === from);
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'lic-pack-'));
const put = (file, data = 'x') => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, data); };

test('every licence rule is an electron-builder filter of its runtime', () => {
  for (const [runtime, list] of Object.entries(rules.RULES)) {
    const e = entry(runtime);
    assert.ok(e, `${runtime} extraResources entry`);
    const filter = e.filter || [];
    for (const r of list) assert.ok(filter.includes(r.glob), `${runtime}: electron-builder.yml filter lacks "${r.glob}"`);
  }
  for (const r of rules.VOICE_RUNTIME) assert.ok(r.re.test(r.glob.slice(1).replace(/\*\*\/?/g, 'a/').replace(/\*/g, 'x').replace('[45]', '4').replace(/\/$/, '')), `rule test matches its own glob: ${r.glob}`);
});

test('the rules catch what they must and leave the rest', () => {
  const yes = [
    ['voice-runtime', 'venv/Lib/site-packages/claude_agent_sdk/_bundled/claude.exe'],
    ['voice-runtime', 'venv/Lib/site-packages/sherpa_onnx/lib/sherpa-onnx-c-api.dll'],
    ['voice-runtime', 'venv/Lib/site-packages/sherpa_onnx-1.13.8.dist-info/METADATA'],
    ['voice-runtime', 'venv/Scripts/sherpa-onnx-offline.exe'],
    ['voice-runtime', 'venv/Lib/site-packages/av.libs/libx264-164.dll'],
    ['voice-runtime', 'models/offline/vits-piper-en_US-lessac-medium-int8/tokens.txt'],
    ['wake-runtime', 'venv/Lib/site-packages/speech_recognition/flac-win32.exe'],
  ];
  for (const [rt, p] of yes) assert.ok(rules.excludedBy(rt, p), `${rt}/${p}`);
  const no = [
    ['voice-runtime', 'venv/Lib/site-packages/claude_agent_sdk/client.py'],
    ['voice-runtime', 'venv/Lib/site-packages/onnxruntime/capi/onnxruntime.dll'],
    ['voice-runtime', 'venv/Lib/site-packages/av.libs/avcodec-61.dll'],
    ['voice-runtime', 'venv/Lib/site-packages/av/__init__.py'],
    ['wake-runtime', 'venv/Lib/site-packages/speech_recognition/__init__.py'],
  ];
  for (const [rt, p] of no) assert.equal(rules.excludedBy(rt, p), null, `${rt}/${p}`);
  assert.equal(rules.gplOnly('GPL-3.0-or-later'), true);
  assert.equal(rules.gplOnly('LGPL-2.1-or-later'), false);
  assert.equal(rules.gplOnly('MIT OR GPL-3.0-or-later'), false, 'a dual licence with a permissive choice is fine');
  assert.equal(rules.gplOnly('BSD-3-Clause'), false);
});

test('the installer copies the staged notices and the x264/x265 stand-ins', () => {
  const lic = entry('release/stage/licenses');
  assert.ok(lic, 'release/stage/licenses entry');
  assert.equal(lic.to, 'licenses');
  const overlay = entry('release/stage/voice-runtime-overlay');
  assert.ok(overlay, 'voice-runtime overlay entry');
  assert.equal(overlay.to, 'voice-runtime');
  const idx = (e) => builder.extraResources.indexOf(e);
  assert.ok(idx(overlay) > idx(entry('voice-runtime')), 'the overlay comes after the runtime it overlays');
  const prepare = fs.readFileSync(path.join(ROOT, 'tools', 'prepare-dist.js'), 'utf8');
  assert.match(prepare, /require\('\.\/stage-licences'\)\.stageLicences/);
});

test('the x264/x265 stand-in: a valid PE32+ DLL exporting the same names, with no code of its own', () => {
  const names = ['x264_encoder_open_164', 'x264_param_default', 'x264_levels'];
  const buf = buildStub({ dllName: 'libx264-164.dll', base: 1, functions: names.map((name, i) => ({ ordinal: i + 1, name, data: name === 'x264_levels' })) });
  assert.equal(buf.readUInt16LE(0), 0x5a4d, 'MZ');
  const h = peHeaders(buf);
  assert.equal(h.pe32plus, true, 'PE32+');
  assert.equal(h.machine, 0x8664, 'x64');
  const ex = readExports(buf);
  assert.equal(ex.dllName, 'libx264-164.dll');
  assert.deepEqual(ex.functions.map((e) => e.name).sort(), names.slice().sort());
  assert.equal(ex.functions.find((f) => f.name === 'x264_levels').data, true, 'a data export stays data');
  assert.equal(ex.functions.find((f) => f.name === 'x264_param_default').data, false, 'a function export is code');
  assert.equal(isStub(buf), true);
  assert.ok(buf.length < 8192, 'tiny: no encoder inside');
  assert.equal(isStub(Buffer.from('MZ not a stub')), false);
});

test('check-package: a clean resources folder passes; GPL parts, the CLI and missing notices fail it', () => {
  const res = tmp();
  const vr = path.join(res, 'voice-runtime');
  const dist = (name, version, licence) => put(path.join(vr, 'venv', 'Lib', 'site-packages', `${name}-${version}.dist-info`, 'METADATA'), `Metadata-Version: 2.1\nName: ${name}\nVersion: ${version}\nLicense: ${licence}\n`);
  dist('numpy', '2.0.0', 'BSD-3-Clause');
  put(path.join(res, 'licenses', 'THIRD_PARTY_NOTICES.txt'), 'numpy 2.0.0\n');
  assert.deepEqual(licenceProblems(res, { os: 'windows' }).problems, [], 'clean');

  fs.rmSync(path.join(res, 'licenses'), { recursive: true });
  const missing = JSON.stringify(licenceProblems(res, { os: 'windows' }));
  assert.match(missing, /THIRD_PARTY_NOTICES\.txt missing/);
  put(path.join(res, 'licenses', 'THIRD_PARTY_NOTICES.txt'), 'numpy 2.0.0\n');

  put(path.join(vr, 'venv', 'Lib', 'site-packages', 'claude_agent_sdk', '_bundled', 'claude.exe'), 'MZ');
  dist('sherpa_onnx', '1.13.8', 'Apache-2.0');
  dist('somegpl', '1.0', 'GPL-3.0-only');
  put(path.join(vr, 'venv', 'Lib', 'site-packages', 'av.libs', 'libx264-164.dll'), 'MZ real encoder');
  put(path.join(vr, 'models', 'offline', 'x', 'espeak-ng-data', 'phontab'), 'x');
  const text = JSON.stringify(licenceProblems(res, { os: 'windows' }));
  assert.match(text, /claude_agent_sdk\/_bundled/);
  assert.match(text, /sherpa/);
  assert.match(text, /somegpl 1\.0 is GPL/);
  assert.match(text, /libx264-164\.dll/);
  assert.match(text, /models\//);
  assert.match(text, /somegpl 1\.0 is not in THIRD_PARTY_NOTICES/);
  fs.rmSync(res, { recursive: true, force: true });
});

test('check-package: the stand-in DLL is accepted where the encoder was', () => {
  const res = tmp();
  put(path.join(res, 'licenses', 'THIRD_PARTY_NOTICES.txt'), 'notices\n');
  const stub = buildStub({ dllName: 'libx265-215.dll', base: 1, functions: [{ ordinal: 1, name: 'x265_api_get_216' }] });
  put(path.join(res, 'voice-runtime', 'venv', 'Lib', 'site-packages', 'av.libs', 'libx265-215.dll'), stub);
  const out = licenceProblems(res, { os: 'windows' });
  assert.deepEqual(out.problems, []);
  fs.rmSync(res, { recursive: true, force: true });
});

test('the generated notices cover the shipped packages and name no GPL-only one (when the runtimes are here)', (t) => {
  if (!fs.existsSync(path.join(ROOT, 'voice-runtime', 'venv')) || !fs.existsSync(path.join(ROOT, 'node_modules', '.pnpm'))) { t.skip('runtimes or node_modules not on this machine'); return; }
  const { build } = require('../../tools/gen-notices');
  const out = build({ pkgVersion: 'test' });
  assert.deepEqual(out.gpl, [], 'no GPL-only component');
  assert.ok(out.components.length > 200, `${out.components.length} components`);
  for (const name of ['electron', 'react', 'numpy', 'pipecat-ai', 'claude-agent-sdk', 'num2words', 'soxr']) assert.ok(out.components.some((c) => c.name.toLowerCase() === name), name);
  for (const name of ['sherpa-onnx', 'sherpa-onnx-core', 'mouseinfo', 'pymsgbox']) assert.ok(!out.components.some((c) => c.name.toLowerCase() === name), `${name} is not shipped`);
  assert.match(out.text, /LGPL/);
  assert.match(out.text, /source code/i, 'the LGPL source offer');
  assert.match(out.text, /Claude Code/, 'says the CLI is not included');
});
