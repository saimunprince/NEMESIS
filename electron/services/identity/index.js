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
 * @param {() => string} o.ownerProvider       this installation's local account (one People set per local account)
 * @param {() => boolean} o.isProtected        the app's one rule for "the secret store really protects" (Face Lock's)
 * @param {(kind: string, fields: object) => void} o.audit
 * @param {(event: object) => void} o.send
 * @param {(entry: object) => void} [o.reportProblem]  Status, Problems: a People database that failed its health check
 */
function createIdentityService({ userDataDir, ownerProvider, isProtected, audit, send, log = console, reportProblem = null, speakerModelPresent = null }) {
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
    reportProblem,
    speakerModelPresent,
    // The system's own "is it you" prompt, from the platform layer. Nothing is started here: the
    // adapter loads when the question is first asked, and that happens only with People on.
    osAuth: osPrompt(log),
  });
}

/** The platform's prompt, or none ("not offered") when it cannot be built: People must still start. */
function osPrompt(log) {
  try {
    return require('../../platform/os-auth').createOsAuth();
  } catch (err) {
    log?.warn?.('[Identity] the system prompt is not offered:', err?.message || err);
    return null;
  }
}

module.exports = { createIdentityService };
