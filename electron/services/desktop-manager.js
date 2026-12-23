/**
 * ═══════════════════════════════════════════════════
 *  Desktop Manager Service (Backend)
 * ═══════════════════════════════════════════════════
 * 
 * The page's screenshot channel (`desktop-screenshot`) in the Main Process:
 * desktopCapturer through screen-shots.js, screenshot-desktop as the fallback,
 * the desktop portal on Linux. Mouse and keyboard control is not here (the
 * engine's own screen hands do that).
 * 
 * CRITICAL: Screenshots are compressed (resized + JPEG) before
 * sending to AI to avoid token limit overflow. Raw PNGs can be
 * 2-5MB which translates to millions of text tokens. Compressed
 * JPEG at 1280px max width = ~50-100KB = safe for Gemini API.
 */

const { ipcMain, nativeImage, desktopCapturer, screen } = require('electron');
// Which OS this is comes from the platform layer (electron/platform), the one place that reads it.
const isLinux = require('../platform').current().os === 'linux';
const linuxDesktop = require('./linux-desktop');
const screenShots = require('./screen-shots');
const { getLookSign } = require('./look-sign');
const permissions = require('../platform/permissions');

// Lazy-load screenshot-desktop
let screenshot = null;
function getScreenshot() {
    if (!screenshot) {
        try {
            screenshot = require('screenshot-desktop');
        } catch (err) {
            console.error('[DesktopManager] Failed to load screenshot-desktop:', err.message);
            throw new Error('screenshot-desktop module not available.');
        }
    }
    return screenshot;
}

/** Jarvis's own lock (Face Lock): no screen is read while it is on. */
function lockedNow() {
    try { return Boolean(require('../main/ipc/index').getFaceLockManager()?.isLocked?.()); } catch { return false; }
}

/** The focused window as Awareness sees it ({ private, own, ... }), when Awareness runs. */
function awarenessFocus() {
    try { return require('../main/ipc/index').getAwarenessManager()?.currentFocus?.() || null; } catch { return null; }
}

/** The primary screen's id as text, or '' when it cannot be read. */
function primaryDisplayId() {
    try { return String(screen.getPrimaryDisplay().id); } catch { return ''; }
}

/**
 * Which desktopCapturer source to use. A valid `displayId` (an index, as the caller counts screens)
 * wins; otherwise the source of the primary screen; otherwise the first one.
 */
function pickScreenSource(sources, displayId, primaryId) {
    const list = Array.isArray(sources) ? sources : [];
    if (Number.isInteger(displayId) && displayId >= 0 && displayId < list.length) return list[displayId];
    return list.find((s) => primaryId && String(s.display_id) === String(primaryId)) || list[0];
}

/**
 * Register all Desktop Control IPC handlers
 */
function registerDesktopHandlers() {
    console.log('[DesktopManager] Registering desktop control handlers...');

    // ═══════════════════════════════════════════════
    //  DESKTOP SCREENSHOT (Compressed for AI)
    // ═══════════════════════════════════════════════
    ipcMain.handle('desktop-screenshot', async (event, args = {}) => {
        // Every screen (screen-shots.js): one picture of all of them, or `screen: N` alone,
        // with words that say which; the "Jarvis is looking" sign on the pictured screens.
        const opts = args && typeof args === 'object' ? args : {};
        if (lockedNow()) return { success: false, code: 'LOCKED', error: screenShots.LOCKED };
        // macOS without Screen Recording pictures only the wallpaper: say so instead (EL-13, EL-11).
        const denied = permissions.permissionGate('screen', 'A screen picture');
        if (denied) return { success: false, code: 'PERMISSION_DENIED', error: denied.errorMessage };
        // Plan R2: the screen area the user selected and asked about (area-select.js), by the id the question named.
        // Any `area` at all, even a malformed one, never falls back to a picture of every screen.
        if (opts.area !== undefined && opts.area !== null) return require('./area-select').takeArea(opts.area);
        if (!isLinux) {
            try {
                return await screenShots.captureScreens({
                    desktopCapturer, screen, nativeImage, lookSign: getLookSign(), isLocked: lockedNow, focus: awarenessFocus,
                }, { screen: opts.screen, displayId: opts.displayId });
            } catch (err) {
                // Below: the older single-screen way, so a picture still comes back.
                console.warn('[DesktopManager] every-screen picture failed, trying one screen:', err.message);
            }
        }
        if (!isLinux) {
            const refused = await screenShots.privacyRefusal({ desktopCapturer, focus: awarenessFocus });
            if (refused) return refused;
        } else if (awarenessFocus?.()?.private) {
            // Linux: listing windows through desktopCapturer opens a share dialog, so only the
            // window in front (from the Awareness watcher, when it runs) is checked here.
            return { success: false, code: 'PRIVATE_WINDOW', error: screenShots.PRIVATE };
        }
        try {
            let rawBuffer = null;
            let allScreens = false;
            let linuxOne = null;   // Linux: { ordered, target } when one screen was asked for and cut out

            // ── Linux: the desktop portal. X11 grabs (screenshot-desktop) show only XWayland windows
            // on a Wayland session, and desktopCapturer opens a "share your screen" dialog each time.
            if (isLinux) {
                try {
                    await getLookSign().beforeCapture();
                    rawBuffer = await linuxDesktop.screenshotPng();
                    allScreens = true;
                    // One screen asked for: the portal pictures the whole desktop, so that screen is cut out of it.
                    const ordered = screenShots.orderDisplays(screen.getAllDisplays(), screen.getPrimaryDisplay().id, screen);
                    const asked = (opts.screen !== undefined && opts.screen !== null && opts.screen !== '' && String(opts.screen).toLowerCase() !== 'all') || Number.isInteger(opts.displayId);
                    if (asked) {
                        const picked = screenShots.pickTargets(ordered, { screen: opts.screen, displayId: opts.displayId });
                        if (picked.error) return { success: false, error: picked.error };
                        if (ordered.length > 1 && picked.targets.length === 1) {
                            const whole = nativeImage.createFromBuffer(rawBuffer);
                            const rect = screenShots.cropForScreen(ordered, picked.targets[0], whole.getSize());
                            if (rect) {
                                rawBuffer = whole.crop(rect).toPNG();
                                allScreens = false;
                                linuxOne = { ordered, target: picked.targets[0] };
                            }
                        }
                    }
                    console.log('[DesktopManager] Screenshot captured via the desktop portal');
                } catch (portalErr) {
                    console.warn('[DesktopManager] portal screenshot failed, trying the other methods:', portalErr.message);
                }
            }

            // ── METHOD 1: screenshot-desktop (preferred — full screen, multi-monitor) ──
            if (!rawBuffer) try {
                const screenshotFn = getScreenshot();
                const options = { format: 'png' };

                // Multi-monitor support
                if (args.displayId !== undefined && args.displayId !== null) {
                    const displays = await screenshotFn.listDisplays();
                    if (displays && displays.length > args.displayId) {
                        options.screen = displays[args.displayId].id;
                    }
                }

                await getLookSign().beforeCapture();
                rawBuffer = await screenshotFn(options);
                console.log('[DesktopManager] Screenshot captured via screenshot-desktop');
            } catch (sdErr) {
                console.warn('[DesktopManager] screenshot-desktop failed, trying desktopCapturer fallback:', sdErr.message);
            }

            // ── METHOD 2: Electron desktopCapturer fallback ──
            if (!rawBuffer) {
                try {
                    const sources = await desktopCapturer.getSources({
                        types: ['screen'],
                        thumbnailSize: { width: 1920, height: 1080 }
                    });

                    if (sources && sources.length > 0) {
                        // No screen asked for: the main (primary) screen, as the first method gives.
                        // The list's order is the system's own; its first entry can be another screen.
                        const source = pickScreenSource(sources, args.displayId, primaryDisplayId());
                        const thumbnail = source.thumbnail;
                        rawBuffer = thumbnail.toPNG();
                        console.log('[DesktopManager] Screenshot captured via desktopCapturer fallback');
                    } else {
                        throw new Error('No screen sources found from desktopCapturer');
                    }
                } catch (dcErr) {
                    console.error('[DesktopManager] desktopCapturer fallback also failed:', dcErr.message);
                    return { success: false, error: `Screenshot failed: All capture methods exhausted. Last error: ${dcErr.message}` };
                }
            }

            // ──────────────────────────────────────────────────────
            // CRITICAL: Compress screenshot using Electron's native
            // nativeImage API — no external deps like Jimp needed.
            // Raw PNG screenshot = 2-5MB = millions of text tokens
            // Compressed JPEG at 1280px = ~50-100KB = safe for AI
            // ──────────────────────────────────────────────────────
            const img = nativeImage.createFromBuffer(rawBuffer);
            const size = img.getSize();

            let finalImg = img;
            if (size.width > 1280) {
                const scaleFactor = 1280 / size.width;
                finalImg = img.resize({
                    width: 1280,
                    height: Math.round(size.height * scaleFactor)
                });
            }

            // Convert to JPEG with medium quality (0-100 scale)
            const compressedBuffer = finalImg.toJPEG(50);
            const finalSize = finalImg.getSize();

            console.log(`[DesktopManager] Screenshot compressed: ${(rawBuffer.length / 1024).toFixed(0)}KB PNG → ${(compressedBuffer.length / 1024).toFixed(0)}KB JPEG`);

            // The sign on the screen(s) this picture holds, right after it was taken.
            let shown = [];
            try {
                const all = screen.getAllDisplays();
                const primary = screen.getPrimaryDisplay();
                const chosen = Number.isInteger(opts.displayId) && all[opts.displayId] ? all[opts.displayId] : primary;
                shown = allScreens ? all : linuxOne ? [linuxOne.target.display] : [chosen];
                getLookSign().flash(shown.map((d) => d.id));
            } catch { /* no screen list: the picture still goes */ }
            const several = !allScreens && screen.getAllDisplays?.().length > 1;
            return {
                success: true,
                data: compressedBuffer.toString('base64'),
                mimeType: 'image/jpeg',
                resolution: { width: finalSize.width, height: finalSize.height },
                note: linuxOne ? screenShots.noteFor(linuxOne.ordered, [linuxOne.target], []) : allScreens ? '' : several ? 'It shows only one screen; the other screens could not be read this time.' : '',
            };
        } catch (err) {
            console.error('[DesktopManager] Screenshot failed:', err.message);
            console.error('[DesktopManager] Stack:', err.stack);
            return { success: false, error: `Screenshot failed: ${err.message}` };
        }
    });

    console.log('[DesktopManager] ✅ Desktop screenshot handler registered');
}

module.exports = { registerDesktopHandlers, pickScreenSource };
