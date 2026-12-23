'use strict';
// The capability answer for this running app: the real facts fed into the pure resolver.
// Main process only (it asks Electron and key-store.js).

const fs = require('fs');
const { current } = require('./index');
const { which } = require('./probes/tools');
const { secretsStatus } = require('./probes/secrets');
const { resolveCapabilities } = require('./capabilities');

function liveCapabilities() {
  const desc = current();
  const keyStore = require('../services/key-store');
  let packaged = false;
  try { packaged = Boolean(require('electron').app?.isPackaged); } catch { packaged = false; }
  const secrets = secretsStatus({
    os: desc.os,
    encryptionAvailable: () => keyStore.encryptionAvailable(),
    storageBackend: () => keyStore.storageBackend?.(),
  });
  return {
    ...describeForUi(desc),
    secretsBackend: secrets.backend,
    ...resolveCapabilities({
      desc,
      secrets,
      packaged,
      which: (name) => which(name, { os: desc.os }),
      exists: (p) => fs.existsSync(p),
      // The tray host, once main.js asked for it (checkTrayHost below); on macOS the permission
      // states, read without a prompt (probes/macos.js). The other probes are not run here.
      backends: liveBackendFacts(desc),
    }),
  };
}

/** The cheap probe answers liveCapabilities() uses: the tray host (Linux), the permission states (macOS). */
function liveBackendFacts(desc) {
  const out = {};
  if (trayHost) out.tray = trayHost;
  if (desc.os === 'macos') {
    let systemPreferences = null;
    try { systemPreferences = require('electron').systemPreferences || null; } catch { systemPreferences = null; }
    out.macPermissions = require('./probes/macos').probeMacPermissions({ desc, systemPreferences });
  }
  return Object.keys(out).length ? out : null;
}

let trayHost = null;

/**
 * Linux: is a StatusNotifier host on the session bus to show the tray icon (probes/linux.js probeTray)?
 * One read-only bus question, asked by main.js after the icon is made; the answer is kept so the
 * capability list (Self-check) says when the icon cannot be seen and what fixes it.
 */
async function checkTrayHost() {
  const desc = current();
  if (desc.os !== 'linux') return null;
  const { makeRunner } = require('./probes/run');
  const { probeTray } = require('./probes/linux');
  trayHost = await probeTray({ desc, run: makeRunner(), which: (name) => which(name, { os: desc.os }) });
  return trayHost;
}

function writable(p) {
  try { fs.accessSync(p, fs.constants.W_OK); return true; } catch { return false; }
}

/**
 * The backend probes for this machine (backends.js), with the capability answers they refine.
 * Starts read-only programs (gdbus or busctl, pactl, the system Python) on Linux; reads
 * systemPreferences on macOS without opening a prompt; probes nothing on Windows.
 * Used by the diagnostics export; the `platform:capabilities` channel keeps the unprobed answer.
 */
async function liveBackends() {
  const desc = current();
  const keyStore = require('../services/key-store');
  let packaged = false;
  try { packaged = Boolean(require('electron').app?.isPackaged); } catch { packaged = false; }
  const secrets = secretsStatus({
    os: desc.os,
    encryptionAvailable: () => keyStore.encryptionAvailable(),
    storageBackend: () => keyStore.storageBackend?.(),
  });
  let systemPreferences = null;
  if (desc.os === 'macos') {
    try { systemPreferences = require('electron').systemPreferences || null; } catch { systemPreferences = null; }
  }
  const facts = { desc, secrets, packaged, which: (name) => which(name, { os: desc.os }), exists: (p) => fs.existsSync(p) };
  const { makeRunner } = require('./probes/run');
  const { probeBackends } = require('./backends');
  const report = await probeBackends({ ...facts, run: makeRunner(), writable, env: process.env, systemPreferences });
  return {
    ...describeForUi(desc),
    ...report,
    capabilities: resolveCapabilities({ ...facts, backends: report.probes }).capabilities,
  };
}

function describeForUi(desc) {
  return { os: desc.os, arch: desc.arch, sessionType: desc.sessionType, desktop: desc.desktop, packageKind: desc.packageKind };
}

module.exports = { liveCapabilities, liveBackends, checkTrayHost };
