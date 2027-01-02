'use strict';
// Version 1: People stays off by default, and its page is not shown at all unless the speaker-print
// model (which does not ship) is on this PC. The main process answers "is the file there".
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { speakerModelPresent, SPEAKER_DIR, SPEAKER_FILES, SPEAKER_MODELS } = require('../../electron/services/addons/offline-models');
const { IdentityService } = require('../../electron/services/identity/service');

const ROOT = path.join(__dirname, '..', '..');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'jv-speaker-'));

test('the speaker model is "there" only as a file in <models>/speaker, under a name the engine uses', () => {
  const models = tmp();
  assert.equal(speakerModelPresent(models, {}), false);
  assert.equal(speakerModelPresent('', {}), false);
  assert.equal(speakerModelPresent(path.join(models, 'missing'), {}), false);
  fs.mkdirSync(path.join(models, SPEAKER_DIR));
  fs.writeFileSync(path.join(models, SPEAKER_DIR, 'something-else.onnx'), 'x');
  assert.equal(speakerModelPresent(models, {}), false, 'another file in the folder does not count');
  fs.mkdirSync(path.join(models, SPEAKER_DIR, SPEAKER_FILES[0]));
  assert.equal(speakerModelPresent(models, {}), false, 'a folder with the name does not count');
  fs.writeFileSync(path.join(models, SPEAKER_DIR, SPEAKER_FILES[1]), 'x');
  assert.equal(speakerModelPresent(models, {}), true);
});

test('JARVIS_SPEAKER_MODEL names the file instead, as in the engine (speaker.py model_path)', () => {
  const models = tmp();
  fs.mkdirSync(path.join(models, SPEAKER_DIR));
  fs.writeFileSync(path.join(models, SPEAKER_DIR, SPEAKER_FILES[0]), 'x');
  const own = path.join(tmp(), 'mine.onnx');
  assert.equal(speakerModelPresent(models, { JARVIS_SPEAKER_MODEL: own }), false, 'a named file that is missing: no, even with one in the folder');
  fs.writeFileSync(own, 'x');
  assert.equal(speakerModelPresent('', { JARVIS_SPEAKER_MODEL: own }), true);
});

test('the names are the engine\'s own list, in its order, and the fetched model is one of them', () => {
  const py = fs.readFileSync(path.join(ROOT, 'jarvis-voice', 'jarvis_voice', 'speaker.py'), 'utf8');
  const block = /MODEL_FILES = \(([\s\S]*?)\)/.exec(py)[1];
  assert.deepEqual([...block.matchAll(/"([^"]+)"/g)].map((m) => m[1]), SPEAKER_FILES);
  assert.match(py, /MODEL_DIR = "speaker"/);
  assert.equal(SPEAKER_DIR, 'speaker');
  for (const m of SPEAKER_MODELS) assert.ok(SPEAKER_FILES.includes(path.basename(m.name)), m.name);
});

test('identity status carries it: false without an answer, on a failed question, or on anything but true', () => {
  const make = (speakerModelPresent) => new IdentityService({ rootDir: tmp(), loadDriver: () => null, keyStore: {}, isProtected: () => false, log: { warn() {}, error() {}, log() {} }, speakerModelPresent });
  assert.equal(make(undefined).status().speakerModel, false);
  assert.equal(make(() => { throw new Error('disk'); }).status().speakerModel, false);
  assert.equal(make(() => 'yes').status().speakerModel, false);
  assert.equal(make(() => false).status().speakerModel, false);
  const on = make(() => true).status();
  assert.equal(on.speakerModel, true);
  assert.equal(on.enabled, false, 'the model being there does not turn People on');
});

test('main asks about the folder the engine is given', () => {
  const main = fs.readFileSync(path.join(ROOT, 'electron', 'main.js'), 'utf8');
  assert.match(main, /speakerModelPresent: \(\) => require\('\.\/services\/addons\/offline-models'\)\.speakerModelPresent\(wakeModelsDir\(\)\),/);
  const factory = fs.readFileSync(path.join(ROOT, 'electron', 'services', 'identity', 'index.js'), 'utf8');
  assert.match(factory, /\n {4}speakerModelPresent,\r?\n/);
});
