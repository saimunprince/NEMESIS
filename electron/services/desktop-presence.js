// ═══════════════════════════════════════════════════════════════════════════
//  Desktop Presence — Jarvis app ki window se nikal kar desktop par
// ═══════════════════════════════════════════════════════════════════════════
//
//  Do cheezein, dono user ki marzi se (title bar → Desktop):
//
//   1. Overlay ("Live on desktop"): Jarvis minimize ho to character desktop
//      par reh jata hai — ek chhoti, shaffaf, hamesha-upar window. Pakki jagah:
//      screen ke UPAR BEECH mein, upar ke kinare se juda kaala "notch" (Taby /
//      Dynamic Island jaisa — 7 Nov). Chup ho to chhota; hover ya baat
//      par neeche khul kar poora character (renderer: PresenceOverlay).
//      Ghaseetna nahi. Wahin se baat shuru/band, mic,
//      New | Classic, aur wapas poori app. Khaali
//      hissa click-through hai: character ke aas paas ka click neeche wali app
//      ko jata hai. Bari window wapas khuli → overlay ghayab (ek waqt mein ek
//      hi Jarvis nazar aaye).
//
//   2. Living wallpaper (Windows, and GNOME on Linux): desktop icons ke PEECHE Jarvis ki
//      apni duniya — ek window jo wallpaper ki satah par lagti hai
//      (Windows: desktop-presence-native.js. GNOME: a small GNOME Shell extension shipped with
//      Jarvis shows a live copy of the window as the desktop background,
//      electron/platform/gnome-wallpaper.js + extensions/gnome-wallpaper; the first time it
//      needs one log out and back in, and the toggle's status line says so). Character jahan khara ho roshni wahin;
//      bole to roshni zara tez (lehrein nahi). Bari window / koi app desktop dhaanp le to rendering
//      ruk jati hai.
//
//  Voice yahan nahi chalti. Voice hamesha bari window ke renderer mein hai
//  (minimize ho kar bhi chalti rehti hai); wo yahan apni halat
//  (`presence:snapshot`) aur awaaz ki lehar (`presence:frame`, ~30/s, worker
//  ki ghari se — minimize window ki aam ghari 1/s par atak jati hai) bhejti
//  hai. Ye class sirf in dono ko overlay/wallpaper tak pohanchati hai, aur
//  overlay ke hukm (`presence:command`) wapas bari window ko.
//
//  Kuch bhi ghalat ho to app par asar nahi: overlay na bane to minimize aam
//  minimize hai; wallpaper na lage to toggle khud band ho kar wajah batata hai.
//
//  3. Background (Start with Windows, 24 Nov 2026): PC start par bari window
//     CHHUPI chalti hai (taskbar mein bhi nahi) aur floating hi Jarvis ka
//     chehra hota hai — floating ka apna on/off us waqt nahi dekha jata (yehi
//     setting ka waada hai). Floating abhi na dikh sake (Face Lock, login /
//     net nahi) to bhi background bana rehta hai: app tayyar hote hi floating
//     khud aata hai, aur tab tak Jarvis Start menu / desktop icon se foran
//     khulti hai. Sirf user ka "Turn off floating" background khatam karta hai.

const { app, BrowserWindow, ipcMain, screen, powerMonitor } = require('electron');
const fs = require('fs');
const path = require('path');
const { PresenceNative } = require('./desktop-presence-native');
const placement = require('./presence-placement');
const floating = require('../platform/floating-windows');
const gnomeWallpaper = require('../platform/gnome-wallpaper');

const PRELOAD = path.join(__dirname, '..', 'preload.js');

// ── Overlay ka naap (CSS px = DIP) ─────────────────────────────────────────
// src/lib/presence/layout.ts mein bhi BILKUL yehi — dono saath badlein.
const STAGE = { s: 150, m: 210, l: 280 };
const CAPTION = 34;
const BAR = 52;
const GAP = 6; // card aur neeche wali cheez (menu / soch) ke beech
const BELOW = 336; // card ke neeche: ⋯ menu poora samaye (~300px, rows pakki oonchai) + saaya — menu kabhi kata nahi
const MIN_WIDTH = 412; // khula panel 376px (patti sab buttons ke saath ~360px) + dono taraf saaye ki jagah
const SIDE = 48;

const overlayBox = (size) => {
  const stage = STAGE[size] || STAGE.m;
  return {
    width: Math.max(MIN_WIDTH, stage + SIDE * 2),
    height: stage + 4 + CAPTION + BAR + 8 + GAP + BELOW,
    stage,
  };
};

const HIDE_ANIMATION_MS = 220;
const GHOST_POLL_MS = 600;
const WALLPAPER_START_DELAY_MS = 3_000;
const WALLPAPER_MAX_RETRIES = 3;
const WALLPAPER_FADE_IN_MS = 900;
const WALLPAPER_FADE_OUT_MS = 600;
// GNOME: how often, while the wallpaper is on, the extension's state file is read to notice that
// the extension let the window go (turned off in the Extensions app).
const GNOME_DETACH_POLL_MS = 3_000;

// size / show / hideInCalls 14 Nov se pakke (UI se hataye): 'm', 'always' (chup ho to bhi
// upar patli lakeer), call par khud chhupna. Neeche 'active' wala raasta ab nahi chalta.
// stayOpen (16 Dec 2026, "Stay open while talking" in the floating window's menu): the card stays
// open for the whole voice conversation, as it did before. Off (the default): it opens under the
// pointer and tucks back to the slim tab. Only the page acts on it (PresenceOverlay); here it is
// checked, kept in desktop-presence.json and sent with the rest.
// Roamies ideas (19 Dec 2026, docs/ROAMIES_IDEAS_PLAN.md), each off by default:
//   placement        R7: 'top' (the notch, as before), 'corner' or 'mouse' (presence-placement.js)
//   hideFromCapture  R1: the floating window is kept out of screen pictures, so Jarvis does not
//                    see itself. It is then also kept out of the user's own screenshots and
//                    screen shares, which is why it is a choice. Not the look sign: its order
//                    rule (look-sign.js) already keeps it out of Jarvis's pictures, and as a
//                    full-screen see-through window it could come out as a black screen in a
//                    share (computer-overlay.js records such a black window).
//   showReplies      R12: a finished reply shows under the floating orb for a while
//   keepReplies      R12 "Keep replies up": every reply shown stays until it is closed
const DEFAULT_PREFS = Object.freeze({
  enabled: false, size: 'm', wallpaper: false, show: 'always', hideInCalls: true, stayOpen: false,
  placement: placement.DEFAULT_PLACEMENT, hideFromCapture: false, showReplies: false, keepReplies: false,
});
// R7 "beside the mouse": the pointer is read this often while the floating window shows (first
// value). "Corner": how often the screen under the mouse is checked.
const FOLLOW_TICK_MS = 33;
const CORNER_CHECK_MS = 500;
// R12: a reply sent to the floating window is cut to this many characters (the page scrolls it).
const REPLY_MAX = 1200;
// Baat khatam: 'active' mode mein patti foran ghayab nahi — itni der "khatam" dikhe.
const ACTIVE_LINGER_MS = 4_000;
// Doosri app (Zoom / Meet / Teams) mic le: itni der lagataar le tab chhupo — dictation
// (Wispr Flow jaisi chand second ki) par floating jhapke nahi. Mic chhoote to foran wapas.
const MIC_HIDE_AFTER_MS = 6_000;
// Mouse overlay se hata: itni der baad hi chhupao (renderer ka menu band hone ka waqt) —
// user ne abhi "When active" chuna ho to floating us ke haath ke neeche se gayab na ho.
const POINTER_LEAVE_SYNC_MS = 650;
const COMMANDS = new Set(['toggle', 'mute', 'lane', 'stop-work', 'settings', 'ptt', 'listen']);
// 'listen' (new interface's floating window): how the next conversation listens.
const LISTEN_MODES = new Set(['conversation', 'ptt']);
const PTT_STATES = new Set(['down', 'up']);
const LANES = new Set(['beta', 'standard']);
const AGENT_BUSY = new Set(['starting', 'running', 'stopping']);

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const clamp01 = (v) => (Number.isFinite(v) ? clamp(v, 0, 1) : 0);

/** A snapshot without its reply (R12): the wallpaper never gets one, nor the floating window unless asked. */
const withoutReply = (snapshot) => {
  if (!snapshot || typeof snapshot !== 'object' || !('reply' in snapshot)) return snapshot;
  const { reply: _reply, ...rest } = snapshot;
  return rest;
};

/** The box that holds every rect in the list. */
const boxOf = (rects) => {
  const left = Math.min(...rects.map((r) => r.x));
  const top = Math.min(...rects.map((r) => r.y));
  const right = Math.max(...rects.map((r) => r.x + r.width));
  const bottom = Math.max(...rects.map((r) => r.y + r.height));
  return { x: left, y: top, width: right - left, height: bottom - top };
};

/** Saari screens ka mila-jula dabba (DIP). */
const virtualBounds = () => boxOf(screen.getAllDisplays().map((d) => d.bounds));

/**
 * A rect in the wallpaper window's own pixels. The helper stretches that window over the virtual
 * screen in REAL pixels. With screens at different scale factors Electron's DIP rects are not in
 * the same proportions as the real ones (a 2560 px screen at 150% is 1707 DIP wide, the 1920 px
 * screen beside it at 100% is 1920), so every position sent to the wallpaper page is measured in
 * real pixels. With one scale factor on all screens both give the same fractions.
 */
const realRect = (rect) => {
  if (typeof screen.dipToScreenRect !== 'function') return rect; // macOS: one unit everywhere
  try {
    const r = screen.dipToScreenRect(null, rect);
    if (r && r.width > 0 && r.height > 0) return r;
  } catch { /* fall back to the DIP rect */ }
  return rect;
};

/**
 * Where each screen is inside the one wallpaper window, as fractions (0..1) of the box around all
 * of them. `rects`: [{ x, y, width, height, primary }] in one unit. Screens left of or above the
 * primary have negative x / y; the box's own corner is taken off, so no fraction is negative.
 */
const wallpaperLayout = (rects) => {
  const list = (Array.isArray(rects) ? rects : []).filter((r) => r && r.width > 0 && r.height > 0);
  if (list.length === 0) return { width: 0, height: 0, displays: [] };
  const v = boxOf(list);
  return {
    width: v.width,
    height: v.height,
    displays: list.map((r) => ({
      x: (r.x - v.x) / v.width,
      y: (r.y - v.y) / v.height,
      width: r.width / v.width,
      height: r.height / v.height,
      primary: r.primary === true,
    })),
  };
};

/** A point as fractions of the box around `rects` (same unit as the point). */
const fractionIn = (rects, point) => {
  const v = boxOf(rects);
  return { x: (point.x - v.x) / v.width, y: (point.y - v.y) / v.height };
};

/**
 * Hamari apni exe / sidecars (wake word ka python, voice engine) — ye mic lein to wo
 * "meeting" nahi. Windows registry NonPackaged app ka raasta '#' se likhta hai
 * (C:#Program Files#...). Chhote huroof, prefix se milate hain; '*' = sirf naam ka aakhir.
 */
const ownMicPaths = () => {
  const toKey = (p) => String(p || '').replace(/[\\/]+/g, '#').toLowerCase();
  const list = new Set();
  const add = (p) => { if (p) list.add(toKey(p).replace(/#+$/, '') + '#'); };
  add(path.dirname(process.execPath));
  add(process.resourcesPath);
  try { add(app.getAppPath()); } catch { /* */ }
  try { add(app.getPath('userData')); } catch { /* */ }
  // Dev mein wake word system ka python chalata hai (raasta pata nahi) — dev mein python ko apna maano.
  if (!app.isPackaged) { list.add('*#python.exe'); list.add('*#pythonw.exe'); }
  return [...list];
};

class DesktopPresence {
  /**
   * @param {{
   *   userDataDir: string,
   *   loadPage: (win: BrowserWindow, query: string, label: string) => void,
   *   isLocked?: () => boolean,
   *   openMain?: () => void,
   * }} opts
   *   openMain: bari window aage lane ka host ka apna tareeqa (chhupi window pehli dafa
   *     maximize ho kar khule) — na ho to yahan ka aam restore/show.
   *   canFollow / captureMode / excludeFromCapture: the platform answers, injected by tests only
   *     (electron/platform/floating-windows.js by default).
   *   gnome: the GNOME wallpaper path (electron/platform/gnome-wallpaper.js API), or null for
   *     none; injected by tests only. By default it is used where the Windows helper is not
   *     and gnomeWallpaper.supportInfo() says this session can.
   */
  constructor({ userDataDir, loadPage, isLocked, openMain, canFollow, captureMode, excludeFromCapture, gnome }) {
    this.file = path.join(userDataDir, 'desktop-presence.json');
    this.canFollow = typeof canFollow === 'boolean' ? canFollow : floating.canFollowPointer();
    this.captureMode = typeof captureMode === 'string' ? captureMode : floating.captureExclusionMode();
    this.excludeFromCapture = typeof excludeFromCapture === 'function' ? excludeFromCapture : floating.setCaptureExclusion;
    this.protectedWins = new WeakSet();
    this.captureWarned = false;
    this.prefs = this._load();
    // R7: where the card sits in the window, and the "beside the mouse" / corner watch.
    this.place = { anchor: 'top', align: 'center' };
    this.displayId = null;
    this.followTimer = null;
    this.followEvery = 0;
    this.followAt = 0;
    this.followTarget = null;
    // R12: the reply that was already there when "Show replies" was turned on (never shown).
    this.replyFloor = null;
    this.loadPage = loadPage;
    this.isLocked = typeof isLocked === 'function' ? isLocked : () => false;
    this.openMainHook = typeof openMain === 'function' ? openMain : null;
    // Bari window chhupi chal rahi hai (quiet start) — floating hi Jarvis ka chehra.
    this.background = false;
    this.native = PresenceNative.supported() ? new PresenceNative({ dir: path.join(userDataDir, 'presence') }) : null;
    // GNOME (Linux): the wallpaper only, through the shipped shell extension. The overlay's
    // screen watch (covered / full screen / mic) stays a Windows-helper thing: on Linux the
    // wallpaper simply keeps drawing, and pauses on battery as the page already does.
    const gnomeSupport = gnome === undefined && !this.native ? gnomeWallpaper.supportInfo() : null;
    this.gnome = gnome !== undefined ? gnome : (gnomeSupport && gnomeSupport.supported ? gnomeWallpaper : null);
    /** Why there is no wallpaper here ('' when there is one): 'not-gnome', 'no-tool', 'no-session', 'not-linux'. */
    this.wallpaperReason = this.native || this.gnome ? '' : (gnomeSupport ? gnomeSupport.reason : 'not-linux');
    /** GNOME: the extension's state ('active', 'needs-logout', 'disabled', 'error', 'not-installed'), null before asked. */
    this.gnomeHost = null;
    this.gnomeBusy = false;
    this.gnomeDetachTimer = null;
    this.wallpaperShownAt = 0;

    this.main = null;
    this.hostReady = false;
    this.snapshot = null;

    this.overlay = null;
    this.overlayLoaded = false;
    this.wantOverlay = false;
    this.overlayOnScreen = false;
    this.hideTimer = null;

    this.wallpaper = null;
    this.wallpaperStatus = 'off';
    this.wallpaperError = null;
    this.wallpaperRetries = 0;
    this.wallpaperClosing = false;
    this.wallpaperStartTimer = null;
    this.wallpaperActive = false;

    this.screenState = { fullscreen: false, covered: false, mic: false };
    this.micHidden = false;
    this.pointerInside = false;
    this.pointerTimer = null;
    this.micTimer = null;
    this.activeUntil = 0;
    this.wasActive = false;
    this.activeTimer = null;
    this.systemLocked = false;
    this.suspended = false;
    this.onBattery = false;

    this.agents = [];
    this.ghost = false;
    this.ghostTimer = null;

    this.framesWanted = false;
    this.ipcRegistered = false;

    if (this.native) {
      this.native.on('screen', (state) => this._onScreen(state));
      this.native.setMicIgnore(ownMicPaths());
    }
  }

  // ── Bahar se jorna ────────────────────────────────────────────────────────

  attachMainWindow(win) {
    if (!win || win.isDestroyed()) return;
    this.main = win;
    this.hostReady = false;
    win.on('minimize', () => this._onMainMinimize());
    win.on('restore', () => this._onMainRestore());
    win.on('show', () => { if (!win.isMinimized()) this._onMainRestore(); });
    win.on('closed', () => {
      if (this.main === win) this.main = null;
      this.hostReady = false;
      this._destroyAll();
    });
  }

  /** Screen par kaam karne wala agent (ComputerOverlay jaisa: getState().phase). Chale to overlay raasta chhorta hai. */
  watchScreenAgent(agent) {
    if (agent && typeof agent.getState === 'function') this.agents.push(agent);
  }

  /** Face Lock laga: character desktop se hat jaye. */
  handleLock() {
    if (!this.wantOverlay) return;
    this.wantOverlay = false;
    this._syncOverlay();
    this._afterOverlayChange();
  }

  /**
   * Quiet start: bari window chhupi hai (true) ya ab user ke saamne (false — us ka 'show'
   * khud floating hata deta hai). true par floating foran (agar app tayyar ho), warna
   * `presence:host-ready` par.
   */
  setBackground(on) {
    const next = Boolean(on);
    if (next === this.background) return;
    this.background = next;
    if (next) this._presentForBackground();
  }

  registerIpc() {
    if (this.ipcRegistered) return;
    this.ipcRegistered = true;

    ipcMain.handle('presence:get-state', () => {
      // GNOME, waiting for a login or for the extension to be turned on: look again now that the
      // menu is open (the answer comes as a 'presence:state' broadcast).
      if (this.gnome && this.prefs.wallpaper && this.wallpaperStatus === 'waiting') void this._startWallpaper();
      return this._state();
    });
    ipcMain.handle('presence:set-prefs', (_event, patch) => this._setPrefs(patch));
    ipcMain.handle('presence:go-desktop', () => {
      this._setPrefs({ enabled: true });
      const main = this.main;
      if (main && !main.isDestroyed()) main.minimize();
      return this._state();
    });

    // Bari window (voice ki maalik) se.
    ipcMain.on('presence:host-ready', (event, ready) => {
      if (!this._fromMain(event)) return;
      const next = Boolean(ready);
      if (next === this.hostReady) return;
      this.hostReady = next;
      if (!next && this.wantOverlay) {
        this.wantOverlay = false;
        this._syncOverlay();
        this._afterOverlayChange();
      }
      if (next) {
        this._scheduleWallpaperStart();
        // App ab tayyar hui aur bari window pehle se nazar se bahar hai (quiet start ki chhupi
        // window, ya user ne splash ke dauran hi minimize kiya) — minimize ka event guzar chuka,
        // is liye floating yahin se.
        if (this.background) this._presentForBackground();
        else if (this._mainMinimized()) this._onMainMinimize();
      }
      this._sendHostConfig(true);
    });
    ipcMain.on('presence:snapshot', (event, snapshot) => {
      if (!this._fromMain(event) || !snapshot || typeof snapshot !== 'object') return;
      this.snapshot = snapshot;
      this._sendTo(this.overlay, 'presence:snapshot', this._forOverlay(snapshot));
      this._sendTo(this.wallpaper, 'presence:snapshot', withoutReply(snapshot));
      this._onActivity();
    });
    ipcMain.on('presence:frame', (event, frame) => {
      if (!this._fromMain(event) || !frame) return;
      const clean = {
        ai: clamp01(Number(frame.ai)),
        mic: clamp01(Number(frame.mic)),
        rms: clamp01(Number(frame.rms)),
        airms: clamp01(Number(frame.airms)),
      };
      if (this.overlayOnScreen) this._sendTo(this.overlay, 'presence:frame', clean);
      if (this.wallpaperActive) this._sendTo(this.wallpaper, 'presence:frame', clean);
    });

    // Overlay se.
    ipcMain.on('presence:overlay-ready', (event) => {
      if (!this._fromOverlay(event)) return;
      this.overlayLoaded = true;
      this._sendTo(this.overlay, 'presence:state', this._state());
      if (this.snapshot) this._sendTo(this.overlay, 'presence:snapshot', this._forOverlay(this.snapshot));
      this._syncOverlay();
      this._afterOverlayChange();
    });
    ipcMain.on('presence:hit', (event, interactive) => {
      if (!this._fromOverlay(event)) return;
      this._setInteractive(Boolean(interactive));
    });
    ipcMain.on('presence:command', (event, command) => {
      if (!this._fromOverlay(event) || !command || !COMMANDS.has(command.type)) return;
      if (command.type === 'lane' && !LANES.has(command.lane)) return;
      if (command.type === 'listen') {
        if (!LISTEN_MODES.has(command.mode)) return;
        this._sendTo(this.main, 'presence:command', { type: 'listen', mode: command.mode });
        return;
      }
      if (command.type === 'ptt') {
        // Floating ka mic daba ke bolna: sirf saaf down / up aur dabane ki muddat.
        if (!PTT_STATES.has(command.state)) return;
        const held = clamp(Math.round(Number(command.held) || 0), 0, 600_000);
        this._sendTo(this.main, 'presence:command', { type: 'ptt', state: command.state, held });
        return;
      }
      // Settings bari window mein khulti hain: pehle use aage lao.
      if (command.type === 'settings') this._openMain();
      this._sendTo(this.main, 'presence:command', { type: command.type, lane: command.lane });
    });
    ipcMain.on('presence:open-main', (event) => {
      if (!this._fromOverlay(event)) return;
      this._openMain();
    });

    // Wallpaper se.
    ipcMain.on('presence:wallpaper-ready', (event) => {
      if (!this.wallpaper || event.sender !== this.wallpaper.webContents) return;
      void this._attachWallpaper();
    });

    // Screen / bijli ki halat.
    try {
      powerMonitor.on('lock-screen', () => { this.systemLocked = true; this._refreshActive(); });
      powerMonitor.on('unlock-screen', () => { this.systemLocked = false; this._refreshActive(); });
      powerMonitor.on('suspend', () => { this.suspended = true; this._refreshActive(); });
      powerMonitor.on('resume', () => { this.suspended = false; this._refreshActive(); });
      powerMonitor.on('on-battery', () => { this.onBattery = true; this._sendWallpaperPower(); });
      powerMonitor.on('on-ac', () => { this.onBattery = false; this._sendWallpaperPower(); });
      this.onBattery = Boolean(powerMonitor.isOnBatteryPower?.());
    } catch { /* powerMonitor na mile to bas ye signals nahi */ }

    const onDisplays = () => this._onDisplaysChanged();
    screen.on('display-added', onDisplays);
    screen.on('display-removed', onDisplays);
    screen.on('display-metrics-changed', onDisplays);

    app.on('before-quit', () => this.shutdown());
  }

  shutdown() {
    this._destroyAll();
    try { this.native?.stop(); } catch { /* */ }
  }

  // ── Halat ─────────────────────────────────────────────────────────────────

  _state() {
    return {
      prefs: {
        enabled: this.prefs.enabled,
        size: this.prefs.size,
        wallpaper: this.prefs.wallpaper,
        show: this.prefs.show,
        hideInCalls: this.prefs.hideInCalls,
        stayOpen: this.prefs.stayOpen,
        placement: this.prefs.placement,
        hideFromCapture: this.prefs.hideFromCapture,
        showReplies: this.prefs.showReplies,
        keepReplies: this.prefs.keepReplies,
      },
      supported: {
        overlay: true,
        wallpaper: this._wallpaperOffered(),
        placements: placement.PLACEMENTS.filter((p) => p !== 'mouse' || this.canFollow),
        captureExclusion: this._captureOffered(),
      },
      overlay: this.wantOverlay,
      // host: GNOME only, the extension's state; reason: why there is none (unsupported).
      wallpaper: {
        status: this._wallpaperOffered() ? this.wallpaperStatus : 'unsupported',
        error: this.wallpaperError,
        host: this.gnome ? this.gnomeHost : null,
        reason: this.wallpaperReason,
      },
      // Where the card sits inside the floating window (R7); the page lays out by it.
      place: { mode: this.prefs.placement, anchor: this.place.anchor, align: this.place.align },
    };
  }

  /** This system has a living wallpaper path (the Windows helper or the GNOME extension). */
  _wallpaperOffered() {
    return Boolean(this.native || this.gnome);
  }

  /** R1 can be offered: this system leaves a protected window out of pictures (not black, not ignored). */
  _captureOffered() {
    return this.captureMode === 'left-out' || this.captureMode === 'sharing-none';
  }

  _broadcastState() {
    const state = this._state();
    this._sendTo(this.main, 'presence:state', state);
    this._sendTo(this.overlay, 'presence:state', state);
    this._sendTo(this.wallpaper, 'presence:state', state);
  }

  _setPrefs(patch) {
    if (!patch || typeof patch !== 'object') return this._state();
    const before = { ...this.prefs };
    if (typeof patch.enabled === 'boolean') this.prefs.enabled = patch.enabled;
    if (typeof patch.wallpaper === 'boolean') this.prefs.wallpaper = patch.wallpaper && this._wallpaperOffered();
    if (typeof patch.stayOpen === 'boolean') this.prefs.stayOpen = patch.stayOpen;
    // Roamies R7 / R1 / R12: only a known place and real booleans change them.
    if (typeof patch.placement === 'string' && placement.normalPlacement(patch.placement, { canFollow: this.canFollow }) === patch.placement) {
      this.prefs.placement = patch.placement;
    }
    if (typeof patch.hideFromCapture === 'boolean') this.prefs.hideFromCapture = patch.hideFromCapture && this._captureOffered();
    if (typeof patch.showReplies === 'boolean') {
      // Turned on: the reply that is already there is old news; only replies after this one show.
      if (patch.showReplies && !this.prefs.showReplies) this.replyFloor = this.snapshot?.reply?.id ?? null;
      this.prefs.showReplies = patch.showReplies;
    }
    if (typeof patch.keepReplies === 'boolean') this.prefs.keepReplies = patch.keepReplies;
    // size / show / hideInCalls ab badalte nahi (14 Nov: ye ikhtiyar UI se hataye) —
    // ek aam size, lakeer hamesha, call par khud chhupna. Purana patch aaye to bhi pakka.
    this.prefs.size = DEFAULT_PREFS.size;
    this.prefs.show = DEFAULT_PREFS.show;
    this.prefs.hideInCalls = DEFAULT_PREFS.hideInCalls;
    this._save();

    // Background mein floating prefs ke baghair bhi dikhta hai — wahan "Turn off floating"
    // bhi band hi karta hai, aur is session mein wapas nahi aata (Jarvis chhupi chalti rahe,
    // Start menu / icon se foran khule).
    const turnedOff = patch.enabled === false && (before.enabled || this.background);
    if (turnedOff) {
      if (this.background) {
        this.background = false;
        console.log('[Presence] "Turn off floating" while in the background — Jarvis keeps running hidden.');
      }
      // Floating band (⋯ → Turn off floating, ya title bar): pehle narmi se ghayab, phir window khatam.
      this.wantOverlay = false;
      this._syncOverlay();
      const win = this.overlay;
      setTimeout(() => {
        if (!this.prefs.enabled && this.overlay === win && !this.wantOverlay) this._destroyOverlay();
      }, HIDE_ANIMATION_MS + 80);
      this._afterOverlayChange();
    }
    if (before.size !== this.prefs.size || before.placement !== this.prefs.placement) {
      // R7: a new place takes effect at once (no restart): the window moves, the watch starts or stops.
      this.followTarget = null;
      this._stopFollow();
      if (before.placement !== this.prefs.placement && this.prefs.placement === 'top') this.place = { anchor: 'top', align: 'center' };
      this._placeOverlay();
      this._syncFollow();
    }
    if (before.hideFromCapture !== this.prefs.hideFromCapture) {
      this._applyCapture(this.overlay);
    }
    if (before.show !== this.prefs.show || before.hideInCalls !== this.prefs.hideInCalls) this._resync();
    if (!before.wallpaper && this.prefs.wallpaper) {
      this.wallpaperError = null;
      this.wallpaperRetries = 0;
      // The user asked for it now: on GNOME, turn the extension on again even if it was turned off.
      void this._startWallpaper({ force: true });
    }
    if (before.wallpaper && !this.prefs.wallpaper) this._stopWallpaper({ fade: true });
    this._broadcastState();
    return this._state();
  }

  _load() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      // Purani file ki `position` (ghaseetne wale daur ki) ab nahi parhte — jagah pakki hai.
      // size / show / hideInCalls pakke (14 Nov): purani file mein "s" / "active" / false ho
      // to bhi aam qeemat — warna UI se hati setting chupke se atki reh jati.
      return {
        enabled: raw.enabled === true,
        size: DEFAULT_PREFS.size,
        wallpaper: raw.wallpaper === true,
        show: DEFAULT_PREFS.show,
        hideInCalls: DEFAULT_PREFS.hideInCalls,
        stayOpen: raw.stayOpen === true,
        placement: placement.normalPlacement(raw.placement, { canFollow: this.canFollow }),
        hideFromCapture: raw.hideFromCapture === true && this._captureOffered(),
        showReplies: raw.showReplies === true,
        keepReplies: raw.keepReplies === true,
      };
    } catch {
      return { ...DEFAULT_PREFS };
    }
  }

  _save() {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify(this.prefs, null, 2), 'utf8');
    } catch (err) {
      console.warn('[Presence] prefs were not saved:', err.message);
    }
  }

  // ── Bari window ───────────────────────────────────────────────────────────

  _onMainMinimize() {
    if (!this.prefs.enabled || !this.hostReady || this.isLocked()) return;
    this.wantOverlay = true;
    this._ensureOverlay();
    this._syncOverlay();
    this._afterOverlayChange();
  }

  _onMainRestore() {
    // Bari window ab user ke saamne: quiet start ka background khatam (us ke baad band karna aam band hai).
    this.background = false;
    if (!this.wantOverlay) return;
    this.wantOverlay = false;
    this._syncOverlay();
    this._afterOverlayChange();
  }

  _mainMinimized() {
    const main = this.main;
    try { return Boolean(main && !main.isDestroyed() && main.isMinimized()); } catch { return false; }
  }

  /** Background: app tayyar ho to floating dikhao — wohi raasta jo minimize ka hai. */
  _presentForBackground() {
    if (!this.background || !this.hostReady || this.isLocked()) return;
    this.wantOverlay = true;
    this._ensureOverlay();
    if (!this.overlay) {
      // Window hi na bani: Jarvis chhupi tayyar rahe (icon se foran khulti hai).
      this.wantOverlay = false;
      return;
    }
    this._syncOverlay();
    this._afterOverlayChange();
  }

  _openMain() {
    const main = this.main;
    if (!main || main.isDestroyed()) return;
    if (this.openMainHook) {
      try { this.openMainHook(); } catch (err) { console.warn('[Presence] the main window could not open:', err.message); }
      this._onMainRestore();
      return;
    }
    try {
      if (main.isMinimized()) main.restore();
      if (!main.isVisible()) main.show();
      // Windows peeche wali app ko seedha aage nahi aane deta — ek lamhe ka
      // always-on-top ye rok paar karta hai (main.js bringAppForward jaisa).
      if (process.platform === 'darwin') app.focus({ steal: true });
      else {
        const pinned = main.isAlwaysOnTop();
        main.setAlwaysOnTop(true);
        main.focus();
        if (!pinned) main.setAlwaysOnTop(false);
      }
      main.focus();
      main.moveTop();
    } catch (err) {
      console.warn('[Presence] the main window could not open:', err.message);
    }
    this._onMainRestore();
  }

  // ── Overlay window ────────────────────────────────────────────────────────

  _ensureOverlay() {
    if (this.overlay && !this.overlay.isDestroyed()) return;
    const box = overlayBox(this.prefs.size);
    const pos = this._overlayPosition(box);
    let win;
    try {
      win = new BrowserWindow({
        x: pos.x,
        y: pos.y,
        width: box.width,
        height: box.height,
        show: false,
        frame: false,
        transparent: true,
        backgroundColor: '#00000000',
        resizable: false,
        movable: true,
        minimizable: false,
        maximizable: false,
        fullscreenable: false,
        skipTaskbar: true,
        alwaysOnTop: true,
        hasShadow: false,
        // Click se kisi aur app ka focus na chheene (Windows: WS_EX_NOACTIVATE).
        focusable: false,
        title: 'Jarvis',
        // QA-SEC-07: the shared side-window settings (DevTools only in a development run).
        webPreferences: require('./app-window-prefs').appWebPreferences({ preload: PRELOAD }),
      });
    } catch (err) {
      console.warn('[Presence] overlay window was not created:', err.message);
      return;
    }
    this.overlay = win;
    this.overlayLoaded = false;
    this.overlayOnScreen = false;
    try { win.setAlwaysOnTop(true, 'floating'); } catch { /* */ }
    this._applyCapture(win);
    this._applyPointer(win, false);
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (event) => event.preventDefault());
    win.on('closed', () => {
      if (this.overlay !== win) return;
      this.overlay = null;
      this.overlayLoaded = false;
      this.overlayOnScreen = false;
      this._afterOverlayChange();
    });
    this.loadPage(win, `?mode=presence&size=${this.prefs.size}`, 'presence overlay');
  }

  _destroyOverlay() {
    const win = this.overlay;
    this.overlay = null;
    this.overlayLoaded = false;
    this.overlayOnScreen = false;
    this._stopFollow();
    if (this.hideTimer) { clearTimeout(this.hideTimer); this.hideTimer = null; }
    if (win && !win.isDestroyed()) {
      try { win.destroy(); } catch { /* */ }
    }
  }

  /**
   * Overlay waqai screen par ho ya nahi. Baat / kaam chal raha ho to hamesha (jab tak
   * full-screen / taala nahi); chup ho to sirf 'always' mode mein, aur tab bhi nahi jab
   * doosri app (meeting) mic le rahi ho — screen share mein Jarvis na aaye.
   */
  _syncOverlay() {
    const win = this.overlay;
    const restVisible = this.prefs.show === 'always' && !(this.prefs.hideInCalls && this.micHidden);
    // User abhi floating par hai (menu / card): mode ki wajah se us ke neeche se gayab nahi.
    const holding = this.overlayOnScreen && this.pointerInside;
    const visibleNow = this._isActive() || restVisible || holding;
    const should = this.wantOverlay && this.overlayLoaded && !this.screenState.fullscreen
      && !this.systemLocked && !this.suspended && visibleNow;
    if (!win || win.isDestroyed()) { this.overlayOnScreen = false; return; }

    if (should && !this.overlayOnScreen) {
      if (this.hideTimer) { clearTimeout(this.hideTimer); this.hideTimer = null; }
      const box = overlayBox(this.prefs.size);
      const pos = this._overlayPosition(box);
      try {
        win.setBounds({ x: pos.x, y: pos.y, width: box.width, height: box.height });
        win.showInactive();
        win.setAlwaysOnTop(true, 'floating');
        win.setIgnoreMouseEvents(true, { forward: true });
      } catch (err) {
        console.warn('[Presence] overlay could not be shown:', err.message);
        return;
      }
      this.overlayOnScreen = true;
      this._sendTo(win, 'presence:visible', { visible: true });
      this._startGhostWatch();
      this._syncFollow();
      // The wallpaper's character stands under the notch, on whichever screen it is now.
      this._sendWallpaperFocus();
      return;
    }

    if (!should && this.overlayOnScreen) {
      this.overlayOnScreen = false;
      // Chhupi window ka mouseleave kabhi nahi aata — "mouse andar" yahin bhool jao.
      this.pointerInside = false;
      this._stopGhostWatch();
      this._stopFollow();
      this._sendTo(win, 'presence:visible', { visible: false });
      this._sendWallpaperFocus();
      if (this.hideTimer) clearTimeout(this.hideTimer);
      this.hideTimer = setTimeout(() => {
        this.hideTimer = null;
        if (this.overlayOnScreen || !win || win.isDestroyed()) return;
        try { win.hide(); } catch { /* */ }
      }, HIDE_ANIMATION_MS);
    }
  }

  /** Overlay dikha/chhupa — helper, frames aur wallpaper ki roshni ko khabar. */
  _afterOverlayChange() {
    if (this.native) {
      if (this.wantOverlay) this.native.acquire('overlay').catch(() => {});
      else this.native.release('overlay');
    }
    this._sendHostConfig();
    this._sendWallpaperFocus();
    this._broadcastState();
  }

  /**
   * Pakki jagah: jis screen par Jarvis khuli thi (warna primary), UPAR BEECH mein, kaam ki jagah
   * (workArea) ke upar ke kinare se bilkul chipki — notch screen ke kinare se nikalta lagta hai.
   * Taskbar upar ho to us ke neeche.
   */
  _overlayPosition(box) {
    // R7: the corner and "beside the mouse" go to the screen the mouse is on.
    if (this.prefs.placement === 'corner' || this.prefs.placement === 'mouse') {
      const at = this._placeByMouse(box);
      if (at) return at;
    }
    // The notch (and the fallback when the mouse cannot be read): card at the top centre.
    this._setPlace({ anchor: 'top', align: 'center' });
    let display;
    try {
      const main = this.main;
      display = main && !main.isDestroyed()
        ? screen.getDisplayMatching(main.getNormalBounds ? main.getNormalBounds() : main.getBounds())
        : screen.getPrimaryDisplay();
    } catch {
      display = screen.getPrimaryDisplay();
    }
    // presence-placement.js topPlace: the same top-centre spot, and on a screen shorter than the
    // window the card stays at the top edge instead of being pushed above it.
    const at = placement.topPlace(display.workArea, box);
    return { x: at.x, y: at.y };
  }

  // ── R7: corner and "beside the mouse" ─────────────────────────────────────

  /** The card's largest size (open), for "never over the pointer" and "is the pointer near it". */
  _card(box) {
    return { width: 340, height: box.stage + 4 + CAPTION + BAR + 8 };
  }

  _cursor() {
    try {
      const p = screen.getCursorScreenPoint();
      return p && Number.isFinite(p.x) && Number.isFinite(p.y) ? p : null;
    } catch {
      return null;
    }
  }

  /** Corner / beside the mouse on the screen under the mouse; null when the mouse or screens cannot be read. */
  _placeByMouse(box) {
    const cursor = this._cursor();
    let displays = [];
    try { displays = screen.getAllDisplays(); } catch { /* none */ }
    const display = cursor ? placement.displayAt(displays, cursor) : null;
    if (!display || !display.workArea) return null;
    this.displayId = display.id;
    const at = this.prefs.placement === 'corner'
      ? placement.cornerPlace(display.workArea, box)
      : placement.besidePlace({ area: display.workArea, box, cursor, card: this._card(box) });
    this._setPlace(at);
    return { x: at.x, y: at.y };
  }

  /** Where the card sits in the window changed: the page lays out again (before the window moves). */
  _setPlace(at) {
    if (at.anchor === this.place.anchor && at.align === this.place.align) return;
    this.place = { anchor: at.anchor, align: at.align };
    this._sendTo(this.overlay, 'presence:state', this._state());
  }

  /** The watch runs only while the floating window shows in the corner or beside the mouse. */
  _syncFollow() {
    const mode = this.prefs.placement;
    const want = this.overlayOnScreen && (mode === 'corner' || mode === 'mouse');
    if (!want) { this._stopFollow(); return; }
    const every = mode === 'mouse' ? FOLLOW_TICK_MS : CORNER_CHECK_MS;
    if (this.followTimer && this.followEvery === every) return;
    this._stopFollow();
    this.followEvery = every;
    this.followAt = Date.now();
    this.followTimer = setInterval(() => this._followTick(), every);
    this.followTimer.unref?.();
  }

  _stopFollow() {
    if (this.followTimer) { clearInterval(this.followTimer); this.followTimer = null; }
    this.followEvery = 0;
    this.followTarget = null;
  }

  /**
   * One look at the mouse. The window holds still while the pointer is on it (the user is using
   * it) and while a screen agent drives the mouse (the ghost). Only the window's place is held:
   * the orb inside it keeps moving, as always.
   */
  _followTick(now = Date.now()) {
    const win = this.overlay;
    if (!win || win.isDestroyed() || !this.overlayOnScreen) { this._stopFollow(); return; }
    const dt = now - this.followAt;
    this.followAt = now;
    if (this.pointerInside || this.ghost) { this.followTarget = null; return; }
    const cursor = this._cursor();
    if (!cursor) return;
    let displays = [];
    try { displays = screen.getAllDisplays(); } catch { return; }
    const display = placement.displayAt(displays, cursor);
    if (!display || !display.workArea) return;
    // Another screen: jump there (a glide would cross two screens with their own scaling).
    if (display.id !== this.displayId) {
      this.followTarget = null;
      this._placeOverlay();
      return;
    }
    if (this.prefs.placement !== 'mouse') return;
    const box = overlayBox(this.prefs.size);
    const card = this._card(box);
    let bounds;
    try { bounds = win.getBounds(); } catch { return; }
    if (placement.shouldFollow({ win: bounds, place: this.place, card, cursor })) {
      this.followTarget = placement.besidePlace({ area: display.workArea, box, cursor, card });
    }
    const target = this.followTarget;
    if (!target) return;
    if (target.anchor !== this.place.anchor || target.align !== this.place.align) {
      // The card changes sides: one jump, so it is not seen sliding across its own window.
      this._setPlace(target);
      this._moveOverlay(win, target, box);
      this.followTarget = null;
      this._sendWallpaperFocus();
      return;
    }
    const next = placement.easeToward(bounds, target, dt);
    this._moveOverlay(win, next, box);
    if (next.x === target.x && next.y === target.y) {
      this.followTarget = null;
      this._sendWallpaperFocus();
    }
  }

  _moveOverlay(win, at, box) {
    if (!win || win.isDestroyed()) return;
    try { win.setBounds({ x: at.x, y: at.y, width: box.width, height: box.height }); } catch { /* */ }
  }

  // ── R1: Jarvis's own windows out of screen pictures ───────────────────────

  /**
   * The floating window follows the "Keep out of screen pictures" choice. A window that was never
   * protected is not touched while the choice is off, so with it off nothing differs from before.
   */
  _applyCapture(win) {
    if (!win || win.isDestroyed()) return;
    const on = this.prefs.hideFromCapture;
    if (!on && !this.protectedWins.has(win)) return;
    const result = this.excludeFromCapture(win, on);
    if (result && result.success) {
      if (on) this.protectedWins.add(win);
      else this.protectedWins.delete(win);
      return;
    }
    if (!this.captureWarned) {
      this.captureWarned = true;
      console.log('[Presence] the floating window could not be kept out of screen pictures:', result?.errorMessage || 'no answer');
    }
  }

  // ── R12: replies under the floating orb ───────────────────────────────────

  /** The snapshot as the floating window gets it: its reply only when "Show replies" is on, cut to size. */
  _forOverlay(snapshot) {
    if (!this.prefs.showReplies) return withoutReply(snapshot);
    const reply = snapshot.reply;
    if (!reply || typeof reply !== 'object' || typeof reply.id !== 'string' || typeof reply.text !== 'string' || !reply.id || !reply.text.trim()) {
      return withoutReply(snapshot);
    }
    if (this.replyFloor && reply.id === this.replyFloor) return withoutReply(snapshot);
    return { ...snapshot, reply: { id: reply.id.slice(0, 80), text: reply.text.slice(0, REPLY_MAX) } };
  }

  /** Size badla ya screen badli: overlay foran apni pakki jagah par. */
  _placeOverlay() {
    const win = this.overlay;
    if (!win || win.isDestroyed()) return;
    const box = overlayBox(this.prefs.size);
    const pos = this._overlayPosition(box);
    try { win.setBounds({ x: pos.x, y: pos.y, width: box.width, height: box.height }); } catch { /* */ }
    this._sendWallpaperFocus();
  }

  _setInteractive(interactive) {
    if (interactive !== this.pointerInside) {
      this.pointerInside = interactive;
      if (this.pointerTimer) { clearTimeout(this.pointerTimer); this.pointerTimer = null; }
      // Mouse hata: thori der baad dobara dekho (menu band ho chuka ho) — shayad ab chhupna hai.
      if (!interactive) {
        this.pointerTimer = setTimeout(() => { this.pointerTimer = null; this._resync(); }, POINTER_LEAVE_SYNC_MS);
      }
    }
    const win = this.overlay;
    if (!win || win.isDestroyed()) return;
    this._applyPointer(win, interactive);
  }

  /**
   * Whether the overlay takes clicks. Windows and macOS: click-through with mouse moves forwarded,
   * so the page can ask to become interactive when the pointer is over the character. Linux has no
   * forwarding (Electron: `forward` is Windows and macOS only), so a click-through overlay could
   * never be clicked at all: there it always takes clicks, except while it is a ghost.
   */
  _applyPointer(win, interactive, platform = process.platform) {
    try {
      if (this.ghost) win.setIgnoreMouseEvents(true);
      else if (interactive || platform === 'linux') win.setIgnoreMouseEvents(false);
      else win.setIgnoreMouseEvents(true, { forward: true });
    } catch { /* */ }
  }

  // ── Screen par kaam karta agent → overlay raasta chhore ───────────────────

  _startGhostWatch() {
    if (this.ghostTimer || this.agents.length === 0) return;
    const check = () => {
      let busy = false;
      for (const agent of this.agents) {
        try { if (AGENT_BUSY.has(agent.getState().phase)) { busy = true; break; } } catch { /* */ }
      }
      if (busy === this.ghost) return;
      this.ghost = busy;
      this._sendTo(this.overlay, 'presence:ghost', { ghost: busy });
      this._setInteractive(false);
    };
    check();
    this.ghostTimer = setInterval(check, GHOST_POLL_MS);
  }

  _stopGhostWatch() {
    if (this.ghostTimer) { clearInterval(this.ghostTimer); this.ghostTimer = null; }
    if (this.ghost) {
      this.ghost = false;
      this._sendTo(this.overlay, 'presence:ghost', { ghost: false });
    }
  }

  // ── Screen ki halat (helper se) ───────────────────────────────────────────

  _onScreen(state) {
    const next = { fullscreen: Boolean(state.fullscreen), covered: Boolean(state.covered), mic: Boolean(state.mic) };
    const changed = next.fullscreen !== this.screenState.fullscreen || next.covered !== this.screenState.covered;
    const micChanged = next.mic !== this.screenState.mic;
    this.screenState = next;
    if (micChanged) this._onMicBusy(next.mic);
    if (!changed) return;
    this._syncOverlay();
    this._refreshActive();
  }

  // ── Doosri app ka mic (meeting) → chup Jarvis raasta chhore ───────────────

  _onMicBusy(busy) {
    if (this.micTimer) { clearTimeout(this.micTimer); this.micTimer = null; }
    if (!busy) {
      if (this.micHidden) { this.micHidden = false; this._resync(); }
      return;
    }
    this.micTimer = setTimeout(() => {
      this.micTimer = null;
      if (!this.screenState.mic) return;
      this.micHidden = true;
      this._resync();
    }, MIC_HIDE_AFTER_MS);
  }

  // ── Baat / kaam chal raha hai? ('active' mode aur meeting wale chhupne ke liye) ──

  _rawActive() {
    const s = this.snapshot;
    return Boolean(s && (s.phase === 'live' || s.phase === 'connecting' || s.working || s.asking));
  }

  _isActive() {
    return this._rawActive() || Date.now() < this.activeUntil;
  }

  _onActivity() {
    const now = this._rawActive();
    if (now === this.wasActive) return;
    this.wasActive = now;
    if (this.activeTimer) { clearTimeout(this.activeTimer); this.activeTimer = null; }
    if (!now) {
      // Baat khatam: thori der patti rahe, phir mode ke hisaab se.
      this.activeUntil = Date.now() + ACTIVE_LINGER_MS;
      this.activeTimer = setTimeout(() => { this.activeTimer = null; this._resync(); }, ACTIVE_LINGER_MS + 50);
    } else {
      this.activeUntil = 0;
    }
    this._resync();
  }

  /** Dikhne ki koi shart badli: overlay, frames aur wallpaper ki roshni ek saath. */
  _resync() {
    this._syncOverlay();
    this._sendHostConfig();
    this._sendWallpaperFocus();
  }

  _refreshActive() {
    this._syncOverlay();
    const active = this.wallpaperStatus === 'on' && !this.screenState.covered && !this.systemLocked && !this.suspended;
    if (active !== this.wallpaperActive) {
      this.wallpaperActive = active;
      this._sendTo(this.wallpaper, 'presence:wallpaper-active', { active });
    }
    this._sendHostConfig();
  }

  _onDisplaysChanged() {
    // Resolution / taskbar / screen badli: jagah naye naap se.
    if (this.overlayOnScreen) this._placeOverlay();
    if (this.wallpaper && this.wallpaperStatus === 'on' && this.native) {
      void this.native.place(this.wallpaper.getNativeWindowHandle());
      this._sendWallpaperLayout();
    } else if (this.wallpaper && this.wallpaperStatus === 'on' && this.gnome) {
      // GNOME: the window keeps the size of all screens (the shell decides where it is; the
      // extension shows each screen its own part).
      try { this.wallpaper.setBounds(virtualBounds()); } catch { /* */ }
      this._sendWallpaperLayout();
    }
  }

  // ── Bari window ko: frames chahiye ya nahi ────────────────────────────────

  _sendHostConfig(force = false) {
    const want = this.hostReady
      && (this.overlayOnScreen || (this.wantOverlay && !this.screenState.fullscreen) || this.wallpaperActive);
    if (!force && want === this.framesWanted) return;
    this.framesWanted = want;
    this._sendTo(this.main, 'presence:host-config', { frames: want });
  }

  // ── Living wallpaper ──────────────────────────────────────────────────────

  _scheduleWallpaperStart() {
    if (!this.prefs.wallpaper || this.wallpaper || this.wallpaperStartTimer) return;
    this.wallpaperStartTimer = setTimeout(() => {
      this.wallpaperStartTimer = null;
      void this._startWallpaper();
    }, WALLPAPER_START_DELAY_MS);
  }

  /** @param {{ force?: boolean }} [opts] force: the user turned it on just now (GNOME: enable the extension again). */
  async _startWallpaper({ force = false } = {}) {
    if (this.gnome) return this._startGnomeWallpaper({ force });
    if (!this.native || !this.prefs.wallpaper || this.wallpaper) return;
    this.wallpaperStatus = 'starting';
    this.wallpaperError = null;
    this._broadcastState();
    const ok = await this.native.acquire('wallpaper');
    if (!this.prefs.wallpaper) { this.native.release('wallpaper'); return; }
    if (!ok) { this._wallpaperFailed('helper'); return; }
    // Chhoti aur shaffaf shuru: icons ke peeche lagte hi helper ise saari
    // screens jitna bara karta hai. Pehle bari hoti to ek lamhe sab dhak leti.
    const v = virtualBounds();
    this._openWallpaperWindow({ x: v.x, y: v.y, width: 64, height: 64 }, 'Jarvis Wallpaper');
  }

  /**
   * GNOME: install / turn on the shell extension when needed, then open the window it shows.
   * Waiting for a login (or for the extension to be turned on) is not an error: the toggle stays
   * on, the status says what to do, and the next start of Jarvis picks it up by itself.
   */
  async _startGnomeWallpaper({ force = false } = {}) {
    if (!this.prefs.wallpaper || this.wallpaper || this.gnomeBusy) return;
    this.gnomeBusy = true;
    this.wallpaperStatus = 'starting';
    this.wallpaperError = null;
    this._broadcastState();
    let st;
    try {
      st = await this.gnome.prepare({ source: this._gnomeSource(), force });
    } catch (err) {
      st = { state: 'error', detail: 'install', error: String(err && err.message || err) };
    }
    this.gnomeBusy = false;
    this.gnomeHost = st && st.state ? st.state : 'error';
    if (!this.prefs.wallpaper || this.wallpaper) {
      if (!this.wallpaper) this.wallpaperStatus = 'off';
      this._broadcastState();
      return;
    }
    if (this.gnomeHost === 'needs-logout' || this.gnomeHost === 'disabled') {
      this.wallpaperStatus = 'waiting';
      if (this.gnomeHost === 'needs-logout') console.log('[Presence] Living wallpaper: the GNOME extension is installed; it starts after the user logs out and back in once.');
      else console.log(`[Presence] Living wallpaper: the GNOME extension is turned off (${st.detail || 'disabled'}).`);
      this._broadcastState();
      return;
    }
    if (this.gnomeHost !== 'active') {
      console.warn('[Presence] Living wallpaper: the GNOME extension is not usable:', st.detail || '', st.error || '');
      this._wallpaperFailed('extension');
      return;
    }
    // As large as all screens together from the start: the extension hides it at once and shows
    // each screen its part. Not resizable, so GNOME does not maximise it on its own.
    this._openWallpaperWindow(virtualBounds(), this.gnome.WINDOW_TITLE || gnomeWallpaper.WINDOW_TITLE);
  }

  /** Where the extension's files are in this build (repo or resources/). */
  _gnomeSource() {
    let appPath = '';
    try { appPath = app.getAppPath(); } catch { /* */ }
    return (this.gnome.sourceDir || gnomeWallpaper.sourceDir)({ appPath });
  }

  /** The wallpaper window itself, for both paths. It never throttles: it draws while "behind". */
  _openWallpaperWindow(bounds, title) {
    let win;
    try {
      win = new BrowserWindow({
        x: bounds.x,
        y: bounds.y,
        width: bounds.width,
        height: bounds.height,
        show: false,
        frame: false,
        skipTaskbar: true,
        focusable: false,
        resizable: false,
        movable: false,
        minimizable: false,
        maximizable: false,
        fullscreenable: false,
        hasShadow: false,
        backgroundColor: '#04060a',
        title,
        // QA-SEC-07: the shared side-window settings (DevTools only in a development run).
        webPreferences: require('./app-window-prefs').appWebPreferences({
          preload: PRELOAD,
          // Wallpaper ki satah par Chromium ise "chhupi" samajh kar rok deta
          // hai. Rokna hum khud karte hain (desktop dhaka ho to) — helper se.
          backgroundThrottling: false,
        }),
      });
    } catch (err) {
      console.warn('[Presence] wallpaper window was not created:', err.message);
      this._wallpaperFailed('window');
      return;
    }
    this.wallpaper = win;
    this.wallpaperClosing = false;
    this.wallpaperShownAt = Date.now();
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (event) => event.preventDefault());
    // The page's own <title> must not replace the window title: the GNOME extension finds the
    // window by it.
    win.on('page-title-updated', (event) => event.preventDefault());
    // Page aate hi dikhao (bilkul shaffaf) — chhupi window ko frame nahi milta,
    // aur wallpaper apna pehla frame bana kar hi "tayyar" kehti hai.
    win.webContents.once('did-finish-load', () => {
      if (win.isDestroyed()) return;
      try {
        win.setOpacity(0);
        win.setIgnoreMouseEvents(true);
        win.showInactive();
      } catch { /* */ }
    });
    win.on('closed', () => {
      if (this.wallpaper !== win) return;
      this.wallpaper = null;
      const expected = this.wallpaperClosing;
      this.wallpaperClosing = false;
      this.wallpaperActive = false;
      this._stopGnomeDetachWatch();
      if (expected || !this.prefs.wallpaper) return;
      // Explorer restart / wallpaper badalne par Windows hamari window bhi mita deta hai.
      this.wallpaperStatus = 'starting';
      this._broadcastState();
      if (this.wallpaperRetries >= WALLPAPER_MAX_RETRIES) { this._wallpaperFailed('lost'); return; }
      this.wallpaperRetries += 1;
      setTimeout(() => { void this._startWallpaper(); }, 2500 * this.wallpaperRetries);
    });
    this.loadPage(win, '?mode=wallpaper', 'presence wallpaper');
  }

  async _attachWallpaper() {
    if (this.gnome) return this._attachGnomeWallpaper();
    const win = this.wallpaper;
    if (!win || win.isDestroyed() || !this.native) return;
    try {
      // Chamak se bachne ke liye: bilkul shaffaf hi icons ke peeche, phir aahista dikhao.
      win.setOpacity(0);
      if (!win.isVisible()) win.showInactive();
    } catch { /* */ }
    const result = await this.native.attach(win.getNativeWindowHandle());
    if (this.wallpaper !== win || win.isDestroyed()) return;
    if (!result || !result.ok) {
      console.warn('[Presence] wallpaper was not attached to the desktop:', result && result.error);
      this._stopWallpaper();
      this._wallpaperFailed('attach');
      return;
    }
    // Windows ki wallpaper se hamari tak narm cross-fade.
    this._fadeWallpaper(win, 0, 1, WALLPAPER_FADE_IN_MS);
    console.log(`[Presence] Living wallpaper attached (${result.mode})${result.inset ? ` — edges fixed by ${result.inset} px (left,top,right,bottom)` : ''}.`);
    this._wallpaperAttached(win);
    this.native.probe();
  }

  /** GNOME: the page drew its first frame; wait for the extension to say it took the window. */
  async _attachGnomeWallpaper() {
    const win = this.wallpaper;
    if (!win || win.isDestroyed()) return;
    try { if (!win.isVisible()) win.showInactive(); } catch { /* */ }
    let ok = false;
    try {
      ok = await this.gnome.waitAttached({ pid: process.pid, since: this.wallpaperShownAt - 2000 });
    } catch { ok = false; }
    if (this.wallpaper !== win || win.isDestroyed()) return;
    if (!ok) {
      console.warn('[Presence] Living wallpaper: the GNOME extension did not take the window.');
      this._stopWallpaper();
      this._wallpaperFailed('attach');
      return;
    }
    // GNOME fades the copy in itself (setOpacity does nothing on Linux).
    try { win.setOpacity(1); } catch { /* */ }
    console.log('[Presence] Living wallpaper attached (GNOME extension).');
    this.gnomeHost = 'active';
    this._wallpaperAttached(win);
    this._startGnomeDetachWatch(win);
  }

  /** The window is on the desktop: tell it everything and start or pause its drawing. */
  _wallpaperAttached(win) {
    this.wallpaperStatus = 'on';
    this.wallpaperRetries = 0;
    this._sendTo(win, 'presence:state', this._state());
    if (this.snapshot) this._sendTo(win, 'presence:snapshot', withoutReply(this.snapshot));
    this._sendWallpaperLayout();
    this._sendWallpaperFocus();
    this._sendWallpaperPower();
    this.wallpaperActive = false;
    // The page draws until told otherwise: say "not yet", so a desktop that is covered right now
    // (the main window is open) does not keep it drawing. _refreshActive turns it on when it shows.
    this._sendTo(win, 'presence:wallpaper-active', { active: false });
    this._refreshActive();
    this._broadcastState();
  }

  /**
   * GNOME: the extension writes attached=false when it lets the window go (it was turned off).
   * Then the window closes (the extension minimised it) and the status says the extension is off.
   */
  _startGnomeDetachWatch(win) {
    this._stopGnomeDetachWatch();
    const since = Date.now();
    this.gnomeDetachTimer = setInterval(() => {
      if (this.wallpaper !== win || win.isDestroyed()) { this._stopGnomeDetachWatch(); return; }
      const st = (this.gnome.readAttached || gnomeWallpaper.readAttached)();
      if (st && st.attached === false && Number(st.at) >= since) {
        console.log('[Presence] Living wallpaper: the GNOME extension was turned off; the wallpaper window closes.');
        const want = this.prefs.wallpaper;
        this._stopWallpaper();
        this.prefs.wallpaper = want;
        this.gnomeHost = 'disabled';
        this.wallpaperStatus = want ? 'waiting' : 'off';
        this._broadcastState();
      }
    }, GNOME_DETACH_POLL_MS);
    this.gnomeDetachTimer.unref?.();
  }

  _stopGnomeDetachWatch() {
    if (this.gnomeDetachTimer) { clearInterval(this.gnomeDetachTimer); this.gnomeDetachTimer = null; }
  }

  /**
   * @param {{ fade?: boolean }} [opts] fade = narmi se wapas Windows ki
   *   wallpaper (user ne khud band kiya). App band ho rahi ho to foran.
   */
  _stopWallpaper({ fade = false } = {}) {
    if (this.wallpaperStartTimer) { clearTimeout(this.wallpaperStartTimer); this.wallpaperStartTimer = null; }
    this._stopGnomeDetachWatch();
    const win = this.wallpaper;
    this.wallpaper = null;
    this.wallpaperActive = false;
    this.wallpaperStatus = 'off';
    const native = this.native;
    const finish = () => {
      if (win && !win.isDestroyed()) {
        this.wallpaperClosing = true;
        try { win.destroy(); } catch { /* */ }
        if (native) void native.refresh().finally(() => { if (!this.wallpaper) native.release('wallpaper'); });
      } else if (native && !this.wallpaper) {
        native.release('wallpaper');
      }
    };
    if (win && !win.isDestroyed()) this.wallpaperClosing = true;
    if (fade && win && !win.isDestroyed()) this._fadeWallpaper(win, 1, 0, WALLPAPER_FADE_OUT_MS, finish);
    else finish();
    this._sendHostConfig();
  }

  _fadeWallpaper(win, from, to, ms, done) {
    const started = Date.now();
    const step = () => {
      if (!win || win.isDestroyed()) { done?.(); return; }
      const t = Math.min(1, (Date.now() - started) / ms);
      const e = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
      try { win.setOpacity(from + (to - from) * e); } catch { /* */ }
      if (t < 1) setTimeout(step, 16);
      else done?.();
    };
    step();
  }

  _wallpaperFailed(reason) {
    this.wallpaperStatus = 'error';
    this.wallpaperError = reason;
    this.prefs.wallpaper = false;
    this._save();
    if (this.native) this.native.release('wallpaper');
    this._broadcastState();
  }

  /** Every screen in real pixels, the primary one marked. */
  _realDisplays() {
    const primaryId = screen.getPrimaryDisplay().id;
    return screen.getAllDisplays().map((d) => ({ ...realRect(d.bounds), primary: d.id === primaryId }));
  }

  _sendWallpaperLayout() {
    if (!this.wallpaper) return;
    this._sendTo(this.wallpaper, 'presence:wallpaper-layout', wallpaperLayout(this._realDisplays()));
  }

  /** Character kahan khara hai (saari screens ke dabbe mein 0..1) — wallpaper ki roshni wahin. */
  _sendWallpaperFocus() {
    if (!this.wallpaper) return;
    const displays = this._realDisplays();
    if (displays.length === 0) return;
    const win = this.overlay;
    let focus;
    if (this.overlayOnScreen && win && !win.isDestroyed()) {
      const dip = win.getBounds();
      const b = realRect(dip);
      const box = overlayBox(this.prefs.size);
      // Character notch ke andar, window ke upar wale hisse mein (soch ab neeche).
      const stage = box.stage * 0.5 * (dip.height > 0 ? b.height / dip.height : 1);
      focus = { present: true, ...fractionIn(displays, { x: b.x + b.width / 2, y: b.y + stage }) };
    } else {
      const p = displays.find((d) => d.primary) || displays[0];
      focus = { present: false, ...fractionIn(displays, { x: p.x + p.width * 0.7, y: p.y + p.height * 0.42 }) };
    }
    this._sendTo(this.wallpaper, 'presence:wallpaper-focus', focus);
  }

  _sendWallpaperPower() {
    this._sendTo(this.wallpaper, 'presence:wallpaper-power', { battery: this.onBattery });
  }

  // ── Chhoti cheezein ───────────────────────────────────────────────────────

  _destroyAll() {
    this.wantOverlay = false;
    this.background = false;
    if (this.micTimer) { clearTimeout(this.micTimer); this.micTimer = null; }
    if (this.activeTimer) { clearTimeout(this.activeTimer); this.activeTimer = null; }
    if (this.pointerTimer) { clearTimeout(this.pointerTimer); this.pointerTimer = null; }
    this.pointerInside = false;
    this._stopGhostWatch();
    this._destroyOverlay();
    const wasPref = this.prefs.wallpaper;
    this._stopWallpaper();
    this.prefs.wallpaper = wasPref;
    if (this.native) this.native.release('overlay');
  }

  _fromMain(event) {
    return Boolean(this.main && !this.main.isDestroyed() && event.sender === this.main.webContents);
  }

  _fromOverlay(event) {
    return Boolean(this.overlay && !this.overlay.isDestroyed() && event.sender === this.overlay.webContents);
  }

  _sendTo(win, channel, payload) {
    if (!win || win.isDestroyed()) return;
    try { win.webContents.send(channel, payload); } catch { /* window ja rahi hai */ }
  }
}

module.exports = { DesktopPresence, overlayBox, wallpaperLayout, fractionIn };
