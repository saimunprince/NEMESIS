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

/** Loudness that counts as a clap, how short it must be, how far apart the two may be, and the rests after a double clap and after typing. */
export const CLAP = { loud: 0.45, quiet: 0.14, maxLengthMs: 140, minGapMs: 160, maxGapMs: 650, restMs: 1500, busyRestMs: 5000 } as const;

/**
 * Feed it the peak level (0-1) of each short slice of sound with its time. It answers true once
 * exactly two short, sharp sounds came 160-650 ms apart and no third one followed for 650 ms.
 * More of them in a row is someone typing or clicking, and a long loud sound is speech or music:
 * neither opens the microphone.
 * shortcut: two hard key presses with a pause around them still pass, compare the sound itself if that is seen.
 */
export class ClapDetector {
  private wasQuiet = true;
  private burstAt: number | null = null;
  private lastAt = 0;
  /** Sharp sounds in this run; 3 stands for "not a double clap". */
  private count = 0;
  private restUntil = 0;

  feed(level: number, at: number): boolean {
    if (at < this.restUntil) return false;

    if (this.burstAt === null) {
      if (this.count > 0 && at - this.lastAt > CLAP.maxGapMs) {
        const count = this.count;
        this.count = 0;
        if (count > 1) {
          this.restUntil = at + (count === 2 ? CLAP.restMs : CLAP.busyRestMs);
          return count === 2;
        }
      }
      if (level >= CLAP.loud && this.wasQuiet) this.burstAt = at;
      this.wasQuiet = level <= CLAP.quiet ? true : level >= CLAP.loud ? false : this.wasQuiet;
      return false;
    }
    // Inside a burst: it must end soon, or it was not a clap.
    if (level > CLAP.quiet) {
      if (at - this.burstAt > CLAP.maxLengthMs) {
        this.burstAt = null;
        this.count = 0;
        this.wasQuiet = false;
      }
      return false;
    }
    const started = this.burstAt;
    this.burstAt = null;
    this.wasQuiet = true;
    // Closer than two claps can be: the echo of the one before.
    if (this.count > 0 && started - this.lastAt < CLAP.minGapMs) return false;
    this.count = Math.min(3, this.count + 1);
    this.lastAt = started;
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
