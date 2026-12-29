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
 *   sitePermissions the person's answers per site: { [origin]: { [permission]: { allow, at } } }
 *                   for the askable permissions (guards.js ASKABLE_PERMISSIONS: camera,
 *                   microphone, geolocation, notifications, clipboard-read). Written by
 *                   rememberPermission, listed and revoked from Settings; get() leaves it out.
 */
const fs = require('fs');
const path = require('path');
const { writeAtomic } = require('../atomic-write');

const SETTINGS_FILE = 'browser_settings.json';
const SEARCH_ENGINES = Object.freeze({
  duckduckgo: 'https://duckduckgo.com/?q=',
  google: 'https://www.google.com/search?q=',
  bing: 'https://www.bing.com/search?q=',
});
const DEFAULTS = Object.freeze({ persistProfile: false, recordHistory: true, downloadsDir: '', searchEngine: 'duckduckgo' });
const PERMISSIONS = Object.freeze(['camera', 'microphone', 'geolocation', 'notifications', 'clipboard-read']);
const MAX_SITES = 500;
const ORIGIN = /^https?:\/\/[a-z0-9.[\]:-]{1,260}$/i;

/** Only well-formed origins, known permissions and booleans survive; at most MAX_SITES sites. */
function cleanPermissions(saved) {
  const out = {};
  if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return out;
  for (const [origin, perms] of Object.entries(saved).slice(0, MAX_SITES)) {
    if (!ORIGIN.test(origin) || !perms || typeof perms !== 'object') continue;
    const site = {};
    for (const name of PERMISSIONS) {
      const v = Object.prototype.hasOwnProperty.call(perms, name) ? perms[name] : null;
      if (v && typeof v === 'object' && typeof v.allow === 'boolean') site[name] = { allow: v.allow, at: Number.isFinite(v.at) ? v.at : 0 };
    }
    if (Object.keys(site).length) out[origin] = site;
  }
  return out;
}

function clean(saved) {
  const s = saved && typeof saved === 'object' ? saved : {};
  return {
    persistProfile: typeof s.persistProfile === 'boolean' ? s.persistProfile : DEFAULTS.persistProfile,
    recordHistory: typeof s.recordHistory === 'boolean' ? s.recordHistory : DEFAULTS.recordHistory,
    downloadsDir: typeof s.downloadsDir === 'string' && (s.downloadsDir === '' || path.isAbsolute(s.downloadsDir)) ? s.downloadsDir.slice(0, 1024) : DEFAULTS.downloadsDir,
    searchEngine: Object.prototype.hasOwnProperty.call(SEARCH_ENGINES, s.searchEngine) ? s.searchEngine : DEFAULTS.searchEngine,
    sitePermissions: cleanPermissions(s.sitePermissions),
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
  const write = (next) => {
    if (file) {
      try {
        fsImpl.mkdirSync(path.dirname(file), { recursive: true });
        require('../set-aside').setAsideUnlessJson(file, { fs: fsImpl, label: 'Browser' });
        writeAtomic(file, JSON.stringify(next), { fs: fsImpl });
      } catch (err) {
        return { ok: false, code: 'not_saved', message: String(err?.message || 'not saved').slice(0, 200) };
      }
    }
    cache = next;
    return null;
  };
  const sameSites = () => JSON.parse(JSON.stringify(read().sitePermissions));
  return {
    /** The four settings (site permissions are read with permissionOf / listPermissions). */
    get() { const { sitePermissions, ...rest } = read(); return { ...rest }; },
    /** 'allow' | 'deny' | null (never asked, or revoked). */
    permissionOf(origin, name) {
      const v = read().sitePermissions[String(origin)]?.[name];
      return v ? (v.allow ? 'allow' : 'deny') : null;
    },
    /** The person's answer for one site, kept until revoked. */
    rememberPermission(origin, name, allow, at = Date.now()) {
      if (!ORIGIN.test(String(origin || '')) || !PERMISSIONS.includes(name) || typeof allow !== 'boolean') return { ok: false, code: 'bad_request' };
      const sites = sameSites();
      if (!sites[origin] && Object.keys(sites).length >= MAX_SITES) {
        // The oldest answered site makes room.
        const oldest = Object.entries(sites).sort((a, b) => Math.max(...Object.values(a[1]).map((v) => v.at)) - Math.max(...Object.values(b[1]).map((v) => v.at)))[0];
        if (oldest) delete sites[oldest[0]];
      }
      sites[origin] = { ...(sites[origin] || {}), [name]: { allow, at } };
      return write({ ...read(), sitePermissions: sites }) || { ok: true };
    },
    /** Forgets one permission of a site, or all of them (`name` left out): the site asks again. */
    revokePermission(origin, name) {
      const sites = sameSites();
      if (!sites[origin]) return { ok: true, removed: 0 };
      let removed = 0;
      if (name) { if (sites[origin][name]) { delete sites[origin][name]; removed = 1; } } else { removed = Object.keys(sites[origin]).length; sites[origin] = {}; }
      if (!Object.keys(sites[origin]).length) delete sites[origin];
      return write({ ...read(), sitePermissions: sites }) || { ok: true, removed };
    },
    /** Every remembered answer, newest first: [{ origin, permission, allow, at }]. */
    listPermissions() {
      const out = [];
      for (const [origin, perms] of Object.entries(read().sitePermissions)) for (const [permission, v] of Object.entries(perms)) out.push({ origin, permission, allow: v.allow, at: v.at });
      return out.sort((a, b) => b.at - a.at || a.origin.localeCompare(b.origin));
    },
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
      const failed = write(next);
      if (failed) return failed;
      const { sitePermissions, ...shown } = next;
      return { ok: true, settings: shown };
    },
  };
}

module.exports = { createBrowserSettings, DEFAULTS, SEARCH_ENGINES, SETTINGS_FILE, PERMISSIONS, MAX_SITES };
