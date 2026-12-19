'use strict';
// The voice benchmark's bridge to the app's quick-command matcher (tools/voice-bench/intent.mjs):
// it loads src/renderer/services/quickCommands.ts as it is and turns each line into a route label,
// so command accuracy is always scored with the matcher the app ships. No audio here.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { spawnSync } = require('child_process');
const { pathToFileURL } = require('url');

const ROOT = path.join(__dirname, '..', '..');
const INTENT = path.join(ROOT, 'tools', 'voice-bench', 'intent.mjs');

function routes(lines) {
  const done = spawnSync(process.execPath, [INTENT], { input: JSON.stringify(lines), encoding: 'utf8', cwd: ROOT });
  assert.equal(done.status, 0, done.stderr);
  return JSON.parse(done.stdout);
}

test('labelOf: every kind of quick command, and brain for anything else', async () => {
  const { labelOf } = await import(pathToFileURL(INTENT).href);
  assert.equal(labelOf(null), 'brain');
  assert.equal(labelOf({ kind: 'key', id: 'volume_up', amount: 'few' }), 'quick:key/volume_up');
  assert.equal(labelOf({ kind: 'site', id: 'youtube', name: 'YouTube' }), 'quick:site/youtube');
  assert.equal(labelOf({ kind: 'app', id: 'notepad', name: 'Notepad' }), 'quick:app/notepad');
  assert.equal(labelOf({ kind: 'time' }), 'quick:time');
  assert.equal(labelOf({ kind: 'date' }), 'quick:date');
  assert.equal(labelOf({ kind: 'lock' }), 'quick:lock');
});

test('the app matcher on English, Banglish and Bangla lines, through the command line', () => {
  const got = routes(['Volume up.', 'ভলিউম বাড়াও।', 'Sound টা কমাও।', 'YouTube খোলো।', 'এখন কয়টা বাজে?', 'hey jarvis, what time is it', 'Tell me a story.', '']);
  assert.deepEqual(got, ['quick:key/volume_up', 'quick:key/volume_up', 'quick:key/volume_down', 'quick:site/youtube', 'quick:time', 'quick:time', 'brain', 'brain']);
});

test('a line that is more than the command goes to the brain', () => {
  assert.deepEqual(routes(['Open YouTube and play the latest MKBHD video.']), ['brain']);
});

test('the labels in dataset.json agree with the matcher on the perfect transcripts (quick-command lines)', () => {
  const items = require(path.join(ROOT, 'tools', 'voice-bench', 'dataset.json')).items.filter((i) => i.id.startsWith('qc'));
  assert.ok(items.length >= 20);
  const got = routes(items.map((i) => i.text));
  items.forEach((item, n) => assert.equal(got[n], item.command, `${item.id}: ${item.text}`));
});
