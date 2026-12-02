'use strict';
// Test-only stand-in for the `electron` module, so the IPC handler files under
// electron/main/ipc can be loaded by plain `node --test`. Every ipcMain.handle()
// lands in `handlers`; `invoke(channel, args, sender)` calls one like the renderer would.

const path = require('path');

const ipcDir = path.join(__dirname, '..', '..', 'electron', 'main', 'ipc');
const handlers = new Map();
const opened = { paths: [], urls: [] };

const electronStub = {
  ipcMain: {
    handle: (channel, fn) => handlers.set(channel, fn),
    on: () => {},
  },
  BrowserWindow: { getAllWindows: () => [] },
  shell: {
    openPath: async (p) => { opened.paths.push(p); return ''; },
    openExternal: async (u) => { opened.urls.push(u); },
  },
  net: null,
  app: { getPath: () => require('os').tmpdir(), getVersion: () => '0.0.0-test' },
  screen: { getPrimaryDisplay: () => ({ id: 1 }), getAllDisplays: () => [] },
  nativeImage: { createFromBuffer: () => ({ isEmpty: () => true }) },
};

const electronPath = require.resolve('electron', { paths: [ipcDir] });
require.cache[electronPath] = { id: electronPath, filename: electronPath, loaded: true, exports: electronStub };

const defaultSender = { id: 1 };

function invoke(channel, args, sender = defaultSender) {
  const fn = handlers.get(channel);
  if (!fn) throw new Error(`no handler for ${channel}`);
  return Promise.resolve(fn({ sender }, args));
}

module.exports = { handlers, invoke, opened, electronStub, ipcDir, defaultSender };
