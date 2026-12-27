// Parts adapted from ITACHI (https://github.com/techgptoffical/ITACHI, commit 63225c2), MIT License, Copyright (c) 2026 the ITACHI project.
/**
 * The one motion kit of the cockpit (plan row U8): every moving part uses these curves, this spring
 * and these named speeds, so the whole app moves the same way.
 *
 * The curves, the spring and its constants follow ITACHI's `Mo` and `Spring` (MIT, see
 * docs/SOURCE_PROVENANCE.md); written fresh here.
 */
import { reducedMotion } from './motion';

export const sat = (t: number): number => (t < 0 ? 0 : t > 1 ? 1 : t);
export const mix = (a: number, b: number, t: number): number => a + (b - a) * t;

/** Smootherstep: starts and ends at rest. */
export function ease(t: number): number {
  const u = sat(t);
  return u * u * u * (u * (6 * u - 15) + 10);
}

/** Quartic ease-out: fast away, slow in. */
export function easeOut(t: number): number {
  const u = sat(t);
  return 1 - (1 - u) ** 4;
}

/**
 * A heavy part on a rail: it accelerates, arrives at speed and stops dead at `at`, having started
 * `travel` seconds earlier. 0 before it starts, 1 from `at` on.
 */
export function seat(t: number, at: number, travel: number): number {
  const u = sat((t - at + travel) / travel);
  return Math.min(1, u * u * (2.2 - 1.2 * u));
}

/** What the structure does when a part hits it at `at`: half a second of ringing, -1..1. */
export function knock(t: number, at: number, hz = 26, decay = 0.055): number {
  const u = t - at;
  return u < 0 || u > 0.5 ? 0 : Math.exp(-u / decay) * Math.sin(u * hz * Math.PI * 2);
}

/** Spring speeds by what moves. */
export const SPEED = { panel: 13, hover: 11, glass: 5, drag: 14, cockpit: 7, caption: 9, meters: 5 } as const;

/** The moments a panel's sound and picture share, in seconds from the start of its delivery. */
export const PANEL_CUE = { lock: 0.28, glass: 0.56, end: 1.3 } as const;

/** Follows a target like something with mass. `still` lets a loop stop when nothing moves. */
export class Spring {
  value: number;
  to: number;
  velocity = 0;

  constructor(
    value: number,
    private readonly speed: number = SPEED.caption,
    private readonly damping = 0.86,
  ) {
    this.value = value;
    this.to = value;
  }

  get still(): boolean {
    const scale = Math.max(1, Math.abs(this.to));
    return Math.abs(this.to - this.value) < 0.0015 * scale && Math.abs(this.velocity) < 0.01 * scale;
  }

  /** Advance by `dt` seconds, in steps of at most 6 ms so a long frame cannot blow it up. */
  step(dt: number): void {
    if (!(dt > 0)) return;
    const n = Math.max(1, Math.floor(dt / 0.006));
    const h = dt / n;
    for (let i = 0; i < n; i += 1) {
      this.velocity += (this.speed * this.speed * (this.to - this.value) - 2 * this.damping * this.speed * this.velocity) * h;
      this.value += this.velocity * h;
    }
    if (this.still) this.jump(this.to);
  }

  jump(value: number): void {
    this.value = value;
    this.to = value;
    this.velocity = 0;
  }
}

/** Whether parts may animate at all (plan row U55): one question for every part of the cockpit. */
export const motionOn = (): boolean => !reducedMotion();

/**
 * Runs `frame(seconds since start, dt)` every display frame until it returns false. Returns a stop
 * function. Under reduced motion the frame is called once, at `settled` seconds, and never again.
 */
export function runMotion(frame: (t: number, dt: number) => boolean, settled = 10): () => void {
  if (!motionOn() || typeof requestAnimationFrame !== 'function') {
    frame(settled, settled);
    return () => {};
  }
  let id = 0;
  let start = -1;
  let last = 0;
  const tick = (now: number) => {
    if (start < 0) {
      start = now;
      last = now;
    }
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    id = frame((now - start) / 1000, dt) ? requestAnimationFrame(tick) : 0;
  };
  id = requestAnimationFrame(tick);
  return () => {
    if (id) cancelAnimationFrame(id);
    id = 0;
  };
}
