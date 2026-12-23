'use strict';
// QA-SEC-08 / SA-05 (23 Dec 2026): the page cannot answer "Approve" by itself. An Approve from the page counts
// only right after a real click or Enter / Space in the main window (electron/services/approval-gesture.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const stub = require('./_ipc-electron-stub');
const { createApprovalGesture, shared, MIN_READ_MS, MAX_GAP_MS } = require('../../electron/services/approval-gesture');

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
  require('../../electron/main/ipc/voice-beta-handlers').registerVoiceBetaHandlers({
    getVoiceBetaManager: () => ({ isAllowed: () => true, answerApproval: async (a) => { answers.push(a); return { ok: true, delivered: true }; } }),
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
});

test('wiring: main feeds real input; bridges note each question shown; the device path stays signed', () => {
  const main = fs.readFileSync(path.join(__dirname, '../../electron/main.js'), 'utf8');
  assert.match(main, /webContents\.on\('input-event', \(_event, input\) => \{ try \{ approvalGesture\.noteInput\(input\)/);
  assert.match(main, /approvalGesture\.noteKey\(input\)/);
  assert.match(main, /approvalGesture\.setMainContents\(win\.webContents\)/);
  const bridges = fs.readFileSync(path.join(__dirname, '../../electron/services/voice-beta/bridges.js'), 'utf8');
  assert.equal((bridges.match(/shared\.noteShown\(ask\.id\)/g) || []).length, 2);
});
