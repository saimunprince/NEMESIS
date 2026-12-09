'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { registerWebSafety } = require('../../electron/main/ipc/web-safety-handlers');
const { createSecurityLog, resetDefaultLog } = require('../../electron/services/security-log');

function fakeIpc() {
  const handlers = new Map();
  return { handlers, handle: (ch, fn) => handlers.set(ch, fn), call: (ch, arg) => handlers.get(ch)({}, arg) };
}

test('web-safety:get/set and security:verify', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wsh-'));
  const ipc = fakeIpc();
  let isLocked = false;
  const log = createSecurityLog({ dir: path.join(dir, 'logs') });
  const settings = registerWebSafety({ userDataDir: dir, getSecurityLog: () => log, isLocked: () => isLocked, ipcMain: ipc });
  assert.deepEqual([...ipc.handlers.keys()], ['web-safety:get', 'web-safety:set', 'security:verify']);
  assert.deepEqual(await ipc.call('web-safety:get'), { ok: true, settings: { askBeforeImportant: true, redactPageText: true } });
  assert.equal((await ipc.call('web-safety:set', 'x')).code, 'bad_request');
  assert.equal((await ipc.call('web-safety:set', { askBeforeImportant: 1 })).code, 'bad_request');
  const saved = await ipc.call('web-safety:set', { askBeforeImportant: false });
  assert.deepEqual(saved, { ok: true, settings: { askBeforeImportant: false, redactPageText: true } });
  assert.equal(settings.get().askBeforeImportant, false, 'the WebAgent reads the same object');
  isLocked = true;
  assert.equal((await ipc.call('web-safety:set', { askBeforeImportant: true })).code, 'locked');

  log.record('approval', { i: 1 });
  const v = await ipc.call('security:verify');
  assert.equal(v.ok, true);
  assert.equal(v.intact, true);
  assert.equal(v.entries, 1);

  const none = fakeIpc();
  registerWebSafety({ userDataDir: dir, getSecurityLog: () => null, ipcMain: none });
  assert.equal((await none.call('security:verify')).code, 'unavailable');
  resetDefaultLog();
});
