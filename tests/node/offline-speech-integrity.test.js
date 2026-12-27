'use strict';
// Wave 0 R3: a downloaded offline speech model is checked before it reaches the models folder.
// A download whose own hash does not match is deleted and never unpacked; an archive is unpacked
// only in a scratch folder and moved into place when its pinned files match. Fake downloads and a
// fake tar: no network. Run: node --test tests/node/offline-speech-integrity.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const offline = require('../../electron/services/addons/offline-speech');

const sha = (text) => crypto.createHash('sha256').update(text).digest('hex');
const GOOD = 'the real model bytes';
const ARCHIVE = 'pretend this is a .tar.bz2';

function tmp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jv-offline-int-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const archiveModel = (over = {}) => ({
  name: 'voice-a',
  url: 'https://github.com/k2-fsa/sherpa-onnx/releases/download/x/voice-a.tar.bz2',
  files: { 'voice-a/model.onnx': sha(GOOD) },
  trim: ['voice-a/test_wavs'],
  ...over,
});

/** A download that writes `body` and answers like downloadTo. */
const fakeDownload = (body, seen = []) => async (url, dest) => {
  seen.push(dest);
  fs.writeFileSync(dest, body);
  return { bytes: body.length, digestHex: sha(body), digestBase64: '' };
};

/** A tar stand-in: `-tjf` lists `names`, `-xjf` writes `files` under the folder after -C. */
function fakeTar({ names = ['voice-a/', 'voice-a/model.onnx', 'voice-a/test_wavs/a.wav', 'README.md'], files = { 'voice-a/model.onnx': GOOD, 'voice-a/test_wavs/a.wav': 'wav', 'README.md': 'x' } } = {}) {
  const calls = [];
  const runTool = async (cmd, args, { onLine } = {}) => {
    calls.push(args[0]);
    if (args[0] === '-tjf') { for (const n of names) onLine(n); return ''; }
    const into = args[args.indexOf('-C') + 1];
    calls.push(into);
    for (const [rel, body] of Object.entries(files)) {
      const file = path.join(into, rel);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, body);
    }
    return '';
  };
  return { runTool, calls };
}

const left = (userDataDir) => fs.readdirSync(offline.modelsDir(userDataDir));

test('an archive whose own hash does not match is deleted and never unpacked', async (t) => {
  const userDataDir = tmp(t);
  const { runTool, calls } = fakeTar();
  const seen = [];
  await assert.rejects(
    offline.installModel({ userDataDir, model: archiveModel({ archiveSha256: sha('another archive') }), desc: {}, download: fakeDownload(ARCHIVE, seen), runTool }),
    (err) => err.code === 'integrity' && /download's sha256 does not match/.test(err.message),
  );
  assert.deepEqual(calls, [], 'tar was never started');
  assert.equal(fs.existsSync(seen[0]), false, 'the bad download is gone');
  assert.deepEqual(left(userDataDir), [], 'nothing reached the models folder');
});

test('an archive whose hash matches is unpacked in the scratch folder, checked, then moved into place', async (t) => {
  const userDataDir = tmp(t);
  const { runTool, calls } = fakeTar();
  await offline.installModel({ userDataDir, model: archiveModel({ archiveSha256: sha(ARCHIVE) }), desc: {}, download: fakeDownload(ARCHIVE), runTool });
  assert.deepEqual([calls[0], calls[1]], ['-tjf', '-xjf']);
  assert.match(calls[2].replace(/\\/g, '/'), /\/models\/\.download-[^/]+\/unpacked$/, 'unpacked into the scratch folder, not the models folder');
  assert.deepEqual(left(userDataDir), ['voice-a'], 'only the model folder is kept; the scratch folder is gone');
  const dir = path.join(offline.modelsDir(userDataDir), 'voice-a');
  assert.equal(fs.readFileSync(path.join(dir, 'model.onnx'), 'utf8'), GOOD);
  assert.equal(fs.existsSync(path.join(dir, 'test_wavs')), false, 'trimmed');
});

test('unpacked files that do not match their pinned hashes never reach the models folder; an older good copy is kept', async (t) => {
  const userDataDir = tmp(t);
  const old = path.join(offline.modelsDir(userDataDir), 'voice-a');
  fs.mkdirSync(old, { recursive: true });
  fs.writeFileSync(path.join(old, 'keep.txt'), 'earlier install');
  const { runTool } = fakeTar({ files: { 'voice-a/model.onnx': 'tampered bytes' } });
  await assert.rejects(
    offline.installModel({ userDataDir, model: archiveModel(), desc: {}, download: fakeDownload(ARCHIVE), runTool }),
    (err) => err.code === 'integrity' && /model\.onnx: sha256 does not match/.test(err.message),
  );
  assert.deepEqual(left(userDataDir), ['voice-a']);
  assert.deepEqual(fs.readdirSync(old), ['keep.txt'], 'the tampered file is not there');
});

test('an archive with a path outside its folder is refused before it is unpacked', async (t) => {
  for (const name of ['../evil.txt', 'voice-a/../../evil.txt', '/etc/evil', 'C:\\evil.txt', 'voice-a\\..\\..\\evil']) {
    const userDataDir = tmp(t);
    const { runTool, calls } = fakeTar({ names: ['voice-a/model.onnx', name] });
    const seen = [];
    await assert.rejects(
      offline.installModel({ userDataDir, model: archiveModel(), desc: {}, download: fakeDownload(ARCHIVE, seen), runTool }),
      (err) => err.code === 'integrity' && /outside its folder/.test(err.message),
      name,
    );
    assert.deepEqual(calls, ['-tjf'], `${name}: listed, never unpacked`);
    assert.equal(fs.existsSync(seen[0]), false);
    assert.deepEqual(left(userDataDir), []);
  }
  assert.equal(offline.unsafeEntry('voice-a/espeak-ng-data/en..dict'), false, 'dots inside a name are fine');
});

test('a single-file model is compared with its pinned hash before it is copied', async (t) => {
  const model = { name: 'vad.onnx', url: 'https://github.com/k2-fsa/sherpa-onnx/releases/download/x/vad.onnx', files: { 'vad.onnx': sha(GOOD) } };
  const bad = tmp(t);
  const seen = [];
  await assert.rejects(
    offline.installModel({ userDataDir: bad, model, desc: {}, download: fakeDownload('other bytes', seen) }),
    (err) => err.code === 'integrity',
  );
  assert.equal(fs.existsSync(seen[0]), false);
  assert.deepEqual(left(bad), []);
  const good = tmp(t);
  await offline.installModel({ userDataDir: good, model, desc: {}, download: fakeDownload(GOOD) });
  assert.deepEqual(left(good), ['vad.onnx']);
  // A second call finds it there and downloads nothing.
  await offline.installModel({ userDataDir: good, model, desc: {}, download: async () => { throw new Error('not reached'); } });
});

test('a real .tar.bz2 made here goes through the system tar the same way', async (t) => {
  const userDataDir = tmp(t);
  const src = tmp(t);
  fs.mkdirSync(path.join(src, 'voice-a', 'test_wavs'), { recursive: true });
  fs.writeFileSync(path.join(src, 'voice-a', 'model.onnx'), GOOD);
  fs.writeFileSync(path.join(src, 'voice-a', 'test_wavs', 'a.wav'), 'wav');
  const tar = offline.tarCommand({ os: process.env.SystemRoot ? 'windows' : 'other' });
  const made = path.join(src, 'voice-a.tar.bz2');
  const built = require('child_process').spawnSync(tar, ['-cjf', made, '-C', src, 'voice-a'], { windowsHide: true });
  if (built.status !== 0 || !fs.existsSync(made)) { t.skip('no tar with bzip2 on this machine'); return; }
  const body = fs.readFileSync(made);
  const download = async (url, dest) => { fs.writeFileSync(dest, body); return { bytes: body.length, digestHex: crypto.createHash('sha256').update(body).digest('hex'), digestBase64: '' }; };
  await assert.rejects(
    offline.installModel({ userDataDir, model: archiveModel({ archiveSha256: sha('not this one') }), desc: {}, tar, download }),
    (err) => err.code === 'integrity',
  );
  assert.deepEqual(left(userDataDir), []);
  await offline.installModel({ userDataDir, model: archiveModel({ archiveSha256: crypto.createHash('sha256').update(body).digest('hex') }), desc: {}, tar, download });
  assert.deepEqual(fs.readdirSync(path.join(offline.modelsDir(userDataDir), 'voice-a')), ['model.onnx']);
});
