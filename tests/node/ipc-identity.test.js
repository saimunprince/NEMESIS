'use strict';
// identity:* (electron/main/ipc/identity-handlers.js): main window only for everything that
// changes or proves something, and every payload is shape-checked before the service sees it.
const test = require('node:test');
const assert = require('node:assert');

const { invoke } = require('./_ipc-electron-stub');
const { registerIdentityHandlers } = require('../../electron/main/ipc/identity-handlers');

const mainContents = { id: 'main' };
const otherContents = { id: 'player' };
const STATUS = { supported: true, available: true, enabled: true, hasOwner: true };

const calls = [];
const service = new Proxy({ status: () => STATUS, cameraOff: () => { calls.push(['cameraOff']); } }, {
  get(target, prop) {
    if (prop in target) return target[prop];
    return (args) => { calls.push([prop, args]); return { ok: true }; };
  },
});
let available = true;
registerIdentityHandlers({
  getIdentityService: () => (available ? service : null),
  getMainWindow: () => ({ isDestroyed: () => false, webContents: mainContents }),
});
const call = (channel, args, sender = mainContents) => invoke(channel, args, sender);
const reset = () => { calls.length = 0; available = true; };

const ID = 'a1b2c3d4e5f60718';
const vec = (seed = 1) => Array.from({ length: 128 }, (_, i) => Math.sin(i + seed));
const probes = (n) => Array.from({ length: n }, (_, i) => vec(i));

test('valid calls reach the service with the fields the page sends', async () => {
  reset();
  await call('identity:set-enabled', { enabled: true, ownerName: 'Owner', pin: '482915' });
  await call('identity:profile-save', { name: 'Kid', role: 'family', pin: '730264' });
  await call('identity:profile-save', { id: ID, name: 'Kid', enabled: false });
  await call('identity:consent-set', { profileId: ID, modality: 'face', granted: true, textVersion: '2026-12-16' });
  await call('identity:face-enroll', { profileId: ID, templates: probes(5), condition: 'daylight' });
  await call('identity:observe-faces', { faces: [probes(3), probes(2)] });
  await call('identity:observe-faces', { faces: [] });
  await call('identity:authenticate', { profileId: ID, pin: '482915' });
  await call('identity:permission-set', { profileId: ID, action: 'delete_files', effect: 'confirm' });
  await call('identity:permission-set', { profileId: ID, action: 'delete_files', effect: '' });
  await call('identity:biometric-clear', { profileId: ID, modality: 'voice' });
  await call('identity:profile-delete', { id: ID });
  await call('identity:end-proof');
  await call('identity:camera-off');
  assert.deepStrictEqual(calls.map((c) => c[0]), [
    'setEnabled', 'saveProfile', 'saveProfile', 'setConsent', 'enrollFace', 'observeFaces', 'observeFaces',
    'authenticate', 'setPermission', 'setPermission', 'clearBiometric', 'deleteProfile', 'endProof', 'cameraOff',
  ]);
  assert.deepStrictEqual(calls[2][1].id, ID);
  assert.strictEqual(calls[5][1].faces.length, 2);
  assert.strictEqual(calls[4][1].templates.length, 5);
});

test('another window reads the status and nothing else', async () => {
  reset();
  assert.deepStrictEqual(await call('identity:status', undefined, otherContents), STATUS);
  for (const [channel, args] of [
    ['identity:profiles'],
    ['identity:authenticate', { profileId: ID, pin: '482915' }],
    ['identity:face-enroll', { profileId: ID, templates: probes(5) }],
    ['identity:observe-faces', { faces: [probes(3)] }],
    ['identity:set-enabled', { enabled: false }],
    ['identity:profile-delete', { id: ID }],
  ]) {
    assert.deepStrictEqual(await call(channel, args, otherContents), { ok: false, reason: 'forbidden' }, channel);
  }
  assert.strictEqual(calls.length, 0);
});

test('malformed payloads are bad_input and never reach the service', async () => {
  reset();
  const bad = [
    ['identity:set-enabled', {}],
    ['identity:set-enabled', { enabled: 'yes' }],
    ['identity:profile-save', { name: 5 }],
    ['identity:profile-save', { name: 'x'.repeat(200) }],
    ['identity:profile-save', { name: 'Kid', role: 'wizard' }],
    ['identity:profile-save', { id: '../../etc', name: 'Kid' }],
    ['identity:profile-delete', { id: 'DROP TABLE' }],
    ['identity:consent-set', { profileId: ID, modality: 'iris', granted: true }],
    ['identity:consent-set', { profileId: ID, modality: 'face' }],
    ['identity:face-enroll', { profileId: ID, templates: [[1, 2, 3]] }],
    ['identity:face-enroll', { profileId: ID, templates: probes(13) }],
    ['identity:face-enroll', { profileId: ID, templates: 'x' }],
    ['identity:observe-faces', { faces: 'x' }],
    ['identity:observe-faces', { faces: Array.from({ length: 9 }, () => probes(2)) }],
    ['identity:observe-faces', { faces: [[vec().slice(0, 5)]] }],
    ['identity:authenticate', { profileId: ID }],
    ['identity:authenticate', { profileId: ID, pin: 482915 }],
    ['identity:permission-set', { profileId: ID, action: 'delete files', effect: 'allow' }],
    ['identity:permission-set', { profileId: ID, action: 'delete_files', effect: 'maybe' }],
    ['identity:biometric-clear', { profileId: ID, modality: 'memory' }],
    ['identity:profile-save', { name: 'Kid', __proto__: { role: 'owner' }, constructor: {} }],
  ];
  for (const [channel, args] of bad) {
    assert.deepStrictEqual(await call(channel, args), { ok: false, reason: 'bad_input' }, `${channel} ${JSON.stringify(args).slice(0, 60)}`);
  }
  assert.strictEqual(calls.length, 0);
});

test('with no service every channel answers without throwing', async () => {
  reset();
  available = false;
  assert.deepStrictEqual(await call('identity:status'), { supported: false, available: false, enabled: false, hasOwner: false });
  assert.deepStrictEqual(await call('identity:profiles'), { ok: false, reason: 'unavailable' });
  assert.deepStrictEqual(await call('identity:authenticate', { profileId: ID, pin: '482915' }), { ok: false, reason: 'unavailable' });
});

test('a service that throws is answered as an error, not a crash', async () => {
  reset();
  available = true;
  const broken = { ...service, authenticate: () => { throw new Error('disk'); } };
  const { handlers } = require('./_ipc-electron-stub');
  // Re-register against the broken service.
  registerIdentityHandlers({ getIdentityService: () => broken, getMainWindow: () => ({ isDestroyed: () => false, webContents: mainContents }) });
  assert.ok(handlers.has('identity:authenticate'));
  assert.deepStrictEqual(await call('identity:authenticate', { profileId: ID, pin: '482915' }), { ok: false, reason: 'error' });
});
