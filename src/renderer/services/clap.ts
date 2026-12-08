/**
 * Double clap: clap twice to start a voice conversation.
 *
 * While the setting is on and no conversation is running, the page listens to the chosen
 * microphone and looks only at how loud each instant is. Nothing is recorded, kept or sent: the
 * samples are read into a level and dropped. The privacy strip says so while it listens.
 */
import { openMic } from './audioDevices';

const KEY = 'jarvis-next:clap';
export const CLAP_EVENT = 'jarvis:clap-setting';

export function clapEnabled(): boolean {
  try {
    return window.localStorage.getItem(KEY) === 'on';
  } catch {
    return false;
  }
}

export function setClapEnabled(on: boolean): void {
  try {
    if (on) window.localStorage.setItem(KEY, 'on');
    else window.localStorage.removeItem(KEY);
  } catch {
    /* private storage: lasts for this window through the event */
  }
  window.dispatchEvent(new CustomEvent(CLAP_EVENT, { detail: on }));
}

/** Loudness that counts as a clap, how short it must be, and how far apart the two may be. */
export const CLAP = { loud: 0.45, quiet: 0.14, maxLengthMs: 140, minGapMs: 160, maxGapMs: 650, restMs: 1500 } as const;

/**
 * Feed it the peak level (0-1) of each short slice of sound with its time. It answers true on the
 * second of two short, sharp sounds that come 160-650 ms apart, each starting from quiet. Long
 * loud sound (speech, music) is not a clap: a burst must fall back to quiet within 140 ms.
 */
export class ClapDetector {
  private wasQuiet = true;
  private burstAt: number | null = null;
  private firstAt: number | null = null;
  private restUntil = 0;

  feed(level: number, at: number): boolean {
    if (at < this.restUntil) return false;
    if (this.firstAt !== null && at - this.firstAt > CLAP.maxGapMs && this.burstAt === null) this.firstAt = null;

    if (this.burstAt === null) {
      if (level >= CLAP.loud && this.wasQuiet) this.burstAt = at;
      this.wasQuiet = level <= CLAP.quiet ? true : level >= CLAP.loud ? false : this.wasQuiet;
      return false;
    }
    // Inside a burst: it must end soon, or it was not a clap.
    if (level > CLAP.quiet) {
      if (at - this.burstAt > CLAP.maxLengthMs) {
        this.burstAt = null;
        this.firstAt = null;
        this.wasQuiet = false;
      }
      return false;
    }
    const started = this.burstAt;
    this.burstAt = null;
    this.wasQuiet = true;
    if (this.firstAt !== null && started - this.firstAt >= CLAP.minGapMs && started - this.firstAt <= CLAP.maxGapMs) {
      this.firstAt = null;
      this.restUntil = at + CLAP.restMs;
      return true;
    }
    this.firstAt = started;
    return false;
  }
}

export type ClapListener = { stop: () => void };

/** Open the microphone and call `onClap` on a double clap. Rejects with the browser's error when the microphone cannot be opened. */
export async function listenForClaps(onClap: () => void): Promise<ClapListener> {
  const stream = await openMic();
  const context = new AudioContext();
  const analyser = context.createAnalyser();
  analyser.fftSize = 256;
  context.createMediaStreamSource(stream).connect(analyser);
  const data = new Uint8Array(analyser.fftSize);
  const detector = new ClapDetector();
  const timer = setInterval(() => {
    analyser.getByteTimeDomainData(data);
    let peak = 0;
    for (const v of data) peak = Math.max(peak, Math.abs(v - 128));
    if (detector.feed(peak / 128, performance.now())) onClap();
  }, 10);
  return {
    stop: () => {
      clearInterval(timer);
      for (const track of stream.getTracks()) track.stop();
      void context.close().catch(() => {});
    },
  };
}
