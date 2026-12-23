'use strict';
// The two People models (who is speaking, who said what in a meeting) are fetched on request and
// are NOT put in the installer until the owner decides: docs/MULTI_USER_IDENTITY_PLAN.md section 10,
// decisions 2 and 6, and docs/LICENSING_AND_ATTRIBUTION.md LIC-16 to LIC-22 (the terms of the
// recordings they were trained on are not settled). The installer copies the whole voice-runtime
// folder, models included, so the only thing keeping them out is two entries in its filter. These
// checks fail when one is removed by accident, or when a model moves to a folder the filter does
// not cover. Removing an entry on purpose (the owner decided it may ship) means changing this test.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const yaml = require('js-yaml');

const ROOT = path.join(__dirname, '..', '..');
const builder = yaml.load(fs.readFileSync(path.join(ROOT, 'electron-builder.yml'), 'utf8'));
const { MODELS, SPEAKER_MODELS, DIARIZE_MODELS } = require('../../tools/fetch-offline-models');

/** A filter entry such as "!models/offline/speaker/**" as a test for a path under voice-runtime. */
function excluder(rule) {
  assert.ok(rule.startsWith('!') && rule.endsWith('/**'), `an exclusion of a whole folder: ${rule}`);
  const folder = rule.slice(1, -3);
  return (file) => file === folder || file.startsWith(`${folder}/`);
}

const entry = builder.extraResources.find((e) => e.from === 'voice-runtime');
const filter = (entry && entry.filter) || [];
const exclusions = filter.filter((rule) => String(rule).startsWith('!models/offline/'));
const excluded = (file) => exclusions.some((rule) => excluder(rule)(file));
const optionalFiles = [...SPEAKER_MODELS, ...DIARIZE_MODELS].flatMap((model) => Object.keys(model.files));

test('the installer copies voice-runtime, and its filter leaves out the two People model folders', () => {
  assert.ok(entry, 'voice-runtime extraResources entry');
  assert.ok(filter.includes('**/*'), 'the folder is copied as a whole, so the exclusions are what matters');
  assert.ok(filter.includes('!models/offline/speaker/**'), 'the speaker-print model is left out');
  assert.ok(filter.includes('!models/offline/sherpa-onnx-pyannote-segmentation-3-0/**'), 'the meeting segmentation model is left out');
});

test('every file the fetch tool can put there for People is covered by an exclusion', () => {
  assert.ok(optionalFiles.length >= 3, 'the fetch tool lists the People model files');
  for (const file of optionalFiles) {
    assert.ok(excluded(`models/offline/${file}`), `not left out of the installer: models/offline/${file}`);
  }
});

test('no offline model ships in the installer: the default set comes with the offline speech pack', () => {
  // Licence clean-up (23 Dec 2026, docs/qa/LICENSE_AND_DISTRIBUTION_AUDIT.md): the voices' data
  // terms (Lessac research-only, Mimic 3 CC-BY-SA with GPL espeak-ng data) and sherpa-onnx's GPL
  // espeak-ng code keep every model out of the installer. The app downloads them on request.
  assert.ok(filter.includes('!models/**'), 'the whole models folder is left out');
  const shipped = MODELS.flatMap((model) => Object.keys(model.files));
  assert.ok(shipped.length > 0, 'the default set lists its files');
  for (const model of MODELS) {
    assert.ok(['offline-speech', 'offline-ears-small'].includes(model.pack), `${model.name} belongs to a downloadable pack`);
    assert.ok(model.licence && model.licence.name && model.licence.spdx, `${model.name} carries its licence for the consent card`);
  }
});
