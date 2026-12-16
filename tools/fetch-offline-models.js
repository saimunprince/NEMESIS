'use strict';
/**
 * Downloads the offline speech models for the voice engine (jarvis-voice/jarvis_voice/offline_voice.py)
 * and checks them against pinned SHA-256 hashes.
 *
 *   voice-runtime/models/offline/
 *     sherpa-onnx-whisper-base/             Whisper base, int8 (ears)
 *     vits-piper-en_US-lessac-medium-int8/  English voice
 *     vits-mimic3-bn-multi_low/             Bangla voice
 *     sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01/  wake word (wake_word_bg.py)
 *     silero_vad_v5.onnx                 VAD (kept with the set; Pipecat ships its own copy)
 *
 * Source: the k2-fsa/sherpa-onnx GitHub releases. The archives are not kept, so the hashes
 * are of the key files AFTER extraction (recorded 2 Dec 2026 from the set the engine was
 * tested with). Any mismatch stops the script with exit code 1.
 *
 * No npm dependencies: Node's https + the system `tar -xjf` (Windows 10+ ships tar.exe).
 *
 * Usage: node tools/fetch-offline-models.js [--dir <folder>] [--force] [--keep-all] [--verify] [--speaker] [--diarize]
 *   --dir       target folder (default: JARVIS_OFFLINE_MODELS, else voice-runtime/models/offline)
 *   --force     download again even when the files are already there and verified
 *   --keep-all  keep the full-precision Whisper files and test wavs (~290 MB the engine never reads)
 *   --verify    only check the hashes of what is there, download nothing
 *   --speaker   the speaker-print model instead of the default set (People: who is speaking)
 *   --diarize   the speaker segmentation model instead of the default set (People: who said what
 *               in meeting notes; it needs --speaker too, and both may be given together)
 */
const { spawnSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const https = require('https');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const RELEASES = 'https://github.com/k2-fsa/sherpa-onnx/releases/download';

const MODELS = [
  {
    name: 'sherpa-onnx-whisper-base',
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
    url: `${RELEASES}/tts-models/vits-piper-en_US-lessac-medium-int8.tar.bz2`,
    files: {
      'vits-piper-en_US-lessac-medium-int8/en_US-lessac-medium.onnx': '96a843df9c4da007e0fc224816cc6020fdc3482b47cb2684b8aab11fec8385ca',
      'vits-piper-en_US-lessac-medium-int8/tokens.txt': '87c8ef66eae5473ed0cc0366b3964c736ca6c5f676c979522ea31234e47430b9',
    },
    dirs: ['vits-piper-en_US-lessac-medium-int8/espeak-ng-data'],
  },
  {
    name: 'vits-mimic3-bn-multi_low',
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

function parseArgs(argv) {
  const args = { dir: '', force: false, keepAll: false, verifyOnly: false, speaker: false, diarize: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dir') args.dir = argv[++i] || '';
    else if (arg === '--force') args.force = true;
    else if (arg === '--keep-all') args.keepAll = true;
    else if (arg === '--verify') args.verifyOnly = true;
    else if (arg === '--speaker') args.speaker = true;
    else if (arg === '--diarize') args.diarize = true;
    else throw new Error(`unknown argument: ${arg}`);
  }
  return args;
}

/** The set this run is about: the default one, or the optional ones that were asked for. */
function selected(args) {
  if (!args.speaker && !args.diarize) return MODELS;
  return [...(args.speaker ? SPEAKER_MODELS : []), ...(args.diarize ? DIARIZE_MODELS : [])];
}

function targetDir(args) {
  return path.resolve(args.dir || process.env.JARVIS_OFFLINE_MODELS || path.join(ROOT, 'voice-runtime', 'models', 'offline'));
}

function sha256(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    fs.createReadStream(file).on('error', reject).on('data', (chunk) => hash.update(chunk)).on('end', () => resolve(hash.digest('hex')));
  });
}

/** Problems with one model in `dir`: [] = present and every pinned hash matches. */
async function verifyModel(dir, model) {
  const problems = [];
  for (const [rel, expected] of Object.entries(model.files)) {
    const file = path.join(dir, rel);
    if (!fs.existsSync(file)) { problems.push(`${rel}: missing`); continue; }
    const actual = await sha256(file);
    if (actual !== expected) problems.push(`${rel}: sha256 ${actual}, expected ${expected}`);
  }
  for (const rel of model.dirs || []) {
    if (!fs.existsSync(path.join(dir, rel))) problems.push(`${rel}/: missing`);
  }
  return problems;
}

/** GET `url` into `dest`, following GitHub's redirects. */
function download(url, dest, redirects = 5) {
  return new Promise((resolve, reject) => {
    const request = https.get(url, { headers: { 'User-Agent': 'jarvis-fetch-offline-models' } }, (response) => {
      const { statusCode, headers } = response;
      if (statusCode >= 300 && statusCode < 400 && headers.location) {
        response.resume();
        if (redirects <= 0) return reject(new Error(`too many redirects for ${url}`));
        return resolve(download(new URL(headers.location, url).toString(), dest, redirects - 1));
      }
      if (statusCode !== 200) {
        response.resume();
        return reject(new Error(`HTTP ${statusCode} for ${url}`));
      }
      const total = Number(headers['content-length']) || 0;
      let got = 0;
      let shown = -1;
      const out = fs.createWriteStream(dest);
      response.on('data', (chunk) => {
        got += chunk.length;
        const pct = total ? Math.floor((got / total) * 100) : -1;
        if (pct >= 0 && pct !== shown && pct % 10 === 0) { shown = pct; process.stdout.write(` ${pct}%`); }
      });
      response.pipe(out);
      out.on('finish', () => { process.stdout.write('\n'); out.close(resolve); });
      out.on('error', reject);
      response.on('error', reject);
    });
    request.setTimeout(60_000, () => request.destroy(new Error(`timeout for ${url}`)));
    request.on('error', reject);
  });
}

/** The system tar (Windows: System32\tar.exe, which reads .tar.bz2; Git's tar mangles C:\ paths). */
function tarCommand() {
  if (process.platform === 'win32') {
    const system = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
    if (fs.existsSync(system)) return system;
  }
  return 'tar';
}

function extract(archive, dir) {
  const r = spawnSync(tarCommand(), ['-xjf', archive, '-C', dir], { stdio: 'inherit', shell: false });
  if (r.status !== 0) throw new Error(`tar -xjf failed (${r.status}) for ${archive}`);
}

async function fetchModel(dir, model, args) {
  const work = fs.mkdtempSync(path.join(dir, '.download-'));
  try {
    const file = path.join(work, path.basename(new URL(model.url).pathname));
    process.stdout.write(`Downloading ${model.url}`);
    await download(model.url, file);
    if (file.endsWith('.tar.bz2')) {
      fs.rmSync(path.join(dir, model.name), { recursive: true, force: true });
      extract(file, dir);
    } else {
      fs.mkdirSync(path.dirname(path.join(dir, model.name)), { recursive: true });
      fs.copyFileSync(file, path.join(dir, model.name));
    }
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
  if (!args.keepAll) {
    for (const rel of model.trim || []) fs.rmSync(path.join(dir, rel), { recursive: true, force: true });
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const dir = targetDir(args);
  fs.mkdirSync(dir, { recursive: true });
  console.log(`Offline speech models: ${dir}`);
  let failed = false;
  for (const model of selected(args)) {
    let problems = await verifyModel(dir, model);
    if (args.verifyOnly) {
      console.log(problems.length ? `  ${model.name}: ${problems.join('; ')}` : `  ${model.name}: ok`);
      failed = failed || problems.length > 0;
      continue;
    }
    if (problems.length === 0 && !args.force) {
      console.log(`  ${model.name}: already there, hashes match`);
      continue;
    }
    await fetchModel(dir, model, args);
    problems = await verifyModel(dir, model);
    if (problems.length) {
      console.error(`  ${model.name}: CHECK FAILED — ${problems.join('; ')}`);
      failed = true;
    } else {
      console.log(`  ${model.name}: ok`);
    }
  }
  if (failed) process.exit(1);
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error && error.message ? error.message : error);
    process.exit(1);
  });
}

module.exports = { MODELS, SPEAKER_MODELS, DIARIZE_MODELS, parseArgs, selected, targetDir, verifyModel, sha256 };
