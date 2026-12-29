// The one place every colour of the cockpit comes from: the palette (Tone), the named surfaces the frame, eye and windows
// are made of (Pal), and the colour matrix the shaders apply to their own blues (uTh). the cockpit blue is the identity, so the
// default look is exactly the original one. Another accent is a 3x3 matrix that keeps white white and carries the cockpit's blue
// onto the chosen colour; reds, amber and green (deep focus, warnings, "good") are never touched.
// A change cross-fades: the matrix itself is blended, which is the same as blending every themed colour on screen.
import type { V4 } from '../engine/math';
import { Inside } from '../inside';

export type AccentName = 'core' | 'blue' | 'cyan' | 'gold' | 'emerald' | 'violet' | 'pink' | 'crimson';
export type AccentChoice = AccentName | 'time';
export const ACCENT_NAMES: AccentName[] = ['blue', 'cyan', 'gold', 'emerald', 'violet', 'pink', 'crimson'];
/** 'core' is the colour of the app the cockpit is part of (setCoreColour); it is offered only there. */
export const ACCENT_CHOICES: AccentChoice[] = [...(Inside ? ['core' as const] : []), ...ACCENT_NAMES, 'time'];

type V3 = [number, number, number];
/** the cockpit's own accent (Tone.Cyan); every accent is where this colour goes. */
const BASE: V3 = [.14, .58, 1], Blue = BASE;
/** The colour the core's orb is drawn in at rest: it is already the core's, so only what the core changed since is laid over it. */
const CoreRest: V3 = [0, .851, 1]; let coreShift: Float32Array | null = null;
export const ACCENTS: Record<AccentName, V3> = {
  core: [0, .851, 1], blue: BASE, cyan: [.04, .86, .95], gold: [1, .70, .20], emerald: [.12, .90, .56], violet: [.64, .40, 1], pink: [1, .36, .74], crimson: [1, .24, .32],
};
/** "Follow the time of day": gold at dawn, cyan by day, violet at dusk, the cockpit blue at night. */
export function accentForHour(h: number): AccentName { return h >= 5 && h < 8 ? 'gold' : h >= 8 && h < 16 ? 'cyan' : h >= 16 && h < 20 ? 'violet' : 'blue'; }

// ---- the matrix ----
type M3 = Float32Array; // row-major: out[r] = sum m[r*3+c] * in[c]
const ident = (): M3 => new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]);
function hueOf(c: V3) { const [r, g, b] = c, mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn; if (d < 1e-6) return 0; let h = mx === r ? (g - b) / d % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4; return h * Math.PI / 3; }
/** Carries BASE onto `to`, keeps white, and turns the rest of the hue circle with it (luminance-keeping hue rotation, then exact). */
function matrixFor(to: V3, BASE: V3 = Blue): M3 {
  if (to === BASE) return ident();
  const a = hueOf(to) - hueOf(BASE), c = Math.cos(a), s = Math.sin(a);
  const R = new Float32Array([
    .213 + c * .787 - s * .213, .715 - c * .715 - s * .715, .072 - c * .072 + s * .928,
    .213 - c * .213 + s * .143, .715 + c * .285 + s * .140, .072 - c * .072 - s * .283,
    .213 - c * .213 - s * .787, .715 - c * .715 + s * .715, .072 + c * .928 + s * .072,
  ]);
  const RA = [0, 1, 2].map(r => R[r * 3] * BASE[0] + R[r * 3 + 1] * BASE[1] + R[r * 3 + 2] * BASE[2]);
  const m = (BASE[0] + BASE[1] + BASE[2]) / 3, w = BASE.map(x => x - m), ww = w[0] * w[0] + w[1] * w[1] + w[2] * w[2];
  for (let r = 0; r < 3; r++) for (let k = 0; k < 3; k++) R[r * 3 + k] += (to[r] - RA[r]) * w[k] / ww;
  return R;
}
function invert(m: M3): M3 {
  const [a, b, c, d, e, f, g, h, i] = m; const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g, det = a * A + b * B + c * C;
  if (Math.abs(det) < 1e-6) return ident(); const k = 1 / det;
  return new Float32Array([A * k, -(b * i - c * h) * k, (b * f - c * e) * k, B * k, (a * i - c * g) * k, -(a * f - c * d) * k, C * k, -(a * h - b * g) * k, (a * e - b * d) * k]);
}

// ---- state ----
let from = ident(), to = ident(), t = 1; const cur = ident();
let cFrom = 0, cTo = 0, contrast = 0; let choice: AccentChoice = 'blue'; let shown: AccentName = 'blue';
const FADE = .7;
/** Column-major copies for gl.uniformMatrix3fv, refreshed whenever the colours move. */
const glM = new Float32Array(9), glI = new Float32Array(9);

// ---- the themed colours: each is a base colour (the cockpit's) and an array the rest of the code reads every frame ----
interface Entry { base: V4; hc: V4 | null; out: V4 }
const entries: Entry[] = [];
/** Registers a colour that follows the accent. `hc` is what it becomes with high contrast on. The returned array is updated in place. */
export function themed(base: V4, hc: V4 | null = null): V4 { const out: V4 = [...base] as V4; entries.push({ base, hc, out }); paintOne(entries[entries.length - 1]); return out; }
function paintOne(e: Entry) {
  const k = e.hc ? contrast : 0, b = e.base, h = e.hc ?? b; const x = b[0] + (h[0] - b[0]) * k, y = b[1] + (h[1] - b[1]) * k, z = b[2] + (h[2] - b[2]) * k;
  e.out[0] = Math.max(0, cur[0] * x + cur[1] * y + cur[2] * z); e.out[1] = Math.max(0, cur[3] * x + cur[4] * y + cur[5] * z); e.out[2] = Math.max(0, cur[6] * x + cur[7] * y + cur[8] * z); e.out[3] = b[3] + (h[3] - b[3]) * k;
}
function repaint() {
  const q = t >= 1 ? 1 : t * t * (3 - 2 * t); for (let i = 0; i < 9; i++) cur[i] = from[i] + (to[i] - from[i]) * q; contrast = cFrom + (cTo - cFrom) * q;
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) glM[c * 3 + r] = cur[r * 3 + c];
  const inv = invert(cur); for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) glI[c * 3 + r] = inv[r * 3 + c];
  for (const e of entries) paintOne(e);
}

/** Blue light on blue glass. Ink is the accent lightened until small words in it stay readable. Crimson, Amber and Good keep their meaning in every theme. */
export const Tone: Record<'Ice' | 'Mist' | 'Faint' | 'Cyan' | 'Ink' | 'Crimson' | 'Amber' | 'Good' | 'Black', V4> = {
  Ice: themed([.96, .985, 1, 1]), Mist: themed([.80, .92, 1, .88], [.94, .98, 1, 1]), Faint: themed([.68, .86, 1, .80], [.86, .95, 1, 1]), Cyan: themed([.14, .58, 1, 1], [.30, .70, 1, 1]), Ink: themed([.46, .82, 1, 1], [.66, .90, 1, 1]),
  Crimson: [1, .20, .20, 1], Amber: [1, .78, .36, 1], Good: [.46, .96, .80, 1], Black: themed([.010, .050, .125, 1], [.004, .016, .040, 1]),
};
/** The surfaces the cockpit is made of, in the cockpit blue. Each sits next to a red twin (kept in the drawing code) that deep focus blends to. */
export const Pal = {
  /** Metal of the crown plate. */ Plate: themed([.030, .072, .135, 1]),
  /** The dark visor round the cockpit. */ Visor: themed([.003, .014, .032, 1], [.001, .004, .010, 1]),
  /** The dark rims when the visor is off. */ Shade: themed([.004, .030, .080, 1]),
  /** The frame's metal. */ Rim: themed([.012, .022, .040, 1]),
  /** The glow disc behind the dial. */ Dial: themed([.004, .085, .230, 1]),
  /** The discs behind the dock's icons. */ DockDisc: themed([.010, .080, .190, 1]),
  /** The disc behind the eye in the cockpit. */ EyeBack: themed([.006, .070, .190, 1]),
  /** The eye's machined rings. */ EyeMetal: themed([.030, .066, .120, 1]),
  /** Light outside the glass deepens toward this over a bright page. */ EdgeDeep: themed([.02, .36, .86, 1]),
  /** The System instrument's face. */ Instrument: themed([.022, .150, .335, 1]),
  /** the cockpit's pointer. */ Dart: themed([.30, .66, 1, 1]),
};

let next = 1;
/** The look of 2077 (floating slabs of glass, light instead of metal), or the first one. */
export function setNext(on: boolean) { const v = on ? 1 : 0; if (typeof document !== 'undefined') document.documentElement.dataset.era = on ? '2077' : 'first'; if (v === next) return; next = v; for (const f of listeners) f(); }
/** The shaders' matrix (column-major), its inverse, and how far high contrast is on (0..1). Read by Engine every frame. */
export const Theme = {
  get gl() { return glM; }, get glInv() { return glI; }, get contrast() { return contrast; }, /** 1: the look of 2077, 0: the first one. */ get next() { return next; },
  get choice() { return choice; }, /** The core wears its own first colour: its orb is drawn just as the core draws it. */ get coreRest() { return coreShift === null; }, get shown() { return shown; }, get moving() { return t < 1; },
  /** Applies a colour to an sRGB "#rrggbb", for the settings page. */
  hex(c: string): string {
    const n = parseInt(c.slice(1), 16), x = (n >> 16 & 255) / 255, y = (n >> 8 & 255) / 255, z = (n & 255) / 255;
    const f = (r: number) => Math.round(Math.min(1, Math.max(0, to[r * 3] * x + to[r * 3 + 1] * y + to[r * 3 + 2] * z)) * 255).toString(16).padStart(2, '0');
    return '#' + f(0) + f(1) + f(2);
  },
};

const EyeM = { red: matrixFor([1, .18, .20]), gold: matrixFor([1, .64, .15]) };
/** An the cockpit blue (0..255) as it looks now: through the eye's red or gold while that is on, otherwise through the accent. */
export function mapThrough([r, g, b]: [number, number, number], eye: '' | 'red' | 'gold'): [number, number, number] {
  const m = eye ? EyeM[eye] : to, f = (i: number) => Math.round(Math.min(255, Math.max(0, m[i * 3] * r + m[i * 3 + 1] * g + m[i * 3 + 2] * b))); return [f(0), f(1), f(2)];
}

const listeners = new Set<() => void>();
/** Called when a change starts (once, not every frame), so a sleeping renderer wakes and the settings page recolours. */
export function onThemeChange(f: () => void): () => void { listeners.add(f); return () => listeners.delete(f); }
let still = false;
/** With less motion on, changes land at once instead of cross-fading. */
export function setThemeStill(on: boolean) { still = on; }

function fadeTo(m: M3, c: number) {
  from = new Float32Array(cur); cFrom = contrast; to = m; cTo = c; t = still ? 1 : 0; repaint(); for (const f of listeners) f();
}
/** The core's colour changed ("#rrggbb"): what follows it fades over. */
export function setCoreColour(hex: string) {
  const n = /^#[0-9a-f]{6}$/i.test(hex) ? parseInt(hex.slice(1), 16) : NaN; if (Number.isNaN(n)) return; const c: V3 = [(n >> 16) / 255, (n >> 8 & 255) / 255, (n & 255) / 255];
  if (c.every((v, i) => Math.abs(v - ACCENTS.core[i]) < .004)) return; ACCENTS.core = c; coreShift = c.every((v, i) => Math.abs(v - CoreRest[i]) < .01) ? null : matrixFor(c, CoreRest); if (choice === 'core') fadeTo(matrixFor(c), cTo);
}
/** One of the orb's colours while the cockpit wears the core's: as the core shows it. */
export function coreHue(raw: V4): V4 { const m = coreShift; return m ? [0, 1, 2].map(r => Math.max(0, m[r * 3] * raw[0] + m[r * 3 + 1] * raw[1] + m[r * 3 + 2] * raw[2])).concat(raw[3]) as V4 : raw; }
function show(name: AccentName) { if (name === shown && t >= 1) return; shown = name; fadeTo(matrixFor(ACCENTS[name]), cTo); }
let clock = 0;
/** The colour on the screen now, also when the choice only says "by the time of day". */
export const accentNow = (): V3 => ACCENTS[shown];
export function setAccent(c: string) {
  const ch = (ACCENT_CHOICES as string[]).includes(c) ? c as AccentChoice : Inside ? 'core' : 'blue'; if (ch === choice && (ch !== 'time' || clock)) return; choice = ch;
  if (clock) { clearInterval(clock); clock = 0; }
  if (ch === 'time') { show(accentForHour(new Date().getHours())); clock = setInterval(() => show(accentForHour(new Date().getHours())), 60_000) as unknown as number; }
  else show(ch);
}
export function setContrast(on: boolean) { const c = on ? 1 : 0; if (c === cTo) return; fadeTo(to, c); }
/** Advances a cross-fade. Returns true while colours are still moving (so the frame loop keeps drawing). */
export function stepTheme(dt: number): boolean { if (t >= 1) return false; t = Math.min(1, t + dt / FADE); repaint(); return t < 1; }

repaint();
