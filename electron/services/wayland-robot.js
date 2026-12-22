'use strict';
/**
 * robotjs's input calls on a Wayland session, sent through the desktop's RemoteDesktop portal.
 *
 * robotjs injects through XTEST, which reaches XWayland windows only (EL-06). On Linux with a
 * Wayland display, `loadRobot()` gives this object in robotjs's place: the same method names,
 * each turned into a command for the engine's screen helper
 * (`jarvis-voice/jarvis_voice/linux_screen_helper.py --serve`). That helper is the ONE screen
 * session of the whole app: when the engine's hands or the computer sidecar already opened it,
 * it joins that session instead of opening another (one consent, one restore token, one pointer).
 *
 * robotjs's calls are synchronous and the helper is not, so a call queues its command and returns.
 * `whenReady()` resolves once the session is open and rejects with the reason when the desktop
 * refuses; after a refusal every call throws that reason. Handlers that can wait should
 * `await robot.whenReady?.()` first, so a refusal is reported instead of a false "done".
 *
 * The pointer cannot be read back on Wayland: getMousePos() is the last place it was put.
 */
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');

const SYSTEM_PYTHON = '/usr/bin/python3';

// robotjs key names → X11 keysyms.
const KEYSYMS = {
  enter: 0xff0d, return: 0xff0d, tab: 0xff09, escape: 0xff1b, esc: 0xff1b, backspace: 0xff08, delete: 0xffff, insert: 0xff63,
  space: 0x20, home: 0xff50, end: 0xff57, pageup: 0xff55, pagedown: 0xff56, left: 0xff51, up: 0xff52, right: 0xff53, down: 0xff54,
  shift: 0xffe1, right_shift: 0xffe2, control: 0xffe3, ctrl: 0xffe3, right_control: 0xffe4, alt: 0xffe9, right_alt: 0xffea,
  command: 0xffeb, win: 0xffeb, super: 0xffeb, meta: 0xffeb, menu: 0xff67,
  capslock: 0xffe5, numlock: 0xff7f, scrolllock: 0xff14, printscreen: 0xff61,
  audio_mute: 0x1008ff12, audio_vol_down: 0x1008ff11, audio_vol_up: 0x1008ff13, audio_play: 0x1008ff14, audio_pause: 0x1008ff14,
  audio_stop: 0x1008ff15, audio_prev: 0x1008ff16, audio_next: 0x1008ff17,
  'numpad_+': 0xffab, 'numpad_-': 0xffad, 'numpad_*': 0xffaa, 'numpad_/': 0xffaf, 'numpad_.': 0xffae,
};
for (let n = 1; n <= 24; n += 1) KEYSYMS[`f${n}`] = 0xffbe + n - 1;
for (let n = 0; n <= 9; n += 1) KEYSYMS[`numpad_${n}`] = 0xffb0 + n;

function keysymForChar(ch) {
  if (ch === '\n' || ch === '\r') return 0xff0d;
  if (ch === '\t') return 0xff09;
  const cp = ch.codePointAt(0);
  return (cp >= 0x20 && cp <= 0x7e) || (cp >= 0xa0 && cp <= 0xff) ? cp : 0x01000000 + cp;
}

/** The keysym for a robotjs key name, or null when the name is not known. */
function keysymForKey(key) {
  const k = String(key ?? '');
  if (!k) return null;
  if ([...k].length === 1) return keysymForChar(k.toLowerCase());
  return Object.prototype.hasOwnProperty.call(KEYSYMS, k.toLowerCase()) ? KEYSYMS[k.toLowerCase()] : null;
}

const BUTTONS = { left: 'left', right: 'right', middle: 'middle' };

function helperPath() {
  const rel = ['jarvis-voice', 'jarvis_voice', 'linux_screen_helper.py'];
  const dev = path.join(__dirname, '..', '..', ...rel);
  const packed = path.join(process.resourcesPath || '', ...rel);
  return fs.existsSync(dev) ? dev : packed;
}

function createWaylandRobot({ start = spawn, screenSize = () => ({ width: 0, height: 0 }), log = console, helper = helperPath(), python = SYSTEM_PYTHON } = {}) {
  let child = null;
  let ready = null; // Promise once started
  let failed = null; // reason string once the session was refused or the helper stopped
  let streams = [];
  let pos = null;
  let rest = '';
  let sawHello = false;

  const fail = (reason) => { failed = failed || reason; };

  function begin() {
    if (ready) return ready;
    ready = new Promise((resolve, reject) => {
      try {
        const env = { ...process.env };
        for (const k of ['PYTHONHOME', 'PYTHONPATH', 'VIRTUAL_ENV']) delete env[k];
        child = start(python, ['-I', helper, '--serve'], { stdio: ['pipe', 'pipe', 'ignore'], env });
      } catch (err) {
        fail(`the input helper did not start (${err.message})`);
        reject(new Error(failed));
        return;
      }
      const mine = child;
      mine.on('error', (err) => { fail(`the input helper did not start (${err.message})`); reject(new Error(failed)); });
      mine.on('exit', () => {
        if (child !== mine) return;
        child = null;
        if (!sawHello) { fail('the input helper stopped'); reject(new Error(failed)); return; }
        // The session ended after it was open (the desktop closed the sharing, or the part of Jarvis
        // that owned the shared session left): the next call starts the helper again, which joins or
        // reopens the one session with the kept restore token.
        if (!failed) { ready = null; sawHello = false; rest = ''; }
      });
      child.stdin.on('error', () => { /* the exit handler reports it */ });
      child.stdout.setEncoding?.('utf8');
      child.stdout.on('data', (chunk) => {
        const lines = (rest + chunk).split('\n');
        rest = lines.pop();
        for (const line of lines) {
          let msg;
          try { msg = JSON.parse(line); } catch { continue; }
          if (!sawHello) {
            sawHello = true;
            if (msg.ready) { streams = Array.isArray(msg.streams) ? msg.streams : []; resolve(); } else { fail(String(msg.error || 'remote control is not available')); reject(new Error(failed)); }
          } else if (msg.ok === false) {
            log.warn('[WaylandRobot] input refused:', msg.error);
          }
        }
      });
    });
    ready.catch(() => { /* callers that wait get the rejection; queued calls see `failed` */ });
    return ready;
  }

  function send(cmd) {
    if (failed) throw new Error(failed);
    begin();
    if (failed) throw new Error(failed);
    try { child.stdin.write(`${JSON.stringify(cmd)}\n`); } catch (err) { fail(`the input helper stopped (${err.message})`); throw new Error(failed); }
  }

  const size = () => {
    if (streams.length) {
      return { width: Math.max(...streams.map((s) => s.x + s.width)), height: Math.max(...streams.map((s) => s.y + s.height)) };
    }
    return screenSize();
  };
  const where = () => pos || (() => { const s = size(); return { x: Math.round(s.width / 2), y: Math.round(s.height / 2) }; })();
  const move = (x, y) => { const p = { x: Math.round(Number(x)), y: Math.round(Number(y)) }; send({ op: 'move', x: p.x, y: p.y }); pos = p; };
  const button = (name, down) => {
    const b = BUTTONS[String(name || 'left').toLowerCase()];
    if (!b) throw new Error(`unknown mouse button ${name}`);
    send({ op: 'button', button: b, down });
  };
  const key = (name, down) => {
    const sym = keysymForKey(name);
    if (sym === null) throw new Error(`unknown key ${name}`);
    send({ op: 'key', keysym: sym, down });
  };

  return {
    isWaylandPortal: true,
    whenReady: () => begin(),
    close() { try { child?.stdin.end(); } catch { /* already closed */ } },
    getScreenSize: size,
    getMousePos: where,
    updateScreenMetrics() {},
    setMouseDelay() {},
    setKeyboardDelay() {},
    moveMouse: move,
    moveMouseSmooth(x, y) {
      const from = where();
      const steps = 12;
      for (let i = 1; i <= steps; i += 1) move(from.x + ((x - from.x) * i) / steps, from.y + ((y - from.y) * i) / steps);
    },
    dragMouse: move, // the button is already held by mouseToggle
    mouseClick(name = 'left', double = false) {
      for (let i = 0; i < (double ? 2 : 1); i += 1) { button(name, true); button(name, false); }
    },
    mouseToggle(state = 'down', name = 'left') { button(name, state !== 'up'); },
    // robotjs: positive y scrolls up, positive x scrolls right.
    scrollMouse(x, y) { send({ op: 'scroll', dx: Math.trunc(Number(x) || 0), dy: Math.trunc(Number(y) || 0) }); },
    keyToggle(name, state = 'down', modifiers = []) {
      const mods = [].concat(modifiers || []);
      if (state !== 'up') { mods.forEach((m) => key(m, true)); key(name, true); } else { key(name, false); mods.slice().reverse().forEach((m) => key(m, false)); }
    },
    keyTap(name, modifiers = []) {
      const mods = [].concat(modifiers || []);
      const held = [];
      try {
        for (const m of mods) { key(m, true); held.push(m); }
        key(name, true);
        key(name, false);
      } finally {
        for (const m of held.reverse()) { try { key(m, false); } catch { /* keep releasing */ } }
      }
    },
    typeString(text) {
      for (const ch of String(text ?? '')) { const sym = keysymForChar(ch); send({ op: 'key', keysym: sym, down: true }); send({ op: 'key', keysym: sym, down: false }); }
    },
  };
}

let shared = null;

/** robotjs, or the portal robot on a Linux Wayland session. Throws when robotjs cannot load. */
function loadRobot({ platform = process.platform, env = process.env } = {}) {
  if (platform === 'linux' && env.WAYLAND_DISPLAY) {
    if (!shared) {
      shared = createWaylandRobot({
        screenSize: () => { try { return require('electron').screen.getPrimaryDisplay().size; } catch { return { width: 0, height: 0 }; } },
      });
    }
    return shared;
  }
  return require('@jitsi/robotjs');
}

module.exports = { loadRobot, createWaylandRobot, keysymForKey, keysymForChar, helperPath };
