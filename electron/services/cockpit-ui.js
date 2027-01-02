'use strict';
/**
 * The cockpit as Jarvis's second interface: a transparent window over the screen, drawn by dist/cockpit/page (src/cockpit).
 *
 * Off by default (Settings → Interface). The present interface stays as it is: choosing the cockpit only puts its own window away
 * (minimised, still running the conversation), and "Classic interface" in the cockpit brings it back.
 *   - it talks to Jarvis through the cockpit link (cockpit-link/index.js), with a code made for this one window
 *   - locked, signed out, or in safe mode it isn't on the screen at all
 *   - its page may read the PC (processor, memory, drives, network). Files, media, clipboard, windows, programs and power are each off
 *     until the owner allows them, and every act needs the owner's own press: a script in the page has none, and one that Jarvis's own
 *     screen hands made doesn't count (approval-gesture.js)
 *   - Linux (platform/cockpit-window.js): on X11 it closes itself when the X server will not take the rectangles that let clicks
 *     through. A Wayland client cannot give it such a window: chosen there, the choice is kept and nothing opens until the app has
 *     started again, as an X11 client (electron/main.js, startSwitches). On COSMIC its window is kept above the others and its keys
 *     are taken through COSMIC itself (the cockpit's cosmic.ts), and only while the cockpit is the chosen interface
 *   - when its page keeps failing it closes itself and the present interface comes back
 */
const fs = require('fs');
const path = require('path');
const { current } = require('../platform');
const { cockpitWindowing, isXWindow, switchGiven, FILE_NAME } = require('../platform/cockpit-window');
const { appWebPreferences } = require('./app-window-prefs');
const { createApprovalGesture } = require('./approval-gesture');
const { openOutsideUrl, openWrittenLink } = require('./outside-url');
const { createOwnQuestion } = require('./own-question');
const { isSecret } = require('./clipboard-compat');

const ROOT = path.join(__dirname, '../../dist/cockpit');
const TOPICS = new Set(['apps', 'network', 'device', 'cores', 'talk', 'listening', 'health']);
/** What only looks, once its right was given. Everything else acts. */
const LOOKS = new Set(['places', 'list', 'find', 'sizes', 'now', 'state']);
const RIGHTS = new Set(['files', 'media', 'clipboard', 'windows', 'programs', 'others']);
const FAIL_MS = 5 * 60 * 1000;
const LOOK_MS = 1500;
const FADE_MS = 150;      // the page's own fade (app.ts, Screen)
const STAY_MS = 700;      // the mouse only passing over another monitor calls nobody
const WATCH_MS = 250;
const TITLE = 'Cockpit';
/** COSMIC finds the window it is to keep above the others by its title: one no other window is likely to have. */
const COSMIC_TITLE = 'Cockpit overlay';
const SAME_KEY_MS = 250;
const OURS_MS = 700;      // after a page of Jarvis's own came or went, COSMIC may put another program in front for a moment

/** While the cockpit is on the screen. "Approve" is left out: a Yes is only ever pressed in Jarvis's own window. */
const KEYS = [['Control+Alt+V', 'talk'], ['Control+Alt+X', 'clear.all'], ['Control+Alt+P', 'review'], ['Control+Alt+N', 'decline'], ['Control+Alt+H', 'hud'], ['Control+Alt+K', 'palette']];
const TYPE_KEYS = [['Control+Alt+Space', 'Ctrl+Alt+Space'], ['Control+Alt+I', 'Ctrl+Alt+I']];

const isRect = (r) => Array.isArray(r) && r.length === 4 && r.every((v) => Number.isFinite(v));

/**
 * @param {object} o
 *   userDataDir, electron ({ BrowserWindow, globalShortcut, screen, shell, desktopCapturer, systemPreferences }), link (cockpit-link),
 *   mayShow() (not locked, signed in), showMain(), awayMain(), log; root, load, platform, env, now for tests
 */
function createCockpitUi({ userDataDir, electron, link, getLanguage = () => 'en', mayShow = () => false, pages = null, showMain = () => {}, awayMain = () => {}, syntheticAge = () => null, refused = () => null, record = () => {}, folder = () => '', log = console, root = ROOT, load = (n) => require(path.join(root, 'shell', `${n}.cjs`)), platform = current(), env = process.env, argv = process.argv, now = () => Date.now() }) {
  const file = path.join(userDataDir, FILE_NAME);
  /** What this session can give the window (platform/cockpit-window.js): not every one can. */
  // Read from the command line itself: Electron's own commandLine says 'wayland' on Wayland also when nobody asked for it.
  const caps = cockpitWindowing({ desc: platform, env, ozone: switchGiven(argv, 'ozone-platform') || '' });
  let on = false; let win = null; let timer = null; let displayId = 0; let failures = []; let lastError = ''; let seeing = false; let seenAt = 0; let reader = null; let typeKey = ''; let taken = [];
  let following = true; let busy = false; let desk = null; let full = false; let ours = 0; let moving = null; let awaySince = 0; let watcher = null;
  /** The live lists (cockpit:live) ask the same reader helper as the readings do (shell/winread): it is stopped with them. */
  let liveAsked = false;
  let fitted = ''; let cosmicKeys = false; let lastKey = ['', 0];
  try { const s = JSON.parse(fs.readFileSync(file, 'utf8')); on = s.on === true; displayId = Number(s.displayId) || 0; following = s.follow !== false; } catch { /* first run */ }

  const may = () => { try { return mayShow() === true; } catch { return false; } };
  const built = () => fs.existsSync(path.join(root, 'page', 'index.html'));
  const alive = () => Boolean(win) && !win.isDestroyed();
  /** Chosen in a process that cannot show it and could after a restart (Linux, a Wayland client): kept, and shown as chosen. */
  const waits = () => !caps.ok && caps.restart;
  const status = () => ({ ok: true, on: on && (caps.ok || waits()), available: built() && (caps.ok || waits()), showing: alive() && win.isVisible(), error: lastError, reason: caps.ok ? '' : caps.reason, needsRestart: on && waits() && built(), cosmic: caps.cosmic === true });
  function write() {
    try { fs.mkdirSync(userDataDir, { recursive: true }); const tmp = `${file}.${process.pid}.tmp`; fs.writeFileSync(tmp, JSON.stringify({ on, displayId, follow: following })); fs.renameSync(tmp, file); return true; } catch (err) { log.warn('[Cockpit] the choice could not be saved:', err?.message || err); return false; }
  }
  const home = () => electron.screen.getAllDisplays().find((d) => d.id === displayId) ?? electron.screen.getPrimaryDisplay();
  /** The whole of its monitor, whatever its size or scale, with nothing left at the edges; the page keeps clear of the taskbar by itself while only the orb shows.
   *  On Linux the monitor without the desktop's own bars: a bare window as large as the screen counts as full screen there. */
  const room = () => { const d = home(); return caps.area === 'workArea' ? d.workArea : d.bounds; };
  const fit = (w, a) => { w.setResizable(true); w.setBounds(a); w.setResizable(false); };
  function follow() {
    if (!alive()) return;
    const a = room();
    // COSMIC fits the window beside its panels and tells nobody, so its bounds say nothing: it is shown anew when the work area changed, and is fitted again then (stay).
    if (caps.cosmic) { const s = JSON.stringify(a); if (s === fitted) return; fitted = s; const shown = win.isVisible(); win.hide(); fit(win, a); if (shown) win.showInactive(); return; }
    const b = win.getBounds();
    if (a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height) return;
    win.setResizable(true); win.setBounds(a); win.setResizable(false); win.setAlwaysOnTop(true, 'screen-saver');
  }
  // ---- more than one monitor: it is on the one the owner is using, unless they chose to keep it on one ----
  const screensNow = (what) => ({ what, screens: electron.screen.getAllDisplays().length, follow: following });
  /** The monitor the mouse is on. Null where the system doesn't say (Wayland, also for an X11 window under it) or there is only one. */
  function near() {
    if (!caps.pointer) return null;
    try { return electron.screen.getAllDisplays().length > 1 ? electron.screen.getDisplayNearestPoint(electron.screen.getCursorScreenPoint()) : null; } catch { return null; }
  }
  /** Its page fades out, the window goes over, and the page fades in there. */
  function go(d, then = () => {}) {
    if (!alive() || moving) return;
    const w = win; displayId = d.id; awaySince = 0;
    w.webContents.send('cockpit:screen', screensNow('leave'));
    moving = setTimeout(() => { moving = null; if (win !== w || w.isDestroyed()) return; follow(); w.webContents.send('cockpit:screen', screensNow('arrive')); then(); }, FADE_MS);
  }
  /** Only the resting orb goes along by itself: an open cockpit stays where it was opened until it is called. */
  function watch() {
    const d = following && !busy && !moving && alive() && win.isVisible() ? near() : null;
    if (!d || d.id === home().id) { awaySince = 0; return; }
    if (!awaySince) awaySince = now(); else if (now() - awaySince >= STAY_MS) go(d);
  }
  function changed() { follow(); if (alive()) win.webContents.send('cockpit:screen', screensNow('arrive')); }
  // ---- COSMIC (the cockpit's cosmic.ts): it keeps no X window above the others and hands no keys to an X11 program that is not in front ----
  const wait = (ms) => new Promise((r) => { const t = setTimeout(r, ms); t.unref?.(); });
  /** Over all other windows on COSMIC too; a window just shown may take a moment to be known there. */
  async function stay(w) {
    const mine = () => win === w && !w.isDestroyed() && w.isVisible();
    try {
      await wait(150);
      // COSMIC makes it smaller beside its panels, on a busy PC only after a while; without a panel it stays as it is.
      for (let i = 0; i < 8 && mine() && w.getBounds().height >= home().bounds.height - 1; i++) await wait(100);
      if (!mine()) return;
      const a = w.getBounds();   // COSMIC makes it as big as the screen when it is put above the rest: it gets its place back afterwards
      for (let i = 0; i < 6 && mine(); i++) { if (await load('cosmic').above(COSMIC_TITLE)) { await wait(250); if (mine()) fit(w, a); return; } await wait(400); }
    } catch (err) { log.warn('[Cockpit] above the others:', err?.message || err); }
  }
  /** Once in a run, and only from open(): the cockpit is the chosen interface then. The keys are added to COSMIC's custom shortcuts
   *  the first time (cosmic.ts keeps the list as it was beside it); each press writes a word to a file that is watched. No word says yes. */
  function keysThroughCosmic() {
    if (cosmicKeys) return; cosmicKeys = true;
    try { const dir = path.join(userDataDir, 'cockpit'); fs.mkdirSync(dir, { recursive: true }); load('cosmic').cosmicKeys(dir, (what) => pressed(String(what))); } catch (err) { log.warn('[Cockpit] keys:', err?.message || err); }
  }
  /** COSMIC tells who is in front and gives the keyboard. Another program in front: the open cockpit, whose cards would cover it, becomes the orb again. */
  function front(w) {
    try { desk = load('cosmic').fronts(COSMIC_TITLE, () => { if (win !== w || !full || w.isDestroyed()) return; if (now() - ours < OURS_MS) desk?.take(); else w.webContents.send('cockpit:hotkey', 'hud.off'); }); w.on('closed', () => { desk?.end(); desk = null; full = false; }); } catch (err) { log.warn('[Cockpit] the front:', err?.message || err); }
  }
  /** Jarvis's own window over the open cockpit: COSMIC leaves it below, and stands it where it likes. `seat`: the cockpit is told where, and puts the page's frame round it. */
  async function over(w, seat) {
    if (!caps.cosmic || !desk || !alive()) return null;
    const there = () => !w.isDestroyed() && w.isVisible() && alive(); ours = now();
    try {
      for (let again = 0; ; again++) {
        // Off and on: COSMIC remembers it from the last time, and then it is not raised.
        for (let i = 0; i < 8 && there() && !(await load('cosmic').above(w.getTitle(), false) && await load('cosmic').above(w.getTitle())); i++) await wait(120);
        if (!there()) return null;
        desk?.take(w.getTitle()); await wait(200);
        if (!seat || !there()) return null;
        const b = w.getBounds(); const o = win.getContentBounds(); ours = now();
        const tell = () => { if (!there()) return; const a = w.getBounds(); const c = win.getContentBounds(); win.webContents.send('cockpit:seat', { x: a.x - c.x, y: a.y - c.y }); };
        // A window that was minimised comes back at the left edge it had; opened anew it stands in the middle.
        if (!again && Math.abs(b.x + b.width / 2 - o.x - o.width / 2) > 24) { w.hide(); await wait(120); if (!alive() || w.isDestroyed()) return null; w.showInactive(); await wait(300); continue; }
        tell(); for (const ms of [500, 1200]) setTimeout(tell, ms).unref?.();   // its size is put right meanwhile, which may move it a little
        return b;
      }
    } catch (err) { log.warn('[Cockpit] a page over it:', err?.message || err); return null; }
  }
  /** That window goes: the cockpit is next in front, not the program behind it. `home`: and it is an ordinary window again. */
  function gone(w, home) {
    if (!caps.cosmic || !desk || !alive()) return false;
    ours = now(); if (full) desk.take();
    if (home) void load('cosmic').above(w.getTitle(), false).catch((err) => log.warn('[Cockpit] a page back:', err?.message || err));
    return true;
  }
  /** A key may come both ways on COSMIC (from the X server while the cockpit is in front, and from COSMIC): it counts once. */
  function pressed(what) {
    if (caps.cosmic) { const t = now(); if (lastKey[0] === what && t - lastKey[1] < SAME_KEY_MS) return; lastKey = [what, t]; }
    hotkey(what);
  }
  function hotkey(what) {
    if (!alive()) return;
    const w = win; const send = () => { if (!w.isDestroyed()) w.webContents.send('cockpit:hotkey', what); };
    const d = following && what !== 'decline' ? near() : null;
    if (!d || d.id === home().id || moving) { send(); return; }
    // The key that opens and closes it: open on the other monitor, it comes here instead of closing there.
    go(d, what === 'hud' && busy ? undefined : send);
  }

  // R4-URL-12: a link from the chat or a window Jarvis filled comes with its visible text (cockpit-preload.js):
  // main asks on the cockpit's own window when the text names another site, the host is a look-alike name, or
  // the address carries a lot of data (outside-url.js). No dialog to ask with: such a link is not opened.
  let asking = false;
  const askLink = createOwnQuestion({ dialog: electron.dialog, getWindow: () => win, syntheticAge, record: (fields) => record('risky_action', fields) });
  function openLink(url, text) {
    if (typeof text !== 'string') { void openOutsideUrl(electron.shell, url, { mailto: true }); return; }
    let language = 'en'; try { language = getLanguage(); } catch { /* English */ }
    const one = (q) => { if (asking) return Promise.resolve(false); asking = true; return askLink(q).finally(() => { asking = false; }); };
    void openWrittenLink({ shell: electron.shell, ask: one, language }, url, text.slice(0, 2000), { mailto: true });
  }

  /** Ours only while we hold them: one that another program (or another part of Jarvis) has stays theirs. */
  function keys() {
    const add = (k, what) => { try { if (electron.globalShortcut.isRegistered(k) || !electron.globalShortcut.register(k, () => pressed(what))) return false; taken.push(k); return true; } catch { return false; } };
    for (const [k, what] of KEYS) add(k, what);
    typeKey = TYPE_KEYS.find(([k]) => add(k, 'type'))?.[1] ?? '';
  }
  function noKeys() { for (const k of taken) { try { electron.globalShortcut.unregister(k); } catch { /* the app is closing */ } } taken = []; typeKey = ''; }

  // ---- what it may do on this PC ----
  const press = createApprovalGesture(); let pc = null;
  function thePc() {
    if (pc) return pc;
    const { app, shell, clipboard, nativeImage } = electron; const help = load('winhelp');
    pc = new (load('pc').Pc)({
      dir: path.join(userDataDir, 'cockpit'), folder, open: (p) => shell.openPath(p), reveal: (p) => shell.showItemInFolder(p), ask: help.ask, stop: help.stopHelper,
      small: (f) => nativeImage.createFromPath(f).resize({ width: 64 }).toDataURL(), target: (l) => { try { return shell.readShortcutLink(l).target; } catch { return ''; } },
      icon: async (f) => { const i = await app.getFileIcon(f, { size: 'normal' }); return i.isEmpty() ? '' : i.toDataURL(); },
      told: (n) => { if (alive()) win.webContents.send('cockpit:told', n); }, desk: () => desk,
      clip: { text: () => clipboard.readText(), set: (t) => clipboard.writeText(t), secret: () => isSecret(clipboard) },
    });
    return pc;
  }
  const own = (e, w) => win === w && !w.isDestroyed() && (!e?.senderFrame || e.senderFrame === w.webContents.mainFrame);
  async function owners(what) {
    if (!may() || refused()) return false;
    const r = await press.takeHumanPress(syntheticAge);
    if (!r.ok) record('risky_action', { what: 'cockpit_act_refused', act: what, code: r.code });
    return r.ok;
  }
  async function act(right, what, arg) {
    if (!RIGHTS.has(right) || !may()) return null;
    if (refused()) return { error: 'refused', refused: true };   // People: whoever is here may not
    if (LOOKS.has(what)) return thePc().do(right, what, arg);
    if (!thePc().allowed(right)) return { off: true };
    if (!(await owners(`${right}.${what}`))) return null;
    if (right === 'programs') record('risky_action', { what: 'cockpit_act', act: `${right}.${what}` });
    return thePc().do(right, what, arg);
  }
  /** Turning one off is always possible. */
  async function allow(right, yes) {
    if (!RIGHTS.has(right)) return false;
    if (yes && !(await owners(`allow.${right}`))) return thePc().allowed(right);
    record('risky_action', { what: yes ? 'cockpit_allowed' : 'cockpit_disallowed', act: right });
    return thePc().allow(right, yes);
  }

  // ---- what the page may ask; only this window has these channels ----
  function wire(w, address) {
    const ipc = w.webContents.ipc; const read = () => { reader ??= load('readings'); return reader.read(); };
    // X11: the rectangles that take the mouse (the cockpit's shape.ts). The last ones are kept: the window's frame is made as it is shown,
    // so they are told again then. A window that cannot be told them would take every click on its monitor, so it closes instead.
    let boxes = []; let again = null;
    const touch = (l = boxes) => {
      boxes = l;
      if (caps.through !== 'x11-shape' || win !== w || w.isDestroyed()) return;
      let told;
      try { const id = w.getNativeWindowHandle().readUInt32LE(0); if (!isXWindow(id)) throw new Error('its window is not an X11 window'); told = Promise.resolve(load('shape').touchable(id, l)); } catch (err) { told = Promise.reject(err); }
      told.catch((err) => { log.warn('[Cockpit] mouse:', err?.message || err); if (win === w) { lastError = 'mouse'; void leave(); } });
    };
    w.webContents.on('input-event', (_e, input) => press.noteInput(input));
    w.webContents.on('before-input-event', (_e, input) => press.noteKey(input));
    ipc.handle('cockpit:pc', (e, right, what, arg) => (own(e, w) ? act(String(right), String(what), arg) : null));
    ipc.handle('cockpit:allow', (e, right, yes) => (own(e, w) ? allow(String(right), yes === true) : false));
    ipc.on('cockpit:link', (e) => { e.returnValue = !own(e, w) ? null : { link: address, platform: platform.os === 'windows' ? 'win32' : platform.os === 'macos' ? 'darwin' : 'linux', seats: caps.cosmic === true }; });
    ipc.handle('cockpit:readings', (e) => (own(e, w) ? read() : null));
    ipc.handle('cockpit:vitals', (e) => { if (!own(e, w)) return null; const r = read(); return { cpu: r.cpu, ram: r.ram, gpu: r.gpu, heat: r.heat }; });
    ipc.handle('cockpit:live', (e, topic) => { if (!own(e, w) || !TOPICS.has(topic)) return null; liveAsked = true; return load('live').live(topic); });
    ipc.handle('cockpit:work-area', (e) => { if (!own(e, w)) return null; const wb = w.getContentBounds(); const a = electron.screen.getDisplayMatching(wb).workArea; return { x: a.x - wb.x, y: a.y - wb.y, width: a.width, height: a.height }; });
    ipc.handle('cockpit:reduced-motion', (e) => { if (!own(e, w)) return null; try { return electron.systemPreferences.getAnimationSettings().prefersReducedMotion; } catch { return false; } });
    ipc.handle('cockpit:type-key', (e) => (own(e, w) ? typeKey || 'Type' : null));
    ipc.handle('cockpit:next-screen', (e) => { if (!own(e, w)) return null; const all = electron.screen.getAllDisplays(); if (all.length > 1 && !moving) { following = false; go(all[(all.findIndex((d) => d.id === home().id) + 1) % all.length]); write(); } return all.length; });
    ipc.handle('cockpit:follow', (e, yes) => { if (!own(e, w)) return null; if (typeof yes === 'boolean' && yes !== following) { following = yes; awaySince = 0; write(); } return screensNow('now'); });
    ipc.on('cockpit:busy', (e, yes) => { if (own(e, w)) busy = yes === true; });
    // How bright the screen is behind each window, from a thumbnail kept in memory only (Windows and X11, which ask nothing for it).
    ipc.handle('cockpit:backdrop', async (e, rects) => {
      if (!own(e, w) || !caps.backdrop) return null;
      if (seeing || !Array.isArray(rects) || !rects.length || rects.length > 16 || now() - seenAt < LOOK_MS) return null;
      seeing = true; seenAt = now();
      try {
        const wb = w.getContentBounds(); const d = electron.screen.getDisplayMatching(wb); const db = d.bounds;
        const all = await electron.desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 480, height: Math.round((480 * db.height) / db.width) }, fetchWindowIcons: false });
        const src = all.find((x) => x.display_id === String(d.id)) ?? (all.length === 1 ? all[0] : null);
        if (!src || src.thumbnail.isEmpty()) return null;
        const { width: tw, height: th } = src.thumbnail.getSize();
        return load('backdrop').ringLuma(src.thumbnail.toBitmap(), tw, th, tw / db.width, th / db.height, rects.filter(isRect).map(([x, y, a, b]) => [x + wb.x - db.x, y + wb.y - db.y, a, b]), db.width, db.height);
      } catch { return null; } finally { seeing = false; }
    });
    ipc.on('cockpit:touch', (e, l) => { if (own(e, w) && Array.isArray(l)) touch(l.slice(0, 200).filter(isRect)); });
    ipc.on('cockpit:through', (e, through) => { if (!own(e, w) || caps.through !== 'forward' || w.isDestroyed()) return; if (through) w.setIgnoreMouseEvents(true, { forward: true }); else w.setIgnoreMouseEvents(false); });
    ipc.on('cockpit:focus', (e, focus) => { if (!own(e, w) || w.isDestroyed()) return; if (focus) { w.setFocusable(true); w.setSkipTaskbar(true); w.focus(); } else if (!full) { w.blur(); desk?.back(); } if (focus) desk?.take(); });
    // COSMIC only: the open cockpit has the keyboard, and gives it back when it closes.
    ipc.on('cockpit:front', (e, yes) => { if (!own(e, w) || !desk) return; full = yes === true; if (full) desk.take(); else desk.back(); });
    ipc.on('cockpit:open-link', (e, url, text) => { if (own(e, w)) openLink(url, typeof text === 'string' ? text : ''); });
    ipc.on('cockpit:close', (e) => { if (own(e, w)) void leave(); });
    if (caps.through === 'x11-shape') {
      w.on('show', () => { touch(); clearTimeout(again); again = setTimeout(() => touch(), 500); again.unref?.(); });
      w.on('closed', () => clearTimeout(again));
      if (caps.cosmic) w.on('show', () => void stay(w));
    }
  }

  async function open() {
    if (alive() || !on || !caps.ok || !may() || !built()) return;
    const address = await link.hold();
    if (!address) { lastError = 'link'; return; }
    if (alive() || !on || !may()) return;
    if (following) displayId = near()?.id ?? displayId;
    busy = false;
    const a = room(); fitted = JSON.stringify(a);
    const w = new electron.BrowserWindow({
      x: a.x, y: a.y, width: a.width, height: a.height, transparent: true, backgroundColor: '#00000000', frame: false, alwaysOnTop: true, skipTaskbar: true, resizable: false, movable: false,
      minimizable: false, maximizable: false, fullscreenable: false, hasShadow: false, show: false, title: caps.cosmic ? COSMIC_TITLE : TITLE,
      webPreferences: appWebPreferences({ preload: path.join(__dirname, '../cockpit-preload.js'), partition: 'persist:cockpit', contextIsolation: true, nodeIntegration: false, sandbox: true, webviewTag: false, autoplayPolicy: 'no-user-gesture-required', backgroundThrottling: false }),
    });
    win = w; lastError = '';
    w.setAlwaysOnTop(true, 'screen-saver'); w.setVisibleOnAllWorkspaces(true); if (caps.through === 'forward') w.setIgnoreMouseEvents(true, { forward: true });
    keys(); if (caps.cosmic) { keysThroughCosmic(); front(w); } wire(w, address);
    w.webContents.session.setPermissionRequestHandler((_wc, _what, answer) => answer(false));
    w.webContents.on('will-navigate', (e) => { if (e.url !== w.webContents.getURL()) e.preventDefault(); });
    w.webContents.setWindowOpenHandler(({ url }) => { openLink(url, ''); return { action: 'deny' }; });
    w.webContents.on('render-process-gone', (_e, d) => {
      if (d?.reason === 'clean-exit' || win !== w) return;
      failures = [...failures.filter((t) => now() - t < FAIL_MS), now()]; log.warn('[Cockpit] its page stopped:', d?.reason);
      if (failures.length >= 3) { lastError = 'stopped'; void leave(); } else setTimeout(() => { if (!w.isDestroyed()) w.webContents.reload(); }, 700);
    });
    w.webContents.on('did-fail-load', (_e, code, _d, _u, main) => { if (main && code !== -3 && win === w) { lastError = 'load'; void leave(); } });
    w.on('page-title-updated', (e) => e.preventDefault());
    w.on('closed', () => { if (win === w) { win = null; pages?.release(); noKeys(); link.release(); } });
    w.once('ready-to-show', () => { if (win === w && may()) { w.showInactive(); awayMain(); } });
    await w.loadFile(path.join(root, 'page', 'index.html')).catch(() => { /* did-fail-load has said so */ });
  }
  function shut() { const w = win; win = null; clearTimeout(moving); moving = null; if (w) { pages?.release(); noKeys(); try { if (!w.isDestroyed()) w.destroy(); } catch { /* gone */ } link.release(); } }

  /** Locked or signed out: gone from the screen at once, and back when it is open again. */
  function look() {
    if (!on || !caps.ok) return;
    if (!may()) { if (alive()) shut(); } else if (!alive()) void open().catch((err) => log.warn('[Cockpit] could not open:', err?.message || err));
  }
  /** Back to the present interface, from the cockpit's own button. */
  async function leave() { on = false; write(); shut(); showMain(); return status(); }
  async function set(next) {
    if (typeof next !== 'boolean') return { ok: false, code: 'bad_request' };
    if (!may()) return { ok: false, code: 'locked' };
    if (next && !caps.ok && !waits()) return { ok: false, code: 'unsupported', reason: caps.reason };
    if (next && !built()) return { ok: false, code: 'not_built' };
    // A Wayland client: the choice is kept, nothing opens in this run, and the answer says the app has to start again.
    if (waits()) { const was = on; on = next; if (!write()) { on = was; return { ok: false, code: 'save_failed' }; } return { ...status(), restart: next }; }
    if (!next) return leave();
    on = true; failures = [];
    if (!write()) { on = false; return { ok: false, code: 'save_failed' }; }
    await open(); start();
    return status();
  }
  const screens = ['display-metrics-changed', 'display-added', 'display-removed'];
  function start() { if (timer) return; timer = setInterval(look, 1000); timer.unref?.(); watcher = setInterval(watch, WATCH_MS); watcher.unref?.(); for (const s of screens) electron.screen.on(s, changed); look(); }
  function stop() { if (timer) { clearInterval(timer); timer = null; clearInterval(watcher); watcher = null; for (const s of screens) electron.screen.removeListener(s, changed); } shut(); try { pc?.stop(); if (pc) load('winhelp').stopHelper(); } catch { /* not started */ } try { if (reader || liveAsked) load('winread').stopReader(); liveAsked = false; } catch { /* not started */ } }

  /** Where its window stands, for a page put inside it. */
  const origin = () => { const b = alive() ? win.getContentBounds() : { x: 0, y: 0 }; return { x: b.x, y: b.y }; };

  const area = () => (alive() ? home().workArea : null);

  /** "Restart now" is offered only for that: the cockpit chosen, not showable in this run, and the window open to its owner. */
  const mayRestart = () => may() && status().needsRestart;

  return { begin: () => { if (on && caps.ok) start(); }, stop, over, gone, status, set, leave, look, origin, area, mayRestart };
}

module.exports = { createCockpitUi, FILE_NAME, TOPICS };
