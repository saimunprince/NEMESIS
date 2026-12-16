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
  assert.deepStrictEqual(fetcher.parseArgs([]), { dir: '', force: false, keepAll: false, verifyOnly: false, speaker: false });
  assert.deepStrictEqual(fetcher.parseArgs(['--dir', 'x', '--force', '--keep-all', '--verify']), { dir: 'x', force: true, keepAll: true, verifyOnly: true, speaker: false });
  assert.strictEqual(fetcher.parseArgs(['--speaker']).speaker, true);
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
