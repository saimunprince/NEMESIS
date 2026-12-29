'use strict';
/**
 * Jarvis Browser downloads: never silent. Every download asks the user with the system save
 * dialog, opening in the chosen folder (settings downloadsDir, else the system Downloads
 * folder). No save path is set here, so Electron shows the dialog; cancelling it cancels the
 * download. A download from a non-public address is cancelled; while one save dialog is open,
 * another download is refused (a page cannot stack dialogs).
 */
const crypto = require('crypto');
const path = require('path');
const { precheckUrl, isInlineScheme, safeHost } = require('./guards');
const { notice } = require('../notice-strings'); // the save dialog's words, English or Bangla

const MAX_ACTIVE = 4;
const MAX_KEPT = 50;

/** A file name that cannot leave the folder or carry control characters. */
function safeFileName(name) {
  const base = String(name || '').split(/[\\/]/).pop().replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '_').replace(/^\.+/, '').trim();
  return (base || 'download').slice(0, 180);
}

/**
 * @param {object} o
 * @param {() => string} o.getFolder           where the save dialog opens
 * @param {(event:object) => void} [o.onEvent]  'download' events for the window
 * @param {(kind:string, fields:object) => void} [o.onSecurity]
 */
function createDownloads({ getFolder = () => '', onEvent = () => {}, onSecurity = () => {}, now = () => Date.now(), idGen = () => `d_${crypto.randomBytes(6).toString('hex')}` } = {}) {
  const items = new Map();   // id -> { id, item, info }
  const tell = (info) => { try { onEvent({ type: 'download', download: { ...info } }); } catch { /* the window is optional */ } };
  const active = () => [...items.values()].filter((d) => d.info.state === 'asking' || d.info.state === 'progressing');

  /** Electron's 'will-download' for a browser session. */
  function handle(event, item, { tabId = null } = {}) {
    const url = String(item.getURL?.() || '');
    const refuseIt = (reason) => {
      try { event.preventDefault(); } catch { /* ignore */ }
      try { item.cancel(); } catch { /* already gone */ }
      try { onSecurity('browser_download_refused', { reason, host: safeHost(url) }); } catch { /* ignore */ }
      tell({ id: null, tabId, url: url.slice(0, 300), fileName: safeFileName(item.getFilename?.()), state: 'refused', reason });
      return false;
    };
    if (!isInlineScheme(url) && !precheckUrl(url).ok) return refuseIt('address_refused');
    if (active().some((d) => d.info.state === 'asking')) return refuseIt('busy');
    if (active().length >= MAX_ACTIVE) return refuseIt('too_many');
    const id = idGen();
    const fileName = safeFileName(item.getFilename?.());
    let folder = '';
    try { folder = String(getFolder() || ''); } catch { folder = ''; }
    // The user picks the place; this only opens the dialog in the chosen folder.
    item.setSaveDialogOptions({ title: notice('download.save.title'), defaultPath: folder ? path.join(folder, fileName) : fileName, buttonLabel: notice('download.save.button') });
    const info = { id, tabId, url: url.slice(0, 300), fileName, state: 'asking', received: 0, total: Number(item.getTotalBytes?.() || 0), savePath: '', startedAt: now() };
    items.set(id, { id, item, info });
    item.on('updated', (_e, state) => {
      info.received = Number(item.getReceivedBytes?.() || 0);
      info.total = Number(item.getTotalBytes?.() || info.total);
      if (!info.savePath) info.savePath = String(item.getSavePath?.() || '');
      info.state = state === 'interrupted' ? 'interrupted' : (info.savePath ? 'progressing' : 'asking');
      if (item.isPaused?.()) info.state = 'paused';
      tell(info);
    });
    item.once('done', (_e, state) => {
      info.savePath = String(item.getSavePath?.() || info.savePath || '');
      info.received = Number(item.getReceivedBytes?.() || info.received);
      info.state = state === 'completed' ? 'completed' : state === 'cancelled' ? 'cancelled' : 'failed';
      info.endedAt = now();
      tell(info);
      prune();
    });
    tell(info);
    return true;
  }

  function prune() {
    const done = [...items.values()].filter((d) => !['asking', 'progressing', 'paused'].includes(d.info.state));
    while (items.size > MAX_KEPT && done.length) items.delete(done.shift().id);
  }

  function list() {
    return { ok: true, downloads: [...items.values()].map((d) => ({ ...d.info })).reverse() };
  }

  function cancel({ id } = {}) {
    const d = items.get(String(id || ''));
    if (!d) return { ok: false, code: 'not_found', message: 'No such download.' };
    try { d.item.cancel(); } catch { /* already finished */ }
    return { ok: true, id: d.id };
  }

  function cancelAll() {
    for (const d of active()) { try { d.item.cancel(); } catch { /* ignore */ } }
  }

  return { handle, list, cancel, cancelAll };
}

module.exports = { createDownloads, safeFileName };
