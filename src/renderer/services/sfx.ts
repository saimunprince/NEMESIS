/**
 * Interface sounds: short tones made in the page (Web Audio), no sound files. Off until the user
 * switches them on (Settings → Interface, or the command launcher); the choice is kept in this
 * page's local storage. A tone marks a real event only: the microphone opening, a tool starting,
 * a finished turn, a question waiting for approval, a problem.
 */
const KEY = 'jarvis-next:sfx';
export const SFX_EVENT = 'nx:sfx';

export type SfxKind = 'listen' | 'done' | 'approval' | 'warn' | 'tool';

/** Each note: frequency (Hz), start (s), length (s). */
export const TONES: Record<SfxKind, readonly (readonly [number, number, number])[]> = {
  listen: [[660, 0, 0.12]],
  done: [
    [659, 0, 0.2],
    [988, 0.09, 0.22],
  ],
  approval: [
    [523, 0, 0.14],
    [523, 0.18, 0.14],
  ],
  warn: [
    [311, 0, 0.22],
    [233, 0.16, 0.24],
  ],
  tool: [[1046, 0, 0.06]],
};

const VOLUME = 0.06;

export function sfxEnabled(): boolean {
  try {
    return localStorage.getItem(KEY) === '1';
  } catch {
    return false;
  }
}

export function setSfxEnabled(on: boolean): void {
  try {
    if (on) localStorage.setItem(KEY, '1');
    else localStorage.removeItem(KEY);
  } catch {
    /* not kept */
  }
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(SFX_EVENT));
  if (on) sfx('done');
}

let ctx: AudioContext | null = null;

/** Plays the tone for one event; silent when sounds are off or the page has no audio. */
export function sfx(kind: SfxKind): boolean {
  if (!sfxEnabled() || typeof window === 'undefined' || typeof window.AudioContext === 'undefined') return false;
  try {
    ctx = ctx || new window.AudioContext();
    if (ctx.state === 'suspended') void ctx.resume();
    const t0 = ctx.currentTime + 0.01;
    const out = ctx.createGain();
    out.gain.value = VOLUME;
    out.connect(ctx.destination);
    for (const [freq, at, dur] of TONES[kind]) {
      const osc = ctx.createOscillator();
      const env = ctx.createGain();
      osc.type = kind === 'warn' ? 'triangle' : 'sine';
      osc.frequency.value = freq;
      env.gain.setValueAtTime(0, t0 + at);
      env.gain.linearRampToValueAtTime(1, t0 + at + 0.015);
      env.gain.exponentialRampToValueAtTime(0.001, t0 + at + dur);
      osc.connect(env).connect(out);
      osc.start(t0 + at);
      osc.stop(t0 + at + dur + 0.05);
    }
    return true;
  } catch {
    return false;
  }
}

/** The tone a change of the core's state calls for, if any. */
export function sfxForState(now: string, was: string): SfxKind | null {
  if (now === was) return null;
  if (now === 'completed') return 'done';
  if (now === 'approval') return 'approval';
  if (now === 'error') return 'warn';
  if (now === 'listening' && was !== 'transcribing' && was !== 'speaking' && was !== 'thinking' && was !== 'tool' && was !== 'completed') return 'listen';
  return null;
}
