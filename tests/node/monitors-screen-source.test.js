'use strict';
// Which screen a picture is taken of, and where file dialogs open, when there are several screens.
const test = require('node:test');
const assert = require('node:assert/strict');
const { electronStub } = require('./_ipc-electron-stub');

// The stand-in electron has no dialog; add one that records how it was called.
const calls = [];
electronStub.dialog = {
  showSaveDialog: async (...args) => { calls.push(['save', ...args]); return { canceled: true }; },
  showOpenDialog: async (...args) => { calls.push(['open', ...args]); return { canceled: true, filePaths: [] }; },
};

const { pickScreenSource } = require('../../electron/services/desktop-manager');
const { showOverSender } = require('../../electron/main/ipc/memory-handlers');

// As on the owner's PC: Windows lists the LEFT (second) screen first.
const sources = [
  { id: 'screen:0:0', display_id: '2720137810', name: 'left' },
  { id: 'screen:1:0', display_id: '1931309731', name: 'primary' },
];

test('no screen asked for: the primary screen, even when it is not first in the list', () => {
  assert.equal(pickScreenSource(sources, undefined, '1931309731').name, 'primary');
  assert.equal(pickScreenSource(sources, null, 1931309731).name, 'primary');
});

test('a screen asked for by number wins', () => {
  assert.equal(pickScreenSource(sources, 0, '1931309731').name, 'left');
  assert.equal(pickScreenSource(sources, 1, '1931309731').name, 'primary');
});

test('a number past the list, a wrong type or an unknown primary: still a picture, never a crash', () => {
  assert.equal(pickScreenSource(sources, 7, '1931309731').name, 'primary');
  assert.equal(pickScreenSource(sources, -1, '1931309731').name, 'primary');
  assert.equal(pickScreenSource(sources, 'x', '1931309731').name, 'primary');
  assert.equal(pickScreenSource(sources, undefined, '').name, 'left');
  assert.equal(pickScreenSource(sources, undefined, '999').name, 'left');
  // Some systems give no display_id at all.
  assert.equal(pickScreenSource([{ display_id: '', name: 'only' }], undefined, '1').name, 'only');
  assert.equal(pickScreenSource([], undefined, '1'), undefined);
});

test('memory export / import dialogs belong to the window that asked (so they open on its screen)', async () => {
  const win = { isDestroyed: () => false };
  const sender = { id: 7 };
  electronStub.BrowserWindow.fromWebContents = (wc) => (wc === sender ? win : null);
  await showOverSender({ sender }, 'showSaveDialog', { title: 'Export memory' });
  assert.deepEqual(calls.pop(), ['save', win, { title: 'Export memory' }]);
  await showOverSender({ sender }, 'showOpenDialog', { title: 'Import memory' });
  assert.deepEqual(calls.pop(), ['open', win, { title: 'Import memory' }]);

  // The window is gone, or unknown: the dialog still opens, without a parent.
  await showOverSender({ sender: { id: 8 } }, 'showOpenDialog', { title: 'x' });
  assert.deepEqual(calls.pop(), ['open', { title: 'x' }]);
  win.isDestroyed = () => true;
  await showOverSender({ sender }, 'showSaveDialog', { title: 'y' });
  assert.deepEqual(calls.pop(), ['save', { title: 'y' }]);
  delete electronStub.BrowserWindow.fromWebContents;
  await showOverSender({ sender }, 'showSaveDialog', { title: 'z' });
  assert.deepEqual(calls.pop(), ['save', { title: 'z' }]);
});
