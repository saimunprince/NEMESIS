/**
 * the cockpit's sound, on the Web Audio API.
 *
 * Two sets of sounds, as in the cockpit:
 * - The recordings the v2 cockpit plays (Score.cs): assets/sounds/v2/*.wav, e.g. "startup", "panel",
 *   "advanced", "dismiss", "cursor". Short ones are never exactly the same twice (a small pitch step per play).
 * - The fifteen synthesised sounds (Sound/Synth.cs, played by Sounds.cs), generated here in
 *   code, sample-for-sample identical to the cockpit's. The bundled renders in assets/sounds/*.wav are the alternative
 *   (used when a worker can't run, or when asked for with setSynthFromFiles(true)).
 *
 * - The Jarvis set (default; src/sound/jarvis): original sounds made in code, in three styles (setting "sound.style"), and rendered once
 *   offline, covering every name above. setSoundSet('cockpit') goes back to the cockpit's own sounds.
 *
 * play() returns the length in seconds of what starts playing, or null when nothing will be heard (muted, no audio
 * device, unknown name, or a cinematic sound skipped under "Less motion"). playClock() returns the cockpit's clock instead:
 * seconds actually heard, following the audio device, so motion can follow sound.
 */
import { Rate, SynthNames, type Rendered } from './synth';
import { loadCues } from './cues';
import * as Jarvis from './jarvis';

export { Cues as SynthCues, SynthNames, render, toWav } from './synth';
export { cues, loadCues, type CueTable } from './cues';

/** The recordings in assets/sounds/v2 with their lengths in seconds (48 kHz, 16-bit stereo). */
const RECORDED: Record<string, number> = {
  activate: 1.7812, advanced: 6.6436, cursor: 0.1374, dismiss: 0.8574, done: 1.7899, lattice: 2.9038, listen: 1.0751,
  panel: 1.5006, relax: 2.0123, research: 1.9104, reveal: 1.8751, shift: 2.3595, shutdown: 3.0447, startup: 5.0538,
  task: 1.2752, tick: 0.5984, wake: 1.1881, warning: 1.1826,
};

/** Synth.cs recipe lengths in seconds. */
const SYNTH_LENGTH: Record<string, number> = {
  wake: 4.2, open: 1.1, deepen: 3.2, agent: 0.6, close: 1.0, shutdown: 2.6, listen: 0.5, heard: 0.4, start: 0.45,
  reveal: 0.8, tick: 0.12, done: 1.0, warn: 1.0, error: 1.0, dismiss: 0.35,
};

/**
 * The cinematic sounds the cockpit leaves out with "Less motion" (App.cs/Acts.cs: Boot, Deepen, Open, exit all use
 * `_still ? null : _s.Play(...)`). Pass `{ evenIfStill: true }` for the one place the cockpit plays them anyway (the
 * DeepFocus held from the controls, Acts.cs Hold()).
 */
export const STILL_SILENT: readonly string[] = ['startup', 'advanced', 'panel', 'shutdown'];

/** The names the core sends in a "sound" event, mapped to the cockpit's recordings (Acts.cs Map). */
export function mapCoreSound(n: string | null | undefined): string | null {
  switch (n) {
    case 'listen': return 'listen';
    case 'heard': return 'wake';
    case 'start': return 'task';
    case 'reveal': return 'reveal';
    case 'tick': case 'agent': return 'tick';
    case 'done': return 'done';
    case 'warn': case 'error': return 'warning';
    case 'dismiss': return 'dismiss';
    default: return null;
  }
}

export interface PlayOptions {
  /** Play even when "Less motion" is on. */
  evenIfStill?: boolean;
  /** Force the synthesised version of a name that also exists as a recording ("wake", "tick", "done"...). */
  synth?: boolean;
  /** Play from this sound set instead of the current one. */
  set?: SoundSet;
}

export type SoundSet = 'jarvis' | 'cockpit';

type Kind = 'recorded' | 'synth' | 'custom' | 'jarvis';
interface Live { src: AudioBufferSourceNode; gain: GainNode; done?: () => void }

let ctx: AudioContext | null = null;
let master: GainNode | null = null;
let failed = false;
let base = document.baseURI;
let worker: Worker | null = null;
let workerBroken = false;
let synthFromFiles = false;
let prepared = false;

let volume = 0.8; // Score.Volume
let interfaceVolume = 0.7; // Sounds.Interface
let startupVolume = 0.8; // Sounds.Startup
let muted = false;
let still = reducedMotion();
let source: 'recorded' | 'synth' = 'recorded';
let soundSet: SoundSet = 'jarvis';
let ambientVolume = 0.2; // setting "volume.ambient": the living sound bed (src/sound/live)

// ---- hooks for the living sound layer (src/sound/live) ----
/** Where an event sound goes: its own input node (and a clean-up), or null for straight to the output. */
export type EventRoute = (c: AudioContext, cue: string) => { input: AudioNode; done?: () => void } | null;
let eventRoute: EventRoute | null = null;
const changed = new Set<() => void>();
/** Routes every event sound through `r` (the live layer's state shaping and stereo placing). */
export function setEventRoute(r: EventRoute | null): void { eventRoute = r; }
/** Calls `f` whenever mute, volume, "Less motion" or the ambient volume change. Returns an unsubscribe. */
export function onSoundChange(f: () => void): () => void { changed.add(f); return () => changed.delete(f); }
function tell(): void { for (const f of changed) f(); }
/** The shared audio context and output, created on first use; null when there is no audio device. */
export function audioGraph(): { ctx: AudioContext; master: GainNode } | null {
  const c = audio();
  return c && master ? { ctx: c, master } : null;
}

const buffers = new Map<string, AudioBuffer>();
const pending = new Map<string, Promise<AudioBuffer | null>>();
const custom = new Map<string, string>();
const plays = new Map<string, number>();
const live = new Set<Live>();
const waiting = new Map<string, (r: Rendered | null) => void>();

function reducedMotion(): boolean {
  try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { return false; }
}

/** Where the assets folder is served (Vite serves the cockpit-UI/assets at the page root). */
export function setAssetBase(url: string): void { base = new URL(url, document.baseURI).href; }

function audio(): AudioContext | null {
  if (ctx || failed) return ctx;
  try {
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    ctx = new AC({ latencyHint: 'balanced' });
    master = ctx.createGain();
    master.connect(ctx.destination);
    // Browsers start audio suspended until the person touches the page; Electron can allow it from the start.
    const wake = () => { void ctx?.resume(); if (ctx?.state === 'running') off(); };
    const off = () => { for (const e of ['pointerdown', 'keydown', 'touchstart']) window.removeEventListener(e, wake, true); };
    for (const e of ['pointerdown', 'keydown', 'touchstart']) window.addEventListener(e, wake, true);
    void ctx.resume().catch(() => undefined);
  } catch (e) {
    console.error('no audio device; running silent', e);
    failed = true;
    ctx = null;
  }
  return ctx;
}

/** Resumes the audio engine; call from a click or key handler if the page started without one. */
export function unlock(): Promise<void> {
  const c = audio();
  return c ? c.resume().catch(() => undefined) : Promise.resolve();
}

// ------------------------------------------------------------------ loading

async function fetchWav(url: string): Promise<AudioBuffer | null> {
  const c = audio();
  if (!c) return null;
  try {
    const r = await fetch(url);
    if (!r.ok) return null;
    return await c.decodeAudioData(await r.arrayBuffer());
  } catch (e) {
    console.error('sound ' + url, e);
    return null;
  }
}

function synthesise(name: string): Promise<Rendered | null> {
  if (!workerBroken && !worker) {
    try {
      worker = new Worker(new URL('./synth.worker.ts', import.meta.url), { type: 'module' });
      worker.onmessage = (e: MessageEvent<{ name: string; left?: Float32Array; right?: Float32Array; rate?: number; error?: string }>) => {
        const d = e.data, done = waiting.get(d.name);
        waiting.delete(d.name);
        if (d.error || !d.left || !d.right) { if (d.error) console.error('synth ' + d.name, d.error); done?.(null); }
        else done?.({ left: d.left, right: d.right, rate: d.rate ?? Rate });
      };
      worker.onerror = (e) => {
        console.error('synth worker failed; using the bundled renders', e);
        workerBroken = true;
        worker?.terminate();
        worker = null;
        for (const [, done] of waiting) done(null);
        waiting.clear();
      };
    } catch {
      workerBroken = true;
    }
  }
  if (!worker) return Promise.resolve(null);
  return new Promise((resolve) => { waiting.set(name, resolve); worker!.postMessage({ name }); });
}

function key(kind: Kind, name: string): string { return kind + ':' + name; }

function load(kind: Kind, name: string): Promise<AudioBuffer | null> {
  const k = key(kind, name);
  const have = buffers.get(k);
  if (have) return Promise.resolve(have);
  let p = pending.get(k);
  if (p) return p;
  const c = audio();
  if (!c) return Promise.resolve(null);
  if (kind === 'jarvis') p = Jarvis.load(name, c.sampleRate).then((b) => b?.[0] ?? null);
  else if (kind === 'recorded') p = fetchWav(new URL(`sounds/v2/${name}.wav`, base).href);
  else if (kind === 'custom') p = fetchWav(new URL(custom.get(name)!, base).href);
  else {
    const file = () => fetchWav(new URL(`sounds/${name}.wav`, base).href);
    p = synthFromFiles ? file() : synthesise(name).then((r) => {
      if (!r) return file();
      const b = c.createBuffer(2, r.left.length, r.rate);
      b.copyToChannel(r.left as Float32Array<ArrayBuffer>, 0);
      b.copyToChannel(r.right as Float32Array<ArrayBuffer>, 1);
      return b;
    });
  }
  p = p.then((b) => { pending.delete(k); if (b) buffers.set(k, b); return b; });
  pending.set(k, p);
  return p;
}

/** Decodes every recording and synthesises every sound, once, before anything needs them (Sounds.Prepare). */
export function prepare(): Promise<void> {
  if (prepared) return Promise.resolve();
  prepared = true;
  void loadCues(base);
  const c = audio();
  if (soundSet === 'jarvis') return c ? Jarvis.prepareAll(c.sampleRate) : Promise.resolve();
  const all = [
    ...Object.keys(RECORDED).map((n) => load('recorded', n)),
    ...SynthNames.map((n) => load('synth', n)),
  ];
  return Promise.all(all).then(() => undefined);
}

/** Adds one recording, such as a clip the owner supplied (Score.Load), e.g. load("owner.mangekyo", "file:///..."). */
export function loadClip(name: string, url: string): Promise<boolean> {
  custom.set(name, url);
  buffers.delete(key('custom', name));
  return load('custom', name).then((b) => b != null);
}

// ------------------------------------------------------------------ playing

function resolve(cue: string, o: PlayOptions): Kind | null {
  if (custom.has(cue)) return 'custom';
  if ((o.set ?? soundSet) === 'jarvis' && Jarvis.has(cue)) return 'jarvis';
  const rec = cue in RECORDED, syn = cue in SYNTH_LENGTH;
  if (syn && (o.synth || source === 'synth' || !rec)) return 'synth';
  return rec ? 'recorded' : null;
}

function lengthOf(kind: Kind, cue: string): number {
  const b = buffers.get(key(kind, cue));
  if (b) return b.duration;
  if (kind === 'jarvis') return Jarvis.lengthOf(cue);
  return kind === 'recorded' ? RECORDED[cue] : kind === 'synth' ? SYNTH_LENGTH[cue] : 0;
}

interface Started { length: number; startedAt: number; rate: number; }

function start(cue: string, gain: number, o: PlayOptions): Started | null {
  if (muted || failed) return null;
  if (still && !o.evenIfStill && STILL_SILENT.includes(cue)) return null;
  const kind = resolve(cue, o);
  if (!kind) return null;
  const c = audio();
  if (!c || !master) return null;
  if (!prepared) void prepare();
  // Sounds.cs gives the synthesised start-up and shutdown their own level; Score.cs uses one volume times the gain.
  const level = kind === 'synth' ? (cue === 'wake' || cue === 'shutdown' ? startupVolume : interfaceVolume) * gain : volume * gain;
  if (level <= 0) return null;

  let rate = 1;
  const asked = c.currentTime;
  const go = (b: AudioBuffer) => {
    if (muted) return;
    // Small things that happen often are never exactly the same twice (recordings shorter than one second).
    if (kind !== 'synth' && !(kind === 'jarvis' && Jarvis.CUED.includes(cue)) && b.length * b.numberOfChannels * 2 < 48000 * 4) {
      const n = (plays.get(cue) ?? 0) + 1;
      plays.set(cue, n);
      rate = 1 + (((n * 7) % 5) - 2) * 0.012;
    }
    const src = c.createBufferSource(), g = c.createGain();
    src.buffer = b;
    src.playbackRate.value = rate;
    g.gain.value = level;
    const route = eventRoute?.(c, cue) ?? null;
    src.connect(g).connect(route?.input ?? master!);
    const late = Math.max(0, c.currentTime - asked) * rate; // a sound still loading joins at the point it should be
    if (late >= b.duration) { g.disconnect(); route?.done?.(); return; }
    const entry: Live = { src, gain: g, done: route?.done };
    live.add(entry);
    src.onended = () => { live.delete(entry); g.disconnect(); entry.done?.(); };
    src.start(0, late);
  };
  const ready = kind === 'jarvis' ? Jarvis.next(cue) : buffers.get(key(kind, cue));
  if (ready) go(ready);
  else void load(kind, cue).then((b) => { if (b) go(b); });
  return { length: lengthOf(kind, cue) / rate, startedAt: asked, rate };
}

/** Plays a cue at `volume` times the interface volume. Returns its length in seconds, or null if nothing plays. */
export function play(cue: string, volume = 1, options: PlayOptions = {}): number | null {
  return start(cue, volume, options)?.length ?? null;
}

/**
 * Plays a cue and returns a clock in seconds that follows the audio device (Score.Play / Sounds.Clock). When silent it
 * runs on wall time, and an engine that never starts must not freeze the picture.
 */
export function playClock(cue: string, volume = 1, options: PlayOptions = {}): () => number {
  const wall0 = performance.now() / 1000;
  const s = start(cue, volume, options);
  const wall = () => performance.now() / 1000 - wall0;
  if (!s || !ctx) return wall;
  const c = ctx;
  let last = 0, off = 0;
  return () => {
    const w = wall();
    const t = Math.max(0, c.currentTime - s.startedAt);
    if (t === 0 && last === 0) return w > 0.25 ? w : 0;
    if (t !== last) { last = t; const err = t - (w + off); off += Math.abs(err) > 0.05 ? err : err * 0.15; }
    return Math.max(0, w + off);
  };
}

/** Stops everything that is playing. */
export function stop(): void {
  for (const l of live) { try { l.src.stop(); } catch { /* already ended */ } l.gain.disconnect(); l.done?.(); }
  live.clear();
}

// ------------------------------------------------------------------ settings

/** Mute, as the cockpit's Mute control: muting also silences what is already playing. */
export function setMuted(on: boolean): void { const was = muted; muted = on; if (on) stop(); if (was !== on) tell(); }
export function isMuted(): boolean { return muted; }

/** The interface volume, 0 to 1 (setting "volume.interface"; the core's "volume" event). */
export function setVolume(v: number): void {
  if (!Number.isFinite(v)) return;
  const n = Math.max(0, Math.min(1, v));
  if (n === volume && n === interfaceVolume) return;
  volume = interfaceVolume = n;
  tell();
}
export function getVolume(): number { return volume; }

/** The start-up volume, 0 to 1 (setting "volume.startup"), used for the synthesised start-up and shutdown. */
export function setStartupVolume(v: number): void { if (Number.isFinite(v)) startupVolume = Math.max(0, Math.min(1, v)); }

/** "Less motion": the cinematic sounds are left out, as the cockpit does. Starts from the system setting. */
export function setStill(on: boolean): void { if (on !== still) { still = on; tell(); } }

/** The living sound bed's volume, 0 to 1 (setting "volume.ambient"; default 0.2). */
export function setAmbientVolume(v: number): void {
  if (!Number.isFinite(v)) return;
  const n = Math.max(0, Math.min(1, v));
  if (n !== ambientVolume) { ambientVolume = n; tell(); }
}
export function getAmbientVolume(): number { return ambientVolume; }
export function isStill(): boolean { return still; }

/** Which version of a name in both sets plays: the v2 recordings (default, as the cockpit) or the synthesised set. */
export function setSource(s: 'recorded' | 'synth'): void { source = s; }

/** Which sound set plays: 'jarvis' (default) or 'cockpit' (the cockpit's own recordings and synthesised sounds). */
export function setSoundSet(s: SoundSet): void {
  if (s !== 'jarvis' && s !== 'cockpit') return;
  if (s !== soundSet) { soundSet = s; prepared = false; }
}
/** The setting "sound.style": one of the Jarvis set's kits, or the cockpit's own recordings. */
function setStyle(s: string): void {
  const kit = Jarvis.STYLES.find((x) => x === s), was = soundSet;
  if (s !== 'cockpit' && !kit) return;
  setSoundSet(kit ? 'jarvis' : 'cockpit');
  if ((kit && Jarvis.setStyle(kit)) || was !== soundSet) { prepared = false; if (ctx) void prepare(); }
}
let hearing = 0;
/** Lets the owner hear the chosen style: the calls they will meet most, one after another. */
export async function preview(): Promise<void> {
  const me = ++hearing;
  for (const cue of ['activate', 'panel', 'tick', 'done']) {
    const kind = resolve(cue, {}); if (!kind) continue;
    await load(kind, cue); if (me !== hearing) return;
    const len = play(cue); if (len == null) return;
    await new Promise((r) => setTimeout(r, Math.min(1300, len * 1000)));
    if (me !== hearing) return;
  }
}
export function getSoundSet(): SoundSet { return soundSet; }

/** Use the bundled renders in assets/sounds instead of synthesising in code. */
export function setSynthFromFiles(on: boolean): void {
  if (on === synthFromFiles) return;
  synthFromFiles = on;
  for (const n of SynthNames) buffers.delete(key('synth', n));
}

/** Applies the sound settings from a settings dictionary (keys "volume.interface", "volume.startup", "volume.ambient", "mute"). */
export function applySettings(s: Record<string, string | undefined>): void {
  const num = (k: string) => (s[k] != null && s[k] !== '' ? Number(s[k]) : NaN);
  setVolume(num('volume.interface'));
  setStartupVolume(num('volume.startup'));
  setAmbientVolume(num('volume.ambient'));
  setStyle(s['sound.style'] || 'jarvis');
  if (s.mute != null) setMuted(s.mute === 'true' || s.mute === '1' || s.mute === 'on');
  if (s['motion.reduced'] != null) setStill(s['motion.reduced'] === 'true' || reducedMotion());
}

/** The cockpit's sounds, sorted (Score.Names: what the Controls panel lists), plus any clips added with loadClip. */
export function cueNames(): string[] {
  return [...Object.keys(RECORDED), ...custom.keys()].sort();
}

/** Every name play() knows: the recordings, the synthesised sounds and added clips. */
export function allCueNames(): string[] {
  return [...new Set([...Object.keys(RECORDED), ...SynthNames, ...Jarvis.names(), ...custom.keys()])].sort();
}
