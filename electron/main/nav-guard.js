'use strict';
/**
 * The app-wide navigation guard, installed on every webContents the app creates (main.js,
 * app 'web-contents-created').
 *
 * App windows (the main window, the floating window, panels) carry the preload and must stay on
 * the app's own pages: a navigation or main-frame redirect elsewhere is cancelled (and an https
 * link is handed to the user's own browser), a pop-up is denied (same hand-off), a Visual Hub
 * page may not send itself or a frame elsewhere, and <webview> is never attached.
 *
 * Exemption: the web agent's page and the Jarvis Browser's tabs are websites by design. They
 * have no preload, their own in-memory session, and their own rules (services/browser/guards.js
 * guardContents + prepareSession: public addresses only, DNS checked on every request). For them
 * the app rules would cancel every link click on a site and open it in the user's browser
 * instead (audit finding, Phase D), so this guard leaves the navigation events to theirs.
 * The check runs at event time: the page is marked guarded just after it is created.
 * Pop-ups and <webview> stay denied here too; guardContents sets its own window-open handler.
 */

/**
 * @param {object} contents   the new webContents
 * @param {object} o
 * @param {(url:string) => boolean} o.isLocalAppUrl
 * @param {(url:string) => void} o.openOutside
 * @param {(event:object) => boolean} [o.shouldBlockFrameNavigation]
 * @param {(wc:object) => boolean} [o.isGuarded]     services/browser/guards.js isGuarded
 * @param {() => any} [o.getSecurityLog]
 * @param {Pick<Console, 'log'>} [o.log]
 */
function installAppNavigationGuard(contents, { isLocalAppUrl, openOutside, shouldBlockFrameNavigation = () => false, isGuarded = () => false, getSecurityLog = () => null, log = console } = {}) {
  const exempt = () => { try { return Boolean(isGuarded(contents)); } catch { return false; } };
  const record = (how, url) => { try { getSecurityLog()?.record('nav_blocked', { how, url: String(url || '').split('?')[0] }); } catch { /* never break navigation */ } };
  contents.setWindowOpenHandler(({ url }) => { openOutside(url); return { action: 'deny' }; });
  // Electron 45: the positional url / isMainFrame arguments are deprecated; read them from the
  // event object (they are still passed today, so they stay as the fallback).
  contents.on('will-navigate', (event, legacyUrl) => {
    if (exempt()) return;
    const url = String(event?.url ?? legacyUrl ?? '');
    if (!isLocalAppUrl(url)) { event.preventDefault(); log.log('[Main][nav] blocked navigation to', url.split('?')[0]); record('navigate', url); openOutside(url); }
  });
  // A server redirect must not carry an app window (and its preload) to another site either.
  contents.on('will-redirect', (event, legacyUrl, _inPlace, legacyMainFrame) => {
    if (exempt()) return;
    const url = String(event?.url ?? legacyUrl ?? '');
    const isMainFrame = event?.isMainFrame ?? legacyMainFrame;
    if (isMainFrame && !isLocalAppUrl(url)) { event.preventDefault(); log.log('[Main][nav] blocked redirect to', String(url).split('?')[0]); record('redirect', url); }
  });
  // A Visual Hub page (sandboxed) may not send itself, or a frame inside it, to another site.
  contents.on('will-frame-navigate', (event) => {
    if (exempt()) return;
    try { if (shouldBlockFrameNavigation(event)) { event.preventDefault(); log.log('[Main][nav] blocked a Visual Hub page navigating to', String(event.url || '').split('?')[0].slice(0, 120)); } } catch { /* never break navigation */ }
  });
  contents.on('will-attach-webview', (e) => e.preventDefault());
}

module.exports = { installAppNavigationGuard };
