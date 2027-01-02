/**
 * Which microphone Jarvis hears and which speaker it talks through.
 *
 * The choice is kept in this page's local storage ('' = the system default). The microphone manager
 * reads it when it opens the microphone and swaps the track when it changes; the hidden <audio>
 * element that plays Jarvis's voice follows the speaker choice. A chosen device that is unplugged
 * falls back to the system default.
 */
export type AudioKind = 'mic' | 'speaker';

const KEYS: Record<AudioKind, string> = { mic: 'jarvis-next:mic', speaker: 'jarvis-next:speaker' };
export const AUDIO_EVENT = 'jarvis:audio-devices';

export function chosenDevice(kind: AudioKind): string {
  try {
    return window.localStorage.getItem(KEYS[kind]) || '';
  } catch {
    return '';
  }
}

export function chooseDevice(kind: AudioKind, id: string): void {
  try {
    if (id) window.localStorage.setItem(KEYS[kind], id);
    else window.localStorage.removeItem(KEYS[kind]);
  } catch {
    /* private storage: the choice lasts for this window only through the event */
  }
  window.dispatchEvent(new CustomEvent(AUDIO_EVENT, { detail: { kind, id } }));
}

/** getUserMedia audio constraints for the chosen microphone ('' = system default). */
export function micConstraints(id: string = chosenDevice('mic')): MediaTrackConstraints {
  const base: MediaTrackConstraints = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
  return id ? { ...base, deviceId: { exact: id } } : base;
}

/** Open the chosen microphone; if it is gone, open the system default instead. `over` replaces single constraints. */
export async function openMic(id: string = chosenDevice('mic'), over: MediaTrackConstraints = {}): Promise<MediaStream> {
  if (!navigator.mediaDevices?.getUserMedia) throw Object.assign(new Error('No microphone access in this window.'), { name: 'NotFoundError' });
  try {
    return await navigator.mediaDevices.getUserMedia({ audio: { ...micConstraints(id), ...over }, video: false });
  } catch (err) {
    const name = (err as { name?: string } | null)?.name;
    if (id && (name === 'OverconstrainedError' || name === 'NotFoundError')) return navigator.mediaDevices.getUserMedia({ audio: { ...micConstraints(''), ...over }, video: false });
    throw err;
  }
}

export interface DeviceOption {
  id: string;
  label: string;
}

/** The real devices of one kind, as the browser lists them (labels are empty until the microphone was allowed once). */
export async function listDevices(kind: AudioKind): Promise<DeviceOption[]> {
  if (!navigator.mediaDevices?.enumerateDevices) return [];
  const want = kind === 'mic' ? 'audioinput' : 'audiooutput';
  const all = await navigator.mediaDevices.enumerateDevices();
  return all
    .filter((d) => d.kind === want && d.deviceId && d.deviceId !== 'default' && d.deviceId !== 'communications')
    .map((d) => ({ id: d.deviceId, label: d.label }));
}

type SinkElement = HTMLMediaElement & { setSinkId?: (id: string) => Promise<void> };

/** Send an element's sound to the chosen speaker. False when this window cannot choose a speaker. */
export async function applySpeaker(el: HTMLMediaElement, id: string = chosenDevice('speaker')): Promise<boolean> {
  const sink = el as SinkElement;
  if (typeof sink.setSinkId !== 'function') return false;
  try {
    await sink.setSinkId(id);
    return true;
  } catch {
    if (id) await sink.setSinkId('').catch(() => {});
    return false;
  }
}

const following = new WeakSet<HTMLMediaElement>();

/** Keep an element on the chosen speaker, now and whenever the choice changes. */
export function followSpeaker(el: HTMLMediaElement): void {
  void applySpeaker(el);
  if (following.has(el)) return;
  following.add(el);
  window.addEventListener(AUDIO_EVENT, (e) => {
    if ((e as CustomEvent<{ kind: AudioKind }>).detail?.kind === 'speaker' && el.isConnected) void applySpeaker(el);
  });
}

/** A one-second test tone on the chosen speaker. Resolves false when it could not be routed there. */
export async function testSpeaker(id: string = chosenDevice('speaker')): Promise<boolean> {
  const ctx = new AudioContext();
  const dest = ctx.createMediaStreamDestination();
  const gain = ctx.createGain();
  gain.gain.setValueAtTime(0.0001, ctx.currentTime);
  gain.gain.exponentialRampToValueAtTime(0.12, ctx.currentTime + 0.05);
  gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 1);
  gain.connect(dest);
  for (const [freq, at] of [[523.25, 0], [659.25, 0.3], [783.99, 0.6]] as const) {
    const osc = ctx.createOscillator();
    osc.frequency.value = freq;
    osc.connect(gain);
    osc.start(ctx.currentTime + at);
    osc.stop(ctx.currentTime + at + 0.35);
  }
  const audio = new Audio();
  audio.srcObject = dest.stream;
  const routed = id ? await applySpeaker(audio, id) : true;
  await audio.play().catch(() => {});
  setTimeout(() => {
    audio.srcObject = null;
    void ctx.close().catch(() => {});
  }, 1200);
  return routed;
}
