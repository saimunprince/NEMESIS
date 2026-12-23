'use strict';
/**
 * QA-SEC-02 (23 Dec 2026): the folders where downloaded files land, for the engine's taint gate
 * (jarvis-voice taint.py, JARVIS_DOWNLOAD_FOLDERS). A file read from one of them counts as outside
 * content, like a web page. The engine already knows folders named "Downloads", browser and mail
 * caches and chat apps by name; this adds the system Downloads folder where it really is (moved to
 * another drive, or with another name, e.g. a localised XDG folder on Linux) and the Jarvis Browser's
 * own chosen downloads folder (Settings > Safety). The user's other folders stay clean.
 */
const path = require('path');

const ENV = 'JARVIS_DOWNLOAD_FOLDERS';
const MAX = 8;

function systemDownloads(electron) {
  try {
    const app = (electron || require('electron')).app;
    return app && typeof app.getPath === 'function' ? String(app.getPath('downloads') || '') : '';
  } catch { return ''; }
}

function browserDownloads(userDataDir) {
  if (!userDataDir) return '';
  try {
    return String(require('./browser/settings').createBrowserSettings({ userDataDir }).get().downloadsDir || '');
  } catch { return ''; }
}

/** Absolute, distinct folders (at most MAX); the engine drops drive roots and the home folder itself. */
function downloadFolders({ userDataDir, electron, extra = [] } = {}) {
  const out = [];
  for (const folder of [systemDownloads(electron), browserDownloads(userDataDir), ...extra]) {
    if (typeof folder !== 'string' || !folder || folder.length > 1024 || !path.isAbsolute(folder)) continue;
    if (!out.includes(folder)) out.push(folder);
    if (out.length >= MAX) break;
  }
  return out;
}

/** Puts the list into an engine environment (nothing when there is none). */
function addDownloadFolders(env, options) {
  const folders = downloadFolders(options);
  if (env && folders.length) env[ENV] = JSON.stringify(folders);
  return folders;
}

module.exports = { ENV, MAX, downloadFolders, addDownloadFolders };
