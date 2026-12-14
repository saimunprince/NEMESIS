/**
 * ═══════════════════════════════════════════════════
 *  Desktop Manager Service (Backend)
 * ═══════════════════════════════════════════════════
 * 
 * Handles OS-level desktop automation in the Main Process.
 * Uses @jitsi/robotjs for mouse/keyboard and screenshot-desktop
 * for screen capture. Pattern mirrors browser-manager.js.
 * 
 * CRITICAL: Screenshots are compressed (resized + JPEG) before
 * sending to AI to avoid token limit overflow. Raw PNGs can be
 * 2-5MB which translates to millions of text tokens. Compressed
 * JPEG at 1280px max width = ~50-100KB = safe for Gemini API.
 */

const { ipcMain, nativeImage, desktopCapturer, screen } = require('electron');
const { exec } = require('child_process');
const { isMac, isLinux, macGetActiveWindow, macListWindows } = require('./platform-utils');
const linuxDesktop = require('./linux-desktop');
const screenShots = require('./screen-shots');
const { getLookSign } = require('./look-sign');

// Lazy-load robotjs to handle environments where native modules may fail
let robot = null;
function getRobot() {
    if (!robot) {
        try {
            robot = require('./wayland-robot').loadRobot();
        } catch (err) {
            console.error('[DesktopManager] Failed to load @jitsi/robotjs:', err.message);
            throw new Error('RobotJS module not available. Mouse/keyboard control requires @jitsi/robotjs.');
        }
    }
    return robot;
}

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

// Helper: promisified exec
function execPromise(command, options = {}) {
    return new Promise((resolve, reject) => {
        exec(command, { timeout: 15000, ...options }, (error, stdout, stderr) => {
            if (error) {
                reject(error);
            } else {
                resolve(stdout.toString().trim());
            }
        });
    });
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

    // ═══════════════════════════════════════════════
    //  GET SCREEN SIZE (for gesture coord mapping)
    // ═══════════════════════════════════════════════
    // Returns the OS screen resolution in real pixels (NOT the Electron
    // window size). The gesture controller maps camera-normalized [0..1]
    // hand coordinates onto these dimensions to drive the cursor.
    ipcMain.handle('desktop-get-screen-size', async () => {
        try {
            const r = getRobot();
            const size = r.getScreenSize();
            return { success: true, width: size.width, height: size.height };
        } catch (err) {
            console.error('[DesktopManager] Get screen size failed:', err.message);
            return { success: false, error: `Get screen size failed: ${err.message}` };
        }
    });

    // ═══════════════════════════════════════════════
    //  GET ACTIVE WINDOW
    // ═══════════════════════════════════════════════
    ipcMain.handle('desktop-get-active-window', async () => {
        try {
            // macOS: AppleScript via platform-utils (needs Accessibility permission)
            if (isMac) {
                const windowInfo = await macGetActiveWindow();
                return {
                    success: true,
                    result: `Active window: "${windowInfo.title}" (${windowInfo.processName}) — Position: (${windowInfo.x}, ${windowInfo.y}), Size: ${windowInfo.width}x${windowInfo.height}`,
                    data: windowInfo
                };
            }

            // Linux: the focused window from the accessibility service.
            if (isLinux) {
                const active = linuxDesktop.pickActive(await linuxDesktop.listWindows());
                if (!active) return { success: false, error: 'No focused window was found.' };
                const windowInfo = { title: active.title, processName: active.processName, pid: active.pid, x: active.x, y: active.y, width: active.width, height: active.height };
                return {
                    success: true,
                    result: `Active window: "${windowInfo.title}" (${windowInfo.processName}) — Position: (${windowInfo.x}, ${windowInfo.y}), Size: ${windowInfo.width}x${windowInfo.height}`,
                    data: windowInfo
                };
            }

            // PowerShell command to get active window info
            const psCommand = `
        Add-Type @"
          using System;
          using System.Runtime.InteropServices;
          using System.Text;
          public class Win32 {
            [DllImport("user32.dll")]
            public static extern IntPtr GetForegroundWindow();
            [DllImport("user32.dll")]
            public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);
            [DllImport("user32.dll")]
            public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);
            [DllImport("user32.dll")]
            [return: MarshalAs(UnmanagedType.Bool)]
            public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
          }
          public struct RECT {
            public int Left, Top, Right, Bottom;
          }
"@
        $hwnd = [Win32]::GetForegroundWindow()
        $sb = New-Object System.Text.StringBuilder 256
        [Win32]::GetWindowText($hwnd, $sb, 256) | Out-Null
        $title = $sb.ToString()
        $pid = 0
        [Win32]::GetWindowThreadProcessId($hwnd, [ref]$pid) | Out-Null
        $proc = Get-Process -Id $pid -ErrorAction SilentlyContinue
        $rect = New-Object RECT
        [Win32]::GetWindowRect($hwnd, [ref]$rect) | Out-Null
        @{
          title = $title
          processName = $proc.ProcessName
          pid = $pid
          x = $rect.Left
          y = $rect.Top
          width = $rect.Right - $rect.Left
          height = $rect.Bottom - $rect.Top
        } | ConvertTo-Json
      `;

            const output = await execPromise(`powershell -NoProfile -Command "${psCommand.replace(/"/g, '\\"').replace(/\n/g, ' ')}"`, { timeout: 10000 });
            const windowInfo = JSON.parse(output);

            return {
                success: true,
                result: `Active window: "${windowInfo.title}" (${windowInfo.processName}) — Position: (${windowInfo.x}, ${windowInfo.y}), Size: ${windowInfo.width}x${windowInfo.height}`,
                data: windowInfo
            };
        } catch (err) {
            console.error('[DesktopManager] Get active window failed:', err.message);
            return { success: false, error: `Failed to get active window: ${err.message}` };
        }
    });

    // ═══════════════════════════════════════════════
    //  LIST ALL WINDOWS
    // ═══════════════════════════════════════════════
    ipcMain.handle('desktop-list-windows', async () => {
        try {
            // macOS: AppleScript via platform-utils (needs Accessibility permission)
            if (isMac) {
                const windowList = await macListWindows();
                const summary = windowList.map((w, i) => `${i + 1}. [${w.processName}] ${w.title}`).join('\n');
                return {
                    success: true,
                    result: `Found ${windowList.length} open windows:\n${summary}`,
                    data: windowList
                };
            }

            // Linux: the accessibility service lists every app's windows (Wayland and X11).
            if (isLinux) {
                const windowList = (await linuxDesktop.listWindows()).filter((w) => w.title);
                const summary = windowList.map((w, i) => `${i + 1}. [${w.processName}] ${w.title}`).join('\n');
                return {
                    success: true,
                    result: `Found ${windowList.length} open windows:\n${summary}`,
                    data: windowList.map((w) => ({ title: w.title, processName: w.processName, pid: w.pid }))
                };
            }

            const psCommand = `Get-Process | Where-Object { $_.MainWindowTitle -ne '' } | Select-Object ProcessName, Id, MainWindowTitle | ConvertTo-Json -Compress`;

            const output = await execPromise(`powershell -NoProfile -Command "${psCommand}"`, { timeout: 10000 });

            let windows = [];
            try {
                const parsed = JSON.parse(output);
                // PowerShell returns single object (not array) if only 1 window
                windows = Array.isArray(parsed) ? parsed : [parsed];
            } catch (e) {
                return { success: false, error: 'Failed to parse window list' };
            }

            const windowList = windows.map(w => ({
                title: w.MainWindowTitle,
                processName: w.ProcessName,
                pid: w.Id
            }));

            const summary = windowList.map((w, i) => `${i + 1}. [${w.processName}] ${w.title}`).join('\n');

            return {
                success: true,
                result: `Found ${windowList.length} open windows:\n${summary}`,
                data: windowList
            };
        } catch (err) {
            console.error('[DesktopManager] List windows failed:', err.message);
            return { success: false, error: `Failed to list windows: ${err.message}` };
        }
    });

    console.log('[DesktopManager] ✅ All 4 desktop control handlers registered successfully');
}

module.exports = { registerDesktopHandlers, pickScreenSource };
