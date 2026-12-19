'use strict';
/**
 * User-added MCP connectors (B1, electron/services/mcp/connectors.js): Settings → Connectors.
 *
 *   connectors:list                                 → { ok, connectors, max, secureStorage }
 *   connectors:preview { draft }                    → { ok, kind, commandLine?, resolved?, found?, url?, host?, remote? }
 *   connectors:add     { draft, confirmLine? }      → { ok, connector, test }
 *   connectors:set     { id, enabled?, policy?, name? } → { ok, connector }
 *   connectors:remove  { id }                       → { ok }
 *   connectors:test    { id }                       → { ok, status, tools } | { ok:false, code:'test_failed', message, status }
 *   connectors:busy                                 → { ok, busy: [{ id, name, remote, host }] }
 *   event connectors:event  { type:'busy', id, name, remote, host, running } | { type:'changed' }
 *
 * Codes: locked (Face Lock on or signed out: nothing is shown, run or changed), bad_request, and
 * the service's own (bad_name, bad_command, refused, not_confirmed, no_secure_storage, …).
 * A draft's token and secret values go to the key store; no answer ever carries them back.
 */
const { ipcMain: electronIpcMain } = require('electron');
const { createConnectors } = require('../../services/mcp/connectors');
const { objectArg, stringArg, boolArg, enumArg, guard, ValidationError } = require('./validate');

const bad = (err) => ({ ok: false, code: 'bad_request', message: `invalid input (${err.field}: ${err.code})` });
const failed = () => ({ ok: false, code: 'failed', message: 'Connectors could not be read or saved.' });
const ID = /^[0-9a-f]{6}$/;

/**
 * @param {object} o
 * @param {string} o.userDataDir
 * @param {object} o.keyStore
 * @param {() => boolean} [o.isLocked]  main's heldOrLocked
 * @param {() => import('electron').BrowserWindow | null} [o.getWindow]
 */
function registerConnectors({ userDataDir, keyStore, isLocked, getWindow, ipcMain = electronIpcMain, service = null, log = console, ...rest } = {}) {
  let recordRisk = null;
  try { ({ recordRisk } = require('../../services/security-log')); } catch { /* no log in this build */ }
  const connectors = service || createConnectors({
    userDataDir,
    keyStore,
    isLocked,
    recordRisk,
    // One command check for app and engine: the engine's own policy, the stricter verdict wins (F3).
    checkCommand: require('../../services/engine-policy').createEnginePolicy({ log }).check,
    emit: (event) => {
      const win = typeof getWindow === 'function' ? getWindow() : null;
      if (win && !win.isDestroyed?.()) win.webContents?.send?.('connectors:event', event);
    },
    log,
    ...rest,
  });

  const draftArg = (raw) => {
    const d = objectArg(raw, { field: 'draft', optional: false, depth: 3 });
    // Shapes only; the service checks the meaning (names, URL rules, command policy).
    enumArg(d.kind, ['local', 'remote'], { field: 'draft.kind' });
    stringArg(d.name, { field: 'draft.name', max: 200 });
    if (d.kind === 'local') {
      stringArg(d.command, { field: 'draft.command', max: 300 });
      if (d.args !== undefined && (!Array.isArray(d.args) || d.args.length > 60 || d.args.some((a) => typeof a !== 'string' || a.length > 2000))) throw new ValidationError('bad_args', 'draft.args');
      if (d.env !== undefined && (!Array.isArray(d.env) || d.env.length > 60)) throw new ValidationError('bad_env', 'draft.env');
    } else {
      stringArg(d.url, { field: 'draft.url', max: 2100 });
      stringArg(d.token, { field: 'draft.token', max: 8200, optional: true });
      stringArg(d.tokenHeader, { field: 'draft.tokenHeader', max: 80, optional: true });
    }
    if (d.policy !== undefined) enumArg(d.policy, ['ask', 'reads', 'all'], { field: 'draft.policy' });
    return d;
  };
  const idArg = (args) => stringArg(args.id, { field: 'id', max: 6, pattern: ID });
  const onError = (err) => { log.warn?.('[connectors] failed:', err?.code || err?.name || 'error'); return failed(); };
  const safely = (fn) => guard(fn, bad, onError);

  // Remediation S02: the token is written to the key store in the background; the answer to an
  // add or remove waits until it is on disk, and fails when it is not.
  const secretsFile = userDataDir ? require('path').join(String(userDataDir), 'connectors-secrets.json') : '';
  const durable = async (outOrPromise) => {
    const out = await outOrPromise;
    if (!out || out.ok === false || !secretsFile || typeof keyStore?.flush !== 'function') return out;
    return (await keyStore.flush(secretsFile)) === false ? failed() : out;
  };

  ipcMain.handle('connectors:list', safely(() => connectors.list()));
  ipcMain.handle('connectors:preview', safely((_e, raw) => {
    const args = objectArg(raw, { optional: false, depth: 4 });
    return connectors.preview(draftArg(args.draft));
  }));
  ipcMain.handle('connectors:add', safely(async (_e, raw) => {
    const args = objectArg(raw, { optional: false, depth: 4 });
    const draft = draftArg(args.draft);
    const confirmLine = stringArg(args.confirmLine, { field: 'confirmLine', max: 70000, optional: true });
    return durable(connectors.add(draft, { confirmLine }));
  }));
  ipcMain.handle('connectors:set', safely((_e, raw) => {
    const args = objectArg(raw, { optional: false, depth: 1 });
    const id = idArg(args);
    const patch = {};
    if (args.enabled !== undefined) patch.enabled = boolArg(args.enabled, { field: 'enabled' });
    if (args.policy !== undefined) patch.policy = enumArg(args.policy, ['ask', 'reads', 'all'], { field: 'policy' });
    if (args.name !== undefined) patch.name = stringArg(args.name, { field: 'name', max: 200 });
    return connectors.set(id, patch);
  }));
  ipcMain.handle('connectors:remove', safely((_e, raw) => durable(connectors.remove(idArg(objectArg(raw, { optional: false, depth: 1 }))))));
  ipcMain.handle('connectors:test', safely((_e, raw) => connectors.test(idArg(objectArg(raw, { optional: false, depth: 1 })))));
  ipcMain.handle('connectors:busy', safely(() => ({ ok: true, busy: connectors.busyNow() })));
  return connectors;
}

module.exports = { registerConnectors };
