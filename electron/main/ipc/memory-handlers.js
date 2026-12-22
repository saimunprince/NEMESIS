const { ipcMain, BrowserWindow, dialog } = require('electron');

// Memory Core (Jarvis ki apni yaadash) ke IPC handlers.
//
// Service getter se aati hai — wajah wohi jo baqi modules mein hai: handlers
// window banne se pehle register hote hain, service baad mein banti hai.
//
// Har handler ka jawab hamesha ek object hai aur kabhi throw nahi karta:
// yaadash band ho (driver na mila, file kharab, kill switch) to
// `{ ok:false, enabled:false, reason }` jata hai aur renderer purane raaste par
// chala jata hai. App yaadash ki wajah se kabhi nahi rukti.

/** Renderer ko khabar: yaadash badli (Yaadash page khud ko taaza kar le). */
function broadcast(channel, payload) {
  let delivered = false;
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed()) continue;
    try { win.webContents.send(channel, payload); delivered = true; } catch { /* window band ho rahi hai */ }
  }
  return delivered;
}

/**
 * A file dialog that belongs to the window that asked for it. Without a parent the dialog opens on
 * the primary screen, which with two screens is often not the one Jarvis is on, and it can end up
 * behind the Jarvis window.
 */
function showOverSender(event, method, options) {
  let parent = null;
  try { parent = BrowserWindow.fromWebContents(event.sender); } catch { /* no window: an unparented dialog */ }
  return parent && !parent.isDestroyed() ? dialog[method](parent, options) : dialog[method](options);
}

function registerMemoryHandlers({ getMemoryService }) {
  let wired = null;

  const service = () => {
    const svc = getMemoryService();
    if (svc && wired !== svc) {
      wired = svc;
      svc.on('changed', (info) => broadcast('memory:event', info));
    }
    return svc;
  };

  const call = (fn) => async (event, payload) => {
    const svc = service();
    if (!svc) return { ok: false, enabled: false, reason: 'not_initialised' };
    try {
      return await fn(svc, payload && typeof payload === 'object' ? payload : {}, event);
    } catch (err) {
      return { ok: false, reason: 'error', error: String(err && err.message ? err.message : err).slice(0, 200) };
    }
  };

  ipcMain.handle('memory:status', call((s) => s.status()));

  // ── yaad rakhna / bhoolna / dhoondna ──
  ipcMain.handle('memory:remember', call((s, p) => s.remember(p)));
  ipcMain.handle('memory:forget-query', call((s, p) => s.forgetByQuery(p)));
  ipcMain.handle('memory:follow-up', call((s, p) => s.followUp(p)));
  // Hybrid: word search + meaning search through the local Ollama when an embedding model is there (D3).
  ipcMain.handle('memory:recall', call((s, p) => s.recallHybrid(p)));
  ipcMain.handle('memory:conversations', call((s, p) => s.conversations(p)));
  ipcMain.handle('memory:embed-model', call((s, p) => s.setEmbeddingModel(p?.model)));
  ipcMain.handle('memory:embed-reindex', call((s) => s.indexEmbeddings({ force: true })));

  // ── Yaadash page ──
  ipcMain.handle('memory:list', call((s, p) => s.listMemories(p)));
  ipcMain.handle('memory:detail', call((s, p) => s.memoryDetail(Number(p.id))));
  ipcMain.handle('memory:update', call((s, p) => s.updateMemory(Number(p.id), p.patch)));
  ipcMain.handle('memory:pin', call((s, p) => s.setPinned(Number(p.id), p.pinned === true)));
  ipcMain.handle('memory:forget', call((s, p) => s.forgetMemory(Number(p.id), { hard: p.hard === true })));
  // Memory 2.0: entities (people, projects, places ...) and the memories about one.
  ipcMain.handle('memory:entities', call((s, p) => s.listEntities({
    kind: typeof p.kind === 'string' ? p.kind.slice(0, 20) : undefined,
    limit: Number(p.limit) || undefined,
  })));
  ipcMain.handle('memory:entity', call((s, p) => s.entityDetail({
    id: Number(p.id) || undefined,
    name: typeof p.name === 'string' ? p.name.slice(0, 80) : undefined,
    includePast: p.includePast === true,
    limit: Number(p.limit) || undefined,
  })));
  ipcMain.handle('memory:intentions', call((s, p) => s.listIntentions(p)));
  ipcMain.handle('memory:intention-resolve', call((s, p) => s.resolveIntention(Number(p.id), p.status)));
  ipcMain.handle('memory:set-paused', call((s, p) => s.setPaused(p.paused === true)));
  ipcMain.handle('memory:set-digest-cap', call((s, p) => s.setDigestCap(p && p.usd)));
  // Plan D4: suggestions after a multi-step task (off by default) and the drafts waiting for the user.
  // Approve saves a memory note; a skill draft goes to the Skills editor, whose Save asks as always.
  ipcMain.handle('memory:set-review', call((s, p) => s.setReviewEnabled(p.enabled === true)));
  // Plans I1 and I2 (both off by default): the state card for the brain, and corrections / conflicts.
  ipcMain.handle('memory:set-option', call((s, p) => {
    if (p.name === 'stateCard') return s.setStateCardEnabled(p.enabled === true);
    if (p.name === 'corrections') return s.setCorrectionsEnabled(p.enabled === true);
    return { ok: false, reason: 'bad_option' };
  }));
  ipcMain.handle('memory:review-drafts', call((s) => s.listDrafts()));
  ipcMain.handle('memory:review-approve', call((s, p) => s.approveDraft(String(p.id || '').slice(0, 40), {
    text: typeof p.text === 'string' ? p.text.slice(0, 1200) : undefined,
  })));
  ipcMain.handle('memory:review-dismiss', call((s, p) => s.dismissDraft(String(p.id || '').slice(0, 40))));
  ipcMain.handle('memory:backup', call((s) => s.backup()));
  ipcMain.handle('memory:export', call(async (s, _p, event) => {
    const stamp = new Date().toISOString().slice(0, 10);
    const picked = await showOverSender(event, 'showSaveDialog', {
      title: 'Export memory',
      defaultPath: `jarvis-memory-${stamp}.json`,
      filters: [{ name: 'JSON', extensions: ['json'] }],
    });
    if (picked.canceled || !picked.filePath) return { ok: false, reason: 'cancelled' };
    return s.exportTo(picked.filePath);
  }));
  // Export ki file wapas lana: merge, jo pehle se hai wo skip, kuch nahi mit-ta.
  // Also a list in another shape (services/memory/import-any.js): text, Markdown, a table, other JSON.
  ipcMain.handle('memory:import', call(async (s, _p, event) => {
    const picked = await showOverSender(event, 'showOpenDialog', {
      title: 'Import memory',
      properties: ['openFile'],
      filters: [{ name: 'Memory files', extensions: ['json', 'jsonl', 'ndjson', 'txt', 'md', 'markdown', 'csv', 'tsv'] }, { name: 'All files', extensions: ['*'] }],
    });
    if (picked.canceled || !picked.filePaths || !picked.filePaths[0]) return { ok: false, reason: 'cancelled' };
    return s.importFrom(picked.filePaths[0]);
  }));
}

module.exports = { registerMemoryHandlers, showOverSender };
