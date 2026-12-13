/**
 * Meeting notes (B7): the sound of a meeting, captured only after the user pressed Start.
 *
 *   your voice   the microphone (getUserMedia, echo cancellation on)
 *   the others   the PC's own sound (getDisplayMedia; main lets exactly one Windows loopback capture
 *                through right after Start — meeting-notes.js displayMedia). The screen track the API
 *                insists on is stopped at once; no picture is kept.
 *
 * Both are mixed into one 16 kHz mono stream and cut into pieces (`PieceCutter`): at a short pause
 * after MIN_PIECE_SECS, or at MAX_PIECE_SECS at the latest. Each piece goes to main as base64 PCM16.
 */

export const RATE = 16000;
export const MIN_PIECE_SECS = 8;
export const MAX_PIECE_SECS = 18;
export const PAUSE_SECS = 0.4;
/** RMS below this (on -1..1 samples) counts as a pause. */
export const PAUSE_RMS = 0.01;

/** Cuts a running stream of samples into pieces at natural pauses. Pure. */
export class PieceCutter {
  private buf: Float32Array[] = [];
  private length = 0;
  private quiet = 0;

  constructor(
    private readonly onPiece: (samples: Float32Array) => void,
    private readonly rate = RATE,
  ) {}

  push(block: Float32Array): void {
    if (!block.length) return;
    this.buf.push(block);
    this.length += block.length;
    let sum = 0;
    for (let i = 0; i < block.length; i += 1) sum += block[i] * block[i];
    const rms = Math.sqrt(sum / block.length);
    this.quiet = rms < PAUSE_RMS ? this.quiet + block.length : 0;
    const secs = this.length / this.rate;
    if (secs >= MAX_PIECE_SECS || (secs >= MIN_PIECE_SECS && this.quiet >= PAUSE_SECS * this.rate)) this.flush();
  }

  /** Whatever is held goes out now (Stop). */
  flush(): void {
    if (!this.length) return;
    const out = new Float32Array(this.length);
    let at = 0;
    for (const b of this.buf) {
      out.set(b, at);
      at += b.length;
    }
    this.buf = [];
    this.length = 0;
    this.quiet = 0;
    this.onPiece(out);
  }

  get seconds(): number {
    return this.length / this.rate;
  }
}

/** -1..1 floats -> little-endian PCM16 -> base64. */
export function pcm16Base64(samples: Float32Array): string {
  const bytes = new Uint8Array(samples.length * 2);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < samples.length; i += 1) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(i * 2, Math.round(s < 0 ? s * 0x8000 : s * 0x7fff), true);
  }
  let bin = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) bin += String.fromCharCode(...bytes.subarray(i, i + step));
  return btoa(bin);
}

export interface CaptureMedia {
  getUserMedia(c: MediaStreamConstraints): Promise<MediaStream>;
  getDisplayMedia(c: DisplayMediaStreamOptions): Promise<MediaStream>;
  /** Optional: lets the PC's sound be found as a named input (Linux). */
  enumerateDevices?(): Promise<MediaDeviceInfo[]>;
  AudioContext: typeof AudioContext;
}

export interface MeetingCapture {
  /** The PC's sound is in the recording (false = microphone only). */
  readonly system: boolean;
  /** Stop everything; the last held piece is handed out first. */
  stop(): void;
}

function browserMedia(): CaptureMedia | null {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia || typeof AudioContext === 'undefined') return null;
  return {
    getUserMedia: (c) => navigator.mediaDevices.getUserMedia(c),
    getDisplayMedia: (c) => navigator.mediaDevices.getDisplayMedia(c),
    // Only Linux has the named source; elsewhere a failed capture should not wait for one.
    ...(/linux/i.test(navigator.userAgent) ? { enumerateDevices: () => navigator.mediaDevices.enumerateDevices() } : {}),
    AudioContext,
  };
}

// The sound reaches the page in blocks through a tiny AudioWorklet (blob: URL; the app's CSP allows it).
const WORKLET = `class MeetingTap extends AudioWorkletProcessor {
  process(inputs) { const ch = inputs[0] && inputs[0][0]; if (ch && ch.length) this.port.postMessage(ch.slice(0)); return true; }
}
registerProcessor('meeting-tap', MeetingTap);`;

/** The input that carries the PC's sound on Linux (electron/services/linux-system-sound.js SOURCE_LABEL). */
export const SYSTEM_SOURCE_LABEL = 'Jarvis system sound';

/**
 * Linux: the main process publishes the PC's sound as an input with a fixed name while a meeting
 * is recorded. It can take a moment to appear, so the list is read a few times. null = not there.
 */
async function openSystemSource(media: CaptureMedia, tries = 6, waitMs = 250): Promise<MediaStream | null> {
  if (!media.enumerateDevices) return null;
  for (let i = 0; i < tries; i += 1) {
    try {
      const found = (await media.enumerateDevices()).find((d) => d.kind === 'audioinput' && d.label.includes(SYSTEM_SOURCE_LABEL));
      if (found) {
        // The sound as it is: the microphone's clean-up filters would thin out music and far voices.
        return await media.getUserMedia({ audio: { deviceId: { exact: found.deviceId }, echoCancellation: false, noiseSuppression: false, autoGainControl: false }, video: false });
      }
    } catch {
      return null;
    }
    if (i + 1 < tries) await new Promise((r) => setTimeout(r, waitMs));
  }
  return null;
}

/**
 * Open the microphone (required) and the PC's sound (best effort), mixed, cut into pieces.
 * Rejects with Error('mic') when the microphone cannot be opened.
 */
export async function openMeetingCapture({
  onPiece,
  onEnded,
  media = browserMedia(),
}: {
  onPiece: (samples: Float32Array) => void;
  onEnded?: (why: 'mic') => void;
  media?: CaptureMedia | null;
}): Promise<MeetingCapture> {
  if (!media) throw new Error('mic');
  let mic: MediaStream;
  try {
    mic = await media.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 }, video: false });
  } catch {
    throw new Error('mic');
  }
  let screen: MediaStream | null = null;
  try {
    screen = await media.getDisplayMedia({ video: true, audio: true });
    // Only the sound is wanted: the picture track is stopped at once.
    for (const track of screen.getVideoTracks()) track.stop();
    if (!screen.getAudioTracks().length) screen = null;
  } catch {
    screen = null;
  }
  if (!screen) screen = await openSystemSource(media);

  const context = new media.AudioContext({ sampleRate: RATE });
  const cutter = new PieceCutter(onPiece);
  const mix = context.createGain();
  context.createMediaStreamSource(mic).connect(mix);
  if (screen) context.createMediaStreamSource(screen).connect(mix);
  const silent = context.createGain();
  silent.gain.value = 0;
  let node: AudioNode | null = null;
  try {
    const url = URL.createObjectURL(new Blob([WORKLET], { type: 'application/javascript' }));
    try {
      await context.audioWorklet.addModule(url);
      const tap = new AudioWorkletNode(context, 'meeting-tap');
      tap.port.onmessage = (e: MessageEvent<Float32Array>) => cutter.push(e.data);
      node = tap;
    } finally {
      URL.revokeObjectURL(url);
    }
  } catch {
    node = null;
  }
  if (!node) {
    // Older engines: the deprecated processor still works.
    const proc = context.createScriptProcessor(4096, 1, 1);
    proc.onaudioprocess = (e) => cutter.push(e.inputBuffer.getChannelData(0).slice(0));
    node = proc;
  }
  mix.connect(node);
  // Keep the graph running without playing anything back.
  node.connect(silent);
  silent.connect(context.destination);

  let stopped = false;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    cutter.flush();
    for (const track of [...mic.getTracks(), ...(screen ? screen.getTracks() : [])]) track.stop();
    void context.close().catch(() => {});
  };
  for (const track of mic.getAudioTracks()) {
    track.addEventListener('ended', () => {
      if (!stopped) {
        stop();
        onEnded?.('mic');
      }
    });
  }
  return { system: Boolean(screen), stop };
}
