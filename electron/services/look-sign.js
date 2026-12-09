// ═══════════════════════════════════════════════════════════════
//  LookSign — "Jarvis is looking at this screen", on the screen being pictured
//
//  A one-shot picture of the screen (the screenshot tool, an Awareness look)
//  puts a short edge glow and a small label on exactly the screen(s) in the
//  picture. Each is its own window on that screen: always on top, click-through,
//  never focused, with no taskbar button, so it shows when Jarvis is minimised
//  or on another monitor.
//
//  It never lands in the picture it announces, by ORDER, not by hiding it from
//  capture: `beforeCapture()` closes any sign still showing (and waits a moment
//  for the screen to redraw) before a picture is taken, and `flash()` shows the
//  new sign right after the picture is taken, for the seconds the model reads it.
//
//  While computer control runs, its own glow (jarvis-computer/overlay_hud.py,
//  excluded from capture) is already on every screen, so this sign stays away
//  and also leaves the agents' pictures alone (`setSteady`).
//
//  The windows exist only while a sign shows: a hidden window left behind would
//  keep the app from quitting when its last real window closes.
// ═══════════════════════════════════════════════════════════════

const FLASH_MS = 2600;
// After closing a sign, this long for the screen to redraw before a picture.
const CLEAR_MS = 90;

const LABEL = 'Jarvis is looking at this screen';

function signPage(label) {
  const text = String(label).replace(/[<>&"]/g, '');
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<style>
html,body{margin:0;height:100%;overflow:hidden;background:transparent;font-family:"Segoe UI",system-ui,sans-serif}
.glow{position:fixed;inset:0;border-radius:6px;box-shadow:inset 0 0 0 3px rgba(56,189,248,.95),inset 0 0 38px 10px rgba(56,189,248,.55);animation:in .25s ease-out both,out .45s ease-in ${FLASH_MS - 450}ms both}
.label{position:fixed;top:14px;left:50%;transform:translateX(-50%);display:flex;align-items:center;gap:8px;padding:7px 14px 7px 11px;border-radius:999px;background:rgba(8,18,28,.92);border:1px solid rgba(56,189,248,.7);color:#e2f3fb;font-size:13px;font-weight:600;white-space:nowrap;box-shadow:0 6px 22px rgba(0,0,0,.45);animation:in .25s ease-out both,out .45s ease-in ${FLASH_MS - 450}ms both}
.eye{width:16px;height:10px;border:2px solid #38bdf8;border-radius:50%/60%;position:relative}
.eye:after{content:"";position:absolute;left:50%;top:50%;width:5px;height:5px;margin:-2.5px;border-radius:50%;background:#38bdf8}
@keyframes in{from{opacity:0}to{opacity:1}}@keyframes out{from{opacity:1}to{opacity:0}}
</style></head><body><div class="glow"></div><div class="label" role="status"><span class="eye"></span>${text}</div></body></html>`;
}

class LookSign {
  /**
   * @param {{ BrowserWindow?: Function, screen?: object, app?: object, setTimeout?: Function, clearTimeout?: Function, platform?: string }} deps
   *   Electron's own by default; tests pass stand-ins.
   */
  constructor(deps = {}) {
    this._deps = deps;
    this._windows = new Map();   // display id -> BrowserWindow
    this._timer = null;
    this._steady = false;
    this._hookedQuit = false;
  }

  _electron() {
    if (this._deps.BrowserWindow && this._deps.screen) return this._deps;
    const electron = require('electron');
    return { BrowserWindow: electron.BrowserWindow, screen: electron.screen, app: electron.app, ...this._deps };
  }

  _later(fn, ms) {
    const set = this._deps.setTimeout || setTimeout;
    const timer = set(fn, ms);
    timer?.unref?.();
    return timer;
  }

  /** Computer control's own glow is on every screen (true) or gone (false). */
  setSteady(on) {
    this._steady = Boolean(on);
    if (this._steady) this.closeAll();
  }

  get steady() { return this._steady; }

  /** Is a sign on screen right now? */
  get showing() { return this._windows.size > 0; }

  /**
   * Call right before a picture is taken: no sign of an earlier look may be in it.
   * Resolves at once when nothing was showing.
   */
  async beforeCapture() {
    if (!this.showing) return;
    this.closeAll();
    await new Promise((resolve) => this._later(resolve, CLEAR_MS));
  }

  /**
   * Show the sign on these screens (Electron display ids), right after their picture was taken.
   * Returns the ids it shows on ([] while computer control's own glow is up).
   */
  flash(displayIds, { ms = FLASH_MS, label = LABEL } = {}) {
    if (this._steady) return [];
    const { BrowserWindow, screen, app } = this._electron();
    let displays = [];
    try { displays = screen.getAllDisplays(); } catch { return []; }
    const wanted = new Set((Array.isArray(displayIds) ? displayIds : []).map(String));
    const targets = displays.filter((d) => wanted.has(String(d.id)));
    this.closeAll();
    if (!targets.length) return [];
    if (!this._hookedQuit && app?.once) {
      this._hookedQuit = true;
      try { app.once('before-quit', () => this.closeAll()); } catch { /* tests */ }
    }
    const page = `data:text/html;charset=utf-8,${encodeURIComponent(signPage(label))}`;
    for (const display of targets) {
      const { x, y, width, height } = display.bounds;
      let win;
      try {
        win = new BrowserWindow({
          x, y, width, height,
          frame: false, transparent: true, backgroundColor: '#00000000', hasShadow: false,
          resizable: false, movable: false, minimizable: false, maximizable: false, fullscreenable: false,
          focusable: false, skipTaskbar: true, alwaysOnTop: true, show: false,
          title: 'Jarvis is looking',
          webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false, spellcheck: false },
        });
      } catch (err) {
        console.warn('[LookSign] could not open the sign:', err?.message || err);
        continue;
      }
      try {
        win.setIgnoreMouseEvents(true);
        win.setAlwaysOnTop(true, 'screen-saver');
        if (this._deps.platform === 'darwin' || process.platform === 'darwin') win.setVisibleOnAllWorkspaces?.(true, { visibleOnFullScreen: true });
        // Electron places a window by DIP; pin it to the screen's own bounds again once it exists.
        win.setBounds({ x, y, width, height });
      } catch { /* a missing nicety, the sign still shows */ }
      win.once?.('ready-to-show', () => { try { if (!win.isDestroyed()) win.showInactive(); } catch { /* closed */ } });
      Promise.resolve(win.loadURL(page)).catch(() => { /* closed before it loaded */ });
      this._windows.set(String(display.id), win);
    }
    this._timer = this._later(() => { this._timer = null; this.closeAll(); }, ms);
    return [...this._windows.keys()];
  }

  /** Take every sign down now. */
  closeAll() {
    if (this._timer) { (this._deps.clearTimeout || clearTimeout)(this._timer); this._timer = null; }
    for (const win of this._windows.values()) {
      try { if (!win.isDestroyed()) win.destroy(); } catch { /* gone */ }
    }
    this._windows.clear();
  }
}

// One sign for the whole app: the screenshot tool, Awareness and computer control share it.
let shared = null;
function getLookSign() {
  if (!shared) shared = new LookSign();
  return shared;
}

module.exports = { LookSign, getLookSign, signPage, FLASH_MS, CLEAR_MS, LABEL };
