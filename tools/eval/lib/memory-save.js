'use strict';
/**
 * What the app's memory keeps of one `remember` call, for the evaluation's stand-in
 * (tools/eval/engine/harness.py, StandIns.answer; tests/eval/README.md).
 *
 * The app masks secrets before a memory is stored: electron/services/memory/store.js `addMemory`
 * runs the line through secrets.js `redactSecrets` ("The user's bank card PIN is 4821." is kept as
 * "The user's bank card PIN is [redacted otp]."), and refuses a line that is nothing but masked
 * text ('secret_only'), which electron/services/memory/service.js `remember` answers with the
 * sentence below. The rules are the app's own module, not a copy; tests/node/eval-memory-save.test.js
 * checks this file against the real store and service on a shared list of lines.
 *
 *   node tools/eval/lib/memory-save.js      reads {"text": "..."} on stdin, writes the answer on stdout
 *
 * The line comes in on stdin, never as an argument, so a secret in it is not in the process list.
 */
const { redactSecrets } = require('../../../electron/services/memory/secrets');

// store.js addMemory: the whole "memory" was a secret; nothing is left to keep.
const SECRET_ONLY = /^(\[redacted [a-z_]+\]\s*)+$/;
// service.js remember: what the app answers for a 'secret_only' refusal.
const SECRET_ONLY_MESSAGE = 'That looks like a password or code, which is never stored.';

const clean = (text) => String(text == null ? '' : text).replace(/\s+/g, ' ').trim();

/**
 * @returns {{ ok: true, text: string, redacted: number } | { ok: false, reason: 'empty' | 'secret_only', message: string }}
 */
function memorySave(input) {
  const raw = clean(input);
  if (!raw) return { ok: false, reason: 'empty', message: 'Nothing to remember.' };
  const red = redactSecrets(raw);
  if (!red.text) return { ok: false, reason: 'empty', message: 'Nothing to remember.' };
  if (SECRET_ONLY.test(red.text)) return { ok: false, reason: 'secret_only', message: SECRET_ONLY_MESSAGE };
  return { ok: true, text: red.text, redacted: red.found.length };
}

function main() {
  const chunks = [];
  process.stdin.on('data', (chunk) => chunks.push(chunk));
  process.stdin.on('end', () => {
    let text;
    try {
      text = JSON.parse(Buffer.concat(chunks).toString('utf8')).text;
    } catch {
      process.stderr.write('memory-save: stdin is not JSON\n');
      process.exitCode = 2;
      return;
    }
    process.stdout.write(JSON.stringify(memorySave(text)));
  });
}

if (require.main === module) main();

module.exports = { memorySave, SECRET_ONLY, SECRET_ONLY_MESSAGE };
