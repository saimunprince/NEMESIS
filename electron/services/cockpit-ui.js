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
 *   - when its page keeps failing it closes itself and the present interface comes back
 */
const fs = require('fs');
const path = require('path');
const { current } = require('../platform');
const { appWebPreferences } = require('./app-window-prefs');
const { createApprovalGesture } = require('./approval-gesture');

const FILE_NAME = 'cockpit-ui.json';
const ROOT = path.join(__dirname, '../../dist/cockpit');
const TOPICS = new Set(['apps', 'network', 'device', 'cores', 'talk', 'listening', 'health']);
/** What only looks, once its right was given. Everything else acts. */
const LOOKS = new Set(['places', 'list', 'find', 'sizes', 'now', 'state']);
const RIGHTS = new Set(['files', 'media', 'clipboard', 'windows', 'programs', 'others']);
const FAIL_MS = 5 * 60 * 1000;
const LOOK_MS = 1500;

/** While the cockpit is on the screen. "Approve" is left out: a Yes is only ever pressed in Jarvis's own window. */
const KEYS = [['Control+Alt+V', 'talk'], ['Control+Alt+X', 'clear.all'], ['Control+Alt+P', 'review'], ['Control+Alt+N', 'decline'], ['Control+Alt+H', 'hud'], ['Control+Alt+K', 'palette']];
const TYPE_KEYS = [['Control+Alt+Space', 'Ctrl+Alt+Space'], ['Control+Alt+I', 'Ctrl+Alt+I']];

const isRect = (r) => Array.isArray(r) && r.length === 4 && r.every((v) => Number.isFinite(v));

/**
 * @param {object} o
 *   userDataDir, electron ({ BrowserWindow, globalShortcut, screen, shell, desktopCapturer, systemPreferences }), link (cockpit-link),
 *   mayShow() (not locked, signed in), showMain(), awayMain(), log; root, load, platform, now for tests
 */
function createCockpitUi({ userDataDir, electron, link, mayShow = () => false, pages = null, showMain = () => {}, awayMain = () => {}, syntheticAge = () => null, refused = () => null, record = () => {}, folder = () => '', log = console, root = ROOT, load = (n) => require(path.join(root, 'shell', `${n}.cjs`)), platform = current(), now = () => Date.now() }) {
  const file = path.join(userDataDir, FILE_NAME);
  const linux = platform.os === 'linux';
  let on = false; let win = null; let timer = null; let displayId = 0; let failures = []; let lastError = ''; let seeing = false; let seenAt = 0; let reader = null; let typeKey = ''; let taken = [];
  try { const s = JSON.parse(fs.readFileSync(file, 'utf8')); on = s.on === true; displayId = Number(s.displayId) || 0; } catch { /* first run */ }

  const may = () => { try { return mayShow() === true; } catch { return false; } };
  const built = () => fs.existsSync(path.join(root, 'page', 'index.html'));
  const alive = () => Boolean(win) && !win.isDestroyed();
  const status = () => ({ ok: true, on, available: built(), showing: alive() && win.isVisible(), error: lastError });
  function write() {
    try { fs.mkdirSync(userDataDir, { recursive: true }); const tmp = `${file}.${process.pid}.tmp`; fs.writeFileSync(tmp, JSON.stringify({ on, displayId })); fs.renameSync(tmp, file); return true; } catch (err) { log.warn('[Cockpit] the choice could not be saved:', err?.message || err); return false; }
  }
  const home = () => electron.screen.getAllDisplays().find((d) => d.id === displayId) ?? electron.screen.getPrimaryDisplay();
  /** The whole of its monitor, whatever its size or scale, with nothing left at the edges; the page keeps clear of the taskbar by itself while only the orb shows. */
  function follow() {
    if (!alive()) return;
    const a = home().bounds; const b = win.getBounds();
    if (a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height) return;
    win.setResizable(true); win.setBounds(a); win.setResizable(false); win.setAlwaysOnTop(true, 'screen-saver');
  }
  function openLink(url) { try { const u = new URL(String(url)); if (u.protocol === 'https:' || u.protocol === 'http:') void electron.shell.openExternal(u.href); } catch { /* not an address */ } }

  /** Ours only while we hold them: one that another program (or another part of Jarvis) has stays theirs. */
  function keys() {
    const add = (k, what) => { try { if (electron.globalShortcut.isRegistered(k) || !electron.globalShortcut.register(k, () => { if (alive()) win.webContents.send('cockpit:hotkey', what); })) return false; taken.push(k); return true; } catch { return false; } };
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
      told: (n) => { if (alive()) win.webContents.send('cockpit:told', n); },
      clip: { text: () => clipboard.readText(), set: (t) => clipboard.writeText(t), secret: () => ['ExcludeClipboardContentFromMonitorProcessing', 'Clipboard Viewer Ignore', 'x-kde-passwordManagerHint'].some((f) => clipboard.has(f)) },
    });
    return pc;
  }
  const own = (e, w) => win === w && !w.isDestroyed() && (!e.senderFrame || e.senderFrame === w.webContents.mainFrame);
  async function owners(what) {
    if (!may() || refused()) return false;
    const r = await press.takeHumanPress(syntheticAge);
    if (!r.ok) record('risky_action', { what: 'cockpit_act_refused', act: what, code: r.code });
    return r.ok;
  }
  async function act(right, what, arg) {
    if (!RIGHTS.has(right) || !may() || refused()) return null;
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
    const touch = (l) => { if (linux) load('shape').touchable(w.getNativeWindowHandle().readUInt32LE(0), l).catch((err) => log.warn('[Cockpit] mouse:', err?.message || err)); };
    w.webContents.on('input-event', (_e, input) => press.noteInput(input));
    w.webContents.on('before-input-event', (_e, input) => press.noteKey(input));
    ipc.handle('cockpit:pc', (e, right, what, arg) => (own(e, w) ? act(String(right), String(what), arg) : null));
    ipc.handle('cockpit:allow', (e, right, yes) => (own(e, w) ? allow(String(right), yes === true) : false));
    ipc.on('cockpit:link', (e) => { e.returnValue = { link: address, platform: platform.os === 'windows' ? 'win32' : platform.os === 'macos' ? 'darwin' : 'linux' }; });
    ipc.handle('cockpit:readings', read);
    ipc.handle('cockpit:vitals', () => { const r = read(); return { cpu: r.cpu, ram: r.ram, gpu: r.gpu, heat: r.heat }; });
    ipc.handle('cockpit:live', (_e, topic) => (TOPICS.has(topic) ? load('live').live(topic) : null));
    ipc.handle('cockpit:work-area', () => { const wb = w.getContentBounds(); const a = electron.screen.getDisplayMatching(wb).workArea; return { x: a.x - wb.x, y: a.y - wb.y, width: a.width, height: a.height }; });
    ipc.handle('cockpit:reduced-motion', () => { try { return electron.systemPreferences.getAnimationSettings().prefersReducedMotion; } catch { return false; } });
    ipc.handle('cockpit:type-key', () => typeKey || 'Type');
    ipc.handle('cockpit:next-screen', () => { const all = electron.screen.getAllDisplays(); if (all.length > 1) { displayId = all[(all.findIndex((d) => d.id === home().id) + 1) % all.length].id; follow(); write(); } return all.length; });
    // How bright the screen is behind each window, from a thumbnail kept in memory only (Windows and X11, which ask nothing for it).
    ipc.handle('cockpit:backdrop', async (_e, rects) => {
      if (platform.os !== 'windows' && !(linux && platform.sessionType === 'x11')) return null;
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
    ipc.on('cockpit:touch', (_e, l) => { if (Array.isArray(l)) touch(l.slice(0, 200).filter(isRect)); });
    ipc.on('cockpit:through', (_e, through) => { if (linux || w.isDestroyed()) return; if (through) w.setIgnoreMouseEvents(true, { forward: true }); else w.setIgnoreMouseEvents(false); });
    ipc.on('cockpit:focus', (_e, focus) => { if (w.isDestroyed()) return; if (focus) { w.setFocusable(true); w.setSkipTaskbar(true); w.focus(); } else w.blur(); });
    ipc.on('cockpit:open-link', (_e, url) => openLink(url));
    ipc.on('cockpit:close', () => void leave());
    if (linux) w.on('show', () => touch([]));
  }

  async function open() {
    if (alive() || !on || !may() || !built()) return;
    const address = await link.hold();
    if (!address) { lastError = 'link'; return; }
    if (alive() || !on || !may()) return;
    const a = home().bounds;
    const w = new electron.BrowserWindow({
      x: a.x, y: a.y, width: a.width, height: a.height, transparent: true, backgroundColor: '#00000000', frame: false, alwaysOnTop: true, skipTaskbar: true, resizable: false, movable: false,
      minimizable: false, maximizable: false, fullscreenable: false, hasShadow: false, show: false, title: 'Cockpit',
      webPreferences: appWebPreferences({ preload: path.join(__dirname, '../cockpit-preload.js'), partition: 'persist:cockpit', contextIsolation: true, nodeIntegration: false, sandbox: true, webviewTag: false, autoplayPolicy: 'no-user-gesture-required', backgroundThrottling: false }),
    });
    win = w; lastError = '';
    w.setAlwaysOnTop(true, 'screen-saver'); w.setVisibleOnAllWorkspaces(true); if (!linux) w.setIgnoreMouseEvents(true, { forward: true });
    keys(); wire(w, address);
    w.webContents.session.setPermissionRequestHandler((_wc, _what, answer) => answer(false));
    w.webContents.on('will-navigate', (e) => { if (e.url !== w.webContents.getURL()) e.preventDefault(); });
    w.webContents.setWindowOpenHandler(({ url }) => { openLink(url); return { action: 'deny' }; });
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
  function shut() { const w = win; win = null; if (w) { pages?.release(); noKeys(); try { if (!w.isDestroyed()) w.destroy(); } catch { /* gone */ } link.release(); } }

  /** Locked or signed out: gone from the screen at once, and back when it is open again. */
  function look() {
    if (!on) return;
    if (!may()) { if (alive()) shut(); } else if (!alive()) void open().catch((err) => log.warn('[Cockpit] could not open:', err?.message || err));
  }
  /** Back to the present interface, from the cockpit's own button. */
  async function leave() { on = false; write(); shut(); showMain(); return status(); }
  async function set(next) {
    if (typeof next !== 'boolean') return { ok: false, code: 'bad_request' };
    if (!may()) return { ok: false, code: 'locked' };
    if (next && !built()) return { ok: false, code: 'not_built' };
    if (!next) return leave();
    on = true; failures = [];
    if (!write()) { on = false; return { ok: false, code: 'save_failed' }; }
    await open(); start();
    return status();
  }
  const screens = ['display-metrics-changed', 'display-added', 'display-removed'];
  function start() { if (timer) return; timer = setInterval(look, 1000); timer.unref?.(); for (const s of screens) electron.screen.on(s, follow); look(); }
  function stop() { if (timer) { clearInterval(timer); timer = null; for (const s of screens) electron.screen.removeListener(s, follow); } shut(); try { pc?.stop(); if (pc) load('winhelp').stopHelper(); } catch { /* not started */ } try { if (reader) load('winread').stopReader(); } catch { /* not started */ } }

  /** Where its window stands, for a page put inside it. */
  const origin = () => { const b = alive() ? win.getContentBounds() : { x: 0, y: 0 }; return { x: b.x, y: b.y }; };

  return { begin: () => { if (on) start(); }, stop, status, set, leave, look, origin };
}

module.exports = { createCockpitUi, FILE_NAME, TOPICS };
