'use strict';

// Self-awareness SW-06 / SW-07: the two facts the engine sends only while the switch is on, as the
// app reads them (electron/services/voice-beta shared.js `selfRunFacts`, `selfFact`, runs.js).
// Off, the run record and the task summary are exactly what they were, and no fact is passed on.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { VoiceBetaManager } = require('../../electron/services/voice-beta-manager');
const { selfRunFacts, selfFact, taskSummary, plainTask } = require('../../electron/services/voice-beta/shared');

const RUN = {
  mode: 'new', status: 'completed', trigger: 'user', steps: 3, tool_calls: 2, tool_errors: 1, duration_ms: 1200,
  tools: [{ name: 'Read', calls: 2, errors: 1 }],
  self: { checks: { seen: 1, receipt: 0, asked: 0, missing: 1 }, fail_kinds: [{ tool: 'Read', kind: 'not_found' }], claims_held: 1 },
};
const FALLBACK = { event: 'self_fact', kind: 'fallback', where: 'task', task: 't-0000abcd', failed: 'anthropic', using: 'openrouter', reason: 'rate_limit' };

function withManager(opts, selfOn, body) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-selffact-'));
  const warned = [];
  const realWarn = console.warn;
  console.warn = (...args) => warned.push(args.join(' '));
  try {
    const mgr = new VoiceBetaManager({ userDataDir: dir, getAppGeminiKey: () => 'g-test', ...opts });
    if (selfOn !== undefined) mgr.setSelf({ forEngine: async () => ({}), enabled: () => selfOn });
    body(mgr, warned);
  } finally {
    console.warn = realWarn;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('selfRunFacts keeps counts, tool names and error classes, and nothing else', () => {
  assert.deepEqual(selfRunFacts(RUN.self), { checks: { seen: 1, receipt: 0, asked: 0, missing: 1 }, failKinds: [{ tool: 'Read', kind: 'not_found' }], claimsHeld: 1 });
  for (const bad of [null, undefined, 'x', 7, []]) assert.equal(selfRunFacts(bad), null);
  // A count that was not sent is null ("not measured"), never 0; one missing check drops them all.
  assert.deepEqual(selfRunFacts({}), { checks: null, failKinds: [], claimsHeld: null });
  assert.deepEqual(selfRunFacts({ checks: { seen: 1, receipt: 0, asked: 0 }, claims_held: -1 }), { checks: null, failKinds: [], claimsHeld: null });
  assert.deepEqual(selfRunFacts({ checks: { seen: 1.9, receipt: 0, asked: 0, missing: 99999 } }).checks, { seen: 1, receipt: 0, asked: 0, missing: 10000 });
  // Only a tool's name and a class shape pass: text is dropped, the list is capped.
  const many = Array.from({ length: 30 }, (_, i) => ({ tool: `tool_${i}`, kind: 'timeout' }));
  assert.equal(selfRunFacts({ fail_kinds: many }).failKinds.length, 10);
  assert.deepEqual(selfRunFacts({ fail_kinds: [{ tool: 'rm -rf /', kind: 'x' }, { tool: 'Bash', kind: 'The file C:\\secret was not found' }, { tool: 'Write', kind: 'bad_args', output: 'leak', args: { a: 1 } }, null, 'x'] }).failKinds,
    [{ tool: 'Bash', kind: '' }, { tool: 'Write', kind: 'bad_args' }]);
});

test('selfFact passes only a fallback, and only its own fields', () => {
  assert.deepEqual(selfFact(FALLBACK), { kind: 'fallback', where: 'task', failed: 'anthropic', using: 'openrouter', reason: 'rate_limit', task: 't-0000abcd' });
  assert.deepEqual(selfFact({ kind: 'fallback', where: 'turn', failed: ' a ', using: 'b', reason: 'Not a slug', task: 't-0000abcd', extra: 'x', command: 'rm' }),
    { kind: 'fallback', where: 'turn', failed: 'a', using: 'b', reason: '' }); // a turn has no task; unknown fields go
  assert.equal(selfFact({ kind: 'fallback', where: 'task', task: 'bad id!', failed: 'a', using: 'b' }).task, undefined);
  assert.equal(selfFact({ kind: 'fallback', where: 'turn', failed: 'x'.repeat(500), using: 'b' }).failed.length, 80);
  for (const bad of [null, 'x', {}, { kind: 'verify' }, { kind: 'fallback', where: 'moon', failed: 'a', using: 'b' }, { kind: 'fallback', where: 'turn', failed: '', using: 'b' }, { kind: 'fallback', where: 'turn', failed: 'a', using: '  ' }]) {
    assert.equal(selfFact(bad), null);
  }
});

test('the run record carries the engine\'s self facts only while the switch is on', () => {
  for (const [selfOn, expectSelf] of [[true, true], [false, false], [undefined, false]]) {
    const seen = [];
    withManager({ recordRun: (run) => seen.push(run) }, selfOn, (mgr, warned) => {
      mgr._onRun(RUN);
      assert.equal(seen.length, 1);
      assert.equal('self' in seen[0], expectSelf, String(selfOn));
      if (expectSelf) assert.deepEqual(seen[0].self, { checks: { seen: 1, receipt: 0, asked: 0, missing: 1 }, failKinds: [{ tool: 'Read', kind: 'not_found' }], claimsHeld: 1 });
      // The fields it always had are untouched.
      assert.deepEqual([seen[0].mode, seen[0].status, seen[0].toolCalls, seen[0].toolErrors], ['new', 'completed', 2, 1]);
      assert.deepEqual(warned, []);
    });
  }
  // On, but the engine sent nothing: no `self` part, so the reflection says "not measured".
  const seen = [];
  withManager({ recordRun: (run) => seen.push(run) }, true, (mgr) => {
    const { self: _self, ...plain } = RUN;
    mgr._onRun(plain);
    assert.equal('self' in seen[0], false);
  });
});

test('a self fact reaches onSelfFact only while the switch is on, and never throws into the reader', () => {
  const got = [];
  withManager({}, true, (mgr, warned) => {
    assert.doesNotThrow(() => mgr._onSelfFact(FALLBACK)); // no listener: dropped
    mgr.onSelfFact = (fact) => got.push(fact);
    mgr._onSelfFact(FALLBACK);
    mgr._onSelfFact({ event: 'self_fact', kind: 'something_else' });
    assert.deepEqual(got, [{ kind: 'fallback', where: 'task', failed: 'anthropic', using: 'openrouter', reason: 'rate_limit', task: 't-0000abcd' }]);
    mgr.onSelfFact = () => { throw new Error('boom'); };
    assert.doesNotThrow(() => mgr._onSelfFact(FALLBACK));
    assert.equal(warned.length, 1);
    assert.equal(warned[0].includes('anthropic'), false, 'the fact itself is never logged');
  });
  for (const selfOn of [false, undefined]) {
    const none = [];
    withManager({}, selfOn, (mgr) => {
      mgr.onSelfFact = (fact) => none.push(fact);
      mgr._onSelfFact(FALLBACK);
      assert.deepEqual(none, [], String(selfOn));
    });
  }
});

test('the manager routes the engine\'s "self_fact" line to the reader', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', '..', 'electron', 'services', 'voice-beta-manager.js'), 'utf8');
  assert.match(source, /message\.event === 'self_fact'\) \{\s*\/\/[^\n]*\n\s*if \(this\.child === child\) this\._onSelfFact\(message\);/);
});

test('a task summary names its brain only with self on, and goes out plain once it is off', () => {
  const raw = { id: 't-0000abcd', agent: 'researcher', goal: 'x', status: 'running', brain: '  anthropic  ', steps: [{ text: 'a', status: 'done', check: 'seen' }] };
  const on = taskSummary(raw, { self: true });
  assert.equal(on.brain, 'anthropic');
  assert.equal('brain' in taskSummary({ ...raw, brain: '' }, { self: true }), false);
  assert.equal('brain' in taskSummary({ ...raw, brain: 7 }, { self: true }), false);
  assert.equal(taskSummary({ ...raw, brain: 'b'.repeat(300) }, { self: true }).brain.length, 80);
  for (const off of [taskSummary(raw), taskSummary(raw, { self: false })]) assert.equal('brain' in off, false);
  assert.deepEqual(plainTask(on), taskSummary(raw));
  const brainOnly = taskSummary({ ...raw, steps: [] }, { self: true });
  assert.deepEqual(plainTask(brainOnly), taskSummary({ ...raw, steps: [] }));
});
