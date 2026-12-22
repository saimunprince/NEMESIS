'use strict';
// Token use for Home (Roamies ideas plan, R16): read straight from the engine's usage log, so Home can
// show it while the engine is off.
//
// The engine (jarvis_voice/usage.py) writes one JSON line per brain call to
// <Documents>/Jarvis Data/usage/usage-YYYY-MM.jsonl (local month):
//   {"ts": 1764660000.0, "provider": "anthropic", "model": "...", "kind": "voice_turn", "ok": true,
//    "input_tokens": 1200, "output_tokens": 85, "cost_usd": 0.0021, "duration_ms": 2310}
// Only those fields exist (never prompt text, a reply, a key or a URL), plus cache_read_tokens and
// rung since plan I4. Tokens are null when the provider did not say; cost is null unless the
// provider gave it (today only Claude on its own key, and OpenRouter for the memory digest).
//
// The reader sums today (since local midnight) and this month (since the 1st, local) for one
// provider. A torn or foreign line is skipped. Never throws.
//
// The writer (`record`, plan I4) appends the same line shape for the model calls the app makes
// itself, which the engine never sees: the memory digest (services/memory/llm-direct.js). Without
// it the totals on the Status page under-count. Numbers and two short ids only, like the engine.

const fs = require('fs');
const path = require('path');

// One month's file is read at most this far (a very busy month is cut, not the app).
const MAX_FILE_BYTES = 32 * 1024 * 1024;
const PROVIDER = /^[a-z0-9._-]{1,40}$/;

/** The engine's usage folder: JARVIS_DATA_DIR (tests, portable installs) or <documents>/Jarvis Data. */
function usageDir(documentsDir) {
  const override = String(process.env.JARVIS_DATA_DIR || '').trim();
  return path.join(override || path.join(String(documentsDir || ''), 'Jarvis Data'), 'usage');
}

function monthFile(date) {
  const month = String(date.getMonth() + 1).padStart(2, '0');
  return `usage-${date.getFullYear()}-${month}.jsonl`;
}

const count = (value) => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : null);
const money = (value) => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null);

function bucket() {
  return { calls: 0, tokens: 0, inputTokens: 0, outputTokens: 0, costUsd: null, costKnownCalls: 0 };
}

function add(into, item) {
  into.calls += 1;
  const input = count(item.input_tokens);
  const output = count(item.output_tokens);
  if (input !== null) into.inputTokens += input;
  if (output !== null) into.outputTokens += output;
  into.tokens = into.inputTokens + into.outputTokens;
  const cost = money(item.cost_usd);
  if (cost !== null) {
    into.costUsd = Math.round(((into.costUsd || 0) + cost) * 1e6) / 1e6;
    into.costKnownCalls += 1;
  }
}

/**
 * Today's and this month's use for `provider` (all providers when '').
 *
 * @param {{ documentsDir?: string, dir?: string, provider?: string, now?: number, readFile?: Function }} opts
 * @returns {{ ok: true, provider: string, today: object, month: object } | { ok: false, code: string }}
 */
function tokenTotals({ documentsDir, dir, provider = '', now = Date.now(), readFile = fs.readFileSync } = {}) {
  const wanted = String(provider || '').toLowerCase();
  if (wanted && !PROVIDER.test(wanted)) return { ok: false, code: 'bad_provider' };
  const folder = dir || usageDir(documentsDir);
  const at = new Date(now);
  const midnight = new Date(at.getFullYear(), at.getMonth(), at.getDate()).getTime() / 1000;
  const monthStart = new Date(at.getFullYear(), at.getMonth(), 1).getTime() / 1000;
  const until = now / 1000;
  const today = bucket();
  const month = bucket();
  let text = '';
  try {
    text = String(readFile(path.join(folder, monthFile(at)), 'utf8'));
  } catch (err) {
    if (err && err.code !== 'ENOENT') return { ok: false, code: 'usage_unreadable' };
    text = '';
  }
  if (text.length > MAX_FILE_BYTES) text = text.slice(text.length - MAX_FILE_BYTES);
  for (const line of text.split(/\r?\n/)) {
    if (!line) continue;
    let item;
    try { item = JSON.parse(line); } catch { continue; }
    if (!item || typeof item !== 'object' || typeof item.ts !== 'number') continue;
    if (wanted && String(item.provider || '').toLowerCase() !== wanted) continue;
    if (item.ts < monthStart || item.ts > until) continue;
    add(month, item);
    if (item.ts >= midnight) add(today, item);
  }
  return { ok: true, provider: wanted, today, month };
}

// The kinds the app itself may write (the engine's usage.py KINDS has them too).
const APP_KINDS = ['memory_digest'];
const NAME_JUNK = /[^A-Za-z0-9._:/@+-]/g;
const MAX_NAME_CHARS = 120;
const name = (value) => String(value || '').replace(NAME_JUNK, '').slice(0, MAX_NAME_CHARS);

/**
 * Append one usage line for a model call the app made itself. Only whitelisted fields: no prompt,
 * no reply, no key. `costUsd` is stored only when the provider itself reported it; an estimate is
 * never written here (the engine's totals estimate at read time and mark it). Never throws.
 *
 * @param {{ documentsDir?: string, dir?: string, provider: string, model: string, kind?: string, ok?: boolean,
 *           inputTokens?: number, outputTokens?: number, cacheReadTokens?: number, costUsd?: number,
 *           durationMs?: number, now?: number, appendFile?: Function, mkdir?: Function }} opts
 * @returns {object | null} the stored entry, or null when nothing was written
 */
function record({
  documentsDir, dir, provider, model, kind = 'memory_digest', ok = true, inputTokens, outputTokens, cacheReadTokens,
  costUsd, durationMs, now = Date.now(), appendFile = fs.appendFileSync, mkdir = fs.mkdirSync,
} = {}) {
  try {
    if (!dir && !documentsDir && !String(process.env.JARVIS_DATA_DIR || '').trim()) return null;
    const who = name(provider).toLowerCase();
    if (!who) return null;
    const cost = money(costUsd);
    const entry = {
      ts: Math.round(now) / 1000,
      provider: who,
      model: name(model),
      kind: APP_KINDS.includes(kind) ? kind : 'other',
      ok: ok === true,
      input_tokens: count(inputTokens),
      output_tokens: count(outputTokens),
      cache_read_tokens: count(cacheReadTokens),
      cost_usd: cost === null ? null : Math.round(cost * 1e6) / 1e6,
      duration_ms: count(durationMs),
      rung: null,
    };
    const folder = dir || usageDir(documentsDir);
    mkdir(folder, { recursive: true });
    appendFile(path.join(folder, monthFile(new Date(now))), `${JSON.stringify(entry)}\n`, 'utf8');
    return entry;
  } catch {
    return null;
  }
}

module.exports = { tokenTotals, usageDir, monthFile, record };
