'use strict';
// Windows shutdown / sign-out: Electron emits 'session-end' on the window and does not run
// before-quit, so main flushes what it can synchronously and marks the exit clean.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const src = fs.readFileSync(path.join(__dirname, '..', '..', 'electron', 'main.js'), 'utf8').replace(/\r\n/g, '\n');

test('the main window listens for session-end', () => {
  assert.match(src, /win\.on\('session-end', \(\) => flushOnSessionEnd\(\)\);/);
});

test('flushOnSessionEnd: synchronous flushes, then the clean-exit mark; one throwing step does not stop the rest', () => {
  const m = /\nfunction flushOnSessionEnd\(\) (\{[\s\S]*?\n\})\n/.exec(src);
  assert.ok(m, 'flushOnSessionEnd found');
  const calls = [];
  const fakes = {
    problems: { flush: () => { calls.push('problems'); throw new Error('disk'); } },
    services: {
      localData: { stop: () => calls.push('localData') },
      chatStore: { flushSync: () => calls.push('chats') },
      toolStats: { flush: () => calls.push('toolStats') },
    },
    crashRecords: { cleanExit: () => calls.push('cleanExit') },
    // Wave 0 R4: the queued log lines are written with a blocking write (services/log-writer.js).
    logWriter: { flushSync: (o) => calls.push(o && o.final ? 'logFinal' : 'log') },
    console: { log() {}, warn() {} },
  };
  // eslint-disable-next-line no-new-func
  const fn = new Function(...Object.keys(fakes), `let quitting = false; return function () ${m[1]};`)(...Object.values(fakes));
  fn();
  assert.deepEqual(calls, ['problems', 'localData', 'chats', 'toolStats', 'cleanExit', 'logFinal']);
});
