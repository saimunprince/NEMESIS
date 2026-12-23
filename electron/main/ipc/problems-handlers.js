'use strict';
/**
 * Status → Problems (electron/services/problems.js): the list, the report for a coding agent,
 * saving it to a file, clearing it, and the page's own reports (page errors, failed tools, a
 * request Jarvis could not do).
 *
 *   problems:list   {since?}            → { ok, items, summary, file }
 *   problems:report {since?, kinds?}    → { ok, text }
 *   problems:save   {since?}            → { ok, path } | { ok:false, code:'cancelled' }
 *   problems:clear                      → { ok }
 *   problems:resolve {id}               → { ok, removed }  ("Mark as fixed": one entry leaves the list)
 *   problems:add    {kind, source, title, detail?, ask?, where?} → { ok }
 */
const fs = require('fs');
const path = require('path');
const { ipcMain: electronIpcMain, dialog, app, BrowserWindow } = require('electron');
const { objectArg, stringArg, enumArg, guard } = require('./validate');
const { KINDS } = require('../../services/problems');

const bad = (err) => ({ ok: false, code: 'bad_request', message: String(err?.message || err) });
/** The page may not flood the list: at most this many reports a minute. */
const PAGE_PER_MINUTE = 60;
const PAGE_SOURCES = ['page', 'tool', 'conversation', 'work'];

function sinceArg(args) {
  const since = Number(args?.since);
  return Number.isFinite(since) && since > 0 ? since : 0;
}

function registerProblems({ problems, ipcMain = electronIpcMain, now = () => Date.now() } = {}) {
  let windowStart = 0;
  let sent = 0;

  ipcMain.handle('problems:list', guard(async (_e, raw) => {
    const args = objectArg(raw, { optional: true, depth: 1 }) || {};
    const since = sinceArg(args);
    return { ok: true, items: problems.items({ since }), summary: problems.summary({ since }), file: problems.file || '' };
  }, bad));

  ipcMain.handle('problems:report', guard(async (_e, raw) => {
    const args = objectArg(raw, { optional: true, depth: 2 }) || {};
    const kinds = Array.isArray(args.kinds) ? args.kinds.filter((k) => KINDS.includes(k)) : KINDS;
    return { ok: true, text: problems.report({ since: sinceArg(args), kinds: kinds.length ? kinds : KINDS }) };
  }, bad));

  ipcMain.handle('problems:save', guard(async (event, raw) => {
    const args = objectArg(raw, { optional: true, depth: 1 }) || {};
    const text = problems.report({ since: sinceArg(args) });
    const stamp = new Date(now()).toISOString().slice(0, 16).replace(/[:T]/g, '-');
    let folder = '';
    try { folder = app.getPath('downloads'); } catch { folder = ''; }
    const owner = BrowserWindow.fromWebContents?.(event.sender) || undefined;
    const picked = await dialog.showSaveDialog(owner, {
      title: 'Save the problem report',
      defaultPath: path.join(folder, `jarvis-problems-${stamp}.md`),
      filters: [{ name: 'Markdown', extensions: ['md'] }, { name: 'Text', extensions: ['txt'] }],
    });
    if (picked.canceled || !picked.filePath) return { ok: false, code: 'cancelled' };
    await fs.promises.writeFile(picked.filePath, text, 'utf8');
    return { ok: true, path: picked.filePath };
  }, bad));

  ipcMain.handle('problems:clear', guard(async () => {
    problems.clear();
    return { ok: true };
  }, bad));

  ipcMain.handle('problems:resolve', guard(async (_e, raw) => {
    const args = objectArg(raw, { optional: false, depth: 1 });
    const id = Number(args.id);
    if (!Number.isInteger(id) || id < 0) return { ok: false, code: 'bad_request', message: 'id' };
    return { ok: true, removed: problems.resolve(id) };
  }, bad));

  ipcMain.handle('problems:add', guard(async (_e, raw) => {
    const args = objectArg(raw, { optional: false, depth: 1 });
    const at = now();
    if (at - windowStart > 60_000) { windowStart = at; sent = 0; }
    if (++sent > PAGE_PER_MINUTE) return { ok: false, code: 'busy' };
    problems.record({
      kind: enumArg(args.kind, KINDS, { field: 'kind' }),
      source: enumArg(args.source, PAGE_SOURCES, { field: 'source' }),
      title: stringArg(args.title, { field: 'title', max: 1000, min: 1 }),
      detail: stringArg(args.detail, { field: 'detail', max: 8000, optional: true }) || '',
      ask: stringArg(args.ask, { field: 'ask', max: 2000, optional: true }) || '',
      where: stringArg(args.where, { field: 'where', max: 200, optional: true }) || '',
    });
    return { ok: true };
  }, bad));
}

module.exports = { registerProblems, PAGE_PER_MINUTE };
