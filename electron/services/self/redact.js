'use strict';
/**
 * Self-awareness: the redaction every text passes before it is stored in a `self_*` table or
 * handed to the brain (store.js, read-guard.js `cleanText`, memory-report.js, capabilities.js).
 *
 * It is the app's existing log redaction (../log-redact.js) first, unchanged, and then a few more
 * shapes. They are added here and not in log-redact.js because that file serves every log line of
 * the app: changing it would change the app while self-awareness is off. A log may keep a hash or
 * a folder path to be useful; a record that is kept for months and read to a model need not.
 *
 * Added shapes:
 *   - an AWS access key id (AKIA..., ASIA... and the other four-letter prefixes)
 *   - a name and password inside an address: scheme://name:password@host
 *   - a long run of hex (32 or more characters): a bare token, a digest
 *   - a password said in a sentence: "my password is ...", "the PIN is ..." (English words only)
 *   - the user's own folder name in a path: C:\Users\<name>\..., /home/<name>/..., /Users/<name>/...
 *
 * LIMIT, stated plainly: this finds shapes it knows. A secret with no known shape (a short
 * password in a sentence that does not say "password", one written in another language) is not
 * found. That is why the parts do not store or pass on more of the user's words than they need.
 *
 * Always redact BEFORE cutting a text to a length: a key that straddles the cut no longer has its
 * shape (`cut(redact(text))`, never `redact(cut(text))`). `redactThenCut` does it in that order.
 */
const { redact: baseRedact } = require('../log-redact');

const EXTRA_RULES = [
  // AWS access key ids: a fixed four-letter prefix and 16 more.
  [/\b(?:AKIA|ASIA|AGPA|AIDA|AROA|AIPA|ANPA|ANVA)[A-Z0-9]{16}\b/g, '<aws-key-id>'],
  // scheme://name:password@host
  [/\b([a-z][a-z0-9+.-]{1,20}:\/\/)[^\s/@:]+:[^\s/@]+@/gi, '$1<redacted>@'],
  // A bare token or digest: 32 or more hex characters in one run.
  [/\b[a-f0-9]{32,}\b/gi, '<hex-token>'],
  // "password is X", "passcode: X", "the PIN was X". The word stays, the value goes.
  [/\b(pass(?:word|code|phrase|wd)|pwd|pin(?:\s+code)?|otp)(\s+(?:is|was)\s+|\s*[:=]\s*)["']?([^\s"',;<]{3,})/gi,
    (match, word, link, value) => (/^<[\w-]+>$/.test(value) ? match : `${word}${link}<redacted>`)],
  // The user's own folder name.
  [/\b([A-Za-z]:[\\/]+Users[\\/]+)[^\\/\s"'<>|:*?]+/g, '$1<user>'],
  [/((?:^|[\s"'=(:])\/(?:home|Users)\/)[^/\s"'<>]+/g, '$1<user>'],
];

/** The text with every known secret shape replaced by a short placeholder. Never throws. */
function redact(text) {
  let out = baseRedact(text);
  for (const [re, to] of EXTRA_RULES) out = out.replace(re, to);
  return out;
}

/** Redacted first, cut second. `fn`: the redaction to use (default: this file's). */
function redactThenCut(text, max, fn = redact) {
  return String(fn(String(text == null ? '' : text))).slice(0, max);
}

module.exports = { redact, redactThenCut };
