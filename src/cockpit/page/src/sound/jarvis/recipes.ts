/**
 * The sound set's recipes: one per cue name the cockpit can play. Original sounds, made only from code: short,
 * with no major chords and nothing that jumps up in pitch, because those are what make an interface sound like a toy. The
 * recipes say what happens when; a kit (jarvis, sigma, iron) says what a click, a hit or a wall sounds like. Everything stands on a low D with its
 * fifth, so cues that overlap never clash.
 *
 * The cued sounds (startup, advanced, relax, panel) put their hits on the moments in assets/cues.json, read at render
 * time, so the animation stays in sync exactly as with the cockpit's recordings.
 */
import { cues } from '../cues';
import type { Studio } from './dsp';

const D = 36.71; // D1
/** Frequency of the note `st` semitones above D1. */
const n = (st: number) => D * Math.pow(2, st / 12);

export interface Recipe {
  /** Length in seconds of the render (tails included). */
  len: number;
  /** Peak level after normalising (0.5 = the -6 dBFS ceiling). Sets how loud cues are against each other. */
  peak: number;
  /** How many slightly different variants to render (repeats alternate between them). */
  variants: number;
  /** Hall length in seconds. */
  hall?: number;
  build(s: Studio): void;
}

// ------------------------------------------------------------------ shared gestures

/** A dry machined click: a few ms of mid noise and a tiny low knock. No pitch to hum along to. */
function clickIron(s: Studio, at: number, gain = 0.3, pan = 0, tone = 1): void {
  s.noise(at, 0.003, { from: 1500 * tone, q: 1.4, gain, pan, decay: 0.006, room: 0.12 });
  s.tone(at, 170 * tone, { gain: gain * 0.7, pan: pan * 0.4, attack: 0.001, decay: 0.012 });
}

/** A heavy hit: a falling sub, a hard body two octaves up (small speakers play nothing below 100 Hz), and the slap of the blow. */
function thudIron(s: Studio, at: number, gain = 0.4, hz = n(7), decay = 0.11): void {
  s.sub(at, hz, { gain: gain * 0.6, attack: 0.003, decay, drop: 0.5 });
  s.tone(at, hz * 2, { type: 'triangle', gain: gain * 0.75, attack: 0.002, decay: decay * 0.8, glide: 0.75, glideTime: 0.04, room: 0.12 });
  s.tone(at, hz * 4, { type: 'triangle', gain: gain * 0.4, attack: 0.001, decay: decay * 0.35, glide: 0.6, glideTime: 0.02, room: 0.15 });
  s.noise(at, 0.01, { type: 'lowpass', from: 1500, to: 250, gain: gain * 0.7, decay: 0.022, room: 0.22 });
}

/** Struck steel: low, inharmonic, damped. */
function steelIron(s: Studio, at: number, st: number, gain = 0.12, pan = 0, decay = 0.09, hall = 0.12): void {
  s.glass(at, n(st), { gain, pan, decay, index: 1.8, ratio: 1.414, partial: 0.18, room: 0.2, hall });
}

/** The low brass wall of a film trailer: filtered saws on the root and its fifth, opening or closing. */
function braamIron(s: Studio, at: number, len: number, gain: number, cut: [number, number] = [1300, 160], attack = 0.02, st = 12): void {
  s.drone(at, len, n(st), { gain, type: 'sawtooth', cut, q: 1.6, widen: [9, 4], attack, release: len * 0.75, hall: 0.22, width: 0.85 });
  s.drone(at, len, n(st + 12), { gain: gain * 0.3, type: 'sawtooth', cut: [cut[0] * 0.8, cut[1]], q: 1, widen: [5, 12], attack: attack * 1.5, release: len * 0.8, hall: 0.25, width: 1 });
}

/** Air moved by something large. */
function rushIron(s: Studio, at: number, len: number, from: number, to: number, gain = 0.1, pan = -0.4, panTo = 0.4, hall = 0.18): void {
  s.noise(at, len, { from, to, q: 0.8, gain, pan, panTo, attack: len * 0.75, decay: 0.05, room: 0.1, hall });
}

type DroneArgs = Parameters<Studio['drone']>;
interface Kit { click: typeof clickIron; thud: typeof thudIron; steel: typeof steelIron; braam: typeof braamIron; rush: typeof rushIron; drone(s: Studio, ...a: DroneArgs): void; /** How much of the bare low notes is let through. */ low: number; /** A short figure over the two biggest arrivals. */ sign?(s: Studio, at: number): void; /** How loud the set is against Iron. */ level: number }

/** Data going by: tiny blips at random heights, thinning out. */
function data(s: Studio, at: number, count: number, gain: number): void {
  for (let i = 0, t = at; i < count; i++) { s.tone(t, 1500 + s.r() * 2600, { gain: gain * (1 - (i / count) * 0.8), pan: s.rand() * 0.8, attack: 0.001, decay: 0.007, room: 0.15, hall: 0.12 }); t += 0.024 + s.r() * 0.03 + (i / count) * 0.03; }
}

/** The three hands these recipes can be played with; each cue keeps its timing and its meaning. */
const kits = {
  iron: { click: clickIron, thud: thudIron, steel: steelIron, braam: braamIron, rush: rushIron, drone: (s, ...a) => s.drone(...a), low: 1, level: 1 },
  /** Phonk: a driven 808 and a pitched-down cowbell, close and dry. */
  sigma: {
    click: (s, at, gain = 0.3, pan = 0, tone = 1) => { s.noise(at, 0.002, { type: 'highpass', from: 3200 * tone, q: 0.7, gain: gain * 0.35, pan, decay: 0.007 }); s.tone(at, 240 * tone, { type: 'triangle', gain: gain * 0.55, attack: 0.001, decay: 0.009, glide: 0.6, glideTime: 0.008 }); },
    thud: (s, at, gain = 0.4, hz = n(7), decay = 0.11) => { s.bass(at, hz, { gain, attack: 0.0015, decay: decay * 1.7, drive: 6 }); s.noise(at, 0.003, { from: 2400, q: 0.8, gain: gain * 0.35, decay: 0.006 }); },
    steel: (s, at, st, gain = 0.12, pan = 0, decay = 0.09, hall = 0.12) => s.bell(at, n(st + 7), { gain: gain * 1.5, pan, attack: 0.001, decay: decay * 0.7, hall }),
    braam: (s, at, len, gain, cut = [1300, 160], attack = 0.02, st = 12) => { s.bass(at, n(st), { gain: gain * 1.6, attack, decay: len * 0.32, drive: 9, cut: cut[0], hall: 0.08 }); s.drone(at, len, n(st), { gain: gain * 0.45, type: 'sawtooth', cut, q: 3, widen: [14, 8], attack, release: len * 0.7, hall: 0.12, width: 1 }); },
    rush: (s, at, len, from, to, gain = 0.1, pan = -0.4, panTo = 0.4, hall = 0.18) => s.noise(at, len, { from: from * 1.5, to: to * 1.6, q: 1.6, gain: gain * 0.55, pan, panTo, attack: len * 0.9, decay: 0.015, hall: hall * 0.5 }),
    drone: (s, at, len, hz, o) => s.drone(at, len, hz, { ...o, q: (o.q ?? 3) * 1.4, hall: (o.hall ?? 0) * 0.5 }),
    sign: (s, at) => [[0, 31], [0.13, 31], [0.26, 34], [0.39, 29]].forEach(([t, st], i) => s.bell(at + t, n(st), { gain: 0.13 - i * 0.015, pan: i % 2 ? 0.3 : -0.3, attack: 0.001, decay: 0.06, hall: 0.2 })),
    low: 1, level: 0.85,
  },
  /**
   * The assistant of a film workshop: glass, light and data. Clean and quiet, far up where small speakers are good, with a long
   * airy tail. Pitches are never a tune: runs of data are random, and struck glass is inharmonic.
   */
  jarvis: {
    click: (s, at, gain = 0.3, pan = 0, tone = 1) => { s.tone(at, 2300 * tone, { gain: gain * 0.4, pan, attack: 0.001, decay: 0.006, room: 0.15 }); s.noise(at, 0.002, { from: 5200 * tone, q: 1.2, gain: gain * 0.35, pan, decay: 0.004, room: 0.1 }); },
    thud: (s, at, gain = 0.4, hz = n(7), decay = 0.11) => { s.sub(at, hz * 1.5, { gain: gain * 0.5, attack: 0.004, decay: decay * 0.8, drop: 0.7 }); s.glass(at, 880, { gain: gain * 0.2, decay: 0.035, index: 1.2, ratio: 2.41, partial: 0.3, room: 0.25, hall: 0.25 }); s.noise(at, 0.004, { from: 3400, q: 0.9, gain: gain * 0.3, decay: 0.012, room: 0.25, hall: 0.12 }); },
    steel: (s, at, st, gain = 0.12, pan = 0, decay = 0.09, hall = 0.12) => s.glass(at, n(st + 29), { gain: gain * 0.8, pan, decay: decay * 0.6, index: 0.9, ratio: 2.76, partial: 0.4, room: 0.2, hall: hall + 0.2 }),
    braam: (s, at, len, gain, _cut = [0, 0], attack = 0.02, st = 12) => { s.drone(at, len, n(st + 24), { gain: gain * 0.35, type: 'triangle', cut: [2600, 500], q: 0.8, widen: [4, 11], attack: Math.max(0.03, attack), release: len * 0.8, hall: 0.4, width: 1 }); data(s, at + 0.03, Math.min(12, Math.round(len * 14)), gain * 0.55); },
    rush: (s, at, len, from, to, gain = 0.1, pan = -0.4, panTo = 0.4, hall = 0.18) => { const up = to > from; s.noise(at, len, { from: up ? 700 : 5200, to: up ? 5200 : 700, q: 0.7, gain: gain * 0.4, pan, panTo, attack: len * 0.7, decay: 0.06, room: 0.1, hall: hall + 0.1 }); s.tone(at, up ? 260 : 620, { type: 'triangle', gain: gain * 0.16, pan: panTo * 0.5, attack: len * 0.6, decay: 0.05, hold: len * 0.35, glide: up ? 2.4 : 0.42, glideTime: len * 0.5, hall }); },
    drone: (s, at, len, hz, o) => s.drone(at, len, hz * 2, { ...o, type: 'triangle', q: 1, gain: o.gain * 0.5, hall: (o.hall ?? 0) + 0.15 }),
    low: 0.2, level: 0.75,
  },
} satisfies Record<string, Kit>;
export type Style = keyof typeof kits;
export const STYLES = Object.keys(kits) as Style[];
let kit: Kit = kits.jarvis;
/** Renders one cue's graph in a style and gives its level. A build is synchronous, so two renders never mix styles. */
export function buildIn(style: Style, r: Recipe, s: Studio): number { kit = kits[style]; r.build(s); return r.peak * kit.level; }

const click: Kit['click'] = (...a) => kit.click(...a), thud: Kit['thud'] = (...a) => kit.thud(...a), steel: Kit['steel'] = (...a) => kit.steel(...a), braam: Kit['braam'] = (...a) => kit.braam(...a), rush: Kit['rush'] = (...a) => kit.rush(...a), drone: Kit['drone'] = (...a) => kit.drone(...a);
const sub = (s: Studio, at: number, hz: number, o: Parameters<Studio['sub']>[2] = {}) => s.sub(at, hz, { ...o, gain: (o.gain ?? 0.3) * kit.low });

// ------------------------------------------------------------------ the cues

const tick: Recipe = { len: 0.16, peak: 0.17, variants: 4, build: (s) => click(s, 0.002, 0.3, s.rand() * 0.12) };
const cursor: Recipe = { len: 0.12, peak: 0.1, variants: 4, build: (s) => click(s, 0.002, 0.3, 0, 1.25) };
const agent: Recipe = { len: 0.16, peak: 0.1, variants: 3, build: (s) => click(s, 0.002, 0.25, s.rand() * 0.3, 0.8) };

function panelIn(lock: number, glass: number, end: number, big = 1): (s: Studio) => void {
  return (s) => {
    rush(s, 0, lock, 180, 1500, 0.12 * big);
    thud(s, lock, 0.34 * big, n(7), 0.1);
    click(s, lock, 0.16, 0.15);
    braam(s, lock, end - lock + 0.35, 0.05 * big, [900, 140], 0.03);
    steel(s, glass, 31, 0.05, -0.25, 0.1, 0.2);
  };
}
const panel: Recipe = { get len() { return cues.panel.end + 0.8; }, peak: 0.3, variants: 2, hall: 1.6, build: (s) => panelIn(cues.panel.lock, cues.panel.glass, cues.panel.end)(s) };
const open: Recipe = { len: 1.0, peak: 0.28, variants: 2, hall: 1.4, build: panelIn(0.16, 0.2, 0.55, 0.8) };

const dismiss: Recipe = { len: 0.6, peak: 0.22, variants: 3, hall: 1.2, build: (s) => { rush(s, 0, 0.14, 1300, 200, 0.12, 0.4, -0.4, 0.1); thud(s, 0.12, 0.24, n(5), 0.07); } };
const close: Recipe = { len: 0.8, peak: 0.24, variants: 2, hall: 1.2, build: (s) => { rush(s, 0, 0.24, 1500, 180, 0.12, 0.4, -0.4, 0.12); click(s, 0.24, 0.14); thud(s, 0.26, 0.3, n(5), 0.09); } };

/** Two blows, the second on the root: finished. */
const done: Recipe = { len: 1.1, peak: 0.27, variants: 2, hall: 1.8, build: (s) => { thud(s, 0.004, 0.2, n(12), 0.05); steel(s, 0.004, 24, 0.07, -0.2, 0.05); thud(s, 0.13, 0.36, n(7), 0.13); steel(s, 0.13, 31, 0.08, 0.2, 0.13, 0.25); braam(s, 0.13, 0.7, 0.04, [800, 120]); } };

const activate: Recipe = { len: 1.6, peak: 0.34, variants: 2, hall: 2.2, build: (s) => { rush(s, 0, 0.26, 120, 1700, 0.13); thud(s, 0.26, 0.42, n(7), 0.16); click(s, 0.26, 0.16); braam(s, 0.26, 1.1, 0.09, [1500, 150]); kit.sign?.(s, 0.3); } };

/** Listening: the room goes quiet and a low current comes on. */
const listen: Recipe = { len: 0.9, peak: 0.2, variants: 2, hall: 1.6, build: (s) => { click(s, 0.002, 0.16); drone(s, 0.01, 0.7, n(24), { gain: 0.09, type: 'sawtooth', cut: [160, 900], q: 2, widen: [3, 8], attack: 0.16, release: 0.4, hall: 0.2 }); sub(s, 0.01, n(12), { gain: 0.2, attack: 0.05, decay: 0.14 }); } };
const wake: Recipe = { len: 0.8, peak: 0.25, variants: 2, hall: 1.6, build: (s) => { thud(s, 0.003, 0.34, n(12), 0.09); steel(s, 0.003, 31, 0.08, 0, 0.1, 0.25); sub(s, 0.1, n(12), { gain: 0.14, attack: 0.02, decay: 0.12 }); } };

const task: Recipe = { // speaking / working starts: relays closing one after another
  len: 0.6, peak: 0.17, variants: 3, hall: 1.2,
  build: (s) => { sub(s, 0.002, n(12), { gain: 0.2, attack: 0.004, decay: 0.08 }); let t = 0.02; for (let i = 0; i < 5; i++) { click(s, t, 0.16 - i * 0.02, s.rand() * 0.5, 0.8 + s.r() * 0.35); t += 0.045 + s.r() * 0.035; } },
};

const reveal: Recipe = { len: 1.2, peak: 0.28, variants: 2, hall: 1.9, build: (s) => { rush(s, 0, 0.2, 200, 1900, 0.11); thud(s, 0.2, 0.34, n(7), 0.12); steel(s, 0.2, 31, 0.07, -0.3, 0.16, 0.3); steel(s, 0.215, 38, 0.04, 0.3, 0.14, 0.3); braam(s, 0.2, 0.8, 0.05); } };

/** Searching: a slow low sweep, like a radar dish turning, and a hit when it is found. */
const research: Recipe = { len: 1.6, peak: 0.24, variants: 2, hall: 1.8, build: (s) => { s.noise(0, 0.85, { from: 180, to: 900, q: 3, gain: 0.12, pan: -0.7, panTo: 0.7, attack: 0.35, decay: 0.08, hall: 0.15 }); drone(s, 0, 0.95, n(12), { gain: 0.06, type: 'sawtooth', cut: [140, 700], q: 3, widen: [2, 8], attack: 0.4, release: 0.2 }); for (let i = 0; i < 4; i++) click(s, 0.1 + i * 0.2, 0.09, -0.5 + i * 0.33, 0.9); thud(s, 0.92, 0.3, n(7), 0.11); } };

/** Two pressed low notes a semitone apart: tension, not an alarm bell. */
function alarm(s: Studio, at: number, st: number, gain: number): void {
  drone(s, at, 0.24, n(st), { gain: gain * 0.5, type: 'sawtooth', cut: [1100, 300], q: 2, widen: [7, 7], attack: 0.008, release: 0.14, room: 0.2 });
  drone(s, at, 0.24, n(st + 1), { gain: gain * 0.28, type: 'sawtooth', cut: [900, 250], q: 2, widen: [4, 4], attack: 0.008, release: 0.14, room: 0.2 });
  thud(s, at, gain, n(st - 12), 0.08);
}
const warning: Recipe = { len: 0.9, peak: 0.32, variants: 2, build: (s) => { alarm(s, 0.005, 24, 0.3); alarm(s, 0.27, 24, 0.26); } };
const error: Recipe = { len: 1.1, peak: 0.33, variants: 2, build: (s) => { alarm(s, 0.005, 24, 0.3); alarm(s, 0.24, 19, 0.34); } };

function relaxAt(lock: number, end: number): (s: Studio) => void {
  return (s) => { rush(s, 0, lock, 1600, 160, 0.11, 0.4, -0.4, 0.25); drone(s, 0, end + 0.2, n(12), { gain: 0.08, type: 'sawtooth', cut: [1100, 110], q: 1.6, widen: [9, 2], attack: 0.05, release: 0.4, hall: 0.2 }); thud(s, lock, 0.36, n(5), 0.15); click(s, lock, 0.12); };
}
const relax: Recipe = { get len() { return cues.relax.end + 1.0; }, peak: 0.3, variants: 1, hall: 2.2, build: (s) => relaxAt(cues.relax.lock, cues.relax.end)(s) };

const shift: Recipe = { len: 1.5, peak: 0.28, variants: 2, hall: 2.0, build: (s) => { rush(s, 0, 0.38, 150, 1500, 0.12, -0.6, 0.6, 0.25); drone(s, 0, 0.6, n(19), { gain: 0.05, type: 'sawtooth', cut: [200, 1000], q: 2, widen: [3, 10], attack: 0.3, release: 0.2, hall: 0.2 }); thud(s, 0.4, 0.38, n(7), 0.14); braam(s, 0.4, 0.8, 0.05); } };

/** Plates falling into place, faster and faster, and the last one locks. */
const lattice: Recipe = { len: 2.3, peak: 0.3, variants: 2, hall: 2.2, build: (s) => { let t = 0.02; for (let i = 0; i < 9; i++) { click(s, t, 0.12 + i * 0.012, s.rand() * 0.7, 0.7 + s.r() * 0.4); if (i % 3 === 0) steel(s, t, [19, 24, 26][(i / 3) % 3], 0.05, s.rand() * 0.6, 0.05); t += 0.17 * Math.pow(0.82, i); } thud(s, t + 0.04, 0.42, n(7), 0.17); braam(s, t + 0.04, 1.0, 0.07); } };

/** The boot: a reactor under load, steel seating, a held breath, then one wall of low brass. */
const startup: Recipe = {
  get len() { return cues.boot.dock + 2.2; }, peak: 0.5, variants: 1, hall: 3.0,
  build: (s) => {
    const b = cues.boot;
    drone(s, 0, b.dock + 0.1, n(12), { gain: 0.1, type: 'sawtooth', cut: [90, 800], q: 2.5, widen: [2, 10], attack: 1.3, release: 0.3, hall: 0.12 });
    sub(s, 0.05, n(12), { gain: 0.16, attack: b.lens, decay: 0.35 });
    b.cage.forEach((t, i) => { click(s, t, 0.2, (i - 1) * 0.4, 0.8 + i * 0.1); thud(s, t, 0.16 + i * 0.05, n(12), 0.05); });
    b.gimbal.forEach((t, i) => { steel(s, t, 19 + i * 5, 0.1, i ? 0.5 : -0.5, 0.1, 0.25); thud(s, t, 0.26, n(7), 0.08); });
    thud(s, b.lens, 0.3, n(5), 0.1);
    rush(s, b.gimbal[0], b.ignite - b.gimbal[0], 120, 2200, 0.13, -0.3, 0.3, 0.25);
    thud(s, b.ignite, 0.5, n(7), 0.22); braam(s, b.ignite, b.dock - b.ignite, 0.09, [1700, 200]);
    rush(s, b.travel - 0.1, b.dock - b.travel + 0.1, 200, 2400, 0.12, 0.4, -0.4, 0.3);
    thud(s, b.dock, 0.6, n(5), 0.32); braam(s, b.dock, 1.9, 0.15, [2100, 120], 0.012); steel(s, b.dock, 31, 0.06, 0.2, 0.3, 0.4); kit.sign?.(s, b.dock + 0.2);
  },
};

/** Shutdown: the load comes off, and a heavy door closes. */
const shutdown: Recipe = {
  len: 2.8, peak: 0.42, variants: 1, hall: 2.8,
  build: (s) => { drone(s, 0, 1.6, n(12), { gain: 0.13, type: 'sawtooth', cut: [1300, 90], q: 2, widen: [10, 2], attack: 0.03, release: 1.2, glide: 0.6, hall: 0.2 }); rush(s, 0.2, 1.1, 1800, 120, 0.09, 0.3, -0.3, 0.25); [0.35, 0.62, 0.95].forEach((t, i) => click(s, t, 0.18 - i * 0.03, 0.4 - i * 0.4, 0.95 - i * 0.12)); thud(s, 1.5, 0.6, n(3), 0.34); steel(s, 1.5, 19, 0.06, 0, 0.2, 0.35); },
};

function deepAt(unlock: number, cage: number[], spin: number, peak: number, end: number): (s: Studio) => void {
  return (s) => {
    click(s, unlock, 0.2); thud(s, unlock, 0.24, n(12), 0.06);
    cage.forEach((t, i) => { steel(s, t, [19, 24, 26][i % 3], 0.09, (i - 1) * 0.45, 0.07); thud(s, t, 0.2 + i * 0.05, n(7), 0.07); });
    drone(s, unlock + 0.1, peak - unlock, n(12), { gain: 0.1, type: 'sawtooth', cut: [110, 1500], q: 4, widen: [2, 16], attack: (peak - unlock) * 0.8, release: 0.12, hall: 0.2, width: 0.9 });
    rush(s, spin, peak - spin, 120, 2300, 0.13, -0.5, 0.5, 0.3);
    thud(s, peak, 0.6, n(5), 0.32); braam(s, peak, end - peak + 0.9, 0.14, [2000, 110], 0.012); braam(s, peak, end - peak + 0.6, 0.05, [1200, 140], 0.05, 15);
  };
}
const advanced: Recipe = {
  get len() { return cues.deepen.end + 1.6; }, peak: 0.46, variants: 1, hall: 3.0,
  build: (s) => { const d = cues.deepen; deepAt(d.unlock, d.cage, d.spin, d.peak, d.end)(s); },
};
const deepen: Recipe = { len: 2.9, peak: 0.42, variants: 1, hall: 2.6, build: deepAt(0.05, [0.15, 0.22, 0.3], 0.45, 0.98, 1.7) };

/** Every cue name the cockpit and the core can ask for (the v2 recordings and the Synth.cs names). */
export const recipes: Record<string, Recipe> = {
  activate, advanced, cursor, dismiss, done, lattice, listen, panel, relax, research, reveal, shift, shutdown, startup, task, tick, wake, warning,
  open, deepen, agent, close, heard: wake, start: task, warn: warning, error,
};

/** Cues whose hits are tied to the animation: never re-timed or re-pitched per play. */
export const CUED: readonly string[] = ['startup', 'advanced', 'relax', 'panel', 'deepen', 'open', 'close'];
