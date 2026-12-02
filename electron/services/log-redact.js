'use strict';
/**
 * Log redaction (security review E-22). Every line that goes to the log file passes through
 * `redact(text)` first, so provider keys, session tokens and similar secrets never land on disk.
 *
 * Order matters: the specific shapes (JWTs, Supabase, Anthropic, OpenRouter) run before the
 * generic `sk-…` rule, and the generic "key=…"/"token=…" rule runs last.
 */

const RULES = [
  // JSON Web Tokens (Supabase access tokens and service-role keys, Google ID tokens, …).
  [/\beyJ[\w-]{5,}\.eyJ[\w-]{5,}\.[\w-]*/g, '<jwt>'],
  // Authorization headers: "Bearer <anything token-like>", "Basic <base64>".
  [/\b(Bearer|Basic)\s+[\w.~+/=-]{8,}/gi, '$1 <token>'],
  // Supabase new-style keys: sb_secret_… / sb_publishable_….
  [/\bsb_(?:secret|publishable)_[\w-]{8,}/g, '<supabase-key>'],
  // Google API keys.
  [/\bAIza[\w-]{20,}/g, '<google-key>'],
  // Google OAuth access / refresh tokens.
  [/\bya29\.[\w.-]{10,}/g, '<google-token>'],
  [/\b1\/\/0[\w-]{20,}/g, '<google-token>'],
  // Anthropic: sk-ant-api03-…, sk-ant-admin01-…, sk-ant-oat01-….
  [/\bsk-ant-[\w-]{8,}/g, '<anthropic-key>'],
  // OpenRouter: sk-or-v1-….
  [/\bsk-or-[\w-]{8,}/g, '<openrouter-key>'],
  // OpenAI: sk-…, sk-proj-…, sk-svcacct-…, sk-admin-….
  [/\bsk-[\w-]{16,}/g, '<openai-key>'],
  // Groq.
  [/\bgsk_[\w-]{16,}/g, '<groq-key>'],
  // Other common provider keys: xAI, GitHub, Slack, Hugging Face, Stripe.
  [/\bxai-[\w-]{20,}/g, '<xai-key>'],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}/g, '<github-token>'],
  [/\bxox[abposr]-[\w-]{10,}/g, '<slack-token>'],
  [/\bhf_[A-Za-z0-9]{20,}/g, '<hf-token>'],
  [/\b(?:sk|rk)_(?:live|test)_[\w]{10,}/g, '<stripe-key>'],
  // Generic query / form / JSON-ish pairs: key=…, api_key=…, token=…, access_token=…, apikey: "…".
  [/(\b[\w-]*(?:api[_-]?key|apikey|key|token|secret|password|passwd|pwd|signature|sig|auth|code_verifier|refresh_token|access_token|id_token|client_secret)["']?\s*[=:]\s*["']?)([^\s"'&,;}<>]{4,})/gi,
    (match, head, value) => (/^<[\w-]+>$/.test(value) ? match : `${head}<redacted>`)],
];

/** Returns the text with secrets replaced by short placeholders. Never throws. */
function redact(text) {
  let out;
  try { out = String(text); } catch { return ''; }
  for (const [re, to] of RULES) out = out.replace(re, to);
  return out;
}

module.exports = { redact };
