'use strict';
// Item 9 (interface QA, 29 Dec 2026): after the offline speech pack finishes downloading, the wake
// listener starts by itself and the page is told, so the Settings line does not stay on "not
// listening yet" until Settings is opened again. electron/main.js, read as source (no Electron).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..', '..');
const src = fs.readFileSync(path.join(root, 'electron', 'main.js'), 'utf8').replace(/\r\n/g, '\n');

/** announceWake, compiled from its own source over fakes. */
function announcer({ status, win }) {
  const m = /function announceWake\(\) \{[\s\S]*?\n\}/.exec(src);
  assert.ok(m, 'announceWake found');
  // eslint-disable-next-line no-new-func
  return new Function('wakeStatus', 'mainWindow', `${m[0]}; return announceWake;`)(() => status, win);
}

test('announceWake: the page gets whether the wake word is on, listening, and why not', () => {
  const sent = [];
  const win = { isDestroyed: () => false, webContents: { send: (channel, payload) => sent.push([channel, payload]) } };
  announcer({ status: { enabled: true, running: true, restarting: false, gaveUp: null, localOnlyPaused: false, paused: null }, win })();
  announcer({ status: { enabled: true, running: false, restarting: false, gaveUp: { at: 1, reason: 'microphone', tries: 3 }, localOnlyPaused: false, paused: 'no_pack' }, win })();
  assert.deepEqual(sent, [
    ['wake-word:state', { enabled: true, running: true, paused: null }],
    ['wake-word:state', { enabled: true, running: false, paused: 'no_pack' }],
  ], 'three plain fields: nothing else about the listener leaves main');
  // No window, a closed window, a send that throws: never an error.
  announcer({ status: { enabled: true }, win: null })();
  announcer({ status: { enabled: true }, win: { isDestroyed: () => true, webContents: { send: () => { throw new Error('gone'); } } } })();
  announcer({ status: { enabled: true }, win: { isDestroyed: () => false, webContents: { send: () => { throw new Error('gone'); } } } })();
});

test('the pack installed or removed: the listener starts (never in safe mode or while quitting) and the page is told', () => {
  const block = /onInstalled: \(id\) => \{[\s\S]*?\n {6}\},/.exec(src)?.[0] || '';
  assert.match(block, /if \(id === 'offline-speech'\) \{ try \{ if \(wakeSettings\(\)\.enabled && !safeMode && !quitting\) startWakeWord\(\); \} catch \{[^}]*\} announceWake\(\); \}/);
});

test('Local-only switched: the restarted (or now paused) listener is announced too', () => {
  const block = /require\('\.\/services\/local-only'\)\.onChange\(\(\) => \{[\s\S]*?\n {2}\}\);/.exec(src)?.[0] || '';
  assert.match(block, /\{ wake\.restarts = 0; startWakeWord\(\); \} else return;\n[^\n]*\n\s+announceWake\(\);/);
});

test('the event is on the preload list, typed for the page, and in the channel register', () => {
  const preload = fs.readFileSync(path.join(root, 'electron', 'preload.js'), 'utf8');
  assert.match(preload, /"wake-word:state"/);
  assert.match(fs.readFileSync(path.join(root, 'src', 'renderer', 'types', 'ipc.ts'), 'utf8'), /'wake-word:state': \{ enabled: boolean; running: boolean; paused: 'no_pack' \| 'local_only' \| 'runtime' \| null \};/);
  assert.match(fs.readFileSync(path.join(root, 'docs', 'IPC_CHANNELS.md'), 'utf8'), /`wake-word:state`/);
});
