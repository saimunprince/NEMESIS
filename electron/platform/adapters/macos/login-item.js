'use strict';
// macOS: Start at sign-in through Electron's app.setLoginItemSettings / getLoginItemSettings, which
// on macOS 13 and later register the app itself as a login item with SMAppService
// (type 'mainAppService', Electron's default). PKG-08, EL-22. Never run on a Mac.
//
// The status fields differ from Windows: macOS answers `status`
//   'enabled'            registered and allowed: starts at sign-in
//   'requires-approval'  registered, but the user has to allow it in
//                        System Settings > General > Login Items (or switched it off there)
//   'not-registered'     not a login item
//   'not-found'          the system could not find the app's service (an unsigned or moved copy)
// macOS passes no arguments to a login item, so the quiet start is told by `wasOpenedAtLogin`.

/** @param {{ app: { getLoginItemSettings: Function, setLoginItemSettings: Function } }} o */
function createLoginItem({ app }) {
  return {
    /** @returns {{ registered: boolean, willLaunch: boolean, status: string } | null} null = could not be read */
    read() {
      let s;
      try { s = app.getLoginItemSettings(); } catch { return null; }
      if (!s || typeof s !== 'object') return null;
      const status = typeof s.status === 'string' ? s.status : (s.openAtLogin ? 'enabled' : 'not-registered');
      if (status === 'not-found') return null;
      return {
        registered: status === 'enabled' || status === 'requires-approval',
        willLaunch: status === 'enabled',
        status,
      };
    },
    /** Throws when Electron refuses. */
    write(on) {
      app.setLoginItemSettings({ openAtLogin: Boolean(on) });
    },
    /** True when macOS started this process as a login item. */
    openedAtLogin() {
      try { return app.getLoginItemSettings().wasOpenedAtLogin === true; } catch { return false; }
    },
  };
}

module.exports = { createLoginItem };
