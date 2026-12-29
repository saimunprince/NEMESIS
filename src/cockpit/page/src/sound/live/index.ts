/**
 * The living sound layer: a very soft bed that follows what the system is doing, and the event sounds shaped by it.
 *
 * Hooks (wired in src/app.ts):
 * - setState(state)     the eye's state: 'ambient' | 'listening' | 'thinking' | 'speaking' | 'deep' | 'rest' | 'off'
 * - setBusy(on)         a task is running (the thinking shimmer pulses a little faster)
 * - setLevel(v)         the voice level 0..1, the same one the eye's voice ring draws
 * - setLoad({cpu, ram}) the readings, 0..1 (or 0..100), smoothed over seconds
 * - setPan(p)           -1..1, where the next event sound comes from (good for half a second)
 *
 * Cost: every sample is made by native nodes on the audio thread (./bed.ts). The main thread only moves AudioParams with
 * setTargetAtTime, at most ~20 times a second, and skips any value that did not change. stats() measures it.
 * Mute, the interface volume, the ambient volume ("volume.ambient") and "Less motion" (no bed modulation) are followed;
 * the graph is torn down when silent for a few seconds, and the audio context is suspended while the window is hidden.
 */
import * as Sound from '../index';
import { Bed, makeNoise, warm } from './bed';

export type LiveState = 'off' | 'ambient' | 'listening' | 'thinking' | 'speaking' | 'deep' | 'rest';

/** The bed's loudest level at full ambient and interface volume: about -30 dBFS, felt more than heard. */
const BASE = 0.07;
const STEP = 0.05; // seconds between parameter updates (20 Hz)

interface Look { level: number; cutoff: number; width: number; air: number; shimmer: number; deep: number; duck: number; tau: number }
const LOOKS: Record<LiveState, Look> = {
  off:       { level: 0,    cutoff: 520,  width: 4,  air: 0.08, shimmer: 0,    deep: 0, duck: 1,    tau: 1.2 },
  rest:      { level: 0,    cutoff: 420,  width: 3,  air: 0.06, shimmer: 0,    deep: 0, duck: 1,    tau: 1.6 },
  ambient:   { level: 1,    cutoff: 520,  width: 4,  air: 0.08, shimmer: 0,    deep: 0, duck: 1,    tau: 0.8 },
  listening: { level: 1.15, cutoff: 1150, width: 12, air: 0.13, shimmer: 0.12, deep: 0, duck: 1,    tau: 0.25 },
  thinking:  { level: 1,    cutoff: 800,  width: 7,  air: 0.10, shimmer: 0.5,  deep: 0, duck: 1,    tau: 0.5 },
  speaking:  { level: 1,    cutoff: 700,  width: 6,  air: 0.08, shimmer: 0.15, deep: 0, duck: 0.42, tau: 0.3 },
  deep:      { level: 0.95, cutoff: 600,  width: 9,  air: 0.10, shimmer: 0.08, deep: 1, duck: 1,    tau: 0.9 },
};
/** How event sounds sound in each state: a gain and a high shelf (dB at 3.2 kHz). */
const EVENT: Record<LiveState, [number, number]> = {
  off: [1, 0], ambient: [1, 0], listening: [1, 2.5], thinking: [1, 1], speaking: [0.85, -1], deep: [1, 0.5], rest: [0.7, -4],
};

let state: LiveState = 'off';
let busy = false;
let voice = 0;
let load = 0, loadTo = 0;
let pan = 0, panAt = -1;

let g: { ctx: AudioContext; master: GainNode } | null = null;
let noise: AudioBuffer | null = null;
let bed: Bed | null = null;
let evIn: GainNode | null = null, shelf: BiquadFilterNode | null = null;
let teardown = 0, dropDrone = 0, trailing = 0, lastApply = -1, hideTimer = 0;
const sent = new Map<AudioParam, number>();
const stat = { applies: 0, params: 0, totalMs: 0, maxMs: 0, builds: 0, buildMs: 0, since: performance.now() };
let started = false;

function graph() {
  if (!g) g = Sound.audioGraph();
  return g;
}

/** Starts listening to the sound settings and the window's visibility, and routes event sounds through the layer. */
function init(): void {
  if (started) return;
  started = true;
  Sound.onSoundChange(() => apply(true));
  Sound.setEventRoute(route);
  document.addEventListener('visibilitychange', visibility);
  // The noise loop (about a millisecond of work) is made in idle time, not at the moment the bed first starts.
  const idle = (window as unknown as { requestIdleCallback?: (f: () => void) => void }).requestIdleCallback ?? ((f: () => void) => setTimeout(f, 200));
  idle(() => { const gr = graph(); if (gr && !noise) { noise = makeNoise(gr.ctx); warm(gr.ctx); } });
}

function route(c: AudioContext, _cue: string): { input: AudioNode; done?: () => void } | null {
  if (!evIn) {
    const gr = graph(); if (!gr) return null;
    evIn = c.createGain(); shelf = c.createBiquadFilter(); shelf.type = 'highshelf'; shelf.frequency.value = 3200;
    const [gain, db] = EVENT[state]; evIn.gain.value = gain; shelf.gain.value = db;
    evIn.connect(shelf).connect(gr.master);
  }
  const fresh = panAt >= 0 && performance.now() - panAt < 600 && Math.abs(pan) > 0.02;
  if (!fresh) return { input: evIn };
  const p = c.createStereoPanner(); p.pan.value = pan; p.connect(evIn);
  return { input: p, done: () => p.disconnect() };
}

function visibility(): void {
  const c = g?.ctx; if (!c) return;
  clearTimeout(hideTimer);
  if (document.hidden) {
    apply(true);
    // Let the bed fade (and a last event, such as the shutdown, finish) before the whole engine sleeps.
    hideTimer = window.setTimeout(() => { if (document.hidden && c.state === 'running') void c.suspend().catch(() => undefined); }, 2500);
  } else {
    if (c.state === 'suspended') void c.resume().catch(() => undefined);
    apply(true);
  }
}

/** Sets a parameter toward `v` with time constant `tau`, skipping it when nothing changed. */
function to(p: AudioParam, v: number, tau: number, now: number): void {
  const was = sent.get(p);
  if (was !== undefined && Math.abs(was - v) <= Math.max(1e-4, Math.abs(v) * 0.004)) return;
  sent.set(p, v);
  p.cancelScheduledValues(now);
  p.setTargetAtTime(v, now, tau);
  stat.params++;
}

function audible(): number {
  if (Sound.isMuted() || document.hidden) return 0;
  return BASE * Sound.getAmbientVolume() * Sound.getVolume();
}

/** Moves every parameter to where the state, voice, load and settings put it. */
function apply(now_ = false): void {
  const t0 = performance.now();
  if (!now_ && t0 - lastApply < STEP * 1000) {
    if (!trailing) trailing = window.setTimeout(() => { trailing = 0; apply(true); }, STEP * 1000);
    return;
  }
  lastApply = t0;
  init();
  const gr = graph(); if (!gr) return;
  const c = gr.ctx, now = c.currentTime;
  const L = LOOKS[state], out = audible() * (L.level > 0 ? 1 : 0), still = Sound.isStill();

  // events: shaped by the state
  if (evIn && shelf) { const [eg, db] = EVENT[state]; to(evIn.gain, eg, 0.2, now); to(shelf.gain, db, 0.2, now); }

  // the bed exists only while it can be heard (plus a few seconds to fade)
  // Building happens in its own task, never inside the frame that changed the state; the bed fades in from silence anyway.
  if (out > 0 && !bed) { later(() => { if (!bed && audible() > 0 && LOOKS[state].level > 0) { bed = new Bed(c, gr.master, noise ?? (noise = makeNoise(c))); sent.clear(); if (evIn && shelf) { sent.set(evIn.gain, EVENT[state][0]); sent.set(shelf.gain, EVENT[state][1]); } } }); finish(t0); return; }
  if (out > 0) { clearTimeout(teardown); teardown = 0; }
  else if (bed && !teardown) teardown = window.setTimeout(() => { teardown = 0; if (audible() * (LOOKS[state].level > 0 ? 1 : 0) === 0 && bed) { bed.dispose(); bed = null; } }, 6000);
  if (!bed) { finish(t0); return; }

  const b = bed, ld = load, v = still ? 0 : voice, speaking = state === 'speaking';
  to(b.out.gain, out, document.hidden ? 0.3 : Sound.isMuted() ? 0.05 : 0.4, now);
  // level, with the duck under the voice folded in (fast down when speaking starts, slow back up)
  to(b.level.gain, L.level * L.duck * (1 + ld * 0.25), speaking ? 0.12 : L.tau, now);
  // brightness: the state, the load (up to +60 %) and, while speaking, the voice
  to(b.tone.frequency, L.cutoff * (1 + ld * 0.6) + (speaking ? v * 420 : 0), speaking ? 0.06 : L.tau, now);
  to(b.air.gain, L.air * (1 + ld * 0.8) + (speaking ? v * 0.08 : 0), speaking ? 0.06 : L.tau, now);
  to(b.density.gain, 0.06 + ld * 0.34, 1.5, now);
  // pitch: a few cents at most with the load (still in tune with the event sounds); width: left and right apart
  const pitch = ld * 8, w = (still ? 4 : L.width) / 2;
  for (const p of b.left) to(p, pitch - w, L.tau * 2, now);
  for (const p of b.right) to(p, pitch + w, L.tau * 2, now);
  for (const p of b.middle) to(p, pitch, 3, now);

  // shimmer: pulsing while thinking; while speaking it follows the voice instead
  const shim = speaking ? L.shimmer * (0.4 + v * 1.6) : L.shimmer;
  to(b.shimAmp.gain, speaking ? shim : shim * 0.5, speaking ? 0.05 : L.tau, now);
  to(b.shimDepth.gain, still || speaking ? 0 : shim * 0.5, L.tau, now);
  if (state === 'thinking' && !still) {
    // 1.2 Hz, rising slowly toward 1.8 Hz the longer it works; +0.5 Hz while a task runs
    const base = 1.2 + (busy ? 0.5 : 0);
    if (sent.get(b.shimLfo.frequency) !== base) {
      sent.set(b.shimLfo.frequency, base);
      const f = b.shimLfo.frequency; f.cancelScheduledValues(now); f.setTargetAtTime(base, now, 0.4); f.setTargetAtTime(base + 0.6, now + 1.2, 25); stat.params++;
    }
  }

  // deep focus: the drone (built on entry, let go a few seconds after) opens and widens slowly
  if (L.deep > 0) {
    clearTimeout(dropDrone); dropDrone = 0;
    if (!b.drone) { later(() => { if (bed === b && LOOKS[state].deep > 0) b.deep(); }); }
    const d = b.drone; if (!d) { finish(t0); return; }
    to(d.amp.gain, 1, 1.2, now);
    to(d.tone.frequency, still ? 500 : 1700 + ld * 400, still ? 1 : 5, now);
    const dw = still ? 3 : 16;
    to(d.left, pitch - dw, 6, now); to(d.right, pitch + dw, 6, now);
    to(d.lfoDepth.gain, still ? 0 : 260, 3, now);
  } else if (b.drone) {
    const d = b.drone;
    to(d.amp.gain, 0, 0.6, now); to(d.tone.frequency, 240, 1.5, now); to(d.lfoDepth.gain, 0, 1, now);
    if (!dropDrone) dropDrone = window.setTimeout(() => { dropDrone = 0; if (bed && LOOKS[state].deep === 0 && bed.drone) { for (const p of [bed.drone.amp.gain, bed.drone.tone.frequency, bed.drone.lfoDepth.gain, bed.drone.left, bed.drone.right]) sent.delete(p); bed.dropDeep(); } }, 5000);
  }
  finish(t0);
}

/** Runs `build` in a task of its own (counted in the stats), then applies the state again. */
let building = false;
function later(build: () => void): void {
  if (building) return;
  building = true;
  setTimeout(() => {
    building = false;
    const b0 = performance.now(); build(); const ms = performance.now() - b0;
    stat.builds++; stat.buildMs = Math.max(stat.buildMs, ms);
    apply(true);
  }, 0);
}

function finish(t0: number): void {
  const ms = performance.now() - t0;
  stat.applies++; stat.totalMs += ms; if (ms > stat.maxMs) stat.maxMs = ms;
}

// ------------------------------------------------------------------ hooks

/** The eye's state. A change is applied at once, with a smooth crossfade on the audio thread. */
export function setState(s: LiveState): void {
  if (s === state) return;
  state = s;
  if (bed) sent.delete(bed.shimLfo.frequency);
  apply(true);
}
export function getState(): LiveState { return state; }

/** A task is running (the thinking shimmer pulses a little faster). */
export function setBusy(on: boolean): void { if (on !== busy) { busy = on; apply(); } }

/** The voice level, 0..1 (the eye's voice ring). Throttled to ~20 Hz; only heard while speaking. */
export function setLevel(v: number): void {
  const n = Math.max(0, Math.min(1, v || 0));
  if (Math.abs(n - voice) < 0.01) return;
  voice = n;
  if (state === 'speaking') apply();
}

/** The readings: processor and memory, 0..1 (values above 1 are read as percent). Smoothed over a few seconds. */
export function setLoad(r: { cpu: number; ram: number }): void {
  const n = (x: number) => (Number.isFinite(x) ? Math.max(0, Math.min(1, x > 1 ? x / 100 : x)) : 0);
  // Only the part above a quiet machine counts (processor over 10 %, memory over 60 %), so an idle PC keeps the calm bed.
  const cpu = Math.max(0, n(r.cpu) - 0.1) / 0.9, ram = Math.max(0, n(r.ram) - 0.6) / 0.4;
  loadTo = Math.min(1, cpu * 0.75 + ram * 0.25);
  load += (loadTo - load) * 0.3; // readings arrive about every second: ~3 s to settle
  apply();
}

/** Where the next event sound is placed, -1 (left) to 1 (right); used by sounds that start within half a second. */
export function setPan(p: number): void {
  if (!Number.isFinite(p)) return;
  pan = Math.max(-1, Math.min(1, p)) * 0.6; // kept gentle
  panAt = performance.now();
  init();
}

/** Main-thread cost so far: parameter updates, how many AudioParams moved, total and worst milliseconds. */
export function stats(): { applies: number; params: number; totalMs: number; maxMs: number; avgMs: number; builds: number; buildMs: number; seconds: number; state: LiveState; load: number; bed: boolean } {
  return { ...stat, avgMs: stat.applies ? stat.totalMs / stat.applies : 0, seconds: (performance.now() - stat.since) / 1000, state, load, bed: bed != null };
}
export function resetStats(): void { stat.applies = stat.params = stat.totalMs = stat.maxMs = stat.buildMs = 0; stat.since = performance.now(); }

/** The bed's output node, for tests and the sound lab (null while silent). */
export function output(): AudioNode | null { return bed?.out ?? null; }
