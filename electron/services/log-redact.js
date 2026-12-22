'use strict';
/**
 * Log redaction (security review E-22). Every line that goes to the log file passes through
 * `redact(text)` first, so provider keys, session tokens and similar secrets never land on disk.
 *
 * The rules live in mask-rules.json, shared with the page (src/renderer/services/mask.ts, the
 * side panel's Console), so both sides hide the same things. Order matters: the specific shapes
 * (JWTs, Supabase, Anthropic, OpenRouter) run before the generic `sk-…` rule, and the generic
 * "key=…"/"token=…" rule runs last.
 *
 * `mask(text)` also hides what is personal: the user folder name in a path and e-mail addresses
 * (Status → Problems, problems.js).
 */

const SHARED = require('./mask-rules.json');

const compile = (list) => list.map(({ pattern, flags, to }) => [new RegExp(pattern, flags), to]);
const RULES = compile(SHARED.secrets);
const PERSONAL = compile(SHARED.personal);

function apply(rules, text) {
  let out;
  try { out = String(text); } catch { return ''; }
  for (const [re, to] of rules) out = out.replace(re, to);
  return out;
}

/** Returns the text with secrets replaced by short placeholders. Never throws. */
function redact(text) {
  return apply(RULES, text);
}

/** `redact`, then the user folder name and e-mail addresses. Never throws. */
function mask(text) {
  return apply(PERSONAL, redact(text));
}

module.exports = { redact, mask };
