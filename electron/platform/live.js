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
    }),
  };
}

function describeForUi(desc) {
  return { os: desc.os, arch: desc.arch, sessionType: desc.sessionType, desktop: desc.desktop, packageKind: desc.packageKind };
}

module.exports = { liveCapabilities };
