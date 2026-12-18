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

const IDS = ['key', 'microphone', 'wake_word', 'engine', 'database', 'disk', 'skills', 'tools', 'network', 'phone_cert', 'clock', 'last_crash'];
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
  return result('wake_word', 'ok', s.running ? 'wake_listening' : 'wake_starting');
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
    ]);
    const byId = new Map(parts.flat().map((r) => [r.id, r]));
    return { ok: true, at: now(), checks: MAIN_IDS.map((id) => byId.get(id) || result(id, 'skip', 'check_error')) };
  }
  return { run };
}

module.exports = {
  IDS, MAIN_IDS, createDoctor,
  checkKey, checkEngine, checkDatabase, checkDisk, checkSkills, checkTools, checkNetworkAndClock, checkPhoneCert, checkLastCrash, checkWakeWord,
};
