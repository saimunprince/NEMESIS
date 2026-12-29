// Ported from Motion.cs: easing, springs, the cue table and the palette.
import cues from '../../public/cues.json';

/** The moments sound and picture share. Both are made from cues.json, so a part is heard on the frame it seats. */
export const Cue = {
  Cage: cues.boot.cage as number[], Gimbal: cues.boot.gimbal as number[], DeepCage: cues.deepen.cage as number[],
  Lens: cues.boot.lens, Ignite: cues.boot.ignite, Travel: cues.boot.travel, Dock: cues.boot.dock,
  Unlock: cues.deepen.unlock, Spin: cues.deepen.spin, Peak: cues.deepen.peak, DeepEnd: cues.deepen.end,
  RelaxLock: cues.relax.lock, RelaxEnd: cues.relax.end, Lock: cues.panel.lock, Glass: cues.panel.glass, PanelEnd: cues.panel.end,
};

export const Mo = {
  Sat: (t: number) => Math.min(1, Math.max(0, t)),
  Ease(t: number) { t = Mo.Sat(t); return t * t * t * (t * (6 * t - 15) + 10); },
  Out(t: number) { t = Mo.Sat(t); return 1 - Math.pow(1 - t, 4); },
  /** A heavy part on a rail: it accelerates, arrives at speed and stops dead, because it has met something solid. */
  Seat(t: number, at: number, travel: number) { const u = Mo.Sat((t - at + travel) / travel); return u * u * (2.2 - 1.2 * u); },
  /** What the structure does when a part hits it: a few milliseconds of ringing. */
  Knock(t: number, at: number, f = 26, d = .055) { const u = t - at; return u < 0 || u > .5 ? 0 : Math.exp(-u / d) * Math.sin(u * f * Math.PI * 2); },
  Mix: (a: number, b: number, t: number) => a + (b - a) * t,
};

/** Follows a target like something with mass. `still` lets the renderer stop when nothing moves. */
export class Spring {
  V: number; To: number; Vel = 0;
  constructor(v: number, readonly speed = 9, readonly damping = .86) { this.V = v; this.To = v; }
  get Still() { const k = Math.max(1, Math.abs(this.To)); return Math.abs(this.To - this.V) < .0015 * k && Math.abs(this.Vel) < .01 * k; }
  Step(dt: number) {
    const w = this.speed, z = this.damping;
    for (let n = Math.max(1, Math.trunc(dt / .006)), i = 0; i < n; i++) { const h = dt / n; this.Vel += (w * w * (this.To - this.V) - 2 * z * w * this.Vel) * h; this.V += this.Vel * h; }
    if (this.Still) { this.V = this.To; this.Vel = 0; }
  }
  Jump(v: number) { this.V = this.To = v; this.Vel = 0; }
}

/** The palette now lives in the theme (src/theme/theme.ts), so an accent change reaches every colour at once. */
export { Tone } from '../theme/theme';
