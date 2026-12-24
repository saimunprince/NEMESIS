'use strict';
// Written from docs/cleanroom/services-a.md (clean-room, 24 Dec 2026).
//
// Reads press, hold, tap and release out of a plain stream of hotkey notifications (no Electron).
// Nothing watches the keyboard itself; antivirus would call that a keylogger. A system hotkey
// registered without MOD_NOREPEAT fires once when the key goes down, then auto-repeats after the
// keyboard delay (250 to 1000 ms) roughly every 33 ms. Hence: the first notice is a press, a repeat
// turns it into a hold, silence after repeats is a release, and no repeat at all is a tap.
// Helpers that can see the key come up (the Linux portal) call keyUp() for an exact end.

const { EventEmitter } = require('events');

const FIRST_REPEAT_MARGIN_MS = 220;

class PttGesture extends EventEmitter {
  constructor({ setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
    super();
    this._arm = setTimer;
    this._disarm = clearTimer;
    this._waitRepeat = null; // fires when no repeat came: a tap
    this._waitSilence = null; // fires when repeats stopped: a release
    this.delayMs = 500;
    this.intervalMs = 33;
    this.state = 'idle';
  }

  setTiming(delayMs, intervalMs) {
    const delay = Number(delayMs);
    const every = Number(intervalMs);
    if (delay >= 100 && delay <= 2000) this.delayMs = delay;
    if (every >= 10 && every <= 500) this.intervalMs = every;
  }

  // Two and a half repeat periods plus a little slack, kept within 120..600 ms.
  get releaseGapMs() {
    const raw = Math.round(2.5 * this.intervalMs + 60);
    return raw < 120 ? 120 : raw > 600 ? 600 : raw;
  }

  _cancel(which) {
    const handle = this[which];
    if (handle != null) this._disarm(handle);
    this[which] = null;
  }

  _quiet() {
    this._cancel('_waitRepeat');
    this._cancel('_waitSilence');
  }

  // Move to a state and tell listeners, in that order (they may read .state).
  _go(next, event) {
    this.state = next;
    if (event) this.emit(event);
  }

  hotkey() {
    switch (this.state) {
      case 'idle':
        this._go('pressed', 'press');
        this._quiet();
        this._waitRepeat = this._arm(() => {
          this._waitRepeat = null;
          if (this.state === 'pressed') this._go('idle', 'tap');
        }, this.delayMs + FIRST_REPEAT_MARGIN_MS);
        return;
      case 'pressed':
        this._cancel('_waitRepeat');
        this._go('held', 'hold');
        break;
      default:
        break;
    }
    // Every repeat while held pushes the release further out.
    this._cancel('_waitSilence');
    this._waitSilence = this._arm(() => {
      this._waitSilence = null;
      if (this.state === 'held') this._go('idle', 'release');
    }, this.releaseGapMs);
  }

  keyUp() {
    const was = this.state;
    if (was === 'idle') return;
    this._quiet();
    this._go('idle', was === 'held' ? 'release' : 'tap');
  }

  reset() {
    const was = this.state;
    this._quiet();
    // A key that is down when everything is reset counts as let go.
    this._go('idle', was === 'idle' ? null : 'release');
  }
}

module.exports = { FIRST_REPEAT_MARGIN_MS, PttGesture };
