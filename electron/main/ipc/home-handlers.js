'use strict';
/**
 * Smart home (electron/services/home-assistant.js): the service, its IPC channels and the window event.
 *
 *   home:status          → { ok, locked, secure, busy, configured, url, hasToken, urlWarning, https, allow, domains }
 *   home:set-connection  { url, token? }                         → status | { ok:false, code, message }
 *   home:forget          → status
 *   home:set-allow       { domains?, areas?, entities? }         → status | { ok:false, code }
 *   home:test            → { ok, version, locationName, total, visible, areas, entities, more }
 *   home:state           { query?, area?, domain?, entity?, max? } → { ok, entities, matched, visible, areasKnown }
 *   home:action          { entity, action, value?, option? }     → { ok, done, entity, approved }  (approval banner first for risky kinds)
 *
 *   event 'home:event'   { type: 'busy', busy } | { type: 'changed' } → the main window
 *
 * Every argument is checked here (type, size, shape) before the service sees it; the service
 * checks meaning (address, allowlist, the fixed action table).
 */
const { ipcMain: electronIpcMain } = require('electron');
const { createHomeAssistant, DOMAINS, ALL_ACTIONS } = require('../../services/home-assistant');
const { objectArg, stringArg, numberArg, arrayArg, enumArg, guard } = require('./validate');

const bad = (err) => ({ ok: false, code: 'bad_request', message: `invalid input (${err.field}: ${err.code})` });
const DOMAIN_NAMES = Object.keys(DOMAINS);
const MODE_NAMES = ['off', 'read', 'control', 'approve'];

/**
 * Build the service and register its channels. Returns the service.
 * @param {object} o
 * @param {string} o.userDataDir
 * @param {object} o.keyStore                 electron/services/key-store.js
 * @param {() => boolean} o.isLocked          Face Lock or signed out (heldOrLocked)
 * @param {(q:object) => Promise<boolean>} o.askUser  the approval banner (voice-beta-manager askUser)
 * @param {() => any} o.getWindow             the main BrowserWindow (or null)
 */
function registerHome({ userDataDir, keyStore, isLocked, askUser, getWindow, ipcMain = electronIpcMain, fetchImpl, log = console } = {}) {
  const emit = (event) => {
    try {
      const win = getWindow?.();
      if (!win || win.isDestroyed()) return false;
      win.webContents.send('home:event', event);
      return true;
    } catch {
      return false;
    }
  };

  const service = createHomeAssistant({
    userDataDir,
    keyStore,
    isLocked,
    askUser: async (q) => (typeof askUser === 'function' ? askUser(q) : false),
    emit,
    ...(fetchImpl ? { fetchImpl } : null),
    log,
  });

  // Remediation S02: the service writes in the background; the answer waits until the file is on
  // disk and says so when it is not (the earlier file stays as it was).
  const homeFile = userDataDir ? require('path').join(String(userDataDir), 'home-assistant.json') : '';
  const durable = async (outOrPromise) => {
    const out = await outOrPromise; // the service's saves are async (they wait for the disk)
    if (!out || out.ok === false || !homeFile || typeof keyStore?.flush !== 'function') return out;
    if (await keyStore.flush(homeFile) === false) return { ok: false, code: 'failed', message: 'It did not work: the settings could not be written to disk, so nothing was saved.' };
    return out;
  };

  ipcMain.handle('home:status', () => service.status());
  ipcMain.handle('home:set-connection', guard((_e, raw) => {
    const args = objectArg(raw, { optional: false, depth: 1 });
    return durable(service.setConnection({
      url: stringArg(args.url, { field: 'url', max: 300 }),
      token: stringArg(args.token, { field: 'token', max: 2000, optional: true }),
    }));
  }, bad));
  ipcMain.handle('home:forget', () => durable(service.forget()));
  ipcMain.handle('home:set-allow', guard((_e, raw) => {
    const args = objectArg(raw, { optional: false, depth: 2 });
    const out = {};
    if (args.domains !== undefined) {
      const d = objectArg(args.domains, { field: 'domains', optional: false, depth: 1 });
      out.domains = {};
      for (const [name, mode] of Object.entries(d)) {
        enumArg(name, DOMAIN_NAMES, { field: 'domains' });
        out.domains[name] = enumArg(mode, MODE_NAMES, { field: `domains.${name}` });
      }
    }
    if (args.areas !== undefined) out.areas = arrayArg(args.areas, { field: 'areas', max: 50 }).map((a, i) => stringArg(a, { field: `areas[${i}]`, max: 100 }));
    if (args.entities !== undefined) out.entities = arrayArg(args.entities, { field: 'entities', max: 300 }).map((x, i) => stringArg(x, { field: `entities[${i}]`, max: 170 }));
    return durable(service.setAllow(out));
  }, bad));
  ipcMain.handle('home:test', () => service.test());
  ipcMain.handle('home:state', guard((_e, raw) => {
    const args = objectArg(raw, { depth: 1 });
    return service.readState({
      query: stringArg(args.query ?? '', { field: 'query', max: 200 }),
      area: stringArg(args.area ?? '', { field: 'area', max: 100 }),
      domain: args.domain === undefined || args.domain === null || args.domain === '' ? '' : enumArg(args.domain, DOMAIN_NAMES, { field: 'domain' }),
      entity: stringArg(args.entity ?? '', { field: 'entity', max: 170 }),
      max: numberArg(args.max, { field: 'max', optional: true, integer: true, min: 1, max: 60 }),
    });
  }, bad));
  ipcMain.handle('home:action', guard((_e, raw) => {
    const args = objectArg(raw, { optional: false, depth: 1 });
    return service.action({
      entity: stringArg(args.entity, { field: 'entity', max: 170 }),
      action: enumArg(args.action, ALL_ACTIONS, { field: 'action' }),
      value: numberArg(args.value, { field: 'value', optional: true, min: -1000, max: 1000 }),
      option: stringArg(args.option, { field: 'option', max: 20, optional: true }),
    });
  }, bad));

  return service;
}

module.exports = { registerHome };
