'use strict';
/**
 * Jarvis Browser settings (docs/JARVIS_WORKSPACE_PLAN.md decision 8), saved as JSON in
 * <userData>/browser_settings.json.
 *
 *   persistProfile  false: tabs use the in-memory partition 'jarvis-browser' (nothing written to
 *                   disk, gone when the app quits). true: the separate 'persist:jarvis-browser'
 *                   partition keeps cookies and logins; "clear browsing data" wipes both. Applies
 *                   to tabs opened after the change. Passwords are never stored by the app.
 *   recordHistory   pages visited are kept in workspaces.db (browser_history) for the history list.
 *   downloadsDir    the folder the save dialog opens in ('' = the system Downloads folder).
 *   searchEngine    what the address bar searches with when the text is not an address.
 */
const fs = require('fs');
const path = require('path');

const SETTINGS_FILE = 'browser_settings.json';
const SEARCH_ENGINES = Object.freeze({
  duckduckgo: 'https://duckduckgo.com/?q=',
  google: 'https://www.google.com/search?q=',
  bing: 'https://www.bing.com/search?q=',
});
const DEFAULTS = Object.freeze({ persistProfile: false, recordHistory: true, downloadsDir: '', searchEngine: 'duckduckgo' });

function clean(saved) {
  const s = saved && typeof saved === 'object' ? saved : {};
  return {
    persistProfile: typeof s.persistProfile === 'boolean' ? s.persistProfile : DEFAULTS.persistProfile,
    recordHistory: typeof s.recordHistory === 'boolean' ? s.recordHistory : DEFAULTS.recordHistory,
    downloadsDir: typeof s.downloadsDir === 'string' && (s.downloadsDir === '' || path.isAbsolute(s.downloadsDir)) ? s.downloadsDir.slice(0, 1024) : DEFAULTS.downloadsDir,
    searchEngine: Object.prototype.hasOwnProperty.call(SEARCH_ENGINES, s.searchEngine) ? s.searchEngine : DEFAULTS.searchEngine,
  };
}

function createBrowserSettings({ userDataDir, fsImpl = fs } = {}) {
  const file = userDataDir ? path.join(String(userDataDir), SETTINGS_FILE) : null;
  let cache = null;
  const read = () => {
    if (cache) return cache;
    let saved = {};
    if (file) {
      try { saved = JSON.parse(fsImpl.readFileSync(file, 'utf8')) || {}; } catch { saved = {}; }
    }
    cache = clean(saved);
    return cache;
  };
  return {
    get() { return { ...read() }; },
    /** patch: any of the four keys; each is checked, nothing is saved when one is wrong. */
    set(patch) {
      const p = patch && typeof patch === 'object' ? patch : {};
      const next = { ...read() };
      let touched = false;
      for (const key of ['persistProfile', 'recordHistory']) {
        if (key in p) {
          if (typeof p[key] !== 'boolean') return { ok: false, code: 'bad_request', message: `${key} must be true or false.` };
          next[key] = p[key]; touched = true;
        }
      }
      if ('downloadsDir' in p) {
        if (typeof p.downloadsDir !== 'string' || p.downloadsDir.length > 1024 || (p.downloadsDir !== '' && !path.isAbsolute(p.downloadsDir))) {
          return { ok: false, code: 'bad_request', message: 'downloadsDir must be a full folder path or empty.' };
        }
        next.downloadsDir = p.downloadsDir; touched = true;
      }
      if ('searchEngine' in p) {
        if (!Object.prototype.hasOwnProperty.call(SEARCH_ENGINES, p.searchEngine)) return { ok: false, code: 'bad_request', message: `searchEngine must be one of: ${Object.keys(SEARCH_ENGINES).join(', ')}.` };
        next.searchEngine = p.searchEngine; touched = true;
      }
      if (!touched) return { ok: false, code: 'bad_request', message: 'Nothing to change.' };
      if (file) {
        try {
          fsImpl.mkdirSync(path.dirname(file), { recursive: true });
          fsImpl.writeFileSync(file, JSON.stringify(next));
        } catch (err) {
          return { ok: false, code: 'not_saved', message: String(err?.message || 'not saved').slice(0, 200) };
        }
      }
      cache = next;
      return { ok: true, settings: { ...next } };
    },
  };
}

module.exports = { createBrowserSettings, DEFAULTS, SEARCH_ENGINES, SETTINGS_FILE };
