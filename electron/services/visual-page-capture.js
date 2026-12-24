'use strict';
// Written from docs/cleanroom/services-a.md (clean-room, 24 Dec 2026).
//
// A Visual Hub page as one PNG, top to bottom. The hub's own screenshot stops at the visible
// edge, and a sandboxed out-of-process frame paints nothing below it. Here the HTML is loaded
// once more, offscreen, its height measured, the emulated screen grown to fit via the DevTools
// protocol, and the picture taken.
//
// Because model-written code runs again, the hub's guards come along: an empty shell holds the
// page in a script-only sandboxed iframe, the page's own CSP stays in force, and a private
// session refuses all traffic off the machine and all permissions. Only one clamped number, the
// height, is ever read back.

const electron = require('electron');

const SIZES = {
  width: { fallback: 1280, min: 480, max: 2400 },
  height: { fallback: 800, min: 320, max: 2000 },
  tallest: 16000, // also the widest a 2x picture may get
  sharpBudget: 48e6, // width x height x 4 bytes
  shellChars: 12e5, // a data: URL stops working near 2 MB
};
const WAIT = { settle: 1300, regrow: 450, grownAgain: 200, metrics: 500, overall: 25000 };
const ALLOWED_URL = /^(?:data|blob|about|devtools):/i;

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const within = (v, low, high) => Math.max(low, Math.min(high, v));
const coded = (code) => new Error(code);

// A 100vh hero would grow with the stretched iframe and fill the whole page. Turn vh-type units
// into pixels of the real view height, but only where CSS lives: style blocks and attributes.
function freezeViewportUnits(html, viewHeight) {
  const px = (css) =>
    css.replace(/(\.\d+|\d+(?:\.\d+)?)(?:d|s|l)?vh\b/gi, (_m, amount) => `${((Number(amount) / 100) * viewHeight).toFixed(2)}px`);
  return String(html)
    .replace(/(<style\b[^>]*>)([\s\S]*?)(?=<\/style>)/gi, (_m, tag, css) => tag + px(css))
    .replace(/(\sstyle\s*=\s*)("[^"]*"|'[^']*')/gi, (_m, head, quoted) => head + px(quoted));
}

let guarded = false;

// The capture partition: network off, permissions off. Installed once per process.
function lockedDownSession() {
  const ses = electron.session.fromPartition('visual-hub-capture');
  if (guarded) return ses;
  guarded = true;
  ses.webRequest.onBeforeRequest((req, answer) => answer({ cancel: !ALLOWED_URL.test(String(req.url || '')) }));
  ses.setPermissionRequestHandler((_contents, _what, answer) => answer(false));
  return ses;
}

function shellFor(page, viewHeight) {
  const attr = page.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
  const head = '<!doctype html><html><head><meta charset="utf-8"><style>iframe{border:0;width:100%;display:block}html,body{background:#000;margin:0}</style></head>';
  return `${head}<body><iframe sandbox="allow-scripts" style="height:${viewHeight}px" srcdoc="${attr}"></iframe></body></html>`;
}

const HEIGHT_PROBE = '(function(){var d=document,e=d.documentElement,b=d.body;return Math.ceil(Math.max(e.scrollHeight,b?b.scrollHeight:0));})()';

class CaptureJob {
  constructor(win, viewWidth, viewHeight) {
    this.win = win;
    this.w = viewWidth;
    this.h = viewHeight;
    this.debuggerOn = false;
  }

  get cdp() {
    return this.win.webContents.debugger;
  }

  emulate(height, deviceScaleFactor) {
    return this.cdp.sendCommand('Emulation.setDeviceMetricsOverride', { width: this.w, height, deviceScaleFactor, mobile: false });
  }

  async pageHeight(frame) {
    const got = await frame.executeJavaScript(HEIGHT_PROBE);
    return within(typeof got === 'number' && got > 0 ? got : this.h, this.h, SIZES.tallest);
  }

  async setFrameHeight(px) {
    await this.win.webContents.executeJavaScript(`document.querySelector('iframe').style.height='${px}px';0`);
  }

  guard() {
    const wc = this.win.webContents;
    const halt = (ev) => ev.preventDefault();
    wc.on('will-navigate', halt);
    // A page setting location would leave an error page in the picture: keep its frame put.
    wc.on('will-frame-navigate', (ev) => {
      if (!ev.isMainFrame && !String(ev.url || '').startsWith('about:')) halt(ev);
    });
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    wc.setAudioMuted(true);
  }

  async run(html) {
    const shell = shellFor(freezeViewportUnits(html, this.h), this.h);
    if (shell.length > SIZES.shellChars) throw coded('page_too_large');
    this.guard();
    const wc = this.win.webContents;

    // Electron 34 crashed on Emulation.* before any page had loaded, so load a blank one first.
    await wc.loadURL('about:blank');
    this.cdp.attach('1.3');
    this.debuggerOn = true;
    await this.emulate(this.h, 1);
    await wc.loadURL(`data:text/html;charset=utf-8;base64,${Buffer.from(shell, 'utf8').toString('base64')}`);

    const kids = (wc.mainFrame && wc.mainFrame.frames) || [];
    const frame = kids[0];
    if (!frame) throw coded('page_frame_missing');
    await sleep(WAIT.settle); // entrance animations and late scripts

    let tall = await this.pageHeight(frame);
    await this.setFrameHeight(tall);
    await sleep(WAIT.regrow);
    const again = await this.pageHeight(frame);
    if (again - tall > 2) {
      tall = again;
      await this.setFrameHeight(tall);
      await sleep(WAIT.grownAgain);
    }

    const roomFor2x = this.w * 2 <= SIZES.tallest && tall * 2 <= SIZES.tallest && this.w * tall * 4 <= SIZES.sharpBudget;
    const scale = roomFor2x ? 2 : 1;
    await this.emulate(tall, scale);
    await sleep(WAIT.metrics);

    const clip = { x: 0, y: 0, width: this.w, height: tall, scale: 1 };
    const shot = await this.cdp.sendCommand('Page.captureScreenshot', { format: 'png', clip });
    if (!shot || !shot.data) throw coded('empty_capture');
    return { png: Buffer.from(shot.data, 'base64'), width: this.w, height: tall, scale };
  }

  dispose() {
    try {
      if (this.debuggerOn && this.cdp.isAttached()) this.cdp.detach();
    } catch {
      /* gone already */
    }
    try {
      if (!this.win.isDestroyed()) this.win.destroy();
    } catch {
      /* gone already */
    }
  }
}

function hiddenWindow() {
  return new electron.BrowserWindow({
    width: 800,
    height: 600,
    show: false,
    frame: false,
    focusable: false,
    skipTaskbar: true,
    webPreferences: {
      session: lockedDownSession(),
      offscreen: true,
      sandbox: true,
      nodeIntegration: false,
      contextIsolation: true,
      disableDialogs: true,
      backgroundThrottling: false,
    },
  });
}

async function captureVisualPage({ html, width, height } = {}) {
  if (typeof html !== 'string' || html.trim() === '') throw coded('empty_page');
  const sized = (v, spec) => within(Math.round(Number(v) || spec.fallback), spec.min, spec.max);
  const job = new CaptureJob(hiddenWindow(), sized(width, SIZES.width), sized(height, SIZES.height));
  let alarm;
  const deadline = new Promise((_ok, reject) => {
    alarm = setTimeout(() => reject(coded('capture_timeout')), WAIT.overall);
  });
  try {
    return await Promise.race([job.run(html), deadline]);
  } finally {
    clearTimeout(alarm);
    job.dispose();
  }
}

module.exports = { freezeViewportUnits, captureVisualPage };
