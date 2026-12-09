'use strict';
// The proactive:* channels: state shape, refusals while locked, bad input.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { registerProactive } = require('../../electron/main/ipc/proactive-handlers');

function harness() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'proactive-ipc-'));
  const handlers = new Map();
  const ipcMain = { handle: (ch, fn) => handlers.set(ch, fn) };
  let locked = false;
  let hush = null;
  const center = {
    notify: () => ({ ok: true }),
    isQuiet: () => Boolean(hush),
    hush: ({ hours }) => { hush = { hours: hours || 6 }; return { ok: true, hours: hush.hours }; },
    unhush: () => { hush = null; return { ok: true }; },
    quietState: () => ({ quiet: Boolean(hush), hush: hush ? { until: 1, reason: '', leftMs: 1 } : null, text: hush ? 'quiet' : 'not quiet' }),
  };
  let gate = null;
  const memory = { setEventFollowUpsGate: (fn) => { gate = fn; }, dueEventFollowUp: () => null, markFollowUpAsked: () => true };
  const p = registerProactive({ userDataDir: dir, getNotifyCenter: () => center, getMemory: () => memory, isLocked: () => locked, ipcMain, log: { log() {}, warn() {} } });
  const call = (ch, arg) => handlers.get(ch)({}, arg);
  return { p, handlers, call, lock: (v) => { locked = v; }, gate: () => gate, cleanup: () => { p.stop(); fs.rmSync(dir, { recursive: true, force: true }); } };
}

test('registers the five channels and reports state', async (t) => {
  const h = harness();
  t.after(h.cleanup);
  assert.deepEqual([...h.handlers.keys()].sort(), ['proactive:allow', 'proactive:dismiss', 'proactive:follow-ups', 'proactive:quiet', 'proactive:state']);
  const s = await h.call('proactive:state');
  assert.equal(s.ok, true);
  assert.equal(s.quiet.quiet, false);
  assert.deepEqual(s.silenced, []);
  assert.deepEqual(s.followUps, { enabled: true });
  assert.equal(s.factors.awareness, 1);
  assert.equal(h.gate()(), true); // the memory digest picks up events while follow-ups are on
});

test('quiet on and off; dismiss three times silences; allow again; follow-ups switch', async (t) => {
  const h = harness();
  t.after(h.cleanup);
  assert.equal((await h.call('proactive:quiet', { hours: 2 })).quiet.quiet, true);
  assert.equal((await h.call('proactive:quiet', { off: true })).quiet.quiet, false);
  for (let i = 0; i < 3; i++) await h.call('proactive:dismiss', { kind: 'awareness:break' });
  const s = await h.call('proactive:state');
  assert.equal(s.silenced[0].kind, 'awareness:break');
  assert.equal((await h.call('proactive:allow', { kind: 'awareness:break' })).ok, true);
  assert.deepEqual((await h.call('proactive:state')).silenced, []);
  const off = await h.call('proactive:follow-ups', { enabled: false });
  assert.deepEqual(off.settings, { enabled: false });
  assert.equal(h.gate()(), false);
});

test('every change is refused while locked; bad input is refused', async (t) => {
  const h = harness();
  t.after(h.cleanup);
  h.lock(true);
  for (const [ch, arg] of [['proactive:quiet', {}], ['proactive:dismiss', { kind: 'clipboard' }], ['proactive:allow', { kind: 'clipboard' }], ['proactive:follow-ups', { enabled: false }]]) {
    assert.equal((await h.call(ch, arg)).code, 'locked', ch);
  }
  h.lock(false);
  assert.equal((await h.call('proactive:dismiss', { kind: 'Bad Kind!' })).code, 'bad_request');
  assert.equal((await h.call('proactive:quiet', { hours: 99 })).code, 'bad_request');
  assert.equal((await h.call('proactive:follow-ups', { enabled: 'yes' })).code, 'bad_request');
});
