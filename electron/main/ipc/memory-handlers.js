'use strict';
// Written from docs/cleanroom/ipc-misc.md (clean-room, 24 Dec 2026).
//
// The Memory Core's channels. Each one hands its payload to one service call and returns the
// answer untouched. Export and import never take a path from the page: a native dialog picks it.

const electron = require('electron');
const { ValidationError, objectArg } = require('./validate');

const IMPORTABLE = Object.freeze(['json', 'jsonl', 'ndjson', 'txt', 'md', 'markdown', 'csv', 'tsv']);

// SEC-07: far above any real memory, question or conversation line the page sends.
const MAX_PAYLOAD = 200000;

function checkedArgs(raw) {
  const args = raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? objectArg(raw) : {};
  if (JSON.stringify(args).length > MAX_PAYLOAD) throw new ValidationError('too_long', 'args');
  return args;
}

const notReady = () => ({ ok: false, enabled: false, reason: 'not_initialised' });
const cancelled = () => ({ ok: false, reason: 'cancelled' });
const idOf = (a) => Number(a.id);
const yes = (v) => v === true;
const draftId = (a) => String(a.id || '').slice(0, 40);

// The dialog belongs to the asking window when it still exists, so it opens on that window's screen.
async function showOverSender(event, method, options) {
  let parent = null;
  try {
    const lookup = electron.BrowserWindow.fromWebContents;
    const found = typeof lookup === 'function' ? lookup(event && event.sender) : null;
    parent = found && !found.isDestroyed() ? found : null;
  } catch {
    parent = null;
  }
  const open = electron.dialog[method];
  return parent ? open.call(electron.dialog, parent, options) : open.call(electron.dialog, options);
}

// Each service object gets one `changed` listener; its events go to every live window.
const listening = new WeakSet();

function broadcastChanges(service) {
  if (!service || typeof service !== 'object' || listening.has(service)) return;
  listening.add(service);
  if (typeof service.on !== 'function') return;
  service.on('changed', (payload) => {
    electron.BrowserWindow.getAllWindows().forEach((w) => {
      try {
        if (!w.isDestroyed()) w.webContents.send('memory:event', payload);
      } catch { /* that window is skipped */ }
    });
  });
}

async function runExport(m, event) {
  const today = new Date().toISOString().slice(0, 10);
  const answer = await showOverSender(event, 'showSaveDialog', {
    filters: [{ extensions: ['json'], name: 'JSON' }],
    defaultPath: 'jarvis-memory-' + today + '.json',
    title: 'Export memory',
  });
  const target = answer && !answer.canceled ? answer.filePath : '';
  return target ? m.exportTo(target) : cancelled();
}

async function runImport(m, event) {
  const answer = await showOverSender(event, 'showOpenDialog', {
    filters: [{ extensions: [...IMPORTABLE], name: 'Memory files' }, { extensions: ['*'], name: 'All files' }],
    properties: ['openFile'],
    title: 'Import memory',
  });
  const chosen = answer && !answer.canceled && Array.isArray(answer.filePaths) ? answer.filePaths[0] : '';
  return chosen ? m.importFrom(chosen) : cancelled();
}

function switchOption(m, a) {
  switch (a.name) {
    case 'stateCard': return m.setStateCardEnabled(yes(a.enabled));
    case 'corrections': return m.setCorrectionsEnabled(yes(a.enabled));
    case 'backupMirror': return m.setMirrorEnabled(yes(a.enabled));
    default: return { ok: false, reason: 'bad_option' };
  }
}

function registerMemoryHandlers({ getMemoryService } = {}) {
  // Wraps one service call: the service is looked up per request (People may swap it).
  const call = (fn) => async (event, raw) => {
    const m = typeof getMemoryService === 'function' ? getMemoryService() : null;
    if (!m) return notReady();
    try {
      const a = checkedArgs(raw);
      broadcastChanges(m);
      return await fn(m, a, event);
    } catch (err) {
      return { ok: false, reason: 'error', error: String((err && err.message) || err).slice(0, 200) };
    }
  };
  const handle = (channel, fn) => electron.ipcMain.handle(channel, fn);

  handle('memory:status', call((m) => m.status()));
  handle('memory:remember', call((m, a) => m.remember(a)));
  handle('memory:forget-query', call((m, a) => m.forgetByQuery(a)));
  handle('memory:follow-up', call((m, a) => m.followUp(a)));
  handle('memory:recall', call((m, a) => m.recallHybrid(a)));
  handle('memory:conversations', call((m, a) => m.conversations(a)));
  handle('memory:embed-model', call((m, a) => m.setEmbeddingModel(a.model)));
  handle('memory:embed-reindex', call((m) => m.indexEmbeddings({ force: true })));
  handle('memory:list', call((m, a) => m.listMemories(a)));
  handle('memory:detail', call((m, a) => m.memoryDetail(idOf(a))));
  handle('memory:update', call((m, a) => m.updateMemory(idOf(a), a.patch)));
  handle('memory:pin', call((m, a) => m.setPinned(idOf(a), yes(a.pinned))));
  handle('memory:forget', call((m, a) => m.forgetMemory(idOf(a), { hard: yes(a.hard) })));
  handle('memory:intentions', call((m, a) => m.listIntentions(a)));
  handle('memory:intention-resolve', call((m, a) => m.resolveIntention(idOf(a), a.status)));
  handle('memory:set-paused', call((m, a) => m.setPaused(yes(a.paused))));
  handle('memory:set-digest-cap', call((m, a) => m.setDigestCap(a.usd)));
  handle('memory:set-review', call((m, a) => m.setReviewEnabled(yes(a.enabled))));
  handle('memory:set-option', call(switchOption));
  handle('memory:review-drafts', call((m) => m.listDrafts()));
  handle('memory:review-approve', call((m, a) => m.approveDraft(draftId(a), {
    text: typeof a.text === 'string' ? a.text.slice(0, 1200) : undefined,
  })));
  handle('memory:review-dismiss', call((m, a) => m.dismissDraft(draftId(a))));
  handle('memory:backup', call((m) => m.backup()));
  handle('memory:export', call((m, _a, event) => runExport(m, event)));
  handle('memory:import', call((m, _a, event) => runImport(m, event)));
}

module.exports = { registerMemoryHandlers, showOverSender };
