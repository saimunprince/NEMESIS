// Quality steps: when frames keep running long, the drawing buffer gets fewer pixels (the stage and everything on it stay the
// same size; only the sharpness drops), and when there is room again it goes back up. At full quality nothing changes at all.
// It decides from the GPU's own time when the computer reports it, otherwise from how often frames miss the display's refresh.

import type { Quality as Level } from '../orb/orbScene';

/** What each level of the "Visual quality" setting costs: the strength of the glow, and the least time between two pictures, seconds,
 *  at rest, at rest while saving (on battery, or untouched for two minutes) and in use (0: every display frame). Never over .05: a longer step is cut there and the clock would run slow. */
export const Levels: Record<Level, { bloom: number; rest: number; saving: number; busy: number }> = {
  cinematic: { bloom: .85, rest: 0, saving: .025, busy: 0 }, balanced: { bloom: .5, rest: .025, saving: .045, busy: 0 }, lightweight: { bloom: 0, rest: .045, saving: .045, busy: .025 },
};
export const levelOf = (v: string): Level => Object.hasOwn(Levels, v) ? v as Level : 'cinematic';

/** Render scales, in order. 1 is full quality. */
export const Steps = [1, .85, .7, .55];

export class Quality {
  /** Index into Steps. */
  level = 0;
  /** Locked at full resolution: the default. Only ?autores unlocks the steps. */
  locked = false;
  private best = 1000 / 60;         // the display's frame time, ms: the shortest steady gap seen, never longer than 60 Hz
  private win: number[] = []; private gpu: number[] = []; private winStart = 0;
  private calm = 0;                 // seconds in a row with room to spare
  private probeWait = 4;            // seconds of steady frames before trying a step up without GPU times; doubles after a failed try
  private probing = false; private probeAt = 0;

  get scale() { return Steps[this.level]; }

  /** One drawn frame. `gap` ms since the last one, `joined` false after a sleep, `gpuMs` 0 when unknown. Returns true when the scale changed. */
  frame(gap: number, joined: boolean, gpuMs: number, now: number): boolean {
    if (this.locked || !joined) { this.winStart = now; this.win.length = 0; this.gpu.length = 0; return false; }
    this.win.push(gap); if (gpuMs > 0) this.gpu.push(gpuMs);
    if (now - this.winStart < 1000 || this.win.length < 20) return false;
    const w = this.win.slice().sort((a, b) => a - b), g = this.gpu.slice().sort((a, b) => a - b);
    const p10 = w[Math.floor(w.length * .1)], med = w[w.length >> 1], gm = g.length > 5 ? g[g.length >> 1] : 0, span = (now - this.winStart) / 1000;
    this.win.length = 0; this.gpu.length = 0; this.winStart = now;
    if (p10 > 4 && p10 < this.best) this.best = p10;
    const budget = this.best;
    // Too slow: the GPU alone takes nearly the whole frame, or most frames miss a refresh and the GPU is a real part of why
    // (fewer pixels would not help a frame held up by something else).
    const slow = gm > 0 ? gm > budget * .95 || med > budget * 1.35 && gm > budget * .6 : med > budget * 1.35;
    if (slow) {
      this.calm = 0;
      if (this.probing && now - this.probeAt < 2500) { this.probeWait = Math.min(64, this.probeWait * 2); }
      this.probing = false;
      if (this.level < Steps.length - 1) { this.level++; return true; }
      return false;
    }
    if (this.level === 0) { this.calm = 0; return false; }
    this.calm += span;
    // Room to spare: with GPU times, when the next step up would still fit comfortably; without, after a steady while (and it backs off if that was wrong).
    const up = Steps[this.level - 1] / Steps[this.level];
    const fits = gm > 0 ? gm * up * up < budget * .7 && this.calm >= 2 : med < budget * 1.1 && this.calm >= this.probeWait;
    if (fits) { this.level--; this.calm = 0; this.probing = gm === 0; this.probeAt = now; return true; }
    return false;
  }
}
