'use strict';
// Start at sign-in: which adapter this system uses. launch-at-login.js keeps the Windows Run key
// and the Linux autostart file it had (both unchanged); macOS has its own adapter
// (adapters/macos/login-item.js). Callers never ask which OS this is.

const { current } = require('./index');

const ADAPTERS = Object.freeze({
  macos: () => require('./adapters/macos/login-item'),
});

/**
 * The login-item adapter for this system, or null where launch-at-login.js does the work itself
 * (Windows, Linux) or there is none.
 * @param {{ app: object, desc?: { os: string }, adapters?: object }} o
 */
function loginItemAdapter({ app, desc = current(), adapters = ADAPTERS }) {
  const load = Object.prototype.hasOwnProperty.call(adapters, desc.os) ? adapters[desc.os] : null;
  return typeof load === 'function' ? load().createLoginItem({ app }) : null;
}

/** Was this process started by the system's sign-in (macOS only; elsewhere the --jarvis-startup argument says so)? */
function openedAtLogin({ app, desc = current(), adapters = ADAPTERS }) {
  const adapter = loginItemAdapter({ app, desc, adapters });
  return adapter ? adapter.openedAtLogin() : false;
}

module.exports = { loginItemAdapter, openedAtLogin, ADAPTERS };
