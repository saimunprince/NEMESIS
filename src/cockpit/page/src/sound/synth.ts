/**
 * Every sound the cockpit makes, synthesised from oscillators, filtered noise and modal resonators. A line-by-line port of
 * Sound/Synth.cs: same names, same recipes, same seeds, same room and the same -6 dBFS ceiling.
 * Nothing is sampled. 48 kHz stereo.
 */
import { DotNetRandom } from './random';

/**
 * The shared timeline (Synth.cs `Cues`). The animation and the sound score are both generated from these moments, so a
 * click is heard on the frame in which the part seats. Times are seconds from the first sample.
 */
export const Cues = {
  Wake: { Lock: [0.58, 0.76, 0.92, 1.06, 1.18], Travel: 0.46, LeavesIn: 1.24, LeavesShut: 1.66, Ignite: 1.92, Ready: 2.45, Reduce: 2.75, End: 3.4 },
  Deepen: { Charge: 0.05, Part: 0.3, Peak: 0.98, End: 1.7 },
  Open: { Seat: 0.16, Ignite: 0.24, End: 0.6 },
  Close: { Shut: 0.3, Release: 0.42, End: 0.8 },
} as const;

export const Rate = 48000;
export const SynthNames = ['wake', 'open', 'deepen', 'agent', 'close', 'shutdown', 'listen', 'heard', 'start', 'reveal', 'tick', 'done', 'warn', 'error', 'dismiss'] as const;
export type SynthName = (typeof SynthNames)[number];

type F = (t: number) => number;
const PI = Math.PI;

class Mix {
  readonly L: Float64Array;
  readonly R: Float64Array;
  readonly Send: Float64Array;
  readonly Rnd: DotNetRandom;
  constructor(seconds: number, seed: number) {
    const n = Math.trunc(seconds * Rate);
    this.L = new Float64Array(n);
    this.R = new Float64Array(n);
    this.Send = new Float64Array(n);
    this.Rnd = new DotNetRandom(seed);
  }
  Add(at: number, len: number, f: F, gain = 1, pan = 0, wet = 0.25): void {
    const o = Math.trunc(at * Rate), n = Math.trunc(len * Rate);
    const gl = Math.cos(((pan + 1) * PI) / 4), gr = Math.sin(((pan + 1) * PI) / 4);
    const L = this.L, R = this.R, S = this.Send, size = L.length;
    for (let i = 0; i < n && o + i < size; i++) {
      if (o + i < 0) continue;
      const v = f(i / Rate) * gain;
      L[o + i] += v * gl;
      R[o + i] += v * gr;
      S[o + i] += v * wet;
    }
  }
  Noise(): number {
    return this.Rnd.nextDouble() * 2 - 1;
  }
}

const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);
const Env = (t: number, a: number, d: number) => (t < 0 ? 0 : t < a ? t / a : Math.exp(-(t - a) / d));
const S = (x: number) => Math.sin(2 * PI * x);
const Smooth = (t: number) => {
  t = clamp(t, 0, 1);
  return t * t * (3 - 2 * t);
};
const Hump = (t: number, p: number) => (t < 0 || t > 1 ? 0 : Math.pow(Math.sin(PI * t), p));

/** Two-pole resonant filter run over noise; its centre can move. */
function Air(m: Mix, freq: F, q: number, amp: F): F {
  let lo = 0, bp = 0;
  return (t) => {
    const f = 2 * Math.sin((PI * clamp(freq(t), 20, 7000)) / Rate);
    lo += f * bp;
    const hi = m.Noise() - lo - bp / q;
    bp += f * hi;
    return bp * amp(t);
  };
}

/** Struck metal: a few inharmonic modes plus a one-millisecond contact tick. This is the "seat" of every part. */
function Seat(m: Mix, at: number, weight: number, pitch: number, pan: number, gain: number): void {
  const ratio = [1, 1.58, 2.41, 3.37, 4.83, 6.71];
  const ph = ratio.map(() => m.Rnd.nextDouble());
  m.Add(at, 0.5, (t) => {
    let v = 0;
    for (let k = 0; k < ratio.length; k++) v += (S(pitch * ratio[k] * t + ph[k]) * Math.exp(-t / (0.085 / (1 + k * 0.75)))) / (1 + k * 0.7);
    return v * Math.min(1, t * 4000);
  }, gain * 0.2, pan, 0.35);
  m.Add(at, 0.012, Air(m, () => 5200, 1.2, (t) => Math.exp(-t / 0.0016)), gain * 0.9, pan, 0.2);
  if (weight > 0) m.Add(at, 0.28, (t) => S(58 * t + 1.1 * (1 - Math.exp(-t / 0.016))) * Env(t, 0.001, 0.055), gain * weight * 0.75, 0, 0.05);
}

function Servo(m: Mix, at: number, len: number, f0: number, f1: number, pan: number, gain: number): void {
  let ph = 0;
  m.Add(at, len, (t) => {
    const u = t / len;
    ph += (f0 + (f1 - f0) * Smooth(u)) / Rate;
    return (S(ph) * 0.5 + S(ph * 2.01) * 0.22 + S(ph * 3.02) * 0.12) * Hump(u, 1.4);
  }, gain * 0.1, pan, 0.3);
  m.Add(at, len, Air(m, (t) => 900 + (2300 * t) / len, 3, (t) => Hump(t / len, 1.6)), gain * 0.16, pan, 0.3);
}

function Sub(m: Mix, at: number, f0: number, f1: number, decay: number, gain: number): void {
  let ph = 0;
  m.Add(at, decay * 5, (t) => {
    ph += (f1 + (f0 - f1) * Math.exp(-t / 0.05)) / Rate;
    return Math.tanh(1.5 * S(ph)) * Env(t, 0.004, decay);
  }, gain, 0, 0.12);
}

function Tone(m: Mix, at: number, f: number, a: number, d: number, gain: number, pan = 0): void {
  m.Add(at, a + d * 6, (t) =>
    (S(f * t) + 0.22 * S(2 * f * t + 0.1) * Math.exp(-t / (d * 0.5)) + 0.07 * S(3.01 * f * t) * Math.exp(-t / (d * 0.3)) + 0.35 * S(f * 1.0035 * t)) * Env(t, a, d),
  gain * 0.5, pan, 0.5);
}

function Rise(m: Mix, at: number, len: number, gain: number, low = 180, high = 3200): void {
  m.Add(at, len, Air(m, (t) => low * Math.pow(high / low, t / len), 2.4, (t) => Math.pow(t / len, 2.2) * Math.min(1, (len - t) / 0.012)), gain * 0.55, 0, 0.45);
}

function Recipe(name: string): [number, (m: Mix) => void] {
  const W = Cues.Wake, D = Cues.Deepen, O = Cues.Open, C = Cues.Close;
  switch (name) {
    case 'wake':
      return [4.2, (m) => {
        m.Add(0, 2.4, (t) => (S(41.2 * t) + 0.5 * S(61.8 * t) + 0.25 * S(82.5 * t)) * Smooth(t / 1.4) * (1 - Smooth((t - 1.95) / 0.4)), 0.17, 0, 0.1);
        const pan = [0.55, -0.6, 0.25, -0.35, 0];
        const run = W.Travel * 0.8;
        for (let i = 0; i < 5; i++) {
          Servo(m, W.Lock[i] - run, run, 150 + i * 22, 250 + i * 34, pan[i], 0.8);
          Seat(m, W.Lock[i], 0.55 + i * 0.11, 640 + i * 46, pan[i], 0.62 + i * 0.07);
        }
        Servo(m, W.LeavesIn, W.LeavesShut - W.LeavesIn, 320, 760, 0, 1.2);
        for (let i = 0; i < 9; i++) Seat(m, W.LeavesIn + 0.08 + i * 0.036, 0, 1500 + i * 95, (i - 4) / 7.0, 0.16);
        Rise(m, W.Ignite - 0.62, 0.62, 0.75);
        Sub(m, W.Ignite, 98, 43, 0.3, 0.62);
        Seat(m, W.Ignite, 0.4, 430, 0, 0.5);
        for (const [f, d, p] of [[220.0, 0.0, 0.0], [329.63, 0.015, -0.35], [493.88, 0.03, 0.35], [739.99, 0.05, 0]]) Tone(m, W.Ignite + d, f, 0.012, 0.52, 0.15, p);
      }];
    case 'open':
      return [1.1, (m) => {
        Servo(m, 0, O.Seat, 300, 620, 0, 0.7);
        Seat(m, O.Seat, 0.35, 900, 0, 0.42);
        Tone(m, O.Ignite, 493.88, 0.006, 0.14, 0.12);
        Tone(m, O.Ignite + 0.04, 739.99, 0.006, 0.16, 0.08);
      }];
    case 'deepen':
      return [3.2, (m) => {
        m.Add(0, D.Peak, (t) => (S(49 * t) + 0.6 * S(73.5 * t)) * Math.pow(t / D.Peak, 1.5), 0.26, 0, 0.1);
        const span = D.Peak - D.Part;
        for (let i = 0; i < 9; i++) {
          const u = i / 8.0;
          Seat(m, D.Part + (span - 0.06) * (1 - Math.pow(1 - u, 1.35)) * 0.96, 0.12 + u * 0.25, 1250 - i * 72, (i % 2 === 0 ? -1 : 1) * (0.65 - u * 0.5), 0.24 + u * 0.16);
        }
        Servo(m, D.Part, span, 190, 610, -0.3, 1.1);
        Servo(m, D.Part, span, 720, 240, 0.3, 0.9);
        Rise(m, 0.18, D.Peak - 0.18, 1.05, 140, 4200);
        Sub(m, D.Peak, 120, 36.7, 0.46, 0.8);
        Seat(m, D.Peak, 0.6, 310, 0, 0.85);
        for (const [f, d, p] of [[146.83, 0.0, 0.0], [220.0, 0.01, -0.4], [349.23, 0.025, 0.4], [523.25, 0.045, -0.2], [659.26, 0.07, 0.2]]) Tone(m, D.Peak + d, f, 0.02, 0.62, 0.13, p);
      }];
    case 'agent':
      return [0.6, (m) => { Seat(m, 0, 0.1, 1180, -0.2, 0.3); Tone(m, 0.01, 587.33, 0.005, 0.09, 0.08, 0.2); }];
    case 'close':
      return [1.0, (m) => { Servo(m, 0, C.Shut, 640, 260, 0, 0.8); Seat(m, C.Shut, 0.5, 560, 0, 0.4); }];
    case 'shutdown':
      return [2.6, (m) => {
        Tone(m, 0, 493.88, 0.02, 0.3, 0.1);
        Tone(m, 0.12, 329.63, 0.02, 0.35, 0.12);
        Servo(m, 0.1, 0.8, 620, 120, 0, 1);
        for (let i = 0; i < 5; i++) Seat(m, 0.42 + i * 0.13, 0.3, 820 - i * 70, (i - 2) / 3.0, 0.34);
        m.Add(0.2, 1.8, (t) => S(41.2 * t) * (1 - Smooth(t / 1.7)) * Smooth(t / 0.2), 0.24, 0, 0.1);
      }];
    case 'listen':
      return [0.5, (m) => { Tone(m, 0, 659.26, 0.006, 0.07, 0.13); Tone(m, 0.055, 880, 0.006, 0.1, 0.12); }];
    case 'heard':
      return [0.4, (m) => { Tone(m, 0, 880, 0.004, 0.05, 0.08); Tone(m, 0.045, 659.26, 0.004, 0.08, 0.08); }];
    case 'start':
      return [0.45, (m) => { Seat(m, 0, 0.25, 1020, 0, 0.32); Tone(m, 0.012, 440, 0.006, 0.08, 0.07); }];
    case 'reveal':
      return [0.8, (m) => { m.Add(0, 0.5, Air(m, (t) => 700 + 3400 * t, 1.6, (t) => Hump(t / 0.5, 2)), 0.16, 0, 0.5); Tone(m, 0.16, 987.77, 0.03, 0.12, 0.045, 0.2); }];
    case 'tick':
      return [0.12, (m) => Seat(m, 0, 0, 1900, 0, 0.14)];
    case 'done':
      return [1.0, (m) => { Seat(m, 0, 0.3, 760, 0, 0.26); Tone(m, 0.015, 440, 0.006, 0.17, 0.13, -0.15); Tone(m, 0.095, 659.26, 0.006, 0.26, 0.14, 0.15); }];
    case 'warn':
      return [1.0, (m) => { Tone(m, 0, 392, 0.008, 0.16, 0.2); Tone(m, 0.17, 369.99, 0.008, 0.24, 0.2); Sub(m, 0, 80, 52, 0.1, 0.22); }];
    case 'error':
      return [1.0, (m) => { Seat(m, 0, 0.6, 280, 0, 0.5); Tone(m, 0.01, 233.08, 0.006, 0.18, 0.22); Tone(m, 0.15, 196, 0.006, 0.26, 0.22); }];
    case 'dismiss':
      return [0.35, (m) => m.Add(0, 0.22, Air(m, (t) => 2600 - 9000 * t, 1.6, (t) => Hump(t / 0.22, 2)), 0.12, 0, 0.4)];
    default:
      throw new Error(`No sound called “${name}”.`);
  }
}

export interface Rendered {
  /** Left and right channels as 16-bit values scaled to -1..1, exactly what Synth.Render writes into its WAV. */
  left: Float32Array;
  right: Float32Array;
  rate: number;
}

/** Synth.Render: paint the recipe, add the small dark room, saturate, remove DC, fade the tail, normalise to -6 dBFS. */
export function render(name: string): Rendered {
  const [len, paint] = Recipe(name);
  const m = new Mix(len, 7 + name.length * 31 + name.charCodeAt(0));
  paint(m);
  const n = m.L.length;
  const wl = new Float64Array(n), wr = new Float64Array(n);
  // A small, dark room: four damped delays per side, unequal so the tail is wide but never metallic.
  const Room = (o: Float64Array, d: number[]) => {
    for (const z of d) {
      let lp = 0;
      const b = new Float64Array(z);
      for (let i = 0; i < n; i++) {
        const k = i % z, y = b[k];
        lp += (y - lp) * 0.32;
        b[k] = m.Send[i] + lp * 0.72;
        o[i] += y * 0.25;
      }
    }
  };
  Room(wl, [1487, 1949, 2543, 3191]);
  Room(wr, [1571, 2063, 2447, 3343]);
  let pl = 0, pr = 0, xl = 0, xr = 0, peak = 1e-9;
  for (let i = 0; i < n; i++) {
    const a = Math.tanh((m.L[i] + wl[i] * 0.55) * 1.1), b = Math.tanh((m.R[i] + wr[i] * 0.55) * 1.1);
    pl = a - xl + 0.9985 * pl; xl = a;
    pr = b - xr + 0.9985 * pr; xr = b;
    const f = Math.min(1, (n - i) / (0.04 * Rate));
    m.L[i] = pl * f;
    m.R[i] = pr * f;
    peak = Math.max(peak, Math.max(Math.abs(m.L[i]), Math.abs(m.R[i])));
  }
  const g = Math.min(1, 0.5 / peak) * 32767;
  const left = new Float32Array(n), right = new Float32Array(n);
  // (short) in C# truncates toward zero; keep that so the result is sample-for-sample the WAV the cockpit writes.
  for (let i = 0; i < n; i++) {
    left[i] = Math.trunc(m.L[i] * g) / 32768;
    right[i] = Math.trunc(m.R[i] * g) / 32768;
  }
  return { left, right, rate: Rate };
}

/** Synth.WriteWav: interleaved 16-bit stereo PCM in a RIFF file, for saving or comparing with assets/sounds. */
export function toWav(r: Rendered): ArrayBuffer {
  const n = r.left.length, bytes = n * 4, buf = new ArrayBuffer(44 + bytes), v = new DataView(buf);
  const tag = (o: number, s: string) => { for (let i = 0; i < 4; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  tag(0, 'RIFF'); v.setInt32(4, 36 + bytes, true); tag(8, 'WAVE'); tag(12, 'fmt ');
  v.setInt32(16, 16, true); v.setInt16(20, 1, true); v.setInt16(22, 2, true); v.setInt32(24, r.rate, true);
  v.setInt32(28, r.rate * 4, true); v.setInt16(32, 4, true); v.setInt16(34, 16, true); tag(36, 'data'); v.setInt32(40, bytes, true);
  for (let i = 0; i < n; i++) {
    v.setInt16(44 + i * 4, Math.round(r.left[i] * 32768), true);
    v.setInt16(46 + i * 4, Math.round(r.right[i] * 32768), true);
  }
  return buf;
}
