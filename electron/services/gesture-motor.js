'use strict';
// Written from docs/cleanroom/services-a.md (clean-room, 24 Dec 2026).
//
// Gesture Control's hands on the real mouse and keyboard, with no Electron. HUD commands come in
// at camera speed (10 to 30 a second); the pointer is eased toward its goal about 60 times a
// second so it glides instead of jumping. The moment the real mouse moves, control goes back to
// the person. No button is ever left pressed, and keys come only from the fixed table below.

const { current } = require('../platform');

const YIELD_DIP = 10;
const BUTTON_WATCHDOG_MS = 1500;

const STEP_MS = 16;
const LONGEST_STEP_MS = 100;
const EASE_MS = 34; // time constant of the glide
const CLOSE_ENOUGH = 0.4;
const IDLE_AFTER_TARGET_MS = 250;
const NOTCH_LIMIT = 40;
const WHEEL_UNIT = { linux: 1, darwin: 24, win32: 120 };

// Robotjs key names. 'command' means the Windows key, Cmd or Super depending on the system.
const MEDIA = {
  vol_down: ['audio_vol_down', []],
  vol_up: ['audio_vol_up', []],
  playpause: ['audio_play', []],
};
const KEYS = {
  linux: {
    ...MEDIA,
    screenshot: ['printscreen', []],
    taskview: ['command', []],
    forward: ['right', ['alt']],
    back: ['left', ['alt']],
    desktop: ['d', ['command']],
  },
  darwin: {
    ...MEDIA,
    forward: [']', ['command']],
    back: ['[', ['command']],
    screenshot: ['5', ['command', 'shift']],
    desktop: ['f11', []],
    taskview: ['up', ['control']],
  },
  win32: {
    ...MEDIA,
    forward: ['right', ['alt']],
    back: ['left', ['alt']],
    desktop: ['d', ['command']],
    screenshot: ['s', ['command', 'shift']],
    taskview: ['tab', ['command']],
  },
};

const PLATFORM_OF_OS = { windows: 'win32', macos: 'darwin', linux: 'linux' };
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const into01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const limit = (v, edge) => Math.max(-edge, Math.min(edge, v));

class GestureMotor {
  constructor(opts = {}) {
    const { robot, platform, toPhysical, getCursor, onMove, onYield, now, setTimer, clearTimer } = opts;
    const system = platform || PLATFORM_OF_OS[current().os];
    this.robot = robot;
    this._keys = KEYS[Object.prototype.hasOwnProperty.call(KEYS, system) ? system : 'win32'];
    this._wheel = WHEEL_UNIT[system] || WHEEL_UNIT.win32;
    this._drag = system === 'darwin'; // Mac apps only see a drag as a drag
    this._phys = toPhysical || ((pt) => pt);
    this._where = getCursor;
    this._moved = onMove || (() => {});
    this._yielded = onYield || (() => {});
    this._clock = now || Date.now;
    this._every = setTimer || setInterval;
    this._stopEvery = clearTimer || clearInterval;

    this.display = { x: 0, y: 0, width: 1920, height: 1080 };
    this.engaged = false;
    this._at = null; // eased position, DIP
    this._goal = null;
    this._goalSince = 0;
    this._lastPut = null; // where we last put the pointer (whole DIP)
    this._down = [];
    this._wheelCarry = [0, 0];
    this._loop = null;
    this._justStarted = false;
    this._prevTick = 0;
    this._heard = this._clock();
  }

  _robot(method, ...args) {
    try {
      this.robot[method](...args);
    } catch {
      return false;
    }
    return true;
  }

  setDisplay(bounds) {
    if (!bounds || !(bounds.width > 0 && bounds.height > 0)) return;
    const { x, y, width, height } = bounds;
    this.display = { x, y, width, height };
  }

  touch() {
    this._heard = this._clock();
  }

  // 0,0 is the screen's first pixel and 1,1 its last.
  toDip(nx, ny) {
    const s = this.display;
    return { x: s.x + into01(nx) * (s.width - 1), y: s.y + into01(ny) * (s.height - 1) };
  }

  _pointer() {
    let got = null;
    try {
      got = this._where();
    } catch {
      got = null;
    }
    if (got && isNum(got.x) && isNum(got.y)) return { x: got.x, y: got.y };
    const s = this.display;
    return { x: s.x + s.width / 2, y: s.y + s.height / 2 };
  }

  engage(on) {
    if (!on) {
      this.releaseAll();
      this.engaged = false;
      this._goal = null;
      this._halt();
      return;
    }
    this.engaged = true;
    this._at = this._pointer();
    this._goal = null;
    this._lastPut = null;
    this._heard = this._clock();
  }

  target(nx, ny) {
    if (!this.engaged || !isNum(nx) || !isNum(ny)) return;
    this._goal = this.toDip(nx, ny);
    this._goalSince = this._clock();
    this._run();
  }

  down(button, nx, ny) {
    if (!this.engaged || (button !== 'left' && button !== 'right')) return;
    if (isNum(nx) && isNum(ny)) {
      // Press exactly where the hand points: jump there, no glide.
      const spot = this.toDip(nx, ny);
      this._at = { x: spot.x, y: spot.y };
      this._put(Math.round(spot.x), Math.round(spot.y));
    }
    if (!this._robot('mouseToggle', 'down', button)) return;
    if (!this._down.includes(button)) this._down.push(button);
    this._run();
  }

  up(button) {
    const i = this._down.indexOf(button);
    if (i < 0) return;
    this._down.splice(i, 1);
    this._robot('mouseToggle', 'up', button);
  }

  releaseAll() {
    this._down.slice().forEach((b) => this.up(b));
  }

  // Positive dy scrolls up, positive dx scrolls right. Fractions add up across calls.
  scroll(dx, dy) {
    if (!this.engaged || !isNum(dx) || !isNum(dy)) return;
    const carry = this._wheelCarry;
    carry[0] += limit(dx, NOTCH_LIMIT) * this._wheel;
    carry[1] += limit(dy, NOTCH_LIMIT) * this._wheel;
    const whole = carry.map(Math.trunc);
    carry[0] -= whole[0];
    carry[1] -= whole[1];
    if (whole[0] || whole[1]) this._robot('scrollMouse', whole[0], whole[1]);
  }

  action(id) {
    if (!Object.prototype.hasOwnProperty.call(this._keys, id)) return false;
    const [key, mods] = this._keys[id];
    return mods.length > 0 ? this._robot('keyTap', key, mods) : this._robot('keyTap', key);
  }

  dispose() {
    this.engage(false);
  }

  _run() {
    if (this._loop !== null) return;
    this._justStarted = true;
    this._loop = this._every(() => this.tick(), STEP_MS);
  }

  _halt() {
    if (this._loop === null) return;
    const h = this._loop;
    this._loop = null;
    this._stopEvery(h);
  }

  _put(x, y) {
    const raw = this._phys({ x, y });
    const px = Math.round(raw.x);
    const py = Math.round(raw.y);
    if (this._drag && this._down.length) this._robot('dragMouse', px, py, this._down[0]);
    else this._robot('moveMouse', px, py);
    this._lastPut = { x, y };
    this._moved({ x, y });
  }

  tick() {
    const t = this._clock();
    const dt = this._justStarted ? STEP_MS : Math.min(LONGEST_STEP_MS, Math.max(0, t - this._prevTick));
    this._justStarted = false;
    this._prevTick = t;
    const holding = this._down.length > 0;

    // The HUD went quiet with a button down (crash, hang): let go.
    if (holding && t - this._heard > BUTTON_WATCHDOG_MS) this.releaseAll();

    if (!this.engaged || this._goal === null || this._at === null) {
      if (this._down.length === 0) this._halt();
      return;
    }

    if (this._lastPut !== null) {
      const real = this._pointer();
      const drift = Math.hypot(real.x - this._lastPut.x, real.y - this._lastPut.y);
      if (drift > YIELD_DIP) {
        // The person grabbed the mouse: hand it back immediately.
        this.engage(false);
        this._yielded();
        return;
      }
    }

    const pull = 1 - Math.exp(-dt / EASE_MS);
    const at = this._at;
    const goal = this._goal;
    at.x += (goal.x - at.x) * pull;
    at.y += (goal.y - at.y) * pull;
    const arrived = Math.abs(goal.x - at.x) <= CLOSE_ENOUGH && Math.abs(goal.y - at.y) <= CLOSE_ENOUGH;
    if (arrived) {
      at.x = goal.x;
      at.y = goal.y;
    }

    const wx = Math.round(at.x);
    const wy = Math.round(at.y);
    const prev = this._lastPut;
    if (prev === null || prev.x !== wx || prev.y !== wy) this._put(wx, wy);

    if (arrived && this._down.length === 0 && t - this._goalSince > IDLE_AFTER_TARGET_MS) this._halt();
  }
}

module.exports = { BUTTON_WATCHDOG_MS, GestureMotor, KEYS, YIELD_DIP };
