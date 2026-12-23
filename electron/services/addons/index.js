'use strict';
/**
 * Add-ons: parts of the product that the installer does not carry for licence reasons and that
 * the app fetches from their original publisher only when the user says yes, with the terms shown
 * first (docs/qa/LICENSE_AND_DISTRIBUTION_AUDIT.md):
 *
 *   brain-cli           Anthropic's Claude Code CLI, the brain's program (brain-cli.js)
 *   offline-speech      sherpa-onnx + the offline voices and wake-word model (offline-speech.js)
 *   offline-ears-small  the more accurate Whisper small ears (offline-speech.js)
 *
 * States: 'ready' (downloaded into <userData>/addons), 'present' (found elsewhere: a development
 * tree's runtime, or the user's own Claude Code install; nothing to download), 'missing',
 * 'installing' (with progress), 'unsupported' (no build for this system).
 *
 * Nothing here starts by itself: install() runs only from the addons:install channel, which needs
 * `consent: true` from the card that showed the terms. Local-only mode refuses every download.
 * The engine is told where the parts are when it starts (voice-beta-manager `engineEnv`); after an
 * install the caller restarts it (onInstalled).
 */
const fs = require('fs');
const path = require('path');

const brainCli = require('./brain-cli');
const offline = require('./offline-speech');
const { downloadTo, DownloadError } = require('./download');
const { extractEntry } = require('./tgz');

const IDS = ['brain-cli', 'offline-speech', 'offline-ears-small'];

class Addons {
  /**
   * @param {object} o
   * @param {string} o.userDataDir
   * @param {{ os: string, arch: string }} [o.desc]       electron/platform current()
   * @param {() => boolean} [o.localOnly]                 Local-only mode is on
   * @param {() => object} [o.voiceLaunch]                voice-runtime.js resolveLaunch()
   * @param {() => string|null} [o.voiceRuntimeRoot]      voice-runtime.js findVoiceRuntimeRoot()
   * @param {(id: string, state: object) => void} [o.onChange]
   * @param {(id: string) => void} [o.onInstalled]     after an install or a removal (restart what uses it)
   * @param {(id: string) => void} [o.onBeforeRemove]  stop what holds its files open (the wake word)
   * @param {object} [o.env]
   * @param {string} [o.home]
   * @param {Function} [o.download]                       download.js downloadTo stand-in (tests)
   */
  constructor(o) {
    this.userDataDir = o.userDataDir;
    this.desc = o.desc || require('../../platform').current();
    this.localOnly = o.localOnly || (() => false);
    this.voiceLaunch = o.voiceLaunch || (() => require('../voice-runtime').resolveLaunch());
    this.voiceRuntimeRoot = o.voiceRuntimeRoot || (() => require('../voice-runtime').findVoiceRuntimeRoot());
    this.onChange = o.onChange || (() => {});
    this.onInstalled = o.onInstalled || (() => {});
    this.onBeforeRemove = o.onBeforeRemove || (() => {});
    this.env = o.env || process.env;
    this.home = o.home; // tests: where ~/.local/bin is looked for
    this.download = o.download || downloadTo;
    this.jobs = new Map(); // id -> { controller, progress, error }
    this.errors = new Map(); // id -> last error code/message
  }

  // ─── where things are ──────────────────────────────────────────────────────

  /** The SDK packages folders of the voice runtime (for its bundled CLI, development trees). */
  _sdkDirs() {
    const rt = this.voiceRuntimeRoot();
    if (!rt) return [];
    const out = [path.join(rt, 'venv', 'Lib', 'site-packages', 'claude_agent_sdk')];
    try {
      for (const d of fs.readdirSync(path.join(rt, 'venv', 'lib'))) out.push(path.join(rt, 'venv', 'lib', d, 'site-packages', 'claude_agent_sdk'));
    } catch { /* Windows layout */ }
    return out;
  }

  /** Folder to put first on the engine's PATH so the SDK finds the downloaded CLI, or null. */
  brainCliDir() {
    const file = brainCli.downloaded(this.userDataDir, this.desc);
    return file ? path.dirname(file) : null;
  }

  /** { site, models } for the engine and the wake word, or nulls (then they use their defaults). */
  offlinePaths() {
    if (offline.installed(this.userDataDir, 'offline-speech')) {
      return { site: offline.siteDir(this.userDataDir), models: offline.modelsDir(this.userDataDir) };
    }
    return { site: null, models: null };
  }

  /** Extra environment for the voice engine (merged into its spawn env). */
  engineEnv(baseEnv = {}) {
    const env = {};
    const dir = this.brainCliDir();
    if (dir) {
      const key = Object.keys(baseEnv).find((k) => k.toLowerCase() === 'path') || 'PATH';
      env[key] = [dir, baseEnv[key] || ''].filter(Boolean).join(path.delimiter);
    }
    const { site, models } = this.offlinePaths();
    if (site) env.JARVIS_VOICE_ADDON_SITE = site;
    if (models && !baseEnv.JARVIS_OFFLINE_MODELS) env.JARVIS_OFFLINE_MODELS = models;
    return env;
  }

  // ─── state ─────────────────────────────────────────────────────────────────

  _base(id) {
    if (id === 'brain-cli') {
      const key = brainCli.platformKey(this.desc);
      return {
        id,
        sizeMb: key ? brainCli.SIZE_MB[key] : 0,
        version: brainCli.CLI_VERSION,
        source: 'registry.npmjs.org (@anthropic-ai/claude-code)',
        licences: [{ name: `Claude Code ${brainCli.CLI_VERSION} (Anthropic PBC)`, spdx: 'Proprietary', terms: brainCli.LICENCE_TEXT, url: brainCli.TERMS_URL }],
      };
    }
    return {
      id,
      sizeMb: offline.sizeMb(id),
      version: '',
      source: id === 'offline-speech' ? 'pypi.org and github.com/k2-fsa/sherpa-onnx' : 'github.com/k2-fsa/sherpa-onnx',
      requires: offline.PACKS[id].requires,
      licences: offline.licences(id),
    };
  }

  status(id) {
    if (!IDS.includes(id)) return null;
    const base = this._base(id);
    const job = this.jobs.get(id);
    if (job) return { ...base, state: 'installing', progress: job.progress };
    const error = this.errors.get(id) || null;
    if (id === 'brain-cli') {
      if (!brainCli.platformKey(this.desc)) return { ...base, state: 'unsupported', error };
      if (brainCli.downloaded(this.userDataDir, this.desc)) return { ...base, state: 'ready', where: 'download', error: null };
      const found = brainCli.systemCli({ desc: this.desc, env: this.env, home: this.home, sdkDirs: this._sdkDirs() });
      if (found) return { ...base, state: 'present', where: found.where, error: null };
      return { ...base, state: 'missing', error };
    }
    if (offline.installed(this.userDataDir, id)) return { ...base, state: 'ready', where: 'download', error: null };
    if (offline.bundledCopy({ voiceRuntimeRoot: this.voiceRuntimeRoot(), pack: id })) return { ...base, state: 'present', where: 'bundled', error: null };
    return { ...base, state: 'missing', error };
  }

  list() { return IDS.map((id) => this.status(id)); }

  _emit(id) { try { this.onChange(id, this.status(id)); } catch { /* the page is gone */ } }

  // ─── install / cancel / remove ─────────────────────────────────────────────

  /** Starts an install; resolves when it ends. Refuses without consent, under Local-only, or twice. */
  async install(id, { consent } = {}) {
    if (!IDS.includes(id)) return { ok: false, code: 'unknown' };
    if (consent !== true) return { ok: false, code: 'consent_required' };
    if (this.localOnly()) return { ok: false, code: 'local_only' };
    if (this.jobs.has(id)) return { ok: false, code: 'busy' };
    const st = this.status(id);
    if (st.state === 'unsupported') return { ok: false, code: 'unsupported' };
    if (st.requires && this.status(st.requires).state !== 'ready' && this.status(st.requires).state !== 'present') return { ok: false, code: 'requires' };

    const controller = new AbortController();
    const job = { controller, progress: { step: 'start', name: '', got: 0, total: 0 } };
    this.jobs.set(id, job);
    this.errors.delete(id);
    this._emit(id);
    let lastEmit = 0;
    const onProgress = (p) => {
      job.progress = p;
      const now = Date.now();
      if (now - lastEmit > 300) { lastEmit = now; this._emit(id); }
    };
    try {
      if (id === 'brain-cli') await this._installBrainCli({ signal: controller.signal, onProgress });
      else {
        const launch = this.voiceLaunch();
        const { pythonSpawnEnv } = require('../python-runtime');
        await offline.install(id, {
          userDataDir: this.userDataDir,
          desc: this.desc,
          launch,
          env: pythonSpawnEnv(this.env, launch),
          signal: controller.signal,
          onProgress,
          download: this.download,
        });
      }
      this.jobs.delete(id);
      this._emit(id);
      try { this.onInstalled(id); } catch { /* restart is best effort */ }
      return { ok: true };
    } catch (err) {
      this.jobs.delete(id);
      const code = err && err.code && /^[a-z_]+$/.test(err.code) ? err.code : 'failed';
      this.errors.set(id, { code, message: String(err?.message || err).slice(0, 300) });
      this._emit(id);
      return { ok: false, code, message: String(err?.message || err).slice(0, 300) };
    }
  }

  async _installBrainCli({ signal, onProgress }) {
    const key = brainCli.platformKey(this.desc);
    const integrity = brainCli.INTEGRITY[key];
    const root = brainCli.installRoot(this.userDataDir);
    const partial = `${brainCli.installDir(this.userDataDir)}.partial`;
    fs.rmSync(partial, { recursive: true, force: true });
    fs.mkdirSync(partial, { recursive: true });
    const tgz = path.join(partial, 'package.tgz');
    const got = await this.download(brainCli.tarballUrl(key), tgz, {
      allowHosts: brainCli.ALLOW_HOSTS,
      hash: 'sha512',
      maxBytes: 1024 * 1024 * 1024,
      signal,
      onProgress: (n, total) => onProgress({ step: 'program', name: 'Claude Code', got: n, total }),
    });
    if (`sha512-${got.digestBase64}` !== integrity) {
      fs.rmSync(partial, { recursive: true, force: true });
      throw new DownloadError('integrity', 'The downloaded file does not match the published checksum');
    }
    onProgress({ step: 'unpack', name: 'Claude Code', got: 0, total: 0 });
    const bin = path.join(partial, brainCli.binaryName(this.desc));
    // The native package keeps the program at package/claude[.exe].
    await extractEntry(tgz, `package/${brainCli.binaryName(this.desc)}`, bin);
    fs.rmSync(tgz, { force: true });
    if (fs.statSync(bin).size < 1024 * 1024) throw new DownloadError('integrity', 'The program in the package is too small');
    try { fs.chmodSync(bin, 0o755); } catch { /* Windows */ }
    const final = brainCli.installDir(this.userDataDir);
    fs.rmSync(final, { recursive: true, force: true });
    fs.renameSync(partial, final);
    // Older versions are dropped: only CLI_VERSION matches the SDK.
    for (const d of fs.readdirSync(root)) if (d !== brainCli.CLI_VERSION) fs.rmSync(path.join(root, d), { recursive: true, force: true });
  }

  cancel(id) {
    const job = this.jobs.get(id);
    if (!job) return { ok: false, code: 'not_running' };
    job.controller.abort();
    return { ok: true };
  }

  remove(id) {
    if (!IDS.includes(id)) return { ok: false, code: 'unknown' };
    if (this.jobs.has(id)) return { ok: false, code: 'busy' };
    try { this.onBeforeRemove(id); } catch { /* best effort */ }
    try {
      if (id === 'brain-cli') fs.rmSync(brainCli.installRoot(this.userDataDir), { recursive: true, force: true });
      else offline.remove(id, { userDataDir: this.userDataDir });
    } catch (err) {
      // Windows keeps a running program's files locked (the brain or the voice engine using them).
      this._emit(id);
      return { ok: false, code: 'in_use', message: String(err?.message || err).slice(0, 300) };
    }
    try { this.onInstalled(id); } catch { /* restart is best effort */ }
    this.errors.delete(id);
    this._emit(id);
    if (id === 'offline-speech') this._emit('offline-ears-small');
    return { ok: true };
  }
}

/** The page's copy of a state: plain fields only. */
function publicState(s) {
  if (!s) return null;
  return {
    id: s.id,
    state: s.state,
    where: s.where || '',
    sizeMb: s.sizeMb || 0,
    version: s.version || '',
    source: s.source || '',
    requires: s.requires || null,
    licences: (s.licences || []).map((l) => ({ name: String(l.name || ''), spdx: String(l.spdx || ''), terms: String(l.terms || ''), url: String(l.url || '') })),
    progress: s.progress ? { step: String(s.progress.step || ''), name: String(s.progress.name || ''), got: Number(s.progress.got) || 0, total: Number(s.progress.total) || 0 } : null,
    error: s.error ? { code: String(s.error.code || 'failed'), message: String(s.error.message || '') } : null,
  };
}

module.exports = { Addons, IDS, publicState };
