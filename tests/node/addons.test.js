'use strict';
// Add-ons the installer does not carry for licence reasons (electron/services/addons,
// docs/qa/LICENSE_AND_DISTRIBUTION_AUDIT.md): the Claude Code CLI and the offline speech packs.
// No network: downloads go through stand-ins.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { PassThrough } = require('stream');
const { EventEmitter } = require('events');

const ROOT = path.join(__dirname, '..', '..');
const brainCli = require('../../electron/services/addons/brain-cli');
const offline = require('../../electron/services/addons/offline-speech');
const { downloadTo, hostAllowed } = require('../../electron/services/addons/download');
const { extractEntry } = require('../../electron/services/addons/tgz');
const { Addons, IDS, publicState } = require('../../electron/services/addons');
const { MODELS } = require('../../electron/services/addons/offline-models');

const WIN = { os: 'windows', arch: 'x64' };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'addons-test-'));

/** A ustar archive with the given entries, gzipped (what an npm tarball is). */
function tgz(entries) {
  const blocks = [];
  for (const [name, data] of Object.entries(entries)) {
    const h = Buffer.alloc(512);
    h.write(name, 0, 100, 'utf8');
    h.write('0000644\0', 100);
    h.write('0000000\0', 108);
    h.write('0000000\0', 116);
    h.write(`${data.length.toString(8).padStart(11, '0')}\0`, 124);
    h.write('00000000000\0', 136);
    h.fill(' ', 148, 156);
    h.write('0', 156);
    h.write('ustar\0', 257);
    h.write('00', 263);
    let sum = 0;
    for (const b of h) sum += b;
    h.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148);
    blocks.push(h, data, Buffer.alloc((512 - (data.length % 512)) % 512));
  }
  blocks.push(Buffer.alloc(1024));
  return zlib.gzipSync(Buffer.concat(blocks));
}

/** https.get stand-in: answers from a table of url -> { status, headers, body }. */
function fakeGet(table, seen = []) {
  return (url, _opts, cb) => {
    seen.push(url);
    const req = new EventEmitter();
    req.setTimeout = () => {};
    req.destroy = (err) => req.emit('error', err);
    setImmediate(() => {
      const answer = table[url];
      if (!answer) { req.emit('error', Object.assign(new Error('no route'), { code: 'ENOTFOUND' })); return; }
      const res = new PassThrough();
      res.statusCode = answer.status || 200;
      res.headers = { ...(answer.headers || {}), ...(answer.body ? { 'content-length': String(answer.body.length) } : {}) };
      res.setTimeout = () => {};
      cb(res);
      res.end(answer.body || Buffer.alloc(0));
    });
    return req;
  };
}

// ─── the CLI: where it comes from ───────────────────────────────────────────

test('brain CLI: one pinned npm package per supported system, from the npm registry only', () => {
  assert.equal(brainCli.platformKey(WIN), 'win32-x64');
  assert.equal(brainCli.platformKey({ os: 'macos', arch: 'arm64' }), 'darwin-arm64');
  assert.equal(brainCli.platformKey({ os: 'linux', arch: 'x64' }), 'linux-x64');
  assert.equal(brainCli.platformKey({ os: 'linux', arch: 'ia32' }), '');
  assert.equal(brainCli.binaryName(WIN), 'claude.exe');
  assert.equal(brainCli.binaryName({ os: 'linux', arch: 'x64' }), 'claude');
  assert.deepEqual(brainCli.ALLOW_HOSTS, ['registry.npmjs.org']);
  for (const [key, sri] of Object.entries(brainCli.INTEGRITY)) {
    assert.match(sri, /^sha512-[A-Za-z0-9+/]{86}==$/, key);
    const url = brainCli.tarballUrl(key);
    assert.equal(new URL(url).hostname, 'registry.npmjs.org');
    assert.equal(url, `https://registry.npmjs.org/@anthropic-ai/claude-code-${key}/-/claude-code-${key}-${brainCli.CLI_VERSION}.tgz`);
    assert.ok(brainCli.SIZE_MB[key] > 100, key);
  }
  assert.match(brainCli.LICENCE_TEXT, /All rights reserved/);
});

test('brain CLI: the pinned version is the one the voice runtime\'s SDK expects (when the runtime is here)', (t) => {
  const file = path.join(ROOT, 'voice-runtime', 'venv', 'Lib', 'site-packages', 'claude_agent_sdk', '_cli_version.py');
  if (!fs.existsSync(file)) { t.skip('voice runtime not on this machine'); return; }
  const m = /__cli_version__\s*=\s*["']([^"']+)["']/.exec(fs.readFileSync(file, 'utf8'));
  assert.ok(m, 'version line');
  assert.equal(brainCli.CLI_VERSION, m[1], 'change CLI_VERSION and INTEGRITY with the SDK');
});

test('brain CLI: the same version the official memory texts were taken from', () => {
  const src = fs.readFileSync(path.join(ROOT, 'electron', 'services', 'file-memory', 'official.js'), 'utf8');
  assert.match(src, new RegExp(`const CLI_VERSION = '${brainCli.CLI_VERSION.replace(/\./g, '\\.')}'`));
});

test('brain CLI: found in the SDK folder, then on PATH, then in ~/.local/bin; else nowhere', () => {
  const dir = tmp();
  const home = path.join(dir, 'home');
  const sdk = path.join(dir, 'sdk');
  const onPath = path.join(dir, 'bin');
  assert.equal(brainCli.systemCli({ desc: WIN, env: { PATH: '' }, home, sdkDirs: [sdk] }), null);
  fs.mkdirSync(path.join(home, '.local', 'bin'), { recursive: true });
  fs.writeFileSync(path.join(home, '.local', 'bin', 'claude.exe'), 'x');
  assert.equal(brainCli.systemCli({ desc: WIN, env: { PATH: '' }, home, sdkDirs: [sdk] }).where, 'installed');
  fs.mkdirSync(onPath);
  fs.writeFileSync(path.join(onPath, 'claude.exe'), 'x');
  assert.equal(brainCli.systemCli({ desc: WIN, env: { Path: onPath }, home, sdkDirs: [sdk] }).where, 'path');
  fs.mkdirSync(path.join(sdk, '_bundled'), { recursive: true });
  fs.writeFileSync(path.join(sdk, '_bundled', 'claude.exe'), 'x');
  assert.equal(brainCli.systemCli({ desc: WIN, env: { Path: onPath }, home, sdkDirs: [sdk] }).where, 'bundled');
  fs.rmSync(dir, { recursive: true, force: true });
});

// ─── download and unpack ────────────────────────────────────────────────────

test('download: refuses hosts outside the list, also on a redirect; checks the hash', async () => {
  const dir = tmp();
  const dest = path.join(dir, 'f');
  assert.equal(hostAllowed('https://registry.npmjs.org/x', ['registry.npmjs.org']), true);
  assert.equal(hostAllowed('http://registry.npmjs.org/x', ['registry.npmjs.org']), false, 'https only');
  assert.equal(hostAllowed('https://evil.example/x', ['registry.npmjs.org']), false);
  await assert.rejects(downloadTo('https://evil.example/x', dest, { allowHosts: ['registry.npmjs.org'], request: fakeGet({}) }), { code: 'host_refused' });
  const seen = [];
  const get = fakeGet({ 'https://registry.npmjs.org/a': { status: 302, headers: { location: 'https://evil.example/b' } } }, seen);
  await assert.rejects(downloadTo('https://registry.npmjs.org/a', dest, { allowHosts: ['registry.npmjs.org'], request: get }), { code: 'host_refused' });
  assert.deepEqual(seen, ['https://registry.npmjs.org/a'], 'the refused host was never asked');
  const body = Buffer.from('hello');
  const ok = await downloadTo('https://registry.npmjs.org/c', dest, { allowHosts: ['registry.npmjs.org'], hash: 'sha512', request: fakeGet({ 'https://registry.npmjs.org/c': { body } }) });
  assert.equal(ok.bytes, 5);
  assert.equal(ok.digestHex, require('crypto').createHash('sha512').update(body).digest('hex'));
  await assert.rejects(downloadTo('https://registry.npmjs.org/d', dest, { allowHosts: ['registry.npmjs.org'], request: fakeGet({ 'https://registry.npmjs.org/d': { status: 404 } }) }), { code: 'http_error' });
  const ac = new AbortController();
  ac.abort();
  await assert.rejects(downloadTo('https://registry.npmjs.org/c', dest, { allowHosts: ['registry.npmjs.org'], signal: ac.signal, request: fakeGet({}) }), { code: 'cancelled' });
  fs.rmSync(dir, { recursive: true, force: true });
});

test('tgz: takes one entry out of an npm tarball; a missing entry is an error', async () => {
  const dir = tmp();
  const file = path.join(dir, 'p.tgz');
  fs.writeFileSync(file, tgz({ 'package/LICENSE.md': Buffer.from('terms'), 'package/claude.exe': Buffer.from('MZ program') }));
  await extractEntry(file, 'package/claude.exe', path.join(dir, 'out.exe'));
  assert.equal(fs.readFileSync(path.join(dir, 'out.exe'), 'utf8'), 'MZ program');
  await assert.rejects(extractEntry(file, 'package/nothing', path.join(dir, 'x')), { code: 'entry_missing' });
  fs.rmSync(dir, { recursive: true, force: true });
});

// ─── the add-on service ─────────────────────────────────────────────────────

function service(dir, extra = {}) {
  const changes = [];
  const installed = [];
  const a = new Addons({
    userDataDir: dir,
    desc: WIN,
    env: { PATH: '' },
    home: path.join(dir, 'nohome'),
    voiceRuntimeRoot: () => null,
    voiceLaunch: () => ({ python: null }),
    onChange: (id, s) => changes.push([id, s.state]),
    onInstalled: (id) => installed.push(id),
    ...extra,
  });
  return { a, changes, installed };
}

test('add-ons: nothing installs without consent, under Local-only, or twice', async () => {
  const dir = tmp();
  const { a } = service(dir);
  assert.deepEqual(IDS, ['brain-cli', 'offline-speech', 'offline-ears-small']);
  assert.equal(a.status('brain-cli').state, 'missing');
  assert.equal(a.status('offline-speech').state, 'missing');
  assert.deepEqual(await a.install('brain-cli', {}), { ok: false, code: 'consent_required' });
  assert.deepEqual(await a.install('nope', { consent: true }), { ok: false, code: 'unknown' });
  assert.deepEqual(await a.install('offline-ears-small', { consent: true }), { ok: false, code: 'requires' });
  const local = service(dir, { localOnly: () => true }).a;
  assert.deepEqual(await local.install('brain-cli', { consent: true }), { ok: false, code: 'local_only' });
  const unsupported = service(dir, { desc: { os: 'linux', arch: 'ia32' } }).a;
  assert.equal(unsupported.status('brain-cli').state, 'unsupported');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('add-ons: the CLI is installed from the pinned package, checked, unpacked into the data folder, and put on the engine PATH', async () => {
  const dir = tmp();
  const program = Buffer.alloc(1024 * 1024 + 10, 7);
  const urls = [];
  const download = async (url, dest, o) => {
    urls.push({ url, hosts: o.allowHosts, hash: o.hash });
    fs.writeFileSync(dest, tgz({ 'package/claude.exe': program }));
    o.onProgress?.(5, 10);
    return { bytes: 1, digestHex: '', digestBase64: brainCli.INTEGRITY['win32-x64'].slice('sha512-'.length) };
  };
  const { a, installed, changes } = service(dir, { download });
  assert.deepEqual(await a.install('brain-cli', { consent: true }), { ok: true });
  assert.deepEqual(urls, [{ url: brainCli.tarballUrl('win32-x64'), hosts: ['registry.npmjs.org'], hash: 'sha512' }]);
  const file = path.join(dir, 'addons', 'brain-cli', brainCli.CLI_VERSION, 'claude.exe');
  assert.equal(fs.statSync(file).size, program.length);
  assert.equal(fs.existsSync(path.join(dir, 'addons', 'brain-cli', brainCli.CLI_VERSION, 'package.tgz')), false, 'the tarball is not kept');
  assert.equal(a.status('brain-cli').state, 'ready');
  assert.deepEqual(installed, ['brain-cli']);
  assert.ok(changes.some(([, s]) => s === 'installing'));
  const env = a.engineEnv({ Path: 'C:\\Windows' });
  assert.equal(env.Path.split(path.delimiter)[0], path.dirname(file));
  assert.equal(env.PATH, undefined, 'the existing PATH key is reused, not doubled');
  const shown = publicState(a.status('brain-cli'));
  assert.equal(shown.licences[0].spdx, 'Proprietary');
  assert.equal(shown.licences[0].url, brainCli.TERMS_URL);
  assert.deepEqual(a.remove('brain-cli'), { ok: true });
  assert.equal(a.status('brain-cli').state, 'missing');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('add-ons: a download that does not match the pinned checksum is thrown away', async () => {
  const dir = tmp();
  const download = async (_url, dest) => {
    fs.writeFileSync(dest, tgz({ 'package/claude.exe': Buffer.alloc(2 * 1024 * 1024) }));
    return { bytes: 1, digestHex: '', digestBase64: 'AAAA' };
  };
  const { a } = service(dir, { download });
  const r = await a.install('brain-cli', { consent: true });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'integrity');
  assert.equal(a.status('brain-cli').state, 'missing');
  assert.equal(a.status('brain-cli').error.code, 'integrity');
  assert.equal(fs.existsSync(path.join(dir, 'addons', 'brain-cli', brainCli.CLI_VERSION, 'claude.exe')), false);
  fs.rmSync(dir, { recursive: true, force: true });
});

// ─── the offline speech pack ────────────────────────────────────────────────

test('offline speech: the pack lock is the engine lock\'s sherpa-onnx lines, hashes included', () => {
  const engineLock = fs.readFileSync(path.join(ROOT, 'jarvis-voice', 'requirements.lock.txt'), 'utf8');
  const packLock = fs.readFileSync(offline.LOCK_FILE, 'utf8').replace(/\r\n/g, '\n');
  const body = packLock.split('\n').filter((l) => !l.startsWith('#')).join('\n');
  assert.equal(body, offline.lockSubset(engineLock));
  assert.match(body, /^sherpa-onnx==\S+ \\$/m);
  assert.match(body, /^sherpa-onnx-core==\S+ \\$/m);
  assert.ok((body.match(/--hash=sha256:[0-9a-f]{64}/g) || []).length >= 4, 'hashes are pinned');
});

test('offline speech: every model has a pack, a pinned hash per file, and its licence; downloads only from k2-fsa releases', () => {
  for (const m of MODELS) {
    assert.ok(offline.PACKS[m.pack], `${m.name}: pack`);
    assert.ok(m.licence && m.licence.spdx, `${m.name}: licence`);
    for (const [file, sha] of Object.entries(m.files)) assert.match(String(sha.sha256 || sha), /[0-9a-f]{64}/, `${m.name}/${file}`);
    assert.equal(new URL(m.url).hostname, 'github.com', m.name);
    assert.match(new URL(m.url).pathname, /^\/k2-fsa\/sherpa-onnx\/releases\/download\//, m.name);
  }
  assert.deepEqual(offline.ALLOW_HOSTS.slice().sort(), ['github.com', 'objects.githubusercontent.com', 'release-assets.githubusercontent.com']);
  const terms = offline.licences('offline-speech').map((l) => `${l.name} ${l.spdx} ${l.terms}`).join('\n');
  assert.match(terms, /espeak-ng/i, 'the consent card names the GPL espeak-ng part');
  assert.match(terms, /non-commercial/i, 'and the voices\' non-commercial data terms');
  assert.ok(offline.sizeMb('offline-speech') > 100);
});

test('offline speech: the engine is told where the pack is only once it is installed', () => {
  const dir = tmp();
  const { a } = service(dir);
  assert.deepEqual(a.offlinePaths(), { site: null, models: null });
  const env = a.engineEnv({ PATH: 'x' });
  assert.equal(env.JARVIS_VOICE_ADDON_SITE, undefined);
  assert.equal(env.JARVIS_OFFLINE_MODELS, undefined);
  fs.rmSync(dir, { recursive: true, force: true });
});
