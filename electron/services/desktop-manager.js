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

const { ipcMain, nativeImage, desktopCapturer, screen, shell } = require('electron');
const { exec, execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const { isMac, isLinux, macOpenApplication, macGetActiveWindow, macListWindows } = require('./platform-utils');
const linuxDesktop = require('./linux-desktop');
const screenShots = require('./screen-shots');
const { getLookSign } = require('./look-sign');
// Mouse / scroll arguments are type- and range-checked before robotjs sees them (docs/IPC_CHANNELS.md).
const { desktop: checkDesktop } = require('../main/ipc/channel-checks');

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

// Helper: sleep (non-blocking)
function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

// ═══════════════════════════════════════════════
//  OPEN APPLICATION — no shell strings (E-06)
// ═══════════════════════════════════════════════
// The old code ran `start "" "<appName>"` through cmd.exe, so a name such as
// `x" & powershell ... & "` ran commands. Now a name is either looked up in a fixed
// map, or resolved to an existing .exe / Start Menu shortcut and opened with
// shell.openPath (ShellExecute, no cmd). URI apps go through shell.openExternal.

// cmd / sh metacharacters, plus NUL. Anything with these is refused outright.
const BAD_APP_CHARS = /[&|<>^%"`$;!\r\n\0]/;
const LAUNCH_EXTS = new Set(['.exe', '.lnk', '.appref-ms']);

/** Returns an error message, or null when the name may be used. */
function checkAppName(name) {
    if (typeof name !== 'string' || !name.trim()) return 'No application name was given.';
    if (name.length > 260) return 'That application name is too long.';
    if (BAD_APP_CHARS.test(name)) return 'That application name has characters that are not allowed.';
    if (/^\s*[\\/]{2}/.test(name)) return 'Network (UNC) paths are not allowed.';
    return null;
}

// friendly name → { exe, paths?, pathCmd? } or { uri }. `paths` use %VAR% placeholders that
// are expanded from process.env here (never by a shell).
const WIN_APP_MAP = (() => {
    const chrome = { exe: 'chrome.exe', paths: ['%ProgramFiles%\\Google\\Chrome\\Application\\chrome.exe', '%ProgramFiles(x86)%\\Google\\Chrome\\Application\\chrome.exe', '%LOCALAPPDATA%\\Google\\Chrome\\Application\\chrome.exe'] };
    const edge = { exe: 'msedge.exe', paths: ['%ProgramFiles(x86)%\\Microsoft\\Edge\\Application\\msedge.exe', '%ProgramFiles%\\Microsoft\\Edge\\Application\\msedge.exe'] };
    const code = { exe: 'Code.exe', paths: ['%LOCALAPPDATA%\\Programs\\Microsoft VS Code\\Code.exe', '%ProgramFiles%\\Microsoft VS Code\\Code.exe'], pathCmd: 'code.cmd', label: 'visual studio code' };
    const obs = { exe: 'obs64.exe', paths: ['%ProgramFiles%\\obs-studio\\bin\\64bit\\obs64.exe'], label: 'obs studio' };
    const map = {
        'notepad': { exe: 'notepad.exe' },
        'calculator': { exe: 'calc.exe' }, 'calc': { exe: 'calc.exe' },
        'paint': { exe: 'mspaint.exe' }, 'mspaint': { exe: 'mspaint.exe' },
        'chrome': chrome, 'google chrome': chrome,
        'firefox': { exe: 'firefox.exe', paths: ['%ProgramFiles%\\Mozilla Firefox\\firefox.exe', '%ProgramFiles(x86)%\\Mozilla Firefox\\firefox.exe'] },
        'edge': edge, 'microsoft edge': edge,
        'explorer': { exe: 'explorer.exe' }, 'file explorer': { exe: 'explorer.exe' },
        'cmd': { exe: 'cmd.exe' }, 'command prompt': { exe: 'cmd.exe' },
        'powershell': { exe: 'powershell.exe' },
        'terminal': { exe: 'wt.exe' }, 'windows terminal': { exe: 'wt.exe' },
        'settings': { uri: 'ms-settings:' },
        'task manager': { exe: 'taskmgr.exe' },
        'control panel': { exe: 'control.exe' },
        'word': { exe: 'winword.exe' }, 'microsoft word': { exe: 'winword.exe' },
        'excel': { exe: 'excel.exe' }, 'microsoft excel': { exe: 'excel.exe' },
        'powerpoint': { exe: 'powerpnt.exe' }, 'microsoft powerpoint': { exe: 'powerpnt.exe' },
        'outlook': { exe: 'outlook.exe' },
        'onenote': { exe: 'onenote.exe' },
        'teams': { uri: 'msteams:' }, 'microsoft teams': { uri: 'msteams:' },
        'vs code': code, 'vscode': code, 'visual studio code': code, 'code': code,
        'spotify': { uri: 'spotify:' },
        'discord': { uri: 'discord:' },
        'slack': { uri: 'slack:' },
        'zoom': { uri: 'zoommtg:' },
        'whatsapp': { uri: 'whatsapp:' },
        'telegram': { uri: 'tg:' },
        'snipping tool': { exe: 'snippingtool.exe' },
        'snip & sketch': { uri: 'ms-screenclip:' }, 'snip and sketch': { uri: 'ms-screenclip:' },
        'obs': obs, 'obs studio': obs,
        'steam': { uri: 'steam:' },
        'vlc': { exe: 'vlc.exe', paths: ['%ProgramFiles%\\VideoLAN\\VLC\\vlc.exe', '%ProgramFiles(x86)%\\VideoLAN\\VLC\\vlc.exe'] },
        'gimp': { exe: 'gimp.exe' },
        'blender': { exe: 'blender.exe' },
    };
    return Object.freeze(map);
})();

const defaultLaunchDeps = () => ({
    env: process.env,
    isFile: (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } },
    readdir: (d) => { try { return fs.readdirSync(d, { withFileTypes: true }); } catch { return []; } },
    // `reg query "<App Paths key>" /ve` — fixed arguments, no shell.
    regDefault: (key) => new Promise((resolve) => {
        execFile('reg.exe', ['query', key, '/ve'], { timeout: 5000, windowsHide: true }, (err, stdout) => {
            if (err) return resolve(null);
            const m = /REG_(?:EXPAND_)?SZ\s+(.+)\s*$/m.exec(String(stdout));
            resolve(m ? m[1].trim().replace(/^"(.*)"$/, '$1') : null);
        });
    }),
});

function expandEnv(p, env) {
    let missing = false;
    const out = p.replace(/%([^%]+)%/g, (_, k) => {
        const v = env[k] ?? env[Object.keys(env).find((e) => e.toLowerCase() === k.toLowerCase())];
        if (!v) missing = true;
        return v || '';
    });
    return missing ? null : out;
}

const isUnc = (p) => /^[\\/]{2}/.test(p);
const isDrivePath = (p) => /^[a-zA-Z]:[\\/]/.test(p);

function findOnPath(fileName, deps) {
    const dirs = String(deps.env.PATH || deps.env.Path || '').split(';').map((d) => d.trim().replace(/^"(.*)"$/, '$1')).filter((d) => d && isDrivePath(d));
    for (const dir of dirs) {
        const full = path.win32.join(dir, fileName);
        if (deps.isFile(full)) return full;
    }
    return null;
}

/** Start Menu shortcut whose name matches the label (exact first, then prefix, then contains). */
function findStartMenuShortcut(label, deps) {
    const want = label.toLowerCase().trim();
    if (want.length < 2) return null;
    const roots = [
        expandEnv('%APPDATA%\\Microsoft\\Windows\\Start Menu\\Programs', deps.env),
        expandEnv('%ProgramData%\\Microsoft\\Windows\\Start Menu\\Programs', deps.env),
    ].filter(Boolean);
    const found = [];
    const walk = (dir, depth) => {
        if (depth > 3 || found.length > 2000) return;
        for (const ent of deps.readdir(dir)) {
            const full = path.win32.join(dir, ent.name);
            if (ent.isDirectory()) walk(full, depth + 1);
            else if (/\.lnk$/i.test(ent.name)) found.push({ full, base: ent.name.slice(0, -4).toLowerCase() });
        }
    };
    roots.forEach((r) => walk(r, 0));
    const pick = found.find((f) => f.base === want)
        || found.find((f) => f.base.startsWith(want))
        || (want.length >= 3 ? found.find((f) => f.base.includes(want)) : null);
    return pick ? pick.full : null;
}

async function resolveExe(spec, label, deps) {
    for (const p of spec.paths || []) {
        const full = expandEnv(p, deps.env);
        if (full && deps.isFile(full)) return full;
    }
    const onPath = findOnPath(spec.exe, deps);
    if (onPath) return onPath;
    if (spec.pathCmd) {
        // e.g. "...\Microsoft VS Code\bin\code.cmd" → "...\Microsoft VS Code\Code.exe"
        const cmd = findOnPath(spec.pathCmd, deps);
        if (cmd) {
            const exe = path.win32.join(path.win32.dirname(cmd), '..', spec.exe);
            if (deps.isFile(exe)) return exe;
        }
    }
    for (const hive of ['HKCU', 'HKLM']) {
        const val = await deps.regDefault(`${hive}\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\${spec.exe}`);
        const full = val ? expandEnv(val, deps.env) : null;
        if (full && isDrivePath(full) && deps.isFile(full)) return full;
    }
    return findStartMenuShortcut(spec.label || label, deps);
}

/**
 * Turns a spoken/typed app name into something to open without a shell:
 * `{ uri }` for protocol apps, `{ file }` for an existing .exe / .lnk, or null.
 */
async function resolveWindowsLaunch(appName, deps = defaultLaunchDeps()) {
    const raw = String(appName || '').trim();
    const key = raw.toLowerCase();
    const known = Object.prototype.hasOwnProperty.call(WIN_APP_MAP, key) ? WIN_APP_MAP[key] : null;
    if (known) return known.uri ? { uri: known.uri } : (await resolveExe(known, key, deps).then((file) => (file ? { file } : null)));
    if (checkAppName(raw)) return null;
    if (isUnc(raw)) return null;
    // A full path: only an existing local .exe / shortcut.
    if (isDrivePath(raw)) {
        const ext = path.win32.extname(raw).toLowerCase();
        return LAUNCH_EXTS.has(ext) && deps.isFile(raw) ? { file: path.win32.normalize(raw) } : null;
    }
    // A bare name: letters, digits, spaces and a few safe signs only.
    if (!/^[\p{L}\p{N} ._+'()-]{1,80}$/u.test(raw) || raw.includes('..')) return null;
    const exe = /\.exe$/i.test(raw) ? raw : `${raw}.exe`;
    const file = await resolveExe({ exe, label: raw.replace(/\.exe$/i, '') }, key, deps);
    return file ? { file } : null;
}

async function openExternalSafe(uri) {
    try { await shell.openExternal(uri); return ''; } catch (err) { return err?.message || 'failed'; }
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
    //  MOUSE MOVE
    // ═══════════════════════════════════════════════
    ipcMain.handle('desktop-mouse-move', async (event, payload) => {
        try {
            const { x, y, smooth } = checkDesktop.move(payload);
            const r = getRobot();
            await r.whenReady?.(); // Wayland: the portal session (asks once); a refusal is the error below
            const targetX = Math.round(x);
            const targetY = Math.round(y);

            if (smooth) {
                // Smooth animated movement
                r.moveMouseSmooth(targetX, targetY);
            } else {
                r.moveMouse(targetX, targetY);
            }

            const pos = r.getMousePos();
            return {
                success: true,
                result: `Mouse moved to (${pos.x}, ${pos.y})`,
                position: { x: pos.x, y: pos.y }
            };
        } catch (err) {
            console.error('[DesktopManager] Mouse move failed:', err.message);
            return { success: false, error: `Mouse move failed: ${err.message}` };
        }
    });

    // ═══════════════════════════════════════════════
    //  MOUSE CLICK
    // ═══════════════════════════════════════════════
    ipcMain.handle('desktop-mouse-click', async (event, payload) => {
        try {
            const { x, y, button, doubleClick } = checkDesktop.click(payload);
            const r = getRobot();
            await r.whenReady?.(); // Wayland: the portal session (asks once); a refusal is the error below

            // Move to coordinates if provided
            if (x !== undefined && y !== undefined && x !== null && y !== null) {
                r.moveMouse(Math.round(x), Math.round(y));
                // Small delay to ensure cursor has moved before clicking
                await sleep(50);
            }

            const mouseButton = button || 'left';

            if (doubleClick) {
                r.mouseClick(mouseButton, true); // true = double click
            } else {
                r.mouseClick(mouseButton);
            }

            const pos = r.getMousePos();
            return {
                success: true,
                result: `${doubleClick ? 'Double-clicked' : 'Clicked'} ${mouseButton} button at (${pos.x}, ${pos.y})`,
                position: { x: pos.x, y: pos.y }
            };
        } catch (err) {
            console.error('[DesktopManager] Mouse click failed:', err.message);
            return { success: false, error: `Mouse click failed: ${err.message}` };
        }
    });

    // ═══════════════════════════════════════════════
    //  MOUSE DRAG
    // ═══════════════════════════════════════════════
    ipcMain.handle('desktop-mouse-drag', async (event, payload) => {
        try {
            const { startX, startY, endX, endY, button } = checkDesktop.drag(payload);
            const r = getRobot();
            await r.whenReady?.(); // Wayland: the portal session (asks once); a refusal is the error below
            const mouseButton = button || 'left';

            // Move to start position
            r.moveMouse(Math.round(startX), Math.round(startY));
            await sleep(100);

            // Press mouse button down
            r.mouseToggle('down', mouseButton);
            await sleep(100);

            // Move to end position (smooth for better drag behavior)
            r.moveMouseSmooth(Math.round(endX), Math.round(endY));
            await sleep(100);

            // Release mouse button
            r.mouseToggle('up', mouseButton);

            return {
                success: true,
                result: `Dragged from (${startX}, ${startY}) to (${endX}, ${endY}) using ${mouseButton} button`
            };
        } catch (err) {
            console.error('[DesktopManager] Mouse drag failed:', err.message);
            return { success: false, error: `Mouse drag failed: ${err.message}` };
        }
    });

    // ═══════════════════════════════════════════════
    //  MOUSE TOGGLE (press / release — for gesture drag)
    // ═══════════════════════════════════════════════
    ipcMain.handle('desktop-mouse-toggle', async (event, payload) => {
        try {
            const { down, button } = checkDesktop.toggle(payload);
            const r = getRobot();
            await r.whenReady?.(); // Wayland: the portal session (asks once); a refusal is the error below
            const mouseButton = button || 'left';
            r.mouseToggle(down ? 'down' : 'up', mouseButton);
            return { success: true, result: `Mouse ${down ? 'down' : 'up'} (${mouseButton})` };
        } catch (err) {
            console.error('[DesktopManager] Mouse toggle failed:', err.message);
            return { success: false, error: `Mouse toggle failed: ${err.message}` };
        }
    });

    // ═══════════════════════════════════════════════
    //  DESKTOP SCROLL
    // ═══════════════════════════════════════════════
    ipcMain.handle('desktop-scroll', async (event, payload) => {
        try {
            const { direction, amount, x, y } = checkDesktop.scroll(payload);
            const r = getRobot();
            await r.whenReady?.(); // Wayland: the portal session (asks once); a refusal is the error below
            const scrollAmount = amount || 5;

            // Move to position if coordinates provided
            if (x !== undefined && y !== undefined && x !== null && y !== null) {
                r.moveMouse(Math.round(x), Math.round(y));
                await sleep(50);
            }

            // RobotJS scrollMouse: positive = up, negative = down
            const scrollValue = direction === 'up' ? scrollAmount : -scrollAmount;
            r.scrollMouse(0, scrollValue);

            return {
                success: true,
                result: `Scrolled ${direction} by ${scrollAmount} clicks`
            };
        } catch (err) {
            console.error('[DesktopManager] Scroll failed:', err.message);
            return { success: false, error: `Scroll failed: ${err.message}` };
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

    // ═══════════════════════════════════════════════
    //  OPEN APPLICATION
    // ═══════════════════════════════════════════════
    ipcMain.handle('desktop-open-application', async (event, payload) => {
        const appName = payload && typeof payload.appName === 'string' ? payload.appName : '';
        // Fixed Windows map entries (e.g. "snip & sketch") never reach a shell, so they skip the check.
        const knownWin = !isMac && !isLinux && Object.prototype.hasOwnProperty.call(WIN_APP_MAP, appName.toLowerCase().trim());
        const bad = knownWin ? null : checkAppName(appName);
        if (bad) return { success: false, error: bad };
        try {
            // macOS: `open -a` via platform-utils (own app-name mapping). The name was checked above,
            // so no quote / $ / backtick can reach its shell string.
            if (isMac) {
                await macOpenApplication(appName);
                await sleep(1000);
                return { success: true, result: `Application "${appName}" launched successfully` };
            }
            // Linux: an installed app by its launcher name (.desktop entry), started without a shell.
            if (isLinux) {
                const opened = await linuxDesktop.openApplication(appName);
                if (opened.error) return { success: false, error: opened.error.startsWith('Could not find') ? opened.error : `Could not open "${appName}": ${opened.error}` };
                await sleep(1000);
                return { success: true, result: `Application "${opened.name}" launched successfully` };
            }
            const target = await resolveWindowsLaunch(appName);
            if (!target) return { success: false, error: `Could not find an application called "${appName}" on this PC.` };
            const err = target.uri ? await openExternalSafe(target.uri) : await shell.openPath(target.file);
            if (err) return { success: false, error: `Could not open "${appName}": ${err}` };
            await sleep(1000);
            return { success: true, result: `Application "${appName}" launched successfully` };
        } catch (err) {
            console.warn('[DesktopManager] Open application failed:', err.message);
            return { success: false, error: `Could not open "${appName}".` };
        }
    });

    console.log('[DesktopManager] ✅ All 8 desktop control handlers registered successfully');
}

module.exports = { registerDesktopHandlers, checkAppName, resolveWindowsLaunch, WIN_APP_MAP, pickScreenSource };
