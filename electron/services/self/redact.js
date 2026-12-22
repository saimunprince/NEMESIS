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
 *   - a password, PIN, OTP or card check number said without "is": "pin 4821", "the OTP 558201",
 *     "cvv 123" (only when the value holds a digit), and with a Banglish link word ("password holo ...")
 *   - the same in Bangla script: "পাসওয়ার্ড হলো ...", "পিন ৪৮২১"
 *   - a card number written in groups: 4111 1111 1111 1111
 *   - a password in a command: --password X, mysql / ssh ... -p X, curl -u name:X, net user name X,
 *     "login name / X"
 *
 * LIMIT, stated plainly: this finds shapes it knows. A secret with no known shape (a short
 * password in a sentence that does not say "password", one in a language other than English and
 * Bangla, a command this file has no rule for) is not found. An e-mail address is not a secret
 * here and stays. That is why the parts do not store or pass on more of the user's words than they need.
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
  [/\b(pass(?:word|code|phrase|wd)|pwd|pin(?:\s+code)?|otp|cvv|cvc)(\s+(?:is|was|holo|hlo|hocche|hochhe|hoy|hai)\s+|\s*[:=]\s*)["']?([^\s"',;<]{3,})/gi,
    (match, word, link, value) => (/^<[\w-]+>$/.test(value) ? match : `${word}${link}<redacted>`)],
  // The same without a link word, only when the value holds a digit: "pin 4821", "the OTP 558201", "cvv 123".
  [/\b(pass(?:word|code|phrase|wd)|pwd|pin(?:\s+code)?|otp|cvv|cvc)(\s+)(?=[^\s<]*[0-9\u09e6-\u09ef])([^\s"',;<]{3,})/gi, '$1$2<redacted>'],
  // In Bangla script (no \b there). With a link word any value goes; without one, a value that holds a digit.
  [/(পাসও(?:\u09df|\u09af\u09bc)ার্ড|পাসকোড|পিন|ওটিপি)(\s*(?:হলো|হল|হচ্ছে|[:=])\s*)([^\s"',;<।]{3,})/g, '$1$2<redacted>'],
  [/(পাসও(?:\u09df|\u09af\u09bc)ার্ড|পাসকোড|পিন|ওটিপি)(\s+)(?=[^\s<]*[0-9\u09e6-\u09ef])([^\s"',;<।]{3,})/g, '$1$2<redacted>'],
  // A card number written in groups of four.
  [/\b\d{4}[ -]\d{4}[ -]\d{4}[ -]\d{1,7}\b/g, '<card-number>'],
  // A password in a command.
  [/(\s--(?:password|passwd|pass|pwd)[=\s]+)(?!<)(\S+)/gi, '$1<redacted>'],
  [/\b((?:mysql|mysqldump|mariadb|psql|sshpass|ssh|plink|pscp|redis-cli)\b[^\n]*?\s-p\s?)(?!<)(\S{3,})/gi, '$1<redacted>'],
  [/(\s-u\s+[^\s:<]+:)(?!<|\/\/)(\S+)/g, '$1<redacted>'],
  [/\b(net\s+user\s+\S+\s+)(?![/<])(\S+)/gi, '$1<redacted>'],
  [/\b((?:log\s?in|sign\s?in|username|user)\s+[^\s/<]+\s*\/\s*)(?!<)(\S{3,})/gi, '$1<redacted>'],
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
