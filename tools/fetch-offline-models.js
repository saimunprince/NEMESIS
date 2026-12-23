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
const { RELEASES, MODELS, SPEAKER_MODELS, DIARIZE_MODELS } = require('../electron/services/addons/offline-models');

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
