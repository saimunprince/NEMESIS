'use strict';
// Quit (electron/main/shutdown-runner.js, used by shutdownServices in electron/main.js): every step
// has its own cap, and the whole quit has one too. Past it the steps that only stop a service are
// skipped and named in the log; the steps that protect data always run, and the saves run first.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { runShutdownSteps, QUIT_CAP_MS } = require('../../electron/main/shutdown-runner');

const hang = () => new Promise(() => {});
function logger() {
  const lines = [];
  return { lines, log: (...a) => lines.push(a.join(' ')), warn: (...a) => lines.push(a.join(' ')) };
}

test('the cap is under the 10 s after which a restart cuts a hanging quit', () => {
  assert.ok(QUIT_CAP_MS >= 8000 && QUIT_CAP_MS < 10000);
});

test('steps run in order; a step that hangs is left after its own cap', async () => {
  const ran = [];
  const log = logger();
  const res = await runShutdownSteps([
    ['a', () => ran.push('a')],
    ['slow', hang],
    ['b', async () => { ran.push('b'); }],
    ['throws', () => { throw new Error('boom'); }],
    ['c', () => ran.push('c')],
  ], { stepMs: 30, capMs: 5000, log });
  assert.deepEqual(ran, ['a', 'b', 'c']);
  assert.deepEqual(res.capped, ['slow']);
  assert.deepEqual(res.skipped, []);
  assert.ok(log.lines.some((l) => /slow: still running/.test(l)));
  assert.ok(log.lines.some((l) => /throws: boom/.test(l)));
});

test('past the overall cap the remaining stop steps are skipped and named; the data steps still run', async () => {
  const ran = [];
  const log = logger();
  const began = Date.now();
  const steps = [['save', () => ran.push('save'), 'data']];
  for (let i = 0; i < 40; i += 1) steps.push([`stuck${i}`, hang]);
  steps.push(['memory', () => ran.push('memory'), 'data'], ['keys', hang, 'data'], ['chats', () => ran.push('chats'), 'data']);
  const res = await runShutdownSteps(steps, { stepMs: 40, capMs: 150, lateStepMs: 20, log });
  const took = Date.now() - began;
  assert.deepEqual(ran, ['save', 'memory', 'chats'], 'every data step ran, the first one first');
  assert.ok(res.skipped.length >= 30, `most stuck steps were skipped (${res.skipped.length})`);
  assert.ok(!res.skipped.some((n) => ['save', 'memory', 'keys', 'chats'].includes(n)), 'no data step is skipped');
  assert.ok(took < 1000, `40 hanging steps did not take 40 caps (${took} ms)`);
  assert.ok(log.lines.some((l) => /skipped/.test(l) && /stuck39/.test(l)), 'the skipped steps are named in the log');
  assert.ok(res.capped.includes('keys'), 'a data step that hangs after the cap gets the short cap');
});

test('main.js: the saves come first, the stores close last, and all of them are marked as data', () => {
  const main = fs.readFileSync(path.join(__dirname, '..', '..', 'electron', 'main.js'), 'utf8');
  const body = main.slice(main.indexOf('async function shutdownServices()'), main.indexOf('// ─── lifecycle'));
  assert.match(body, /runShutdownSteps\(steps/);
  assert.doesNotMatch(body, /setTimeout\(/, 'the caps live in the runner');
  const steps = [...body.matchAll(/^\s*\['([\w:-]+)',.*?(, 'data')?\],?\s*$/gm)].map((m) => ({ name: m[1], data: Boolean(m[2]) }));
  const names = steps.map((s) => s.name);
  assert.ok(steps.length >= 45, `all steps found (${steps.length})`);
  assert.deepEqual(names.slice(0, 4), ['chats:save', 'tool-stats:save', 'devices:save', 'keys:save']);
  assert.ok(steps.slice(0, 4).every((s) => s.data));
  const firstClose = names.indexOf('memoryScope');
  assert.ok(firstClose > 4);
  for (const need of ['memoryScope', 'memory', 'fileMemory', 'chats', 'tool-stats', 'chromeControl', 'connectors', 'devices', 'keys']) {
    const at = names.indexOf(need);
    assert.ok(at >= firstClose, `${need} is in the closing part`);
    assert.equal(steps[at].data, true, `${need} is a data step`);
  }
  assert.ok(steps.slice(4, firstClose).every((s) => !s.data), 'the stop steps are not data steps');
  assert.ok(steps.slice(firstClose).every((s) => s.data), 'after the first close only data steps follow');
});
