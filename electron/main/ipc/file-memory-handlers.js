'use strict';
// Written from docs/cleanroom/ipc-misc.md (clean-room, 24 Dec 2026).
//
// The memory notes kept as plain files. People's memory scope can swap the store per person, so the
// store is asked for again on every request.

const electron = require('electron');
const V = require('./validate');

const LIMITS = Object.freeze({ path: 512, text: 65536 });

const failure = (err) => ({ ok: false, reason: 'error', text: String((err && err.message) || err).slice(0, 200) });

function registerFileMemoryHandlers({ getFileMemoryService } = {}) {
  const store = () => (typeof getFileMemoryService === 'function' ? getFileMemoryService() : null);

  function guarded(work) {
    return async (_event, raw) => {
      const files = store();
      if (!files) return { ok: false, enabled: false, reason: 'not_initialised' };
      let input;
      try {
        input = V.objectArg(raw, { depth: 2 });
      } catch (err) {
        if (!(err instanceof V.ValidationError)) return failure(err);
        return { ok: false, reason: 'bad_input', text: 'Error: invalid input (' + err.field + ': ' + err.code + ').' };
      }
      try {
        return await work(files, input);
      } catch (err) {
        return failure(err);
      }
    };
  }

  const pathIn = (input) => V.clip(input.path, LIMITS.path);
  const handle = (channel, fn) => electron.ipcMain.handle(channel, fn);

  handle('file-memory:list', guarded((files) => files.list()));
  handle('file-memory:read', guarded((files, input) => files.read(pathIn(input))));
  handle('file-memory:save', guarded((files, input) => {
    // Refused, never cut: a clipped text answered ok would lose the end of the file without a word.
    if (typeof input.text === 'string' && input.text.length > LIMITS.text) return { ok: false, reason: 'too_long' };
    return files.save(pathIn(input), V.clip(input.text, LIMITS.text));
  }));
  handle('file-memory:delete', guarded((files, input) => files.remove(pathIn(input))));
  handle('file-memory:open-folder', guarded(async (files) => {
    const where = files.folder();
    if (!where) return { ok: false, reason: 'signed_out' };
    const complaint = await electron.shell.openPath(where);
    return typeof complaint === 'string' && complaint.length
      ? { ok: false, reason: 'open_failed', text: complaint }
      : { ok: true };
  }));
}

module.exports = { registerFileMemoryHandlers };
