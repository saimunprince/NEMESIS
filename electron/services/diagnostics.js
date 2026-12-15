'use strict';
/**
 * Diagnostics export (Settings → "Export diagnostics").
 *
 * Builds one bundle the user can attach to a support request: app / Electron / OS versions,
 * settings, the last lines of the app and engine logs, voice engine health and the status of
 * every service (the same probes the smoke run prints). Nothing in it may identify the user or
 * unlock anything, so EVERY string goes through `redactText` and every settings object through
 * `redactValue`, and the finished text gets one more pass plus a literal scrub of the secrets
 * main knows about (`knownSecrets`), so a secret of an unknown shape is still caught.
 *
 * The bundle is a single file: JSON (default) or, when the chosen name ends in .txt, the same
 * content as readable text. No archive, no extra dependency. Pure apart from the file reads.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { redact: redactSecrets } = require('./log-redact');

const DEFAULT_LOG_LINES = 300;
const MAX_LOG_BYTES = 512 * 1024; // only the end of each log is read
const MAX_LINE_CHARS = 2000;
const MAX_DEPTH = 8;

// Field names whose string values are never exported (the booleans / numbers beside them are).
const SENSITIVE_NAME = /(key|token|secret|passw|pwd|auth|cookie|session|credential|bearer|hint|email|e-mail|phone|mobile|msisdn|signature|otp|pin$|private|cert|jwt|ticket)/i;

const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Regexes that find the home folder in any of the spellings a log or JSON may use. */
function homePatterns(home) {
  const h = String(home || '').replace(/[\\/]+$/, '');
  if (!h || h.length < 3) return [];
  const parts = h.split(/[\\/]+/).filter(Boolean);
  const drive = /^[A-Za-z]:$/.test(parts[0]) ? parts.shift() : '';
  const lead = drive ? escapeRe(drive) : (h.startsWith('/') ? '' : '');
  // Any run of / or \ (JSON doubles backslashes) between the parts.
  const sep = '[\\\\/]+';
  const body = parts.map(escapeRe).join(sep);
  const full = drive ? `${lead}${sep}${body}` : `${sep}${body}`;
  return [new RegExp(`${full}(?![\\w.-])`, 'gi')];
}

/**
 * The user's account name (the home folder's last part) wherever it shows up on its own, e.g. a
 * folder named "<name>@local": replaced with <user>. Names shorter than 3 letters are left alone.
 */
function namePatterns(home) {
  const name = String(home || '').replace(/[\\/]+$/, '').split(/[\\/]+/).pop() || '';
  if (name.length < 3 || /^(users|home|root)$/i.test(name)) return [];
  return [new RegExp(`(?<![A-Za-z0-9])${escapeRe(name)}(?![A-Za-z0-9])`, 'gi')];
}

const TEXT_RULES = [
  // JWTs first (also covered by log-redact, kept here so the order is explicit).
  [/\beyJ[\w-]{5,}\.eyJ[\w-]{5,}\.[\w-]*/g, '<jwt>'],
  // Email addresses.
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g, '<email>'],
  // Phone numbers: international (+ and 8–15 digits), Bangladesh mobile, US style.
  [/(?<![\w+])\+\d(?:[\s().-]*\d){7,14}\b/g, '<phone>'],
  [/(?<![\w.:/-])(?:\+?88)?01[3-9]\d{8}(?![\w.:/-])/g, '<phone>'],
  [/(?<![\w.-])\(?\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}(?![\w.-])/g, '<phone>'],
  // Long hex strings (the engine's per-launch token, session ids): 32+ hex characters.
  [/\b[0-9a-fA-F]{32,}\b/g, '<hex>'],
  // Other users' folders and any home folder by shape.
  [/\b([A-Za-z]:[\\/]+(?:\\\\)?Users[\\/]+(?:\\\\)?)(?!Public\b|Default\b)[^\\/\s"'<>|:*?]+/gi, '$1<user>'],
  [/(\/(?:home|Users)\/)(?!<user>)[^/\s"'<>]+/g, '$1<user>'],
];

/**
 * Text redaction: home folder → ~, other user folders → <user>, emails, phone numbers, JWTs,
 * Bearer tokens, provider keys of known shapes, key=value pairs, long hex. Never throws.
 * @param {string} text
 * @param {{ home?: string, knownSecrets?: string[] }} [opts]
 */
function redactText(text, { home = os.homedir(), knownSecrets = [] } = {}) {
  let out;
  try { out = String(text ?? ''); } catch { return ''; }
  try {
    for (const secret of knownSecrets) {
      const s = String(secret || '');
      if (s.length >= 8) out = out.split(s).join('<secret>');
    }
    for (const re of homePatterns(home)) out = out.replace(re, '~');
    for (const re of namePatterns(home)) out = out.replace(re, '<user>');
    for (const [re, to] of TEXT_RULES) out = out.replace(re, to);
    out = redactSecrets(out);
  } catch { return '<unreadable>'; }
  return out;
}

/**
 * Object redaction: strings under a sensitive field name (or anywhere below one) are dropped,
 * booleans / numbers / null stay (so "key set: true" survives), every other string goes through
 * `redactText`. Depth-limited, never throws.
 */
function redactValue(value, opts = {}, name = '', underSensitive = false, depth = 0) {
  if (depth > MAX_DEPTH) return '<too deep>';
  const sensitive = underSensitive || (name !== '' && SENSITIVE_NAME.test(name));
  if (value === null || value === undefined) return value ?? null;
  if (typeof value === 'boolean' || typeof value === 'number') return value;
  if (typeof value === 'string') return sensitive ? (value ? '<redacted>' : '') : redactText(value, opts);
  if (Array.isArray(value)) return value.slice(0, 200).map((v) => redactValue(v, opts, name, sensitive, depth + 1));
  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value).slice(0, 300)) {
      if (typeof v === 'function') continue;
      out[redactText(k, opts)] = redactValue(v, opts, k, sensitive, depth + 1);
    }
    return out;
  }
  return String(typeof value);
}

/** Last `lines` lines of a text file (reads at most MAX_LOG_BYTES from the end). Never throws. */
function tailFile(file, lines = DEFAULT_LOG_LINES) {
  try {
    const stat = fs.statSync(file);
    const size = stat.size;
    const start = Math.max(0, size - MAX_LOG_BYTES);
    const fd = fs.openSync(file, 'r');
    try {
      const buf = Buffer.alloc(size - start);
      fs.readSync(fd, buf, 0, buf.length, start);
      let text = buf.toString('utf8');
      if (start > 0) text = text.slice(text.indexOf('\n') + 1); // drop the cut first line
      const all = text.split(/\r?\n/);
      if (all.length && all[all.length - 1] === '') all.pop();
      return { ok: true, size, lines: all.slice(-lines).map((l) => (l.length > MAX_LINE_CHARS ? `${l.slice(0, MAX_LINE_CHARS)}…` : l)) };
    } finally { fs.closeSync(fd); }
  } catch (err) {
    return { ok: false, error: err?.code || 'unreadable', lines: [] };
  }
}

/** Run each status probe on its own; one that throws or hangs does not stop the rest. */
async function runProbes(probes, timeoutMs = 4000) {
  const out = {};
  for (const [label, fn] of Object.entries(probes || {})) {
    try {
      let timer;
      const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timed out')), timeoutMs); });
      try { out[label] = await Promise.race([Promise.resolve().then(fn), timeout]); } finally { clearTimeout(timer); }
    } catch (err) {
      out[label] = { error: String(err?.message || err).slice(0, 300) };
    }
  }
  return out;
}

/**
 * Collects and redacts the whole bundle.
 * @param {object} src
 * @param {Record<string,string>} src.versions        app / electron / chrome / node / os
 * @param {Record<string,string>} src.settingsFiles   label → JSON file path (read here)
 * @param {Record<string,Function>} [src.settingsLive] label → () => object (e.g. voice config)
 * @param {Record<string,string>} src.logFiles        label → log file path
 * @param {Record<string,Function>} src.probes        label → () => status (sync or async)
 * @param {() => Promise<object>} [src.engineHealth]
 * @param {string[]} [src.knownSecrets]
 * @param {string} [src.home]
 * @param {number} [src.logLines]
 * @param {() => Date} [src.now]
 */
async function buildBundle(src = {}) {
  const opts = { home: src.home ?? os.homedir(), knownSecrets: (src.knownSecrets || []).filter(Boolean) };
  const now = (src.now || (() => new Date()))();
  const settings = {};
  for (const [label, file] of Object.entries(src.settingsFiles || {})) {
    try {
      const raw = fs.readFileSync(file, 'utf8');
      let parsed;
      try { parsed = JSON.parse(raw); } catch { settings[label] = { error: 'not JSON' }; continue; }
      // An encrypted store ({ enc, data }) says only that it is encrypted.
      settings[label] = parsed && typeof parsed === 'object' && typeof parsed.enc === 'string' && 'data' in parsed ? { encrypted: true } : parsed;
    } catch (err) { settings[label] = { missing: err?.code === 'ENOENT', error: err?.code || 'unreadable' }; }
  }
  const live = await runProbes(src.settingsLive || {});
  Object.assign(settings, live);
  const logs = {};
  for (const [label, file] of Object.entries(src.logFiles || {})) {
    const t = tailFile(file, src.logLines || DEFAULT_LOG_LINES);
    logs[label] = { ok: t.ok, ...(t.ok ? { bytes: t.size } : { error: t.error }), lines: t.lines.map((l) => redactText(l, opts)) };
  }
  let engine;
  if (src.engineHealth) {
    try { engine = await runProbes({ health: src.engineHealth }, 5000).then((r) => r.health); } catch (err) { engine = { error: String(err?.message || err) }; }
  } else engine = null;
  const services = await runProbes(src.probes || {}, 8000); // the self-check asks a server, up to 6 s
  return {
    kind: 'jarvis-diagnostics',
    version: 1,
    createdAt: now.toISOString(),
    note: 'Secrets, emails, phone numbers and personal folder names were removed before this file was written.',
    versions: redactValue(src.versions || {}, opts),
    settings: redactValue(settings, opts),
    engine: redactValue(engine, opts),
    services: redactValue(services, opts),
    logs: redactValue(logs, opts, 'logs'),
  };
}

/** The bundle as text: JSON, or readable sections for a .txt file. Final redaction pass included. */
function renderBundle(bundle, { format = 'json', home, knownSecrets = [] } = {}) {
  const opts = { home: home ?? os.homedir(), knownSecrets };
  let text;
  if (format === 'txt') {
    const lines = [`Jarvis diagnostics — ${bundle.createdAt}`, bundle.note, ''];
    const section = (title, value) => { lines.push(`=== ${title} ===`, JSON.stringify(value, null, 2), ''); };
    section('Versions', bundle.versions);
    section('Settings', bundle.settings);
    section('Voice engine', bundle.engine);
    section('Services', bundle.services);
    for (const [label, log] of Object.entries(bundle.logs || {})) {
      lines.push(`=== Log: ${label} (last ${log.lines?.length || 0} lines) ===`, ...(log.lines || []), '');
    }
    text = lines.join('\n');
  } else {
    text = JSON.stringify(bundle, null, 2);
  }
  // Second pass over the finished text: anything a structured step missed is caught here.
  return redactText(text, opts);
}

/** Default file name: jarvis-diagnostics-YYYYMMDD-HHMM.json */
function defaultFileName(now = new Date(), ext = 'json') {
  const p = (n) => String(n).padStart(2, '0');
  return `jarvis-diagnostics-${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}.${ext}`;
}

/** 'txt' when the chosen path ends in .txt, else 'json'. */
function formatFor(filePath) {
  return path.extname(String(filePath || '')).toLowerCase() === '.txt' ? 'txt' : 'json';
}

module.exports = {
  DEFAULT_LOG_LINES,
  SENSITIVE_NAME,
  redactText,
  redactValue,
  tailFile,
  runProbes,
  buildBundle,
  renderBundle,
  defaultFileName,
  formatFor,
};
