'use strict';
// Jarvis working its own interface: the Approve question for important controls.
// Run: node --test tests/node/app-control-handlers.test.js

const test = require('node:test');
const assert = require('node:assert/strict');
const { invoke } = require('./_ipc-electron-stub');
const { registerAppControl, question } = require('../../electron/main/ipc/app-control-handlers');

// One registration for the whole file (a channel takes one handler); each test sets the answers.
const state = { answer: true, locked: false, asked: [], logged: [] };
registerAppControl({
  isLocked: () => state.locked,
  askUser: async (q) => { state.asked.push(q); if (state.answer instanceof Error) throw state.answer; return state.answer; },
  onSecurity: (kind, fields) => state.logged.push({ kind, ...fields }),
});
function setup({ answer = true, isLocked = () => false } = {}) {
  Object.assign(state, { answer, locked: isLocked(), asked: [], logged: [] });
  return state;
}

test('the question names the control, the value and the place', () => {
  const q = question({ action: 'set', label: 'Ask before risky actions', where: 'Settings → Safety', value: 'off' });
  assert.equal(q.summary, 'Jarvis wants to change “Ask before risky actions” to “off” in Settings → Safety.');
  assert.equal(question({ action: 'press', label: 'Delete all', where: '' }).summary, 'Jarvis wants to press “Delete all”.');
});

test('Approve lets it through, and the answer goes to the security log', async () => {
  const st = setup({ answer: true }); const asked = st.asked; const logged = st.logged;
  const res = await invoke('app-control:ask', { action: 'press', label: 'Sign out', where: 'Settings → Account' });
  assert.deepEqual(res, { ok: true, approved: true });
  assert.equal(asked.length, 1);
  assert.match(asked[0].summary, /press “Sign out” in Settings → Account/);
  assert.equal(asked[0].timeoutSecs, 40);
  assert.deepEqual(logged, [{ kind: 'app_control', action: 'press', label: 'Sign out', where: 'Settings → Account', approved: true }]);
});

test('Deny, no answer and a failing banner all count as not approved', async () => {
  setup({ answer: false });
  assert.deepEqual(await invoke('app-control:ask', { action: 'press', label: 'Delete' }), { ok: true, approved: false });
  setup({ answer: null });
  assert.deepEqual(await invoke('app-control:ask', { action: 'press', label: 'Delete' }), { ok: true, approved: false });
  setup({ answer: new Error('no window') });
  assert.deepEqual(await invoke('app-control:ask', { action: 'press', label: 'Delete' }), { ok: true, approved: false });
});

test('a locked app is never asked: the answer is no', async () => {
  const { asked } = setup({ answer: true, isLocked: () => true });
  assert.deepEqual(await invoke('app-control:ask', { action: 'set', label: 'Face Lock', value: 'off' }), { ok: true, approved: false });
  assert.equal(asked.length, 0);
});

test('bad arguments are refused without a question', async () => {
  const { asked } = setup();
  assert.equal((await invoke('app-control:ask', { action: 'erase', label: 'x' })).code, 'bad_request');
  assert.equal((await invoke('app-control:ask', { action: 'press' })).code, 'bad_request');
  assert.equal((await invoke('app-control:ask', 'press')).code, 'bad_request');
  assert.equal(asked.length, 0);
});
