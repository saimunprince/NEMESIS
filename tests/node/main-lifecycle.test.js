'use strict';
// electron/main.js lifecycle pieces that need no Electron to check: the before-quit handler (run
// from its own source with fakes), the shutdown steps, and when the wake listener may (re)start.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

// A Windows checkout has CRLF line ends; the handler is found by its LF form.
const src = fs.readFileSync(path.join(__dirname, '..', '..', 'electron', 'main.js'), 'utf8').replace(/\r\n/g, '\n');

/** The before-quit handler, compiled over fakes for everything it touches. */
function beforeQuit() {
  const m = /app\.on\('before-quit', (\(event\) => \{[\s\S]*?\n\})\);\n/.exec(src);
  assert.ok(m, 'before-quit handler found');
  const calls = [];
  let finish;
  const shutdown = new Promise((resolve) => { finish = resolve; });
  const fakes = {
    services: {},
    destroyAuxWindows: () => calls.push('aux'),
    shutdownServices: () => { calls.push('shutdown'); return shutdown; },
    crashRecords: { cleanExit: () => calls.push('cleanExit') },
    app: { quit: () => calls.push('quit') },
    // Wave 0 R4: the queued log lines are written before the app quits (services/log-writer.js).
    logWriter: { flush: async () => { calls.push('logFlush'); } },
    console: { log: () => {}, warn: () => {} },
  };
  // eslint-disable-next-line no-new-func
  const make = new Function(...Object.keys(fakes), `let quitting = false; let shutdownDone = false; return ${m[1]};`);
  return { handler: make(...Object.values(fakes)), calls, finish };
}

const quitEvent = () => { const e = { prevented: false, preventDefault() { e.prevented = true; } }; return e; };

test('before-quit: a second quit during shutdown waits for it; the one after it goes through', async () => {
  const { handler, calls, finish } = beforeQuit();
  const first = quitEvent();
  handler(first);
  assert.equal(first.prevented, true);
  assert.deepEqual(calls, ['aux', 'shutdown']);
  // Quit again while the services are still closing: held back, nothing started twice.
  const second = quitEvent();
  handler(second);
  assert.equal(second.prevented, true, 'a quit mid-shutdown is held back');
  assert.deepEqual(calls, ['aux', 'shutdown']);
  finish();
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(calls, ['aux', 'shutdown', 'cleanExit', 'logFlush', 'quit']);
  // The app.quit() from the end of the shutdown is let through.
  const last = quitEvent();
  handler(last);
  assert.equal(last.prevented, false);
});

test('shutdown ends a meeting still recording (WAV header, pw-loopback child)', () => {
  const steps = /async function shutdownServices\(\) \{[\s\S]*?\n\}/.exec(src)?.[0] || '';
  assert.match(steps, /\['meetingNotes', \(\) => services\.meetingNotes\?\.dispose\?\.\(\)\]/);
});

test('wake listener: the page load never restarts it in safe mode or after it gave up', () => {
  const nameHandler = /handle\('set-wake-word-name'[\s\S]*?\n {2}\}\)\);/.exec(src)?.[0] || '';
  assert.match(nameHandler, /before\.enabled && !safeMode && !wake\.gaveUp && \(before\.name !== name \|\| !wake\.child\)\) startWakeWord\(\)/);
  assert.match(src, /if \(!wake\.child && !wake\.timer && !wake\.gaveUp\) startWakeWord\(\);/);
});

test('wake listener: a spawn that fails (ENOENT / EACCES) is a give-up the self-check can show', () => {
  const onError = /child\.on\('error', \(err\) => \{[\s\S]*?\n {2}\}\);/.exec(src)?.[0] || '';
  assert.match(onError, /wake\.gaveUp = \{ at: Date\.now\(\), reason: 'runtime', tries: wake\.restarts \}/);
  assert.match(onError, /if \(quitting \|\| !wakeSettings\(\)\.enabled\) return;/);
});
