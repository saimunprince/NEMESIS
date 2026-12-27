'use strict';
// QA-SEC-08 / SA-05 (23 Dec 2026): the page cannot answer "Approve" by itself. An Approve from the page counts
// only right after a real click or Enter / Space in the main window (electron/services/approval-gesture.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const stub = require('./_ipc-electron-stub');
const { createApprovalGesture, shared, MIN_READ_MS, MAX_GAP_MS, SYNTH_QUIET_MS } = require('../../electron/services/approval-gesture');

const ID = 'a'.repeat(32);
const ID2 = 'b'.repeat(32);

function clock(start = 1_000_000) {
  let t = start;
  return { now: () => t, add: (ms) => { t += ms; } };
}

test('no gesture at all: the page cannot approve', () => {
  const c = clock();
  const g = createApprovalGesture({ now: c.now });
  g.noteShown(ID);
  c.add(1000);
  assert.equal(g.takeApproval(ID, { id: 1 }), false);
});

test('a real left click after reading approves once; the same click cannot approve a second question', () => {
  const c = clock();
  const g = createApprovalGesture({ now: c.now });
  g.setMainContents({ id: 1 });
  g.noteShown(ID);
  g.noteShown(ID2);
  c.add(MIN_READ_MS + 200);
  g.noteInput({ type: 'mouseDown', button: 'left' });
  g.noteInput({ type: 'mouseUp', button: 'left' });
  c.add(20);
  assert.equal(g.takeApproval(ID, { id: 1 }), true);
  assert.equal(g.takeApproval(ID, { id: 1 }), false, 'an id is good once');
  assert.equal(g.takeApproval(ID2, { id: 1 }), false, 'one gesture, one approval');
});

test('a click on its way when the banner came, a right click, a stale click or another key does not count', () => {
  const c = clock();
  const g = createApprovalGesture({ now: c.now });
  g.noteShown(ID);
  c.add(100);
  g.noteInput({ type: 'mouseUp', button: 'left' }); // within MIN_READ_MS of the banner
  assert.equal(g.takeApproval(ID, null), false);
  c.add(MIN_READ_MS);
  g.noteInput({ type: 'mouseUp', button: 'right' });
  g.noteInput({ type: 'mouseMove' });
  g.noteKey({ type: 'keyDown', key: 'a', code: 'KeyA' });
  assert.equal(g.takeApproval(ID, null), false);
  g.noteInput({ type: 'mouseUp', button: 'left' });
  c.add(MAX_GAP_MS + 1);
  assert.equal(g.takeApproval(ID, null), false, 'too old');
});

test('Enter or Space from the real keyboard counts (owner rule: Enter/Space on the button)', () => {
  for (const key of [{ key: 'Enter', code: 'Enter' }, { key: ' ', code: 'Space' }]) {
    const c = clock();
    const g = createApprovalGesture({ now: c.now });
    g.noteShown(ID);
    c.add(MIN_READ_MS + 10);
    g.noteKey({ type: 'keyDown', ...key });
    assert.equal(g.takeApproval(ID, null), true, key.code);
  }
});

test('only the main window\'s page may answer', () => {
  const c = clock();
  const g = createApprovalGesture({ now: c.now });
  g.setMainContents({ id: 7 });
  g.noteShown(ID);
  c.add(MIN_READ_MS + 10);
  g.noteInput({ type: 'mouseUp', button: 'left' });
  assert.equal(g.takeApproval(ID, { id: 8 }), false);
  assert.equal(g.takeApproval(ID, undefined), false);
  assert.equal(g.takeApproval(ID, { id: 7 }), true);
});

test('IPC: an Approve with no gesture is answered as No; Deny goes through; a real click approves', async () => {
  const answers = [];
  let handsAge = () => null; // no engine, or its hands never used
  require('../../electron/main/ipc/voice-beta-handlers').registerVoiceBetaHandlers({
    getVoiceBetaManager: () => ({ isAllowed: () => true, syntheticInputAge: async () => handsAge(), answerApproval: async (a) => { answers.push(a); return { ok: true, delivered: true }; } }),
  });
  shared.setMainContents(null);
  shared.noteShown(ID);
  const refused = await stub.invoke('voice-beta:approve-answer', { id: ID, approved: true });
  assert.equal(refused.ok, false);
  assert.equal(refused.code, 'no_gesture');
  assert.deepEqual(answers.pop(), { id: ID, approved: false });
  assert.deepEqual(await stub.invoke('voice-beta:approve-answer', { id: ID2, approved: false }), { ok: true, delivered: true });
  assert.deepEqual(answers.pop(), { id: ID2, approved: false });
  // A real click well after the question was shown.
  const id3 = 'c'.repeat(32);
  shared.noteShown(id3);
  await new Promise((r) => setTimeout(r, MIN_READ_MS + 50));
  shared.noteInput({ type: 'mouseUp', button: 'left' });
  assert.deepEqual(await stub.invoke('voice-beta:approve-answer', { id: id3, approved: true }), { ok: true, delivered: true });
  assert.deepEqual(answers.pop(), { id: id3, approved: true });

  // R5, the attack: the engine's screen hands click Approve. Main sees a real click, the engine says its
  // hands sent input just now: answered as No, and the same click is spent.
  const id4 = 'd'.repeat(32);
  shared.noteShown(id4);
  await new Promise((r) => setTimeout(r, MIN_READ_MS + 50));
  shared.noteInput({ type: 'mouseDown', button: 'left' });
  shared.noteInput({ type: 'mouseUp', button: 'left' });
  handsAge = () => 15;
  const faked = await stub.invoke('voice-beta:approve-answer', { id: id4, approved: true });
  assert.equal(faked.ok, false);
  assert.equal(faked.code, 'synthetic_input');
  assert.deepEqual(answers.pop(), { id: id4, approved: false });
  // A running engine that does not say: refused too.
  const id5 = 'e'.repeat(32);
  shared.noteShown(id5);
  await new Promise((r) => setTimeout(r, MIN_READ_MS + 50));
  shared.noteKey({ type: 'keyDown', key: 'Enter', code: 'Enter' });
  handsAge = () => { throw new Error('engine_unreachable'); };
  assert.equal((await stub.invoke('voice-beta:approve-answer', { id: id5, approved: true })).code, 'synthetic_input');
  assert.deepEqual(answers.pop(), { id: id5, approved: false });
});

test('R5: a gesture counts only when the screen hands were quiet before it', async () => {
  const run = async (age, { sinceGesture = 20 } = {}) => {
    const c = clock();
    const g = createApprovalGesture({ now: c.now });
    g.noteShown(ID);
    c.add(MIN_READ_MS + 100);
    g.noteInput({ type: 'mouseUp', button: 'left' });
    c.add(sinceGesture);
    const read = typeof age === 'function' ? age : async () => age;
    return { answer: await g.takeHumanApproval(ID, null, read), g };
  };
  // The person's own click: no engine (null), or hands that were last used long ago.
  assert.deepEqual((await run(null)).answer, { ok: true });
  assert.deepEqual((await run(60_000)).answer, { ok: true });
  assert.deepEqual((await run(SYNTH_QUIET_MS + 20)).answer, { ok: true }, 'quiet for exactly the margin before the gesture');
  // The hands' click: input at the gesture, just before it, or after it (still working).
  for (const age of [0, 5, 20, 21, SYNTH_QUIET_MS + 19]) assert.deepEqual((await run(age)).answer, { ok: false, code: 'synthetic_input' }, String(age));
  // The older the gesture, the longer the hands must have been quiet: a late answer cannot hide them.
  assert.deepEqual((await run(SYNTH_QUIET_MS + 500, { sinceGesture: 1000 })).answer, { ok: false, code: 'synthetic_input' });
  assert.deepEqual((await run(SYNTH_QUIET_MS + 1000, { sinceGesture: 1000 })).answer, { ok: true });
  // No answer, an error or nonsense from the engine: refused.
  for (const bad of [undefined, 'never', NaN, -1, Infinity, {}, true, async () => { throw new Error('down'); }, () => { throw new Error('sync'); }]) {
    assert.deepEqual((await run(bad)).answer, { ok: false, code: 'synthetic_input' }, String(bad));
  }
  assert.deepEqual((await run(undefined)).answer.ok, false);
  const c = clock();
  const none = createApprovalGesture({ now: c.now });
  none.noteShown(ID);
  assert.deepEqual(await none.takeHumanApproval(ID, null), { ok: false, code: 'no_gesture' });

  // The refused gesture is spent: asking again with the same click, even with a quiet answer, is no.
  const { g } = await run(0);
  g.noteShown(ID2);
  assert.deepEqual(await g.takeHumanApproval(ID2, null, async () => null), { ok: false, code: 'no_gesture' });
  // The engine is asked only after a real gesture was found.
  let asked = 0;
  const idle = createApprovalGesture({ now: clock().now });
  idle.noteShown(ID);
  await idle.takeHumanApproval(ID, null, async () => { asked += 1; return null; });
  assert.equal(asked, 0);
});

test('wiring: main feeds real input; bridges note each question shown; the device path stays signed', () => {
  const main = fs.readFileSync(path.join(__dirname, '../../electron/main.js'), 'utf8');
  assert.match(main, /webContents\.on\('input-event', \(_event, input\) => \{ try \{ approvalGesture\.noteInput\(input\)/);
  assert.match(main, /approvalGesture\.noteKey\(input\)/);
  assert.match(main, /approvalGesture\.setMainContents\(win\.webContents\)/);
  const bridges = fs.readFileSync(path.join(__dirname, '../../electron/services/voice-beta/bridges.js'), 'utf8');
  assert.equal((bridges.match(/shared\.noteShown\(ask\.id\)/g) || []).length, 2);
  // R5: every page Approve goes through takeHumanApproval; nothing takes a gesture without asking the engine.
  const handlers = fs.readFileSync(path.join(__dirname, '../../electron/main/ipc/voice-beta-handlers.js'), 'utf8');
  const upload = fs.readFileSync(path.join(__dirname, '../../electron/main/ipc/upload-consent-handlers.js'), 'utf8');
  assert.match(handlers, /shared\.takeHumanApproval\(id, event\?\.sender, \(\) => mgr\.syntheticInputAge\(\)\)/);
  assert.match(upload, /gesture\.takeHumanApproval\(id, event && event\.sender, syntheticAge\)/);
  assert.match(main, /syntheticAge: \(\) => \(services\.voiceBeta \? services\.voiceBeta\.syntheticInputAge\(\) : null\)/);
  for (const [name, text] of [['voice-beta-handlers', handlers], ['upload-consent-handlers', upload], ['main', main], ['bridges', bridges]]) {
    assert.doesNotMatch(text, /\.takeApproval\(/, name);
  }
});
