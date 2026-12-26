'use strict';
// Smoke screenshots: capturePage can reject with "UnknownVizError" when no frame is drawn for the
// request (window covered, minimised, GPU busy). The harness tries again after asking for a frame.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { captureWindow } = require('../../electron/services/smoke-capture');

const image = (empty = false) => ({ isEmpty: () => empty, toPNG: () => Buffer.from('png') });
function fakePage(results) {
  const calls = { capture: [], invalidate: 0 };
  return {
    calls,
    capturePage: async (...args) => {
      calls.capture.push(args);
      const next = results.shift();
      if (next instanceof Error) throw next;
      return next;
    },
    invalidate: () => { calls.invalidate += 1; },
  };
}
const noWait = async () => {};

test('a first-try capture is returned as it is, page kept awake', async () => {
  const wc = fakePage([image()]);
  const r = await captureWindow(wc, { wait: noWait });
  assert.equal(r.attempts, 1);
  assert.deepEqual(wc.calls.capture[0][1], { stayHidden: false, stayAwake: true });
  assert.equal(wc.calls.invalidate, 0);
});

test('UnknownVizError is tried again after a new frame is asked for', async () => {
  const wc = fakePage([new Error('UnknownVizError'), new Error('UnknownVizError'), image()]);
  const logs = [];
  const r = await captureWindow(wc, { wait: noWait, log: (m) => logs.push(m) });
  assert.equal(r.attempts, 3);
  assert.equal(wc.calls.invalidate, 2);
  assert.match(logs[0], /UnknownVizError/);
});

test('an empty image counts as a failed try', async () => {
  const wc = fakePage([image(true), image()]);
  const r = await captureWindow(wc, { wait: noWait });
  assert.equal(r.attempts, 2);
});

test('after the last try the last error is thrown', async () => {
  const wc = fakePage([new Error('UnknownVizError'), new Error('Timeout')]);
  await assert.rejects(captureWindow(wc, { attempts: 2, wait: noWait }), /Timeout/);
  assert.equal(wc.calls.capture.length, 2);
});

test('the waits grow with each try', async () => {
  const waits = [];
  const wc = fakePage([new Error('x'), new Error('x'), new Error('x'), image()]);
  await captureWindow(wc, { waitMs: 100, wait: async (ms) => { waits.push(ms); } });
  assert.deepEqual(waits, [100, 200, 300]);
});

test('no page: a clear error, not a crash', async () => {
  await assert.rejects(captureWindow(null), /no page/);
});

test('the smoke harness in main.js captures through captureWindow, not a bare capturePage', () => {
  const main = fs.readFileSync(path.join(__dirname, '../../electron/main.js'), 'utf8');
  const smoke = main.slice(main.indexOf('await loadMainWindow();'), main.indexOf("app.on('activate'"));
  assert.ok(smoke.length > 1000, 'smoke block found');
  assert.doesNotMatch(smoke, /webContents\.capturePage\(/);
  assert.match(smoke, /captureWindow\(mainWindow\.webContents/);
});
