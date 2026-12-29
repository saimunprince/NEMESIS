/**
 * The Jarvis sound set: every cue rendered once in an OfflineAudioContext and kept, so playing one costs a buffer
 * source and nothing per frame. Short cues get a few slightly different variants (pitch a hair apart, small timing
 * jitter) that repeats rotate through, so a run of clicks never sounds robotic.
 */
import { Studio } from './dsp';
import { recipes, CUED, buildIn, STYLES, type Style } from './recipes';
import { loadCues } from '../cues';

export { recipes, CUED, STYLES, type Style } from './recipes';

let style: Style = 'jarvis';
/** True when that changed something: cues of the new style are rendered as they are asked for. */
export function setStyle(s: Style): boolean { if (s === style) return false; style = s; cache.clear(); ready.clear(); turn.clear(); return true; }

const cache = new Map<string, Promise<AudioBuffer[]>>();
const ready = new Map<string, AudioBuffer[]>();
const turn = new Map<string, number>();

export function has(name: string): boolean { return name in recipes; }
export function names(): string[] { return Object.keys(recipes).sort(); }

async function renderAll(name: string, rate: number, as: Style): Promise<AudioBuffer[]> {
  const r = recipes[name];
  if (CUED.includes(name)) await loadCues();
  const out: AudioBuffer[] = [];
  for (let v = 0; v < r.variants; v++) {
    if (v > 0) await new Promise((res) => setTimeout(res, 0));
    const tune = v === 0 ? 1 : 1 + (((v * 5) % 3) - 1) * 0.006 + (v % 2 ? 0.003 : -0.003);
    const s = new Studio(r.len, rate, v === 0 ? 0 : 1000 + v * 37 + name.length, tune, r.hall ?? 2.6);
    out.push(await s.render(buildIn(as, r, s)));
  }
  return out;
}

/** Renders (once) every variant of `name` at `rate`. */
export function load(name: string, rate: number): Promise<AudioBuffer[] | null> {
  if (!has(name)) return Promise.resolve(null);
  let p = cache.get(name);
  if (!p) {
    const as = style;
    p = renderAll(name, rate, as).then((b) => { if (as === style) ready.set(name, b); return b; });
    p.catch((e) => { console.error('jarvis sound ' + name, e); cache.delete(name); });
    cache.set(name, p);
  }
  return p.catch(() => null);
}

/** The next variant of a rendered cue, or null if it isn't rendered yet. */
export function next(name: string): AudioBuffer | null {
  const b = ready.get(name);
  if (!b || b.length === 0) return null;
  const i = (turn.get(name) ?? 0) % b.length;
  turn.set(name, i + 1);
  return b[i];
}

/** The length in seconds (before rendering, the recipe's). */
export function lengthOf(name: string): number {
  return ready.get(name)?.[0]?.duration ?? recipes[name]?.len ?? 0;
}

/** Resolves when the main thread has a quiet stretch (between frames), or after `wait` ms at the latest. */
function idle(wait = 1500): Promise<void> {
  const ric = (window as unknown as { requestIdleCallback?: (f: (d: { timeRemaining(): number; didTimeout: boolean }) => void, o?: { timeout: number }) => number }).requestIdleCallback;
  if (!ric) return new Promise((r) => setTimeout(r, 30));
  const until = performance.now() + wait;
  return new Promise((r) => {
    const tryNow = (d: { timeRemaining(): number; didTimeout: boolean }) => (d.timeRemaining() > 10 || d.didTimeout || performance.now() > until ? r() : ric(tryNow, { timeout: Math.max(1, until - performance.now()) }));
    ric(tryNow, { timeout: wait });
  });
}

/**
 * Renders every cue: the start-up at once (it plays first), then the rest one by one in idle time between frames, so
 * preparing never costs the animation a frame. A cue asked for before its turn is rendered on demand.
 */
export async function prepareAll(rate: number): Promise<void> {
  await load('startup', rate);
  const order = ['panel', 'activate', 'cursor', 'tick', 'dismiss', 'done', ...names()];
  const as = style; for (const n of new Set(order)) { if (as !== style) return; if (cache.has(n)) continue; await idle(); await load(n, rate); }
}
