'use strict';
// HS-06 (23 Dec 2026): with People enforced, the quick command that opens a terminal (cmd, PowerShell,
// "terminal kholo") opens at once only for the Owner; any other member gets the approval banner first;
// a guest is refused. People off or in its log stage: nothing changes.
const test = require('node:test');
const assert = require('node:assert/strict');

const { createQuickGate, opensTerminal } = require('../../electron/services/voice-beta/identity-quick');

const TERMINAL = { action: 'open_app', id: 'terminal' };

function service({ stage = { enabled: true, mode: 'enforce' }, who = 'p1', role = 'family', allow = true } = {}) {
  return {
    gateState: () => stage,
    answerTool: () => (allow ? { effect: 'allow', mode: stage.mode, reason: '', who } : { effect: 'deny', mode: stage.mode, reason: 'not_recognized', who: '' }),
    roleOf: (id) => (id === who ? role : ''),
  };
}

function asker(answer) {
  const asked = [];
  return { asked, askUser: async (q) => { asked.push(q); return answer; } };
}

test('only open_app terminal counts as a terminal', () => {
  assert.equal(opensTerminal(TERMINAL), true);
  assert.equal(opensTerminal({ action: 'open_app', id: 'notepad' }), false);
  assert.equal(opensTerminal({ action: 'open_site', id: 'terminal' }), false);
  assert.equal(opensTerminal(null), false);
});

test('the Owner opens a terminal with no question', async () => {
  const a = asker(false);
  const gate = createQuickGate({ getService: () => service({ role: 'owner' }), askUser: a.askUser });
  assert.deepEqual(await gate.check(TERMINAL), { ok: true });
  assert.equal(a.asked.length, 0);
});

test('other members are asked on the banner: yes opens it, no or no answer refuses', async () => {
  for (const role of ['admin', 'trusted', 'family', 'custom']) {
    const yes = asker(true);
    assert.deepEqual(await createQuickGate({ getService: () => service({ role }), askUser: yes.askUser }).check(TERMINAL), { ok: true }, role);
    assert.equal(yes.asked.length, 1);
    assert.match(yes.asked[0].summary, /terminal/i);
    const no = asker(false);
    assert.deepEqual(await createQuickGate({ getService: () => service({ role }), askUser: no.askUser }).check(TERMINAL), { ok: false, code: 'declined' }, role);
  }
  // No banner to ask on: refused.
  assert.deepEqual(await createQuickGate({ getService: () => service({ role: 'family' }) }).check(TERMINAL), { ok: false, code: 'confirm_needed' });
});

test('a guest is refused and never asked', async () => {
  const a = asker(true);
  const refused = await createQuickGate({ getService: () => service({ allow: false }), askUser: a.askUser }).check(TERMINAL);
  assert.equal(refused.ok, false);
  assert.equal(a.asked.length, 0);
  // Rules allowed everyday but nobody is known by role (a removed profile): refused too.
  const gone = await createQuickGate({ getService: () => service({ role: '' }), askUser: a.askUser }).check(TERMINAL);
  assert.equal(gone.ok, false);
  assert.equal(a.asked.length, 0);
});

test('People off or in the log stage: a terminal opens as before; other quick commands are unchanged', async () => {
  const a = asker(false);
  assert.deepEqual(await createQuickGate({ getService: () => service({ stage: { enabled: false, mode: 'log' } }), askUser: a.askUser }).check(TERMINAL), { ok: true });
  assert.deepEqual(await createQuickGate({ getService: () => service({ stage: { enabled: true, mode: 'log' }, role: 'family' }), askUser: a.askUser }).check(TERMINAL), { ok: true });
  assert.deepEqual(await createQuickGate({ getService: () => service({ role: 'family' }), askUser: a.askUser }).check({ action: 'open_app', id: 'notepad' }), { ok: true });
  assert.equal(a.asked.length, 0);
});
