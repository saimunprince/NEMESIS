'use strict';
/**
 * Structured app log lines (B5). One format for every line of axe-main.log:
 *
 *   2026-12-02T10:15:04.123Z INFO  [VoiceBeta] engine ready port=51234 cid=v-3fa91c
 *
 * ISO time, level, component tag, message, optional key=value pairs (cid last). Every line
 * passes through log-redact.js, so keys and tokens never reach the file.
 *
 * - `consoleLine(level, args)`: what main.js writes for console.log/info/warn/error.
 *   A leading "[Tag]" in the first argument becomes the component; otherwise "main".
 * - `createLogger(tag)`: for new code. `log.info('engine ready', { port, cid })`.
 *   By default it writes through console.* (so the file logger above formats it once);
 *   pass `{ write(level, line) }` to send finished lines elsewhere (tests).
 */

const { redact } = require('./log-redact');

const MAX_LINE = 8000;
const MAX_VALUE = 300;
const MAX_FIELDS = 16;
const LEVELS = ['INFO', 'WARN', 'ERROR'];
const TAG_RE = /^\[([A-Za-z][\w .:/-]{0,39})\]\s*/;

function safeJson(v) { try { return JSON.stringify(v); } catch { return String(v); } }

function cap(text, max) { return text.length > max ? `${text.slice(0, max)}…` : text; }

/** The text of console arguments (Errors as their stack, objects as JSON). */
function formatArgs(args) {
  return args.map((v) => (typeof v === 'string' ? v : v instanceof Error ? (v.stack || v.message) : safeJson(v))).join(' ');
}

/** Splits a leading "[Tag]" off a message. */
function splitTag(text, fallback = 'main') {
  const m = TAG_RE.exec(text);
  return m ? { tag: m[1], message: text.slice(m[0].length) } : { tag: fallback, message: text };
}

/** ` key=value …` with `cid` last; values with spaces are JSON-quoted, everything capped. */
function formatFields(fields) {
  if (!fields || typeof fields !== 'object') return '';
  const out = [];
  let cid = '';
  for (const [rawKey, value] of Object.entries(fields)) {
    if (value === undefined || value === null || value === '' || typeof value === 'function') continue;
    const key = String(rawKey).replace(/[^\w.-]/g, '_').slice(0, 40);
    if (!key) continue;
    let text = typeof value === 'string' ? value : value instanceof Error ? value.message : safeJson(value);
    text = cap(String(text), MAX_VALUE);
    if (/[\s"=]/.test(text) || text === '') text = JSON.stringify(text);
    if (key === 'cid' || key === 'correlationId' || key === 'correlation_id') { cid = text; continue; }
    if (out.length < MAX_FIELDS) out.push(`${key}=${text}`);
  }
  if (cid) out.push(`cid=${cid}`);
  return out.length ? ` ${out.join(' ')}` : '';
}

/** One finished, redacted log line (no trailing newline). Continuation lines (stacks) are indented. */
function formatLine({ level = 'INFO', tag = 'main', message = '', fields, time = new Date() } = {}) {
  const lvl = LEVELS.includes(level) ? level : 'INFO';
  const iso = time instanceof Date ? time.toISOString() : String(time);
  const body = `${String(message)}${formatFields(fields)}`.replace(/\r?\n/g, '\n    ');
  return cap(redact(`${iso} ${lvl.padEnd(5)} [${tag}] ${body}`), MAX_LINE);
}

/** The line main.js writes for one console.* call. */
function consoleLine(level, args, time = new Date()) {
  let text;
  try { text = formatArgs(args); } catch { text = '[unprintable]'; }
  const { tag, message } = splitTag(text);
  return formatLine({ level, tag, message, time });
}

function createLogger(tag, { write } = {}) {
  const name = splitTag(`[${String(tag || 'main')}]`).tag;
  const emit = (level, message, fields) => {
    try {
      if (typeof write === 'function') {
        write(level, formatLine({ level, tag: name, message, fields }));
        return;
      }
      const text = redact(`[${name}] ${String(message)}${formatFields(fields)}`);
      if (level === 'ERROR') console.error(text);
      else if (level === 'WARN') console.warn(text);
      else console.log(text);
    } catch { /* logging must never throw */ }
  };
  return {
    info: (message, fields) => emit('INFO', message, fields),
    warn: (message, fields) => emit('WARN', message, fields),
    error: (message, fields) => emit('ERROR', message, fields),
  };
}

module.exports = { createLogger, consoleLine, formatLine, formatFields, formatArgs, splitTag, MAX_LINE };
