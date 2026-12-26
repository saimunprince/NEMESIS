'use strict';

/**
 * Self-check ("doctor", plan R2). Each check has a fixed id and answers with
 *   { id, status: 'ok' | 'warn' | 'fail' | 'skip', code, data? }
 * `code` is a short fixed word the interface turns into a plain sentence in either language;
 * `data` holds only numbers or short facts for that sentence (never a key, path or host name).
 *
 * The microphone is checked by the page (only it can see audio devices); main runs the rest.
 * Nothing here repairs anything or changes a setting.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

/** The first twelve checks (the original self-check), then the whole app, group by group. */
const BASIC_IDS = ['key', 'microphone', 'wake_word', 'engine', 'database', 'disk', 'skills', 'tools', 'network', 'phone_cert', 'clock', 'last_crash'];
const GROUPS = Object.freeze({
  basics: BASIC_IDS,
  voice: ['engine_answers', 'runtimes', 'speech_models'],
  brain: ['brain', 'brain_fallback'],
  data: ['settings_files', 'secret_store', 'people', 'routines', 'reminders', 'connectors'],
  safety: ['emergency_stop', 'sign_in', 'face_lock', 'local_only', 'update_key'],
  system: ['startup', 'notifications', 'logs', 'problems', 'licenses'],
});
const IDS = Object.values(GROUPS).flat();
const MAIN_IDS = IDS.filter((id) => id !== 'microphone');

const GB = 1024 ** 3;
const DISK_FAIL = 0.5 * GB;
const DISK_WARN = 2 * GB;
const CLOCK_WARN_MS = 2 * 60 * 1000;
const CERT_WARN_DAYS = 30;
const CRASH_RECENT_MS = 24 * 60 * 60 * 1000;
const CHECK_TIMEOUT_MS = 6000;
// A tool is flagged when it ran at least TOOL_MIN_CALLS times in the last week and worked in under
// TOOL_OK_RATE % of them (tool-stats.js; the Status page uses the same line).
const TOOL_MIN_CALLS = 5;
const TOOL_OK_RATE = 80;
const MB = 1024 ** 2;
const LOGS_WARN_BYTES = 500 * MB;
const OLLAMA_TIMEOUT_MS = 3000;
const MAX_JSON_BYTES = 5 * MB;

const result = (id, status, code, data) => (data ? { id, status, code, data } : { id, status, code });

function checkKey({ hasKey }) {
  return hasKey ? result('key', 'ok', 'key_present') : result('key', 'fail', 'key_missing');
}

/** @param {{state?: string, lastError?: string} | null} sup the engine supervisor's status */
function checkEngine(sup) {
  if (!sup) return result('engine', 'skip', 'engine_unknown');
  if (sup.state === 'failed') return result('engine', 'fail', 'engine_failed');
  if (sup.state === 'backoff' || sup.state === 'restarting') return result('engine', 'warn', 'engine_restarting');
  if (sup.state === 'running') return result('engine', 'ok', 'engine_running');
  return result('engine', 'ok', 'engine_on_demand');
}

function checkDatabase(status) {
  if (!status) return result('database', 'skip', 'db_unknown');
  if (status.enabled === false) return result('database', 'skip', 'db_off');
  if (status.ok && status.ready) return result('database', 'ok', 'db_open');
  return result('database', 'fail', 'db_closed');
}

/** @param {{bavail: number, bsize: number}} st from fs.statfs */
function checkDisk(st) {
  const free = Number(st?.bavail) * Number(st?.bsize);
  if (!Number.isFinite(free)) return result('disk', 'skip', 'disk_unknown');
  const gb = Math.round((free / GB) * 10) / 10;
  if (free < DISK_FAIL) return result('disk', 'fail', 'disk_full', { gb });
  if (free < DISK_WARN) return result('disk', 'warn', 'disk_low', { gb });
  return result('disk', 'ok', 'disk_ok', { gb });
}

/** @param {{folders: number, loaded: number}} counts skill folders on disk vs. skills that loaded */
function checkSkills({ folders, loaded }) {
  const bad = Math.max(0, folders - loaded);
  if (bad > 0) return result('skills', 'warn', 'skills_broken', { bad, total: folders });
  if (!loaded) return result('skills', 'ok', 'skills_none');
  return result('skills', 'ok', 'skills_ok', { total: loaded });
}

/**
 * One request to the account server answers two checks: can this PC reach the internet, and
 * is its clock right (the server's Date header). A wrong clock breaks sign-in and secure links.
 * @param {{ ok: boolean, date?: string } | null} probe
 */
function checkNetworkAndClock(probe, now) {
  if (!probe) return [result('network', 'skip', 'net_unknown'), result('clock', 'skip', 'clock_unknown')];
  if (!probe.ok) return [result('network', 'fail', 'net_down'), result('clock', 'skip', 'clock_unknown')];
  const server = Date.parse(probe.date || '');
  if (!Number.isFinite(server)) return [result('network', 'ok', 'net_ok'), result('clock', 'skip', 'clock_unknown')];
  const skew = Math.round((now - server) / 1000);
  const clock = Math.abs(skew) * 1000 > CLOCK_WARN_MS
    ? result('clock', 'warn', 'clock_off', { minutes: Math.round(Math.abs(skew) / 60) })
    : result('clock', 'ok', 'clock_ok');
  return [result('network', 'ok', 'net_ok'), clock];
}

/** @param {string | null} certPem the phone server's saved certificate, or null when none was made yet */
function checkPhoneCert(certPem, now) {
  if (!certPem) return result('phone_cert', 'skip', 'cert_none');
  let until;
  try { until = Date.parse(new crypto.X509Certificate(certPem).validTo); } catch { return result('phone_cert', 'fail', 'cert_bad'); }
  if (!Number.isFinite(until)) return result('phone_cert', 'fail', 'cert_bad');
  const days = Math.floor((until - now) / (24 * 60 * 60 * 1000));
  if (days < 0) return result('phone_cert', 'fail', 'cert_expired');
  if (days < CERT_WARN_DAYS) return result('phone_cert', 'warn', 'cert_soon', { days });
  return result('phone_cert', 'ok', 'cert_ok', { days });
}

/** @param {{at: number, kind: string} | null} last the newest crash record */
function checkLastCrash(last, now) {
  if (!last) return result('last_crash', 'ok', 'crash_none');
  const hours = Math.max(0, Math.round((now - last.at) / (60 * 60 * 1000)));
  const kind = ['app', 'window', 'helper', 'engine'].includes(last.kind) ? last.kind : 'app';
  if (now - last.at < CRASH_RECENT_MS) return result('last_crash', 'warn', 'crash_recent', { hours, kind });
  return result('last_crash', 'ok', 'crash_old', { hours, kind });
}

/**
 * Tools that keep failing (tool-stats.js summary of the last 7 days). Names only.
 * @param {{ calls: number, tools: { name: string, calls: number, okRate: number }[] } | null} summary
 */
function checkTools(summary) {
  if (!summary || !Array.isArray(summary.tools)) return result('tools', 'skip', 'tools_unknown');
  if (!summary.calls) return result('tools', 'ok', 'tools_none');
  const failing = summary.tools.filter((t) => t.calls >= TOOL_MIN_CALLS && t.okRate < TOOL_OK_RATE).sort((a, b) => a.okRate - b.okRate);
  if (!failing.length) return result('tools', 'ok', 'tools_ok', { calls: summary.calls });
  const worst = failing[0];
  const name = String(worst.name).slice(0, 64);
  return failing.length === 1
    ? result('tools', 'warn', 'tools_failing', { name, rate: worst.okRate, calls: worst.calls })
    : result('tools', 'warn', 'tools_failing_more', { name, rate: worst.okRate, calls: worst.calls, more: failing.length - 1 });
}

/** T-016: the wake word listener (main.js wakeStatus). */
function checkWakeWord(s) {
  if (!s) return result('wake_word', 'skip', 'wake_unknown');
  if (!s.enabled) return result('wake_word', 'ok', 'wake_off');
  if (s.gaveUp) {
    const reason = ['microphone', 'model', 'runtime'].includes(s.gaveUp.reason) ? s.gaveUp.reason : 'unknown';
    return result('wake_word', 'fail', 'wake_gave_up', { reason });
  }
  if (s.restarting) return result('wake_word', 'warn', 'wake_restarting');
  // Main did not start it (Local-only without the offline model, no offline pack, no runtime): paused, not "starting".
  if (!s.running && (s.paused || s.localOnlyPaused)) {
    const why = s.paused || 'local_only';
    const reason = ['local_only', 'no_pack', 'runtime'].includes(why) ? why : 'unknown';
    return result('wake_word', 'warn', 'wake_paused', { reason });
  }
  return result('wake_word', 'ok', s.running ? 'wake_listening' : 'wake_starting');
}

// ── The whole app (added after the first twelve). Every check only reads; none repairs or saves. ──

/** Is the running voice engine answering its own health address (voice-beta-manager.js `health()`)? */
function checkEngineAnswers(h) {
  if (!h) return result('engine_answers', 'skip', 'check_error');
  if (!h.running || h.state !== 'ready') return result('engine_answers', 'ok', 'answers_idle');
  const code = Number(h.httpStatus);
  if (code >= 200 && code < 300) return result('engine_answers', 'ok', 'answers_ok');
  return result('engine_answers', 'fail', 'answers_no');
}

/** The bundled program folders. Without voice or python the engine cannot start; the other two are for screen work and the wake word. */
const RUNTIME_PARTS = ['voice', 'python', 'computer', 'wake'];
const CORE_RUNTIMES = new Set(['voice', 'python']);
function checkRuntimes(present) {
  if (!present) return result('runtimes', 'skip', 'check_error');
  const missing = RUNTIME_PARTS.filter((p) => !present[p]);
  if (!missing.length) return result('runtimes', 'ok', 'runtimes_ok', { total: RUNTIME_PARTS.length });
  const core = missing.find((p) => CORE_RUNTIMES.has(p));
  return result('runtimes', core ? 'fail' : 'warn', 'runtimes_missing', { part: core || missing[0], n: missing.length });
}

/**
 * The offline speech models (jarvis-voice/jarvis_voice/config.py OFFLINE_FILES, and the wake word's
 * keyword model in main.js WAKE_KWS_DIR). Only whether the files are there; nothing is loaded.
 */
const SPEECH_PARTS = Object.freeze({
  ears: ['sherpa-onnx-whisper-base', ['base-encoder.int8.onnx', 'base-decoder.int8.onnx', 'base-tokens.txt']],
  voice_en: ['vits-piper-en_US-lessac-medium-int8', ['en_US-lessac-medium.onnx', 'tokens.txt', 'espeak-ng-data']],
  voice_bn: ['vits-mimic3-bn-multi_low', ['bn-multi_low.onnx', 'tokens.txt', 'espeak-ng-data']],
  wake_model: ['sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01', []],
});
function missingSpeechParts(dir, exists = fs.existsSync) {
  return Object.entries(SPEECH_PARTS).filter(([, [folder, files]]) => {
    try {
      if (!exists(path.join(dir, folder))) return true;
      return files.some((f) => !exists(path.join(dir, folder, f)));
    } catch { return true; }
  }).map(([id]) => id);
}
/** @param {{ missing: string[], speech?: string, localOnly?: boolean } | null} s */
function checkSpeechModels(s) {
  if (!s || !Array.isArray(s.missing)) return result('speech_models', 'skip', 'check_error');
  const total = Object.keys(SPEECH_PARTS).length;
  if (!s.missing.length) return result('speech_models', 'ok', 'models_ok', { total });
  const part = SPEECH_PARTS[s.missing[0]] ? s.missing[0] : 'ears';
  const needed = s.speech === 'offline' || s.localOnly === true;
  return needed
    ? result('speech_models', 'fail', 'models_missing_needed', { part, n: s.missing.length })
    : result('speech_models', 'warn', 'models_missing_cloud', { part, n: s.missing.length });
}

const BRAINS = ['anthropic', 'gemini', 'groq', 'openrouter', 'ollama', 'cloud'];
const brainName = (p) => (BRAINS.includes(p) ? p : 'unknown');
/** A cloud brain is "ready" when its key is saved (never which key); Ollama when its address answers. */
function brainKeySet(cfg, provider) {
  return Boolean(cfg?.keys?.[provider]?.set);
}

/**
 * Ask a local Ollama for its model list: one GET of /api/tags, short timeout. Never a model call,
 * and never an address outside this PC or its network (a remote address is not contacted: null).
 * @returns {Promise<{ ok: boolean, models?: number } | null>}
 */
async function probeOllama(url, { fetchImpl = globalThis.fetch, isLocalUrl = () => false, timeoutMs = OLLAMA_TIMEOUT_MS } = {}) {
  if (!url || typeof fetchImpl !== 'function') return null;
  let local = false;
  try { local = Boolean(isLocalUrl(url)); } catch { local = false; }
  if (!local) return null;
  const res = await fetchImpl(`${String(url).replace(/\/+$/, '')}/api/tags`, { method: 'GET', signal: AbortSignal.timeout(timeoutMs) }).catch(() => null);
  if (!res || !res.ok) return { ok: false };
  const body = await res.json().catch(() => null);
  return { ok: true, models: Array.isArray(body?.models) ? body.models.length : 0 };
}

/**
 * The chosen brain (voice-beta config `getConfig()`): reachable, or at least its key saved.
 * @param {object | null} cfg  @param {{ localOnly?: boolean, ollama?: {ok: boolean, models?: number} | null }} env
 */
function checkBrain(cfg, { localOnly = false, ollama = null } = {}) {
  if (!cfg || typeof cfg !== 'object') return result('brain', 'skip', 'check_error');
  if (cfg.mode === 'cloud') {
    return cfg.cloud?.signedIn ? result('brain', 'ok', 'brain_cloud', { brain: 'cloud' }) : result('brain', 'fail', 'brain_cloud_out', { brain: 'cloud' });
  }
  const brain = brainName(cfg.provider);
  if (brain === 'ollama') {
    if (!cfg.ollama?.url) return result('brain', 'fail', 'brain_no_address', { brain });
    if (!ollama) return result('brain', 'ok', 'brain_remote', { brain });
    if (!ollama.ok) return result('brain', 'fail', 'brain_local_down', { brain });
    return ollama.models ? result('brain', 'ok', 'brain_local_ok', { brain, models: ollama.models }) : result('brain', 'warn', 'brain_local_empty', { brain });
  }
  if (localOnly) return result('brain', 'fail', 'brain_needs_local', { brain });
  return brainKeySet(cfg, brain) ? result('brain', 'ok', 'brain_key', { brain }) : result('brain', 'fail', 'brain_no_key', { brain });
}

/** The spare brains, in order: each one's key saved (or, for Ollama, its address answering). */
function checkFallback(cfg, { localOnly = false, ollama = null } = {}) {
  if (!cfg || typeof cfg !== 'object' || !Array.isArray(cfg.fallback)) return result('brain_fallback', 'skip', 'check_error');
  if (cfg.mode === 'cloud') return result('brain_fallback', 'ok', 'fallback_cloud');
  const list = cfg.fallback.filter((p) => typeof p === 'string').slice(0, 8);
  if (!list.length) return result('brain_fallback', 'ok', 'fallback_none');
  const ready = (p) => {
    if (p === 'ollama') return Boolean(cfg.ollama?.url) && (ollama === null || ollama.ok === true);
    return !localOnly && brainKeySet(cfg, p);
  };
  const notReady = list.filter((p) => !ready(p));
  const total = list.length;
  if (!notReady.length) return result('brain_fallback', 'ok', 'fallback_ok', { total });
  return result('brain_fallback', 'warn', 'fallback_some', { ready: total - notReady.length, total, brain: brainName(notReady[0]) });
}

/**
 * Read a JSON file without changing it: { state: 'missing' } | { state: 'bad' } | { state: 'ok', data }.
 * Too large a file counts as bad. Used for plain settings files only, never the key file.
 */
function readJsonState(file, { maxBytes = MAX_JSON_BYTES } = {}) {
  let text;
  try {
    const st = fs.statSync(file);
    if (!st.isFile()) return { state: 'bad' };
    if (st.size > maxBytes) return { state: 'bad' };
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    return err?.code === 'ENOENT' ? { state: 'missing' } : { state: 'bad' };
  }
  if (!text.trim()) return { state: 'missing' };
  try { return { state: 'ok', data: JSON.parse(text) }; } catch { return { state: 'bad' }; }
}

/** @param {{ state: string }[] | null} files  the plain settings files; a missing one means "defaults" */
function checkSettingsFiles(files) {
  if (!Array.isArray(files)) return result('settings_files', 'skip', 'check_error');
  const bad = files.filter((f) => f?.state === 'bad').length;
  if (bad) return result('settings_files', 'warn', 'settings_bad', { n: bad, total: files.length });
  return result('settings_files', 'ok', 'settings_ok', { total: files.length });
}

/** key-store.js `status()`: names and yes/no only, never a value. */
function checkSecretStore(s) {
  if (!s) return result('secret_store', 'skip', 'check_error');
  if (!s.available) return result('secret_store', 'fail', 'secrets_unavailable');
  if (!s.protected) return result('secret_store', 'warn', 'secrets_weak');
  const held = (Array.isArray(s.weakFiles) ? s.weakFiles.length : 0) + (Array.isArray(s.sessionOnlyFiles) ? s.sessionOnlyFiles.length : 0);
  if (held) return result('secret_store', 'warn', 'secrets_session', { n: held });
  return result('secret_store', 'ok', 'secrets_ok');
}

/** People and identity (identity/service.js `status()`). */
function checkPeople(s) {
  if (!s) return result('people', 'skip', 'check_error');
  if (s.fault || s.keysLost) return result('people', 'fail', 'people_fault');
  if (!s.enabled) return result('people', 'ok', 'people_off');
  if (!s.available) return result('people', 'fail', 'people_unavailable');
  if (!s.hasOwner) return result('people', 'warn', 'people_no_owner');
  return result('people', 'ok', 'people_ok');
}

/** @param {{ running: boolean, file: { state: string, data?: object } } | null} s */
function checkRoutines(s) {
  if (!s || !s.file) return result('routines', 'skip', 'check_error');
  if (!s.running) return result('routines', 'fail', 'routines_not_started');
  if (s.file.state === 'bad') return result('routines', 'warn', 'routines_bad');
  const n = s.file.state === 'ok' && Array.isArray(s.file.data?.routines) ? s.file.data.routines.length : 0;
  return n ? result('routines', 'ok', 'routines_ok', { n }) : result('routines', 'ok', 'routines_none');
}

/** @param {{ state: string, count?: number } | null} s  the saved voice reminders, counted only */
function checkReminders(s) {
  if (!s) return result('reminders', 'skip', 'check_error');
  if (s.state === 'bad') return result('reminders', 'warn', 'reminders_bad');
  const n = Number(s.count) || 0;
  return n ? result('reminders', 'ok', 'reminders_ok', { n }) : result('reminders', 'ok', 'reminders_none');
}

/** MCP connectors (mcp/connectors.js connectors.json; it holds no secret). */
function checkConnectors(s) {
  if (!s || !s.file) return result('connectors', 'skip', 'check_error');
  if (s.file.state === 'bad') return result('connectors', 'warn', 'mcp_bad');
  const raw = s.file.state === 'ok' && Array.isArray(s.file.data?.connectors) ? s.file.data.connectors : [];
  const list = raw.filter((c) => c && typeof c.id === 'string');
  if (!list.length) return result('connectors', 'ok', 'mcp_none');
  if (!s.running) return result('connectors', 'warn', 'mcp_not_started', { total: list.length });
  const on = list.filter((c) => c.enabled === true);
  const errors = on.filter((c) => c.status?.state === 'error').length;
  if (errors) return result('connectors', 'warn', 'mcp_error', { n: errors, total: list.length });
  return result('connectors', 'ok', 'mcp_ok', { on: on.length, total: list.length });
}

/** emergency-stop.js `status()`: Ctrl+Alt+Esc is taken only while something works the screen. */
function checkEmergencyStop(s) {
  const sc = s?.shortcut;
  if (!sc) return result('emergency_stop', 'skip', 'check_error');
  if (!sc.wanted) return result('emergency_stop', 'ok', 'estop_idle');
  if (sc.registered) return result('emergency_stop', 'ok', 'estop_ready');
  return result('emergency_stop', 'fail', 'estop_conflict');
}

/** cloud-account.js `status()`: only whether someone is signed in, never who. */
function checkSignIn(s) {
  if (!s) return result('sign_in', 'skip', 'check_error');
  if (!s.configured) return result('sign_in', 'ok', 'signin_none');
  if (!s.signedIn) return result('sign_in', 'warn', 'signin_out');
  if (s.sessionSaved === false) return result('sign_in', 'warn', 'signin_not_saved');
  return result('sign_in', 'ok', 'signin_ok');
}

/** facelock-manager.js `status()`. */
function checkFaceLock(s) {
  if (!s) return result('face_lock', 'skip', 'check_error');
  if (!s.enabled) return result('face_lock', 'ok', s.supported === false ? 'facelock_unsupported' : 'facelock_off');
  const ms = Number(s.lockoutMs) || 0;
  if (ms > 0) return result('face_lock', 'warn', 'facelock_lockout', { minutes: Math.max(1, Math.ceil(ms / 60000)) });
  return result('face_lock', 'ok', s.locked ? 'facelock_locked' : 'facelock_on');
}

/** local-only.js `status()`. Reported only. */
function checkLocalOnly(s) {
  if (!s || typeof s.on !== 'boolean') return result('local_only', 'skip', 'check_error');
  return result('local_only', 'ok', s.on ? 'local_only_on' : 'local_only_off');
}

/** update-signature.js RELEASE_KEYS: public keys only (Ed25519, SPKI DER, base64). */
function checkUpdateKey(keys) {
  if (!Array.isArray(keys)) return result('update_key', 'skip', 'check_error');
  if (!keys.length) return result('update_key', 'skip', 'update_key_none');
  const good = keys.filter((k) => {
    try { return crypto.createPublicKey({ key: Buffer.from(String(k), 'base64'), format: 'der', type: 'spki' }).asymmetricKeyType === 'ed25519'; } catch { return false; }
  }).length;
  if (good !== keys.length) return result('update_key', 'fail', 'update_key_bad');
  return result('update_key', 'ok', 'update_key_ok', { n: good });
}

/** launch-at-login.js `getState()`. Reported only. */
function checkStartup(s) {
  if (!s) return result('startup', 'skip', 'check_error');
  if (!s.supported) return result('startup', 'skip', 'startup_unsupported');
  if (s.error) return result('startup', 'skip', 'check_error');
  if (s.blockedBySystem) return result('startup', 'warn', 'startup_blocked');
  return result('startup', 'ok', s.enabled ? 'startup_on' : 'startup_off');
}

/** Electron's Notification.isSupported(). Reported only. */
function checkNotifications(s) {
  if (!s || typeof s.supported !== 'boolean') return result('notifications', 'skip', 'check_error');
  return s.supported ? result('notifications', 'ok', 'notify_ok') : result('notifications', 'warn', 'notify_unsupported');
}

/** Size of a folder (two levels deep, at most `maxEntries` entries). Read-only. */
async function folderSize(dir, { depth = 2, maxEntries = 5000 } = {}) {
  let bytes = 0;
  let files = 0;
  let seen = 0;
  async function walk(d, level) {
    let entries;
    try { entries = await fs.promises.readdir(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (++seen > maxEntries) return;
      const p = path.join(d, e.name);
      if (e.isFile()) {
        try { bytes += (await fs.promises.stat(p)).size; files += 1; } catch { /* gone */ }
      } else if (e.isDirectory() && level < depth) {
        await walk(p, level + 1);
      }
    }
  }
  try { await fs.promises.access(dir); } catch { return null; }
  await walk(dir, 1);
  return { bytes, files };
}

function checkLogs(s) {
  if (!s || !Number.isFinite(s.bytes)) return result('logs', 'skip', 'check_error');
  const mb = Math.round((s.bytes / MB) * 10) / 10;
  if (s.bytes > LOGS_WARN_BYTES) return result('logs', 'warn', 'logs_big', { mb });
  return result('logs', 'ok', 'logs_ok', { mb });
}

/** Local midnight of the day `ms` falls in: "Problems today" counts from here, not 24 hours back. */
function startOfToday(ms) {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** problems.js `summary({ since })` since the start of today: counts only (older, already fixed errors do not count). */
function checkProblems(c) {
  if (!c || typeof c !== 'object') return result('problems', 'skip', 'check_error');
  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const bad = num(c.error) + num(c.failed);
  const minor = num(c.warning) + num(c.unmet);
  if (bad) return result('problems', 'warn', 'problems_some', { n: bad });
  if (minor) return result('problems', 'ok', 'problems_minor', { n: minor });
  return result('problems', 'ok', 'problems_none');
}

/** @param {{ files: number } | null} s  the licences folder shipped with the app (resources/licenses) */
function checkLicenses(s) {
  if (!s || !Number(s.files)) return result('licenses', 'warn', 'licenses_missing');
  return result('licenses', 'ok', 'licenses_ok', { n: Number(s.files) });
}

function withTimeout(promise, ms) {
  let timer;
  const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timed out')), ms); });
  return Promise.race([Promise.resolve(promise), timeout]).finally(() => clearTimeout(timer));
}

/**
 * @param {object} src  every source is injected, so the checks can be tested without the app
 * @param {() => boolean} src.hasKey
 * @param {() => object | null} src.engineStatus
 * @param {() => object | null} src.databaseStatus
 * @param {() => Promise<object>} src.statfs
 * @param {() => {folders: number, loaded: number}} src.skillCounts
 * @param {() => Promise<{ok: boolean, date?: string} | null>} src.probeServer
 * @param {() => string | null} src.phoneCert
 * @param {() => object | null} src.lastCrash
 * @param {() => number} [src.now]
 * The checks added later take optional sources (a missing one reads "could not check"):
 * engineHealth, runtimes, speechModels, voiceConfig, localOnly, probeOllama, settingsFiles,
 * secretStore, people, routines, reminders, connectors, emergencyStop, account, faceLock,
 * releaseKeys, startup, notifications, logsSize, problems, licenses.
 */
function createDoctor(src, { timeoutMs = CHECK_TIMEOUT_MS } = {}) {
  const now = src.now || (() => Date.now());
  async function one(id, fn) {
    try {
      const out = await withTimeout(Promise.resolve().then(fn), timeoutMs);
      return Array.isArray(out) ? out : [out];
    } catch (err) {
      const timedOut = /timed out/.test(String(err?.message));
      if (id === 'network') return [result('network', timedOut ? 'fail' : 'skip', timedOut ? 'net_down' : 'net_unknown'), result('clock', 'skip', 'clock_unknown')];
      return [result(id, 'skip', timedOut ? 'timed_out' : 'check_error')];
    }
  }
  const ask = (name, ...args) => (typeof src[name] === 'function' ? src[name](...args) : null);
  function moreChecks() {
    const localOnly = () => Boolean(ask('localOnly')?.on);
    const config = () => ask('voiceConfig');
    // One Ollama question per run, shared by the brain and the spare brains.
    let ollamaOnce = null;
    const ollama = async (cfg) => {
      if (!cfg?.ollama?.url || cfg.mode === 'cloud') return null;
      const uses = cfg.provider === 'ollama' || (Array.isArray(cfg.fallback) && cfg.fallback.includes('ollama'));
      if (!uses) return null;
      if (!ollamaOnce) ollamaOnce = Promise.resolve(ask('probeOllama', cfg.ollama.url)).catch(() => ({ ok: false }));
      return ollamaOnce;
    };
    return [
      one('engine_answers', async () => checkEngineAnswers(await ask('engineHealth'))),
      one('runtimes', () => checkRuntimes(ask('runtimes'))),
      one('speech_models', () => {
        const missing = ask('speechModels');
        return checkSpeechModels(Array.isArray(missing) ? { missing, speech: config()?.speech, localOnly: localOnly() } : null);
      }),
      one('brain', async () => { const cfg = config(); return checkBrain(cfg, { localOnly: localOnly(), ollama: await ollama(cfg) }); }),
      one('brain_fallback', async () => { const cfg = config(); return checkFallback(cfg, { localOnly: localOnly(), ollama: await ollama(cfg) }); }),
      one('settings_files', () => checkSettingsFiles(ask('settingsFiles'))),
      one('secret_store', () => checkSecretStore(ask('secretStore'))),
      one('people', () => checkPeople(ask('people'))),
      one('routines', () => checkRoutines(ask('routines'))),
      one('reminders', async () => checkReminders(await ask('reminders'))),
      one('connectors', () => checkConnectors(ask('connectors'))),
      one('emergency_stop', () => checkEmergencyStop(ask('emergencyStop'))),
      one('sign_in', () => checkSignIn(ask('account'))),
      one('face_lock', () => checkFaceLock(ask('faceLock'))),
      one('local_only', () => checkLocalOnly(ask('localOnly'))),
      one('update_key', () => checkUpdateKey(ask('releaseKeys'))),
      one('startup', () => checkStartup(ask('startup'))),
      one('notifications', () => checkNotifications(ask('notifications'))),
      one('logs', async () => checkLogs(await ask('logsSize'))),
      one('problems', () => checkProblems(ask('problems', startOfToday(now())))),
      one('licenses', async () => (typeof src.licenses === 'function' ? checkLicenses(await src.licenses()) : result('licenses', 'skip', 'check_error'))),
    ];
  }
  async function run() {
    const parts = await Promise.all([
      one('key', () => checkKey({ hasKey: Boolean(src.hasKey()) })),
      one('engine', () => checkEngine(src.engineStatus())),
      one('database', () => checkDatabase(src.databaseStatus())),
      one('disk', async () => checkDisk(await src.statfs())),
      one('skills', () => checkSkills(src.skillCounts())),
      one('tools', () => checkTools(src.toolStats ? src.toolStats() : null)),
      one('network', async () => checkNetworkAndClock(await src.probeServer(), now())),
      one('phone_cert', () => checkPhoneCert(src.phoneCert(), now())),
      one('last_crash', () => checkLastCrash(src.lastCrash(), now())),
      one('wake_word', () => checkWakeWord(src.wakeStatus ? src.wakeStatus() : null)),
      ...moreChecks(),
    ]);
    const byId = new Map(parts.flat().map((r) => [r.id, r]));
    return { ok: true, at: now(), checks: MAIN_IDS.map((id) => byId.get(id) || result(id, 'skip', 'check_error')) };
  }
  return { run };
}

module.exports = {
  IDS, MAIN_IDS, BASIC_IDS, GROUPS, SPEECH_PARTS, RUNTIME_PARTS, createDoctor,
  checkKey, checkEngine, checkDatabase, checkDisk, checkSkills, checkTools, checkNetworkAndClock, checkPhoneCert, checkLastCrash, checkWakeWord,
  checkEngineAnswers, checkRuntimes, checkSpeechModels, missingSpeechParts, checkBrain, checkFallback, probeOllama,
  readJsonState, checkSettingsFiles, checkSecretStore, checkPeople, checkRoutines, checkReminders, checkConnectors,
  checkEmergencyStop, checkSignIn, checkFaceLock, checkLocalOnly, checkUpdateKey, checkStartup, checkNotifications,
  folderSize, checkLogs, checkProblems, startOfToday, checkLicenses,
};
