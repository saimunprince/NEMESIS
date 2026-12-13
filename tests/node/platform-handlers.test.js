'use strict';
// `platform:capabilities` (electron/main/ipc/platform-handlers.js): the live answer, and a failure
// reported as { ok: false } instead of a throw. Also the real resolver on the machine running the
// suite: every capability answers with an allowed status.
const test = require('node:test');
const assert = require('node:assert/strict');
const { invoke } = require('./_ipc-electron-stub');
const { registerPlatformHandlers } = require('../../electron/main/ipc/platform-handlers');
const { CAPABILITIES, CAPABILITY_STATUSES } = require('../../electron/platform/contract');
const { resolveCapabilities } = require('../../electron/platform/capabilities');
const { describe: describePc, current } = require('../../electron/platform');

test('platform:capabilities answers ok with the live facts, and ok: false when they cannot be read', async () => {
  let fail = false;
  registerPlatformHandlers({
    liveCapabilities: () => {
      if (fail) throw new Error('no facts');
      return { os: 'linux', environment: 'linux-x11', capabilities: { tray: { status: 'Pending', reason: 'r', fix: '' } } };
    },
  });
  const r = await invoke('platform:capabilities');
  assert.equal(r.ok, true);
  assert.equal(r.environment, 'linux-x11');
  fail = true;
  assert.deepEqual(await invoke('platform:capabilities'), { ok: false, message: 'no facts' });
});

test('the machine running the suite: one environment and an allowed answer for every capability', () => {
  const desc = current();
  assert.deepEqual(desc, describePc());
  const r = resolveCapabilities({ desc, secrets: { available: true, backend: '', protected: desc.os !== 'linux' } });
  for (const id of CAPABILITIES) assert.ok(CAPABILITY_STATUSES.includes(r.capabilities[id].status), id);
});
