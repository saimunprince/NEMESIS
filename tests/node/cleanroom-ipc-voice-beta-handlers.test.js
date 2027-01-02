'use strict';
// Clean-room stage 1 (docs/cleanroom/ipc-misc.md, "voice-beta:*"): black-box tests of the
// Jarvis Voice (Beta) IPC channels: which channels need the app's access, the People rule on
// saving a key, argument checks and the no-manager reply. Fake ipcMain, fake manager.
// Run: node --test tests/node/cleanroom-ipc-voice-beta-handlers.test.js
const test = require('node:test');
const assert = require('node:assert/strict');

const stub = require('./_ipc-electron-stub');

const { invoke, handlers } = stub;

const NEEDS_ACCESS = {
  'voice-beta:save-config': 'saveConfig',
  'voice-beta:check-provider': 'checkProvider',
  'voice-beta:ollama-models': 'ollamaModels',
  'voice-beta:start': 'start',
  'voice-beta:web-search': 'webSearch',
  'voice-beta:stage-files': 'stageFiles',
  'voice-beta:work-task': 'workTask',
  'voice-beta:work-warm': 'workWarm',
  'voice-beta:visual-run': 'visualRun',
  'voice-beta:world-run': 'worldRun',
  'voice-beta:soul-think': 'soulThink',
};
const ALWAYS_OPEN = {
  'voice-beta:get-config': 'getConfig',
  'voice-beta:status': 'getStatus',
  'voice-beta:hangup': 'hangup',
  'voice-beta:live': 'setLive',
  'voice-beta:work-idle': 'workIdle',
  'voice-beta:work-stop': 'workStop',
  'voice-beta:turn-stop': 'stopPageTurn',   // round 4 (R3-AI-8): an ordinary Stop answers the page turn's app questions with no
  'voice-beta:work-status': 'workStatus',
  'voice-beta:tasks': 'tasksCommand',
  'voice-beta:usage': 'usage',
  'voice-beta:token-use': 'tokenUse',
  'voice-beta:visual-stop': 'visualStop',
  'voice-beta:world-stop': 'worldStop',
  'voice-beta:soul-stop': 'soulStop',
};
// The smallest valid argument for each channel (some channels check their fields).
const ARGS = { 'voice-beta:live': { on: false }, 'voice-beta:stage-files': { files: [] }, 'voice-beta:turn-stop': { phase: 'stop' } };

let allowed = true;
const calls = [];
const mgr = new Proxy({}, {
  get(_t, prop) {
    if (prop === 'isAllowed') return () => allowed;
    if (prop === 'then' || prop === 'configPath') return undefined;
    return (args) => { calls.push([prop, args]); return { ok: true, prop }; };
  },
});
let current = mgr;
require('../../electron/main/ipc/voice-beta-handlers').registerVoiceBetaHandlers({ getVoiceBetaManager: () => current });
const ipcIndex = require('../../electron/main/ipc/index');

test('registers every voice-beta channel', () => {
  const all = [...Object.keys(NEEDS_ACCESS), ...Object.keys(ALWAYS_OPEN), 'voice-beta:approve-answer', 'voice-beta:reminders'];
  for (const ch of all) assert.ok(handlers.has(ch), ch);
  assert.equal([...handlers.keys()].filter((k) => k.startsWith('voice-beta:')).length, all.length);
});

test('no manager: every channel but reminders answers not_ready', async () => {
  current = null;
  try {
    for (const ch of [...Object.keys(NEEDS_ACCESS), ...Object.keys(ALWAYS_OPEN), 'voice-beta:approve-answer']) {
      assert.deepEqual(await invoke(ch, ARGS[ch] || {}), { ok: false, code: 'not_ready', message: 'Voice Beta manager not initialised' }, ch);
    }
  } finally { current = mgr; }
});

test('without the app\'s access the starting / key channels answer no_access and never reach the manager', async () => {
  allowed = false;
  calls.length = 0;
  try {
    for (const ch of Object.keys(NEEDS_ACCESS)) {
      assert.deepEqual(await invoke(ch, ARGS[ch] || {}), { ok: false, code: 'no_access' }, ch);
    }
    assert.equal(calls.length, 0);
  } finally { allowed = true; }
});

test('without the app\'s access the stopping / reading channels still work', async () => {
  allowed = false;
  calls.length = 0;
  try {
    for (const [ch, method] of Object.entries(ALWAYS_OPEN)) {
      assert.deepEqual(await invoke(ch, ARGS[ch] || {}), { ok: true, prop: method }, ch);
    }
    assert.deepEqual(calls.map((c) => c[0]), Object.values(ALWAYS_OPEN));
  } finally { allowed = true; }
});

test('with access every channel reaches its manager method with the same argument object', async () => {
  calls.length = 0;
  for (const [ch, method] of Object.entries(NEEDS_ACCESS)) {
    const args = ARGS[ch] || { note: ch };
    assert.deepEqual(await invoke(ch, args), { ok: true, prop: method }, ch);
    const last = calls.at(-1);
    assert.equal(last[0], method);
    if (!['workWarm'].includes(method)) assert.deepEqual(last[1], args);
  }
});

test('argument checks: a non-object, prototype keys and over-size fields are bad_request', async () => {
  calls.length = 0;
  const cases = [
    ['voice-beta:status', 'x', 'args: not_object'],
    ['voice-beta:hangup', [1], 'args: not_object'],
    ['voice-beta:live', { on: 'yes' }, 'on: not_boolean'],
    ['voice-beta:web-search', { query: 'q'.repeat(4001) }, 'query: too_long'],
    ['voice-beta:check-provider', { provider: 'p'.repeat(41) }, 'provider: too_long'],
    ['voice-beta:ollama-models', { url: 5 }, 'url: not_string'],
    ['voice-beta:stage-files', { files: 'a' }, 'files: not_array'],
    ['voice-beta:stage-files', { files: [{ name: 'a' }] }, 'files[0].data: required'],
    ['voice-beta:start', { character: 'x' }, 'character: not_object'],
    ['voice-beta:work-task', { intent: 'i'.repeat(33) }, 'intent: too_long'],
    ['voice-beta:visual-run', { kind: 'k'.repeat(33) }, 'kind: too_long'],
    ['voice-beta:world-run', { run: 'r'.repeat(65) }, 'run: too_long'],
    ['voice-beta:soul-think', { images: new Array(9).fill('a') }, 'images: too_many'],
  ];
  for (const [ch, args, detail] of cases) {
    assert.deepEqual(await invoke(ch, args), { ok: false, code: 'bad_request', message: `invalid input (${detail})` }, `${ch} ${detail}`);
  }
  assert.equal(calls.length, 0);
});

test('save-config: a save that sets or removes a key asks People\'s rules; other settings do not', async () => {
  const asked = [];
  ipcIndex.setIdentityService({
    answerTool: (q) => { asked.push(q); return { mode: 'enforce', effect: 'deny', reason: 'role_denies' }; },
  });
  calls.length = 0;
  try {
    const refused = await invoke('voice-beta:save-config', { keys: { gemini: 'AIza-new' } });
    assert.equal(refused.ok, false);
    assert.equal(refused.code, 'not_allowed');
    assert.equal(typeof refused.message, 'string');
    assert.equal(asked.length, 1);
    assert.equal(asked[0].action, 'credentials');
    assert.equal(asked[0].tool, 'voice-beta:save-config');
    // Removing a key ('' ) asks too.
    assert.equal((await invoke('voice-beta:save-config', { keys: { gemini: '' } })).code, 'not_allowed');
    assert.equal(calls.length, 0);
    // Not a key: the rules are not asked here.
    assert.deepEqual(await invoke('voice-beta:save-config', { voice: 'nova', keys: { gemini: null } }), { ok: true, prop: 'saveConfig' });
    assert.equal(asked.length, 2);
  } finally { ipcIndex.setIdentityService(null); }
  // People off / no service: the key save goes through.
  assert.deepEqual(await invoke('voice-beta:save-config', { keys: { gemini: 'AIza' } }), { ok: true, prop: 'saveConfig' });
});

test('approve-answer: a Deny is forwarded as No; a malformed answer is bad_request', async () => {
  const answers = [];
  current = { isAllowed: () => true, answerApproval: (a) => { answers.push(a); return { ok: true }; } };
  try {
    assert.deepEqual(await invoke('voice-beta:approve-answer', { id: 12, approved: 'yes' }), { ok: true });
    assert.deepEqual(answers.pop(), { id: '12', approved: false });
    const r = await invoke('voice-beta:approve-answer', 'approve');
    assert.equal(r.code, 'bad_request');
    // An Approve with no real click or key press is answered as No and flagged.
    const no = await invoke('voice-beta:approve-answer', { id: 'f'.repeat(32), approved: true });
    assert.equal(no.ok, false);
    assert.equal(no.code, 'no_gesture');
    assert.deepEqual(answers.pop(), { id: 'f'.repeat(32), approved: false });
  } finally { current = mgr; }
});
