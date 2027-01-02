'use strict';
/**
 * The offline speech models: where each comes from, the sha256 of its files after extraction, and
 * its licence. One list for the build tool (tools/fetch-offline-models.js) and the app's offline
 * speech pack (electron/services/addons/offline-speech.js), which downloads them on the user's yes
 * into the data folder: since 23 Dec 2026 none of them is in the installer
 * (docs/qa/LICENSE_AND_DISTRIBUTION_AUDIT.md, section 3.3; electron-builder.yml "!models/**").
 *
 * Source: the k2-fsa/sherpa-onnx GitHub releases. The archives are not kept, so the hashes are of
 * the key files AFTER extraction (recorded 2 Dec 2026 from the set the engine was tested with).
 * A model may also carry `archiveSha256`, the hash of the archive as downloaded: the app's pack then
 * refuses a download that does not match before unpacking it. None is recorded yet.
 *
 * `licence` is what the pack shows before it downloads; `terms` says what limits use, if anything.
 */

const RELEASES = 'https://github.com/k2-fsa/sherpa-onnx/releases/download';

const MODELS = [
  {
    name: 'sherpa-onnx-whisper-base',
    pack: 'offline-speech',
    sizeMb: 160,
    licence: { name: 'Whisper base (OpenAI), converted by sherpa-onnx', spdx: 'MIT', terms: '' },
    url: `${RELEASES}/asr-models/sherpa-onnx-whisper-base.tar.bz2`,
    files: {
      'sherpa-onnx-whisper-base/base-encoder.int8.onnx': '0b8fb1304b6109976038efff5ace81720e00386f3ff6b54ee8c75291ca0a1e11',
      'sherpa-onnx-whisper-base/base-decoder.int8.onnx': '9759d217388a01b3a4c7c15533201067b48ae819c4daafc8624e64b9409dc02d',
      'sherpa-onnx-whisper-base/base-tokens.txt': 'b34b360dbb493e781e479794586d661700670d65564001f23024971d1f2fa126',
    },
    // Not read by the engine (it uses the int8 pair): dropped unless --keep-all.
    trim: ['sherpa-onnx-whisper-base/base-encoder.onnx', 'sherpa-onnx-whisper-base/base-decoder.onnx', 'sherpa-onnx-whisper-base/test_wavs'],
  },
  {
    // Optional, more accurate ears (the "Small · accurate" choice in the app). ~640 MB download.
    name: 'sherpa-onnx-whisper-small',
    pack: 'offline-ears-small',
    sizeMb: 640,
    licence: { name: 'Whisper small (OpenAI), converted by sherpa-onnx', spdx: 'MIT', terms: '' },
    url: `${RELEASES}/asr-models/sherpa-onnx-whisper-small.tar.bz2`,
    files: {
      'sherpa-onnx-whisper-small/small-encoder.int8.onnx': '4cbe7b22fa9026b843b60a68640c747de05bafb1a11b57edc0e66c232d9f33a9',
      'sherpa-onnx-whisper-small/small-decoder.int8.onnx': 'acad50b5c782696e91b55914cc5ab4f756f1532f76e22aa6fc615f39fb69a8ee',
      'sherpa-onnx-whisper-small/small-tokens.txt': 'b34b360dbb493e781e479794586d661700670d65564001f23024971d1f2fa126',
    },
    trim: ['sherpa-onnx-whisper-small/small-encoder.onnx', 'sherpa-onnx-whisper-small/small-decoder.onnx', 'sherpa-onnx-whisper-small/test_wavs'],
  },
  {
    name: 'vits-piper-en_US-lessac-medium-int8',
    pack: 'offline-speech',
    sizeMb: 65,
    licence: { name: 'Piper English voice "Lessac", with espeak-ng data', spdx: 'MIT (model); GPL-3.0-or-later (espeak-ng data)', terms: 'Trained on the Lessac Blizzard 2013 recordings, released for research use: personal, non-commercial use only.' },
    url: `${RELEASES}/tts-models/vits-piper-en_US-lessac-medium-int8.tar.bz2`,
    files: {
      'vits-piper-en_US-lessac-medium-int8/en_US-lessac-medium.onnx': '96a843df9c4da007e0fc224816cc6020fdc3482b47cb2684b8aab11fec8385ca',
      'vits-piper-en_US-lessac-medium-int8/tokens.txt': '87c8ef66eae5473ed0cc0366b3964c736ca6c5f676c979522ea31234e47430b9',
    },
    dirs: ['vits-piper-en_US-lessac-medium-int8/espeak-ng-data'],
  },
  {
    name: 'vits-mimic3-bn-multi_low',
    pack: 'offline-speech',
    sizeMb: 105,
    licence: { name: 'Mimic 3 Bengali voice (Mycroft AI), with espeak-ng data', spdx: 'CC-BY-SA-4.0 (model); GPL-3.0-or-later (espeak-ng data)', terms: 'Attribution and share-alike apply to the voice model.' },
    url: `${RELEASES}/tts-models/vits-mimic3-bn-multi_low.tar.bz2`,
    files: {
      'vits-mimic3-bn-multi_low/bn-multi_low.onnx': '927e4421ae66647dfe2c30737608abbbbf0c91770829454676bfad9e03303e86',
      'vits-mimic3-bn-multi_low/tokens.txt': 'e74ec999bddda6fd1a3f25d132e5703633a9124e456033f5be25cf2524972c72',
    },
    dirs: ['vits-mimic3-bn-multi_low/espeak-ng-data'],
  },
  {
    // Offline wake word (wake_word_bg.py): a 3.3M zipformer keyword spotter, int8. The keywords
    // ("HEY JARVIS", "JARVIS", the character's name) are encoded with bpe.model when it starts.
    name: 'sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01',
    pack: 'offline-speech',
    sizeMb: 6,
    licence: { name: 'Wake-word model (sherpa-onnx keyword spotter)', spdx: 'Apache-2.0', terms: 'Trained on GigaSpeech, whose access terms limit the recordings to non-commercial research use.' },
    url: `${RELEASES}/kws-models/sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01.tar.bz2`,
    files: {
      'sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01/encoder-epoch-12-avg-2-chunk-16-left-64.int8.onnx': '1e721676515bcd42a186979733981213c66c80db680e1cc582dfedf3be76e678',
      'sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01/decoder-epoch-12-avg-2-chunk-16-left-64.int8.onnx': 'e40ff43297abe815e8898494c17e71bba2152d9d40fa3eb803f75d0f7533329a',
      'sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01/joiner-epoch-12-avg-2-chunk-16-left-64.int8.onnx': 'eae9da0c7e1e6c6a3f4cc42d167899c388f6c6701b94cb96320e4f55df79624c',
      'sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01/tokens.txt': 'fd2ded4050a55d2b1578870ba8697d02371980217806b7558bd0a5cc60f3ba53',
      'sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01/bpe.model': 'c8a2a0129c4ab8e463164c142f82d25649661b122c8cd0b7aab5c9e80b90ad24',
    },
    // The fp32 copies and the sample wavs are never read by the app.
    trim: [
      'sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01/encoder-epoch-12-avg-2-chunk-16-left-64.onnx',
      'sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01/decoder-epoch-12-avg-2-chunk-16-left-64.onnx',
      'sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01/joiner-epoch-12-avg-2-chunk-16-left-64.onnx',
      'sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01/test_wavs',
    ],
  },
  {
    name: 'silero_vad_v5.onnx',
    pack: 'offline-speech',
    sizeMb: 3,
    licence: { name: 'Silero VAD v5', spdx: 'MIT', terms: '' },
    url: `${RELEASES}/asr-models/silero_vad_v5.onnx`,
    files: { 'silero_vad_v5.onnx': '6b99cbfd39246b6706f98ec13c7c50c6b299181f2474fa05cbc8046acc274396' },
  },
];

/**
 * Who is speaking (jarvis-voice/jarvis_voice/speaker.py): a speaker-print model. Not part of the
 * default set and not shipped in the installer: fetched only with --speaker, for People
 * (several people, one Jarvis). 3D-Speaker CAM++, 192 numbers per print, about 28 MB.
 * Its licence and training-data terms are not settled (docs/LICENSING_AND_ATTRIBUTION.md).
 */
const SPEAKER_MODELS = [
  {
    name: 'speaker/3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx',
    url: `${RELEASES}/speaker-recongition-models/3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx`,
    files: { 'speaker/3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx': '53cab20ba8f2eb2f6e2d89ecc18e88ef3222169b61b4419cbc13666744a4574b' },
  },
];

/**
 * Who said what in meeting notes (jarvis-voice/jarvis_voice/diarize.py): the speaker segmentation
 * model of the offline diarizer. Not part of the default set and not shipped in the installer:
 * fetched only with --diarize, for People. It works only together with the speaker-print model
 * (--speaker). pyannote segmentation 3.0 as converted to ONNX by the sherpa-onnx project, about 6 MB.
 * The archive carries an MIT licence text (CNRS, 2022), kept beside the model; the terms of the
 * recordings it was trained on are not settled (docs/LICENSING_AND_ATTRIBUTION.md).
 */
const DIARIZE_DIR = 'sherpa-onnx-pyannote-segmentation-3-0';
const DIARIZE_MODELS = [
  {
    name: DIARIZE_DIR,
    url: `${RELEASES}/speaker-segmentation-models/${DIARIZE_DIR}.tar.bz2`,
    files: {
      [`${DIARIZE_DIR}/model.onnx`]: '220ad67ca923bef2fa91f2390c786097bf305bceb5e261d4af67b38e938e1079',
      [`${DIARIZE_DIR}/LICENSE`]: '14d7016ad68e7394d6e6b78d96cc2ae431c905287b89674cfdf021e79e62b8ba',
    },
    // Never read by the engine: the int8 copy and the converter's own scripts (nothing here runs them).
    trim: ['model.int8.onnx', 'export-onnx.py', 'run.sh', 'show-onnx.py', 'speaker-diarization-onnx.py', 'speaker-diarization-torch.py', 'vad-onnx.py', 'vad-torch.py']
      .map((file) => `${DIARIZE_DIR}/${file}`),
  },
];

/**
 * The speaker-print models the engine can use, in its order (jarvis_voice/speaker.py MODEL_FILES), and
 * whether one is on this PC: the first found in <offline models>/speaker/, or the file JARVIS_SPEAKER_MODEL
 * names (speaker.py model_path). Only "is the file there": the engine says whether it loads.
 */
const SPEAKER_DIR = 'speaker';
const SPEAKER_FILES = [
  '3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx',
  'wespeaker_en_voxceleb_resnet34.onnx',
  '3dspeaker_speech_eres2net_base_sv_zh-cn_3dspeaker_16k.onnx',
];
function speakerModelPresent(modelsDir, env = process.env, fsImpl = require('fs')) {
  const isFile = (file) => { try { return fsImpl.statSync(file).isFile(); } catch { return false; } };
  const named = String(env?.JARVIS_SPEAKER_MODEL || '').trim();
  if (named) return isFile(named);
  if (!modelsDir) return false;
  return SPEAKER_FILES.some((name) => isFile(require('path').join(String(modelsDir), SPEAKER_DIR, name)));
}

module.exports = { RELEASES, MODELS, SPEAKER_MODELS, DIARIZE_DIR, DIARIZE_MODELS, SPEAKER_DIR, SPEAKER_FILES, speakerModelPresent };
