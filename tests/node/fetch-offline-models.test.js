'use strict';
// tools/fetch-offline-models.js: manifest, arguments and hash checks. Never downloads.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const fetcher = require('../../tools/fetch-offline-models.js');

const INSTALLED = path.join(__dirname, '..', '..', 'voice-runtime', 'models', 'offline');

test('manifest: six sherpa-onnx release assets (Whisper small optional, wake word) with pinned sha256', () => {
  assert.strictEqual(fetcher.MODELS.length, 6);
  for (const model of fetcher.MODELS) {
    assert.match(model.url, /^https:\/\/github\.com\/k2-fsa\/sherpa-onnx\/releases\/download\/(asr|tts|kws)-models\//);
    assert.ok(Object.keys(model.files).length > 0);
    for (const [rel, hash] of Object.entries(model.files)) {
      assert.ok(!path.isAbsolute(rel) && !rel.includes('..'), rel);
      assert.match(hash, /^[0-9a-f]{64}$/);
    }
  }
});

test('arguments', () => {
  assert.deepStrictEqual(fetcher.parseArgs([]), { dir: '', force: false, keepAll: false, verifyOnly: false, speaker: false, diarize: false });
  assert.deepStrictEqual(fetcher.parseArgs(['--dir', 'x', '--force', '--keep-all', '--verify']), { dir: 'x', force: true, keepAll: true, verifyOnly: true, speaker: false, diarize: false });
  assert.strictEqual(fetcher.parseArgs(['--speaker']).speaker, true);
  assert.strictEqual(fetcher.parseArgs(['--speaker']).diarize, false);
  assert.strictEqual(fetcher.parseArgs(['--diarize']).diarize, true);
  assert.strictEqual(fetcher.parseArgs(['--diarize']).speaker, false);
  // The speaker-print model is its own set: never part of the default download, hash pinned.
  assert.strictEqual(fetcher.MODELS.some((m) => m.name.startsWith('speaker/')), false);
  for (const model of fetcher.SPEAKER_MODELS) {
    assert.match(model.url, /^https:\/\/github\.com\/k2-fsa\/sherpa-onnx\/releases\/download\//);
    for (const hash of Object.values(model.files)) assert.match(hash, /^[0-9a-f]{64}$/);
  }
  assert.throws(() => fetcher.parseArgs(['--nope']));
  assert.strictEqual(fetcher.targetDir({ dir: 'some/dir' }), path.resolve('some/dir'));
});

test('verifyModel: missing and tampered files are reported', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'offline-models-'));
  try {
    const silero = fetcher.MODELS.find((m) => m.name === 'silero_vad_v5.onnx');
    assert.match((await fetcher.verifyModel(dir, silero))[0], /missing/);
    fs.writeFileSync(path.join(dir, 'silero_vad_v5.onnx'), 'not the model');
    assert.match((await fetcher.verifyModel(dir, silero))[0], /sha256/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('verifyModel: the installed models match the pinned hashes', { skip: !fs.existsSync(INSTALLED) && 'models not installed' }, async () => {
  for (const model of fetcher.MODELS) {
    assert.deepStrictEqual(await fetcher.verifyModel(INSTALLED, model), [], model.name);
  }
});

test('the speaker segmentation model (who said what in meeting notes) is its own optional set', () => {
  assert.strictEqual(fetcher.DIARIZE_MODELS.length, 1);
  const [model] = fetcher.DIARIZE_MODELS;
  const folder = 'sherpa-onnx-pyannote-segmentation-3-0';
  assert.strictEqual(model.name, folder);
  assert.strictEqual(model.url, `https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-segmentation-models/${folder}.tar.bz2`);
  // The model and the licence that came with it are both pinned; the model is the full-precision one.
  assert.deepStrictEqual(Object.keys(model.files).sort(), [`${folder}/LICENSE`, `${folder}/model.onnx`]);
  for (const hash of Object.values(model.files)) assert.match(hash, /^[0-9a-f]{64}$/);
  // What is thrown away after unpacking stays inside the model's own folder, and is never a kept file.
  assert.ok(model.trim.length > 0);
  for (const rel of model.trim) {
    assert.ok(rel.startsWith(`${folder}/`) && !rel.includes('..') && !path.isAbsolute(rel), rel);
    assert.ok(!(rel in model.files), rel);
  }
  assert.ok(model.trim.includes(`${folder}/model.int8.onnx`));
  // Never part of the default download, and never the same set as the speaker-print model.
  for (const set of [fetcher.MODELS, fetcher.SPEAKER_MODELS]) {
    assert.strictEqual(set.some((m) => m.name === folder || m.url === model.url), false);
  }
});

test('selected: the default set, or only the optional sets that were asked for', () => {
  const pick = (...argv) => fetcher.selected(fetcher.parseArgs(argv));
  assert.strictEqual(pick(), fetcher.MODELS);
  assert.strictEqual(pick('--verify', '--force'), fetcher.MODELS);
  assert.deepStrictEqual(pick('--speaker'), fetcher.SPEAKER_MODELS);
  assert.deepStrictEqual(pick('--diarize'), fetcher.DIARIZE_MODELS);
  assert.deepStrictEqual(pick('--diarize', '--speaker'), [...fetcher.SPEAKER_MODELS, ...fetcher.DIARIZE_MODELS]);
});

test('verifyModel: a missing or changed segmentation model is reported', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'offline-models-'));
  try {
    const [model] = fetcher.DIARIZE_MODELS;
    const missing = await fetcher.verifyModel(dir, model);
    assert.strictEqual(missing.length, 2);
    for (const line of missing) assert.match(line, /missing/);
    fs.mkdirSync(path.join(dir, model.name));
    fs.writeFileSync(path.join(dir, model.name, 'model.onnx'), 'not the model');
    fs.writeFileSync(path.join(dir, model.name, 'LICENSE'), 'not the licence');
    const changed = await fetcher.verifyModel(dir, model);
    assert.strictEqual(changed.length, 2);
    for (const line of changed) assert.match(line, /sha256/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const SEGMENTATION = path.join(INSTALLED, 'sherpa-onnx-pyannote-segmentation-3-0', 'model.onnx');
test('verifyModel: the installed segmentation model matches the pinned hashes', { skip: !fs.existsSync(SEGMENTATION) && 'the segmentation model is not installed (--diarize)' }, async () => {
  for (const model of fetcher.DIARIZE_MODELS) {
    assert.deepStrictEqual(await fetcher.verifyModel(INSTALLED, model), [], model.name);
  }
});
