'use strict';
// Owner rule (approval before data upload): the page asks once per account before this PC's local
// notes and to-dos go up. A Yes counts only after a real click or key in the main window
// (services/approval-gesture.js); No and no answer upload nothing.
const test = require('node:test');
const assert = require('node:assert/strict');
const { registerUploadConsent } = require('../../electron/main/ipc/upload-consent-handlers');

function setup({ consent = { answer: null, uploaded: false }, notes = [{ id: 'n1' }], tasks = [], real = true, locked = false, handsAge = null } = {}) {
  const handlers = new Map();
  const ipcMain = { handle: (ch, fn) => handlers.set(ch, fn) };
  const state = { consent, uploads: 0, answers: [], shown: [], forgot: [] };
  const account = {
    uploadConsent: () => state.consent,
    setUploadConsent: (yes) => { state.answers.push(yes); state.consent = { ...state.consent, answer: yes ? 'yes' : 'no' }; return { ok: true, answer: yes ? 'yes' : 'no' }; },
    uploadLocal: async (tables) => { state.uploads += 1; state.tables = tables; return { ok: true, sent: { notes: tables.notes.length } }; },
  };
  const localData = { rows: (name) => (name === 'notes' ? notes : tasks) };
  const gesture = {
    noteShown: (id) => state.shown.push(id),
    forget: (id) => state.forgot.push(id),
    takeApproval: (id) => real && state.shown.includes(id),
    // As approval-gesture.js: a real gesture, then the engine is asked when its screen hands last made input.
    async takeHumanApproval(id, sender, readAge) {
      if (!this.takeApproval(id, sender)) return { ok: false, code: 'no_gesture' };
      let age;
      try { age = await readAge(); } catch { age = undefined; }
      return age === null ? { ok: true } : { ok: false, code: 'synthetic_input' };
    },
  };
  registerUploadConsent({ ipcMain, getAccount: () => account, getLocalData: () => localData, gesture, ...(handsAge === 'missing' ? {} : { syntheticAge: async () => handsAge }), isLocked: () => locked, log: { log() {}, warn() {} } });
  const call = (ch, arg) => handlers.get(ch)({ sender: { id: 1 } }, arg);
  return { call, state, handlers };
}

test('asks only when signed in, not yet answered or uploaded, and there is something to send', async () => {
  const a = setup();
  const ask = await a.call('cloud-account:upload-ask');
  assert.equal(ask.ok, true);
  assert.equal(ask.ask, true);
  assert.equal(ask.notes, 1);
  assert.equal(ask.tasks, 0);
  assert.match(ask.id, /^upload-[0-9a-f]{16}$/);
  assert.deepEqual(a.state.shown, [ask.id]);
  assert.equal(a.state.uploads, 0, 'asking uploads nothing');

  assert.deepEqual(await setup({ consent: null }).call('cloud-account:upload-ask'), { ok: true, ask: false });
  assert.deepEqual(await setup({ consent: { answer: 'no', uploaded: false } }).call('cloud-account:upload-ask'), { ok: true, ask: false });
  assert.deepEqual(await setup({ consent: { answer: null, uploaded: true } }).call('cloud-account:upload-ask'), { ok: true, ask: false });
  assert.deepEqual(await setup({ notes: [], tasks: [] }).call('cloud-account:upload-ask'), { ok: true, ask: false });
  assert.deepEqual(await setup({ locked: true }).call('cloud-account:upload-ask'), { ok: true, ask: false });
});

test('Yes after a real click: remembered, then the upload runs', async () => {
  const a = setup();
  const { id } = await a.call('cloud-account:upload-ask');
  const res = await a.call('cloud-account:upload-answer', { id, yes: true });
  assert.deepEqual(res, { ok: true, answer: 'yes', sent: { notes: 1 } });
  assert.deepEqual(a.state.answers, [true]);
  assert.equal(a.state.uploads, 1);
});

test('Yes without a real gesture (a script) records nothing and uploads nothing', async () => {
  const a = setup({ real: false });
  const { id } = await a.call('cloud-account:upload-ask');
  assert.deepEqual(await a.call('cloud-account:upload-answer', { id, yes: true }), { ok: false, code: 'no_gesture' });
  assert.deepEqual(a.state.answers, []);
  assert.equal(a.state.uploads, 0);
});

test('R5: a Yes the engine\'s screen hands clicked records nothing and uploads nothing', async () => {
  for (const handsAge of [0, 'missing']) { // hands input just now; a caller that cannot say
    const a = setup({ handsAge });
    const { id } = await a.call('cloud-account:upload-ask');
    assert.deepEqual(await a.call('cloud-account:upload-answer', { id, yes: true }), { ok: false, code: 'synthetic_input' });
    assert.deepEqual(a.state.answers, []);
    assert.equal(a.state.uploads, 0);
  }
});

test('No is remembered and uploads nothing; a stale or unknown id is refused', async () => {
  const a = setup();
  assert.deepEqual(await a.call('cloud-account:upload-answer', { id: 'upload-0000000000000000', yes: true }), { ok: false, code: 'bad_request' });
  const { id } = await a.call('cloud-account:upload-ask');
  assert.deepEqual(await a.call('cloud-account:upload-answer', { id, yes: false }), { ok: true, answer: 'no' });
  assert.deepEqual(a.state.answers, [false]);
  assert.equal(a.state.uploads, 0);
  assert.deepEqual(a.state.forgot, [id]);
  assert.deepEqual(await a.call('cloud-account:upload-answer', { id, yes: true }), { ok: false, code: 'bad_request' }, 'one answer per question');
});

test('locked: an answer is refused', async () => {
  const a = setup();
  const { id } = await a.call('cloud-account:upload-ask');
  const b = setup({ locked: true });
  assert.deepEqual(await b.call('cloud-account:upload-answer', { id, yes: true }), { ok: false, code: 'locked' });
  assert.equal(a.state.uploads + b.state.uploads, 0);
});

test('a Yes whose copy failed is tried again when the page next asks, once per run, and never without a Yes', async () => {
  const a = setup({ consent: { answer: 'yes', uploaded: false } });
  assert.deepEqual(await a.call('cloud-account:upload-ask'), { ok: true, ask: false }, 'the question is not shown again');
  await new Promise((r) => setImmediate(r));
  assert.equal(a.state.uploads, 1, 'the copy is tried again');
  assert.equal(a.state.tables.notes.length, 1);
  await a.call('cloud-account:upload-ask');
  await new Promise((r) => setImmediate(r));
  assert.equal(a.state.uploads, 1, 'once per run');

  for (const consent of [{ answer: 'no', uploaded: false }, { answer: null, uploaded: false }, { answer: 'yes', uploaded: true }]) {
    const b = setup({ consent });
    await b.call('cloud-account:upload-ask');
    await new Promise((r) => setImmediate(r));
    assert.equal(b.state.uploads, 0, JSON.stringify(consent));
  }
  const locked = setup({ consent: { answer: 'yes', uploaded: false }, locked: true });
  await locked.call('cloud-account:upload-ask');
  await new Promise((r) => setImmediate(r));
  assert.equal(locked.state.uploads, 0, 'not while locked');
});
