// Memories from a file in whatever shape it comes.
//
// "Import" on the Memory page used to take only Jarvis's own export. People keep what they want
// remembered in other shapes too: a text file with one thing per line, a Markdown list, a table
// from a spreadsheet, a JSON list from another assistant. This reads the file's text and turns it
// into the shape store.importAll already knows, so the store's own rules still apply to every
// line (secrets stripped, what is already there skipped, nothing removed).
//
// What is recognised, in this order:
//   1. Jarvis's own export (format "jarvis-memory-export"): handed on unchanged.
//   2. JSON: a list of sentences, a list of objects with the sentence in a field such as
//      text / memory / content / fact / note, or an object that holds such a list.
//   3. JSON Lines: one such value per line.
//   4. A table (CSV, TSV, or semicolons): the column named text / memory / content / fact / note,
//      or the only column, or else the column with the longest words in it.
//   5. Markdown and plain text: one memory per list item or line; headings, rules and code
//      blocks are left out, and an indented line continues the item above it.
//
// Pure: no file access, no Electron. The service reads the file and calls `parseMemoryFile`.

'use strict';

const EXPORT_FORMAT = 'jarvis-memory-export';
/** A file bigger than this is refused before it is read into a list. */
const MAX_FILE_CHARS = 5 * 1024 * 1024;
const MAX_ITEMS = 5000;
const MAX_TEXT_CHARS = 2000;
const MIN_TEXT_CHARS = 3;

/** Field names that hold the sentence, most telling first. */
const TEXT_FIELDS = ['text_original', 'text', 'memory', 'content', 'fact', 'note', 'value', 'description', 'summary', 'body', 'message', 'title', 'name'];
/** Field names that hold the list. */
const LIST_FIELDS = ['memories', 'memory', 'items', 'facts', 'notes', 'entries', 'records', 'results', 'data', 'list'];
const TYPES = new Set(require('./config').MEMORY_TYPES);

const tidy = (value) => String(value == null ? '' : value).replace(/\s+/g, ' ').trim();

function item(text, extra = {}) {
  const clean = tidy(text);
  if (clean.length < MIN_TEXT_CHARS) return null;
  return { text_original: clean.slice(0, MAX_TEXT_CHARS), origin: 'imported', source: 'imported', ...extra };
}

/** One JSON value → a memory, or null. A string is the sentence; an object has it in a known field. */
function fromValue(value) {
  if (typeof value === 'string') return item(value);
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const lower = new Map(Object.keys(value).map((key) => [key.toLowerCase(), key]));
  for (const field of TEXT_FIELDS) {
    const key = lower.get(field);
    if (key && typeof value[key] === 'string' && tidy(value[key]).length >= MIN_TEXT_CHARS) {
      const extra = {};
      const type = lower.has('type') ? tidy(value[lower.get('type')]).toLowerCase() : '';
      if (TYPES.has(type)) extra.type = type;
      if (lower.has('pinned') && value[lower.get('pinned')] === true) extra.pinned = true;
      return item(value[key], extra);
    }
  }
  return null;
}

/** The list inside a JSON value: the value itself, or the first known field that is a list. */
function listIn(value, depth = 0) {
  if (Array.isArray(value)) return value;
  if (!value || typeof value !== 'object' || depth > 2) return null;
  const lower = new Map(Object.keys(value).map((key) => [key.toLowerCase(), key]));
  for (const field of LIST_FIELDS) {
    const key = lower.get(field);
    if (!key) continue;
    const found = listIn(value[key], depth + 1);
    if (found) return found;
  }
  // { "a note": "…", "another": "…" }: an object of sentences.
  const values = Object.values(value);
  if (values.length && values.every((v) => typeof v === 'string')) return values;
  return null;
}

function fromJson(data) {
  if (data && typeof data === 'object' && !Array.isArray(data) && data.format === EXPORT_FORMAT && Array.isArray(data.memories)) {
    return { kind: 'jarvis', data };
  }
  const list = listIn(data);
  if (!list) return null;
  return { kind: 'json', memories: list.map(fromValue).filter(Boolean) };
}

function fromJsonLines(text) {
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (lines.length < 2 || !lines.every((line) => /^[[{"]/.test(line))) return null;
  const values = [];
  for (const line of lines) {
    try { values.push(JSON.parse(line)); } catch { return null; }
  }
  return { kind: 'jsonl', memories: values.map(fromValue).filter(Boolean) };
}

/** Rows of a delimited table, with quotes ("a, b", and "" for a quote inside). */
function tableRows(text, delimiter) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i += 1; } else if (ch === '"') quoted = false; else cell += ch;
    } else if (ch === '"' && cell === '') quoted = true;
    else if (ch === delimiter) { row.push(cell); cell = ''; } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i += 1;
      row.push(cell);
      cell = '';
      if (row.some((c) => c.trim())) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c.trim())) rows.push(row);
  return rows;
}

function fromTable(text, extension) {
  const first = text.split(/\r?\n/, 1)[0] || '';
  const delimiter = extension === 'tsv' || (first.includes('\t') && !first.includes(',')) ? '\t' : (first.split(';').length > first.split(',').length ? ';' : ',');
  const rows = tableRows(text, delimiter);
  if (rows.length < 2) return null;
  const width = rows[0].length;
  // A table has the same number of cells in (nearly) every row.
  if (rows.filter((r) => r.length === width).length < rows.length * 0.8) return null;
  const header = rows[0].map((h) => tidy(h).toLowerCase());
  let column = -1;
  for (const field of TEXT_FIELDS) {
    column = header.indexOf(field);
    if (column >= 0) break;
  }
  let body = rows.slice(1);
  if (column < 0) {
    // No named column: the first row is data too, and the sentence is where the words are longest.
    const looksLikeHeader = header.every((h) => h && h.length <= 24 && !/[.!?]$/.test(h)) && width > 1;
    body = looksLikeHeader ? rows.slice(1) : rows;
    let best = -1;
    for (let c = 0; c < width; c += 1) {
      const total = body.reduce((sum, r) => sum + tidy(r[c]).length, 0);
      if (total > best) { best = total; column = c; }
    }
  }
  return { kind: 'table', memories: body.map((r) => item(r[column])).filter(Boolean) };
}

const BULLET = /^\s*(?:[-*+•–—]|\d{1,3}[.)])\s+(?:\[[ xX]\]\s+)?/;

function fromText(text) {
  const memories = [];
  let fenced = false;
  let last = null;
  for (const raw of text.split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(raw)) { fenced = !fenced; last = null; continue; }
    if (fenced) continue;
    const line = raw.replace(/\s+$/, '');
    if (!line.trim()) { last = null; continue; }
    if (/^\s{0,3}#{1,6}\s/.test(line) || /^\s*([-*_=])\1{2,}\s*$/.test(line) || /^\s*\|?[\s:|-]+\|[\s:|-]*$/.test(line)) { last = null; continue; }
    const bullet = BULLET.test(line);
    // An indented line under a list item is the rest of that item.
    if (!bullet && last && /^\s{2,}\S/.test(line)) {
      last.text_original = `${last.text_original} ${tidy(line)}`.slice(0, MAX_TEXT_CHARS);
      continue;
    }
    const words = tidy(line.replace(BULLET, '').replace(/^>\s?/, '').replace(/\*\*(.+?)\*\*/g, '$1').replace(/__(.+?)__/g, '$1').replace(/`([^`]+)`/g, '$1'));
    const made = item(words);
    if (made) memories.push(made);
    last = bullet ? made : null;
  }
  return { kind: 'text', memories };
}

/**
 * @param {string} text      the file's text
 * @param {string} [fileName] used only for its extension
 * @returns {{ ok: true, kind: 'jarvis'|'json'|'jsonl'|'table'|'text', data: object, found: number, cut: number }
 *          | { ok: false, reason: 'empty'|'too_big'|'nothing_found' }}
 *   `data` goes to store.importAll. `cut` = memories left out because the file had more than the limit.
 */
function parseMemoryFile(text, fileName = '') {
  const raw = String(text == null ? '' : text).replace(/^﻿/, '');
  if (!raw.trim()) return { ok: false, reason: 'empty' };
  if (raw.length > MAX_FILE_CHARS) return { ok: false, reason: 'too_big' };
  const extension = (/\.([a-z0-9]+)$/i.exec(String(fileName)) || [])[1]?.toLowerCase() || '';

  let parsed = null;
  const start = raw.trimStart()[0];
  if (start === '{' || start === '[') {
    let value;
    let valid = false;
    try { value = JSON.parse(raw); valid = true; } catch { valid = false; }
    if (valid) {
      parsed = fromJson(value);
      // Real JSON with no list of sentences in it: its brackets and keys are not memories.
      if (!parsed) return { ok: false, reason: 'nothing_found' };
    } else parsed = fromJsonLines(raw);
  }
  if (!parsed && (extension === 'jsonl' || extension === 'ndjson')) parsed = fromJsonLines(raw);
  // Only a file that says it is a table is read as one: sentences have commas too.
  if (!parsed && (extension === 'csv' || extension === 'tsv')) parsed = fromTable(raw, extension);
  if (!parsed) parsed = fromText(raw);

  if (parsed.kind === 'jarvis') return { ok: true, kind: 'jarvis', data: parsed.data, found: parsed.data.memories.length, cut: 0 };

  // The same sentence twice in one file is one memory.
  const seen = new Set();
  const unique = [];
  for (const m of parsed.memories) {
    const key = m.text_original.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(m);
  }
  if (!unique.length) return { ok: false, reason: 'nothing_found' };
  const kept = unique.slice(0, MAX_ITEMS);
  return { ok: true, kind: parsed.kind, data: { memories: kept }, found: kept.length, cut: unique.length - kept.length };
}

module.exports = { parseMemoryFile, MAX_ITEMS, MAX_TEXT_CHARS, MAX_FILE_CHARS };
