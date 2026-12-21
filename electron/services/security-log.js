'use strict';
/**
 * Security audit trail (B7 / B5-lite). Append-only JSON lines in `<userData>/logs/security.log`:
 *
 *   {"ts":"2026-12-02T10:00:00.000Z","kind":"ipc_refused","channel":"keys:save","from":"https://evil.example/","prev":"…","hash":"…"}
 *
 * - every string value passes through log-redact.js `redact()` and is capped, so no secret and no
 *   long user text lands on disk;
 * - the file rotates at 2 MB, keeping 3 old files (security.log.1 … security.log.3);
 * - nothing here ever throws: a broken log must never break the app.
 *
 * Tamper-evident (P4; the hash chain is ported from the owner's red-hawk repo, core/risk_gate.py, idea
 * also in ai-os event-log-hash.ts): every entry carries `prev` (the hash of the entry before it) and
 * `hash` = SHA-256 of the entry's own JSON text with `prev` in it (the line without its `,"hash":…`
 * tail). Editing, removing or reordering an entry breaks `verify()` at that entry; removing entries
 * at the end is caught while the app runs (the last hash is kept in memory). The chain runs on across
 * rotated files; once the oldest file is dropped by rotation, the oldest kept entry starts the check.
 *
 * Old entries written before the chain (no `hash`) stay readable and are counted as `legacy`: the
 * first chained entry's `prev` is the SHA-256 of the last old line, so that line is covered too.
 *
 * `recordRisk(area, fields)` (module level) writes a 'risky_action' entry to the app's log from any
 * service, with no wiring: the log main.js creates is the default one.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { redact: defaultRedact } = require('./log-redact');

const KINDS = new Set([
  'ipc_refused', 'nav_blocked', 'command_blocked', 'tool_denied', 'approval',
  'sign_in', 'sign_out', 'skill_saved', 'key_saved', 'web_agent_blocked', 'web_agent_refused', 'key_proxy_refused',
  'risky_action',
  // Phase F: one line per workspace / Jarvis Browser / map tool call of the engine (tool, status, code, host).
  'workspace_tool',
  // Jarvis working its own interface: an important control it asked to press (main/ipc/app-control-handlers.js).
  'app_control',
  // Settings › AI keys › Show / Copy saved key (electron/services/key-reveal.js): which slot and
  // what was done, never the key.
  'key_viewed',
  // People and identity (electron/services/identity/service.js): profiles, consent, enrolment,
  // proofs, the state and refused actions. Never a face or voice print, a PIN or a score.
  'identity_change', 'identity_auth', 'identity_state', 'identity_policy',
]);
const FILE = 'security.log';
const MAX_BYTES = 2 * 1024 * 1024;
const KEEP = 3;
const MAX_VALUE = 500;
const MAX_FIELDS = 24;
const MAX_KEY = 40;
const GENESIS = '0'.repeat(64);
const HASH_TAIL = /,"hash":"([0-9a-f]{64})"\}$/;
const CHAIN_KEYS = new Set(['prev', 'hash']);

const sha256 = (text) => crypto.createHash('sha256').update(text, 'utf8').digest('hex');

/** { body, hash } when the line carries a hash tail, else null. */
function splitHash(line) {
  const m = HASH_TAIL.exec(line);
  if (!m) return null;
  return { body: `${line.slice(0, m.index)}}`, hash: m[1] };
}

/** The hash the next entry links to, given the last line on disk. */
function linkOf(line) {
  const parts = splitHash(line);
  return parts ? parts.hash : sha256(line);
}

let defaultLog = null;

/**
 * @param {object} opts
 * @param {string} opts.dir                   folder for the log (main.js: `<userData>/logs`)
 * @param {(text: string) => string} [opts.redact]  secret filter (default: log-redact.js)
 * @param {number} [opts.maxBytes]            rotate above this size (default 2 MB)
 * @param {number} [opts.keep]                old files kept (default 3)
 * @param {number} [opts.maxValue]            longest string value kept (default 500 chars)
 * @param {() => Date} [opts.now]             clock (tests)
 * @param {boolean} [opts.asDefault]          becomes the log recordRisk() writes to (default true)
 */
function createSecurityLog({ dir, redact, maxBytes = MAX_BYTES, keep = KEEP, maxValue = MAX_VALUE, now, asDefault = true } = {}) {
  const file = path.join(String(dir || '.'), FILE);
  const scrub = typeof redact === 'function' ? redact : defaultRedact;
  const clock = typeof now === 'function' ? now : () => new Date();
  let dirReady = false;
  let lastHash = null;      // link for the next entry; read from disk on first use
  let wroteHash = null;     // the last hash THIS process wrote (catches entries cut off the end)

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

  const readLines = (name) => {
    try { return fs.readFileSync(name, 'utf8').split('\n').filter(Boolean); } catch { return []; }
  };

  /** Files oldest first: security.log.3 … security.log.1, security.log. */
  const files = () => {
    const out = [];
    for (let i = keep; i >= 1; i -= 1) out.push(`${file}.${i}`);
    out.push(file);
    return out;
  };

  /** The chain's current end, from the newest non-empty file. */
  const tailLink = () => {
    const list = files().reverse();
    for (const name of list) {
      const lines = readLines(name);
      if (lines.length) return linkOf(lines[lines.length - 1]);
    }
    return GENESIS;
  };

  /** Appends one entry. Returns the entry written (without prev/hash), or null when it could not be written. Never throws. */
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
        if (!key || key === 'ts' || key === 'kind' || CHAIN_KEYS.has(key)) continue;
        if (typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) entry[key] = value;
        else {
          const text = clean(value);
          if (text !== undefined) entry[key] = text;
        }
        count += 1;
      }
      if (!dirReady) { fs.mkdirSync(path.dirname(file), { recursive: true }); dirReady = true; }
      if (lastHash === null) lastHash = tailLink();
      const body = JSON.stringify({ ...entry, prev: lastHash });
      const hash = sha256(body);
      const line = `${body.slice(0, -1)},"hash":"${hash}"}\n`;
      let size = 0;
      try { size = fs.statSync(file).size; } catch { /* new file */ }
      if (size > 0 && size + Buffer.byteLength(line) > maxBytes) rotate();
      fs.appendFileSync(file, line, 'utf8');
      lastHash = hash;
      wroteHash = hash;
      return entry;
    } catch {
      dirReady = false;
      lastHash = null; // re-read the end next time: the write may or may not have landed
      return null;
    }
  }

  /** The last `n` entries, oldest first, without the chain fields (reads into old files when the current one is short). Never throws. */
  function recent(n = 50) {
    try {
      const want = Math.max(0, Math.min(Number(n) || 0, 5000));
      if (!want) return [];
      let lines = readLines(file);
      for (let i = 1; i <= keep && lines.length < want; i += 1) lines = readLines(`${file}.${i}`).concat(lines);
      const out = [];
      for (const line of lines.slice(-want)) {
        try {
          const entry = JSON.parse(line);
          if (!entry || typeof entry !== 'object') continue;
          delete entry.prev;
          delete entry.hash;
          out.push(entry);
        } catch { /* a torn line */ }
      }
      return out;
    } catch {
      return [];
    }
  }

  /**
   * Checks the whole chain, oldest kept entry first. Never throws.
   * @returns {{ ok: true, intact: boolean, entries: number, chained: number, legacy: number,
   *            brokenAt?: number, ts?: string, reason?: 'edited'|'missing_or_reordered'|'unreadable'|'unchained'|'cut_at_end' }}
   *   `brokenAt` is 1-based over every kept entry, oldest first.
   */
  function verify() {
    try {
      let n = 0;
      let chained = 0;
      let legacy = 0;
      let expected = null; // null = the start: the oldest kept entry may link to a file rotation dropped
      let lastLink = null;
      const broken = (reason, line) => {
        let ts;
        try { ts = JSON.parse(line)?.ts; } catch { ts = undefined; }
        return { ok: true, intact: false, entries: n, chained, legacy, brokenAt: n, reason, ...(typeof ts === 'string' ? { ts: ts.slice(0, 40) } : null) };
      };
      for (const name of files()) {
        for (const line of readLines(name)) {
          n += 1;
          const parts = splitHash(line);
          if (!parts) {
            let parsed = null;
            try { parsed = JSON.parse(line); } catch { parsed = null; }
            if (!parsed || typeof parsed !== 'object') return broken('unreadable', line);
            if (chained) return broken('unchained', line);
            legacy += 1;
            expected = sha256(line);
            lastLink = expected;
            continue;
          }
          let entry;
          try { entry = JSON.parse(parts.body); } catch { return broken('unreadable', line); }
          if (sha256(parts.body) !== parts.hash) return broken('edited', line);
          if (expected !== null && entry.prev !== expected) return broken('missing_or_reordered', line);
          chained += 1;
          expected = parts.hash;
          lastLink = parts.hash;
        }
      }
      // Written by this run but no longer at the end: entries were cut off the end of the log.
      if (wroteHash && lastLink !== wroteHash) {
        return { ok: true, intact: false, entries: n, chained, legacy, brokenAt: n + 1, reason: 'cut_at_end' };
      }
      return { ok: true, intact: true, entries: n, chained, legacy };
    } catch {
      return { ok: false, intact: false, entries: 0, chained: 0, legacy: 0, reason: 'unreadable' };
    }
  }

  const log = { record, recent, verify, file, KINDS };
  if (asDefault) defaultLog = log;
  return log;
}

/**
 * A risky action, from any service (computer control, web-agent submits, routine runs, approvals,
 * mail send): one 'risky_action' entry in the app's security log. No-op until main.js has created the
 * log. Never throws. Returns the entry or null.
 * @param {string} area   'computer' | 'web' | 'routine' | 'approval' | 'mail' | …
 * @param {object} [fields]  what, outcome… (redacted and capped like every entry; never message bodies)
 */
function recordRisk(area, fields) {
  try {
    if (!defaultLog) return null;
    return defaultLog.record('risky_action', { ...(fields && typeof fields === 'object' ? fields : {}), area: String(area || 'other').slice(0, 30) });
  } catch {
    return null;
  }
}

/** Tests: forget the default log. */
function resetDefaultLog() { defaultLog = null; }

module.exports = { createSecurityLog, recordRisk, resetDefaultLog, KINDS, GENESIS };
