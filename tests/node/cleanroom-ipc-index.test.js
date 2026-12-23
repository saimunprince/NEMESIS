'use strict';
// Clean-room stage 1 (docs/cleanroom/ipc-misc.md, "IPC registry"): black-box tests of the domain
// handler registry: which channels it registers, the late-bound services (getters / setters),
// each person's own memory when People's memory scope is set, and the People / preload lists
// these channels must stay on.
// Run: node --test tests/node/cleanroom-ipc-index.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const stub = require('./_ipc-electron-stub');

const { invoke, electronStub, handlers } = stub;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jv-cr-index-'));
electronStub.app.getPath = () => tmp;
electronStub.dialog = {};
electronStub.Notification = class { show() {} };
electronStub.clipboard = { readText: async () => '', read: async () => [], writeText: async () => {}, write: async () => {} };
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const ipc = require('../../electron/main/ipc/index');

const ROOT = path.join(__dirname, '..', '..');
const OUR_CHANNELS = [
  'awareness:configure', 'awareness:log', 'awareness:screenshot', 'awareness:snapshot',
  'clipboard-read', 'clipboard-write', 'pick-and-read-files', 'send-notification', 'visual-hub-capture', 'visual-hub-capture-page',
  'facelock:change-pin', 'facelock:disable', 'facelock:enroll', 'facelock:lock-now', 'facelock:status', 'facelock:verify-face', 'facelock:verify-pin',
  'file-memory:delete', 'file-memory:list', 'file-memory:open-folder', 'file-memory:read', 'file-memory:save',
  'memory:backup', 'memory:conversations', 'memory:detail', 'memory:embed-model', 'memory:embed-reindex', 'memory:export',
  'memory:follow-up', 'memory:forget', 'memory:forget-query', 'memory:import', 'memory:intention-resolve', 'memory:intentions',
  'memory:list', 'memory:pin', 'memory:recall', 'memory:remember', 'memory:review-approve', 'memory:review-dismiss',
  'memory:review-drafts', 'memory:set-digest-cap', 'memory:set-option', 'memory:set-paused', 'memory:set-review',
  'memory:status', 'memory:update',
  'skills-delete', 'skills-get-all', 'skills-install', 'skills-install-enable', 'skills-install-preview', 'skills-install-status',
  'skills-load-content', 'skills-open-folder', 'skills-save', 'skills-toggle', 'skills-undo',
  'visual-memory:face-enroll', 'visual-memory:face-forget', 'visual-memory:face-identify', 'visual-memory:face-photo',
  'visual-memory:face-rename', 'visual-memory:face-status', 'visual-memory:forget', 'visual-memory:open', 'visual-memory:photos',
  'visual-memory:save', 'visual-memory:thumb',
  'voice-beta:approve-answer', 'voice-beta:check-provider', 'voice-beta:get-config', 'voice-beta:hangup', 'voice-beta:live',
  'voice-beta:ollama-models', 'voice-beta:reminders', 'voice-beta:save-config', 'voice-beta:soul-stop', 'voice-beta:soul-think',
  'voice-beta:stage-files', 'voice-beta:start', 'voice-beta:status', 'voice-beta:tasks', 'voice-beta:token-use', 'voice-beta:usage',
  'voice-beta:visual-run', 'voice-beta:visual-stop', 'voice-beta:web-search', 'voice-beta:work-idle', 'voice-beta:work-status',
  'voice-beta:work-stop', 'voice-beta:work-task', 'voice-beta:work-warm', 'voice-beta:world-run', 'voice-beta:world-stop',
  'weather:get', 'world-feed:get', 'world-feed:open',
];

test('registerDomainHandlers registers every channel of the group (handlers exist before any service)', () => {
  ipc.registerDomainHandlers();
  for (const ch of OUR_CHANNELS) assert.ok(handlers.has(ch), ch);
  assert.equal(OUR_CHANNELS.length, 98);
  // People's own channels are registered by the same call.
  assert.ok([...handlers.keys()].some((k) => k.startsWith('identity:')));
});

test('every channel of the group is on the preload allowlist', () => {
  const preload = fs.readFileSync(path.join(ROOT, 'electron', 'preload.js'), 'utf8');
  const allowed = new Set([...preload.matchAll(/^\s+'([a-zA-Z0-9:_-]+)',$/gm)].map((m) => m[1]));
  for (const ch of OUR_CHANNELS) assert.ok(allowed.has(ch), ch);
});

test('before main sets the services every domain answers "not ready" in its own shape', async () => {
  assert.deepEqual(await invoke('memory:status'), { ok: false, enabled: false, reason: 'not_initialised' });
  assert.deepEqual(await invoke('file-memory:list'), { ok: false, enabled: false, reason: 'not_initialised' });
  assert.deepEqual(await invoke('visual-memory:photos'), { ok: false, reason: 'not_initialised' });
  assert.deepEqual(await invoke('awareness:snapshot'), { ok: false, error: 'Awareness manager not initialised' });
  assert.deepEqual(await invoke('facelock:status'), { supported: false, enabled: false, locked: false });
  assert.deepEqual(await invoke('facelock:lock-now'), { ok: false, reason: 'unavailable' });
  assert.equal((await invoke('voice-beta:status')).code, 'not_ready');
});

test('setters and getters hand back what was set', () => {
  const pairs = [
    ['setMainWindow', 'getMainWindow'], ['setAwarenessManager', 'getAwarenessManager'], ['setMemoryService', 'getMemoryService'],
    ['setFaceLockManager', 'getFaceLockManager'], ['setVoiceBetaManager', 'getVoiceBetaManager'],
    ['setFileMemoryService', 'getFileMemoryService'], ['setVisualMemoryService', 'getVisualMemoryService'],
    ['setIdentityService', 'getIdentityService'],
  ];
  for (const [set, get] of pairs) {
    const thing = { name: set };
    ipc[set](thing);
    assert.equal(ipc[get](), thing, get);
    ipc[set](null);
    assert.equal(ipc[get](), null, get);
  }
  assert.equal(typeof ipc.setMemoryScope, 'function');
});

test('a service set later is used by the handlers registered earlier', async () => {
  ipc.setAwarenessManager({ snapshot: () => ({ ok: true, late: true }) });
  try { assert.deepEqual(await invoke('awareness:snapshot'), { ok: true, late: true }); } finally { ipc.setAwarenessManager(null); }
});

test('People\'s memory scope: memory and file memory go to the person\'s own services; visual memory does not', async () => {
  const own = { status: () => ({ ok: true, who: 'app' }), on() {} };
  const ownFiles = { list: () => ({ ok: true, who: 'app-files' }) };
  const personal = { status: () => ({ ok: true, who: 'person' }), on() {} };
  const personalFiles = { list: () => ({ ok: true, who: 'person-files' }) };
  const visual = { listPhotos: () => ({ ok: true, who: 'visual' }) };
  ipc.setMemoryService(own);
  ipc.setFileMemoryService(ownFiles);
  ipc.setVisualMemoryService(visual);
  try {
    assert.equal((await invoke('memory:status')).who, 'app');
    assert.equal((await invoke('file-memory:list')).who, 'app-files');
    ipc.setMemoryScope({ memory: () => personal, fileMemory: () => personalFiles });
    assert.equal((await invoke('memory:status')).who, 'person');
    assert.equal((await invoke('file-memory:list')).who, 'person-files');
    assert.equal((await invoke('visual-memory:photos')).who, 'visual');
    // The getters for main.js still give the app's own services.
    assert.equal(ipc.getMemoryService(), own);
    assert.equal(ipc.getFileMemoryService(), ownFiles);
    ipc.setMemoryScope(undefined);
    assert.equal((await invoke('memory:status')).who, 'app');
  } finally {
    ipc.setMemoryScope(null);
    ipc.setMemoryService(null);
    ipc.setFileMemoryService(null);
    ipc.setVisualMemoryService(null);
  }
});

test('People rules (asked for every request in main\'s IPC gate) still cover this group\'s settings channels', () => {
  const rules = require('../../electron/services/identity/channel-rules');
  const covered = ['voice-beta:save-config', 'memory:set-option', 'memory:set-paused', 'memory:set-review', 'memory:set-digest-cap',
    'skills-toggle', 'skills-install-enable', 'skills-delete', 'skills-save', 'awareness:configure'];
  for (const ch of covered) assert.equal(rules.actionFor(ch), 'personal_accounts', ch);
  // A guest may still talk and read: these ask nothing there.
  for (const ch of ['voice-beta:get-config', 'voice-beta:start', 'memory:status', 'weather:get', 'facelock:verify-pin']) {
    assert.equal(rules.actionFor(ch), '', ch);
  }
});
