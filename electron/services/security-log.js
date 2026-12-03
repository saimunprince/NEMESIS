'use strict';
/**
 * Security audit trail (B7 / B5-lite). Append-only JSON lines in `<userData>/logs/security.log`:
 *
 *   {"ts":"2026-12-02T10:00:00.000Z","kind":"ipc_refused","channel":"keys:save","from":"https://evil.example/"}
 *
 * - every string value passes through log-redact.js `redact()` and is capped, so no secret and no
 *   long user text lands on disk;
 * - the file rotates at 2 MB, keeping 3 old files (security.log.1 … security.log.3);
 * - nothing here ever throws: a broken log must never break the app.
 */

const fs = require('fs');
const path = require('path');
const { redact: defaultRedact } = require('./log-redact');

const KINDS = new Set([
  'ipc_refused', 'nav_blocked', 'command_blocked', 'tool_denied', 'approval',
  'sign_in', 'sign_out', 'skill_saved', 'key_saved', 'web_agent_blocked', 'web_agent_refused', 'key_proxy_refused',
]);
const FILE = 'security.log';
const MAX_BYTES = 2 * 1024 * 1024;
const KEEP = 3;
const MAX_VALUE = 500;
const MAX_FIELDS = 24;
const MAX_KEY = 40;

/**
 * @param {object} opts
 * @param {string} opts.dir                   folder for the log (main.js: `<userData>/logs`)
 * @param {(text: string) => string} [opts.redact]  secret filter (default: log-redact.js)
 * @param {number} [opts.maxBytes]            rotate above this size (default 2 MB)
 * @param {number} [opts.keep]                old files kept (default 3)
 * @param {number} [opts.maxValue]            longest string value kept (default 500 chars)
 * @param {() => Date} [opts.now]             clock (tests)
 */
function createSecurityLog({ dir, redact, maxBytes = MAX_BYTES, keep = KEEP, maxValue = MAX_VALUE, now } = {}) {
  const file = path.join(String(dir || '.'), FILE);
  const scrub = typeof redact === 'function' ? redact : defaultRedact;
  const clock = typeof now === 'function' ? now : () => new Date();
  let dirReady = false;

  const clean = (value) => {
    let text;
    try { text = typeof value === 'string' ? value : JSON.stringify(value); } catch { text = '[unserializable]'; }
    if (text === undefined) return undefined;
    try { text = String(scrub(String(text))); } catch { text = '[redaction failed]'; }
    return text.length > maxValue ? `${text.slice(0, maxValue)}…` : text;
  };

  const rotate = () => {
    try { fs.rmSync(`${file}.${keep}`, { force: true }); } catch { /* not there */ }
    for (let i = keep - 1; i >= 1; i -= 1) {
      try { fs.renameSync(`${file}.${i}`, `${file}.${i + 1}`); } catch { /* not there */ }
    }
    try { fs.renameSync(file, keep >= 1 ? `${file}.1` : `${file}.old`); } catch { /* not there */ }
    if (keep < 1) { try { fs.rmSync(`${file}.old`, { force: true }); } catch { /* gone */ } }
  };

  /** Appends one entry. Returns the entry written, or null when it could not be written. Never throws. */
  function record(kind, fields) {
    try {
      const entry = { ts: clock().toISOString(), kind: KINDS.has(kind) ? kind : clean(kind || 'unknown') };
      if (!KINDS.has(kind)) entry.unknownKind = true;
      const source = fields && typeof fields === 'object' ? fields : {};
      let count = 0;
      for (const [rawKey, value] of Object.entries(source)) {
        if (count >= MAX_FIELDS) { entry.truncatedFields = true; break; }
        if (value === undefined || value === null || typeof value === 'function') continue;
        let key = String(rawKey).replace(/[^\w.-]/g, '_').slice(0, MAX_KEY);
        if (key === 'correlationId' || key === 'correlation_id') key = 'cid';
        if (!key || key === 'ts' || key === 'kind') continue;
        if (typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) entry[key] = value;
        else {
          const text = clean(value);
          if (text !== undefined) entry[key] = text;
        }
        count += 1;
      }
      const line = `${JSON.stringify(entry)}\n`;
      if (!dirReady) { fs.mkdirSync(path.dirname(file), { recursive: true }); dirReady = true; }
      let size = 0;
      try { size = fs.statSync(file).size; } catch { /* new file */ }
      if (size > 0 && size + Buffer.byteLength(line) > maxBytes) rotate();
      fs.appendFileSync(file, line, 'utf8');
      return entry;
    } catch {
      dirReady = false;
      return null;
    }
  }

  const readLines = (name) => {
    try { return fs.readFileSync(name, 'utf8').split('\n').filter(Boolean); } catch { return []; }
  };

  /** The last `n` entries, oldest first (reads into the newest old file when the current one is short). Never throws. */
  function recent(n = 50) {
    try {
      const want = Math.max(0, Math.min(Number(n) || 0, 5000));
      if (!want) return [];
      let lines = readLines(file);
      for (let i = 1; i <= keep && lines.length < want; i += 1) lines = readLines(`${file}.${i}`).concat(lines);
      const out = [];
      for (const line of lines.slice(-want)) {
        try { out.push(JSON.parse(line)); } catch { /* a torn line */ }
      }
      return out;
    } catch {
      return [];
    }
  }

  return { record, recent, file, KINDS };
}

module.exports = { createSecurityLog, KINDS };
