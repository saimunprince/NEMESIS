'use strict';
/**
 * People and identity, as the app builds it: the service with the app's own database driver,
 * key store and audit log. Everything Electron-specific about it is here.
 */
const path = require('path');
const { IdentityService } = require('./service');

/**
 * @param {object} o
 * @param {string} o.userDataDir
 * @param {() => string} o.ownerProvider       the signed-in account
 * @param {() => boolean} o.isProtected        the app's one rule for "the secret store really protects" (Face Lock's)
 * @param {(kind: string, fields: object) => void} o.audit
 * @param {(event: object) => void} o.send
 */
function createIdentityService({ userDataDir, ownerProvider, isProtected, audit, send, log = console }) {
  return new IdentityService({
    rootDir: path.join(userDataDir, 'identity'),
    ownerProvider,
    // The same driver the memory database uses; null when the native module does not load.
    loadDriver: () => require('../memory/db').loadDriver(),
    keyStore: require('../key-store'),
    isProtected,
    audit,
    send,
    log,
  });
}

module.exports = { createIdentityService };
