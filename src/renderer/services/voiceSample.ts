import { openMic } from './audioDevices';
import { RATE } from './meetingCapture';
import { holdMic } from './micUse';

/**
 * One voice sample for People (features/people/VoiceEnrolDialog.tsx): the microphone from the
 * moment the person presses Record until they press Stop, as 16 kHz mono sound.
 *
 * The microphone is opened by `recordVoiceSample` and closed by `stop`, by `cancel`, when the
 * longest sample is reached or when the microphone itself goes away: never later. It is held under
 * the "voice sample" flag of the privacy strip (services/micUse.ts) for exactly that long. The
 * sound lives here only while it is being recorded: `stop` hands it over once and keeps nothing,
 * and nothing is played back, stored or sent from here.
 */

export const SAMPLE_RATE = RATE;
/** A sample shorter than this is not sent anywhere. */
export const MIN_SECS = 2;
/** The longest one sample runs; the microphone closes by itself then. */
export const MAX_SECS = 10;

export interface VoiceTake {
  /** Mono, -1..1, at SAMPLE_RATE. */
  samples: Float32Array;
  seconds: number;
}

export interface VoiceRecorder {
  /** Seconds of sound recorded so far. */
  seconds(): number;
  /** Stop now: the microphone closes, then the sound is handed over, once. */
  stop(): VoiceTake;
  /** Stop and throw the sound away. */
  cancel(): void;
}

/** The browser parts used (tests pass stand-ins). */
export interface SampleMedia {
  openMic(): Promise<MediaStream>;
  AudioContext: typeof AudioContext;
}

export interface RecordOptions {
  /**
   * The recording ended without `stop`: it reached the longest sample, or the microphone went
   * away. The microphone is already closed when this is called.
   */
  onAuto: (take: VoiceTake) => void;
  maxSecs?: number;
  /** Tests only. */
  media?: SampleMedia | null;
}

/** Why the microphone could not be used. */
export type MicProblem = 'unsupported' | 'blocked' | 'no-mic' | 'busy' | 'failed';

interface MicFault extends Error {
  kind: MicProblem;
}

const micFault = (kind: MicProblem): MicFault => Object.assign(new Error(`microphone ${kind}`), { kind });

/** A browser error (or one of ours) → one of our reasons. */
export function micProblemOf(err: unknown): MicProblem {
  const kind = (err as MicFault | null)?.kind;
  if (kind) return kind;
  const name = String((err as { name?: string } | null)?.name || '');
  if (name === 'NotAllowedError' || name === 'SecurityError') return 'blocked';
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'no-mic';
  if (name === 'NotReadableError' || name === 'AbortError') return 'busy';
  return 'failed';
}

function browserMedia(): SampleMedia | null {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia || typeof AudioContext === 'undefined') return null;
  // The microphone chosen in Settings, with the same clean-up as in a conversation.
  return { openMic: () => openMic(), AudioContext };
}

// The sound reaches the page in blocks through a tiny AudioWorklet (a blob: URL, as meeting notes use).
const WORKLET = `class VoiceSampleTap extends AudioWorkletProcessor {
  process(inputs) { const ch = inputs[0] && inputs[0][0]; if (ch && ch.length) this.port.postMessage(ch.slice(0)); return true; }
}
registerProcessor('voice-sample-tap', VoiceSampleTap);`;

async function tap(context: AudioContext, onBlock: (block: Float32Array) => void): Promise<AudioNode> {
  try {
    const url = URL.createObjectURL(new Blob([WORKLET], { type: 'application/javascript' }));
    try {
      await context.audioWorklet.addModule(url);
      // One channel in: a stereo microphone is mixed down to mono, not cut to its left side.
      const node = new AudioWorkletNode(context, 'voice-sample-tap', { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1, channelCountMode: 'explicit' });
      node.port.onmessage = (e: MessageEvent<Float32Array>) => onBlock(e.data);
      return node;
    } finally {
      URL.revokeObjectURL(url);
    }
  } catch {
    // Older engines: the deprecated processor still works.
    const proc = context.createScriptProcessor(4096, 1, 1);
    proc.onaudioprocess = (e) => onBlock(e.inputBuffer.getChannelData(0).slice(0));
    return proc;
  }
}

/**
 * Open the microphone and record until `stop`, `cancel` or `maxSecs`. Rejects when the microphone
 * cannot be used (see `micProblemOf`); nothing is left open then.
 */
export async function recordVoiceSample({ onAuto, maxSecs = MAX_SECS, media = browserMedia() }: RecordOptions): Promise<VoiceRecorder> {
  if (!media) throw micFault('unsupported');
  const held = await holdMic('voice-enrol', media.openMic);
  const limit = Math.round(maxSecs * SAMPLE_RATE);
  let context: AudioContext | null = null;
  let blocks: Float32Array[] = [];
  let length = 0;
  let open = true;
  let guard: ReturnType<typeof setTimeout> | null = null;

  const close = () => {
    open = false;
    if (guard !== null) clearTimeout(guard);
    guard = null;
    // The microphone first, then the audio graph that read it.
    held.release();
    void context?.close().catch(() => {});
  };

  /** Everything recorded, cut at the longest sample; nothing of it stays here. */
  const take = (): VoiceTake => {
    const samples = new Float32Array(Math.min(length, limit));
    let at = 0;
    for (const block of blocks) {
      if (at >= samples.length) break;
      const part = block.length > samples.length - at ? block.subarray(0, samples.length - at) : block;
      samples.set(part, at);
      at += part.length;
    }
    blocks = [];
    length = 0;
    return { samples, seconds: samples.length / SAMPLE_RATE };
  };

  const auto = () => {
    if (!open) return;
    close();
    onAuto(take());
  };

  try {
    context = new media.AudioContext({ sampleRate: SAMPLE_RATE });
    // The voice engine is told "16 kHz": a window that cannot record at that rate records nothing.
    if (Math.round(context.sampleRate) !== SAMPLE_RATE) throw micFault('unsupported');
    const node = await tap(context, (block) => {
      if (!open || !block.length) return;
      blocks.push(block);
      length += block.length;
      if (length >= limit) auto();
    });
    context.createMediaStreamSource(held.stream).connect(node);
    // Keep the graph running without playing anything back.
    const silent = context.createGain();
    silent.gain.value = 0;
    node.connect(silent);
    silent.connect(context.destination);
    if (context.state === 'suspended') void context.resume().catch(() => {});
  } catch (err) {
    close();
    throw err;
  }

  // Even if no sound ever arrives, the microphone does not stay open past the longest sample.
  guard = setTimeout(auto, (maxSecs + 1) * 1000);
  // Unplugged, or taken away by the system: what was recorded so far is handed over.
  for (const track of held.stream.getAudioTracks()) track.addEventListener('ended', auto);

  return {
    seconds: () => Math.min(length, limit) / SAMPLE_RATE,
    stop() {
      if (!open) return { samples: new Float32Array(0), seconds: 0 };
      close();
      return take();
    },
    cancel() {
      if (!open) return;
      close();
      blocks = [];
      length = 0;
    },
  };
}
