/**
 * Microphone handling for the SmallWebRTC transport.
 *
 * The transport's default media manager is built on daily-js, whose call object downloads code from
 * Daily's CDN at run time. This page loads nothing remote, so this small manager takes its place:
 * it captures the microphone with getUserMedia (echo cancellation on) and hands the track to the
 * peer connection. The bot's voice arrives as a remote track (see voiceSession.ts), not through here.
 *
 * The session starts without a microphone (typed chat needs none). Voice is switched on later with
 * `acquire()` + the `onTrack` hook, which swaps the track into the already-negotiated audio sender.
 */
import { AUDIO_EVENT, openMic, type AudioKind } from './audioDevices';

type Callbacks = {
  onMicUpdated?: (mic: MediaDeviceInfo | Record<string, never>) => void;
  onLocalAudioLevel?: (level: number) => void;
  onDeviceError?: (error: unknown) => void;
};

export class MicManager {
  private stream: MediaStream | null = null;
  private micEnabled = false;
  private callbacks: Callbacks = {};
  private levelTimer: ReturnType<typeof setInterval> | null = null;
  private audioContext: AudioContext | null = null;
  /** Bumped by release(), so a microphone still opening then is stopped, not kept. */
  private releases = 0;
  /** Latest input level, 0–1 (the core visual reads it every frame). */
  level = 0;
  /** Wired by the session to `sender.replaceTrack` once the peer connection exists. */
  onTrack: ((track: MediaStreamTrack | null) => Promise<void> | void) | null = null;

  // ── the part the transport calls ──────────────────────────────────────────

  setUserAudioCallback(): void {}

  setClientOptions(options: { callbacks?: Callbacks; enableMic?: boolean }): void {
    this.callbacks = options?.callbacks ?? {};
    this.micEnabled = options?.enableMic ?? false;
  }

  get supportsScreenShare(): boolean {
    return false;
  }

  get mediaSupport() {
    return { screenShare: false, video: false };
  }

  async initialize(): Promise<void> {}

  async connect(): Promise<void> {}

  async disconnect(): Promise<void> {
    this.release();
  }

  enableMic(enable: boolean): void {
    this.micEnabled = enable;
    for (const track of this.stream?.getAudioTracks() ?? []) track.enabled = enable;
  }

  enableCam(): void {}

  enableScreenShare(): void {}

  get isMicEnabled(): boolean {
    return this.micEnabled && Boolean(this.stream);
  }

  get isCamEnabled(): boolean {
    return false;
  }

  get isSharingScreen(): boolean {
    return false;
  }

  tracks() {
    const audio = this.stream?.getAudioTracks()[0];
    return { local: audio ? { audio } : {} };
  }

  async getAllMics(): Promise<MediaDeviceInfo[]> {
    return this.devices('audioinput');
  }

  async getAllCams(): Promise<MediaDeviceInfo[]> {
    return [];
  }

  async getAllSpeakers(): Promise<MediaDeviceInfo[]> {
    return this.devices('audiooutput');
  }

  async updateMic(): Promise<void> {}

  updateCam(): void {}

  updateSpeaker(): void {}

  get selectedMic(): Record<string, never> {
    return {};
  }

  get selectedCam(): Record<string, never> {
    return {};
  }

  get selectedSpeaker(): Record<string, never> {
    return {};
  }

  // ── the part the session calls ────────────────────────────────────────────

  /** Ask for the microphone and put it on the call. Throws the browser's error (NotAllowedError, …). */
  async acquire(): Promise<void> {
    if (!this.stream) {
      const releases = this.releases;
      const stream = await openMic();
      // Let go while it was opening (voice off, the call ended): stopped, never put on the call.
      if (releases !== this.releases) {
        for (const track of stream.getTracks()) track.stop();
        return;
      }
      this.stream = stream;
      this.watchLevel(this.stream);
      window.addEventListener(AUDIO_EVENT, this.onDeviceChoice);
    }
    this.enableMic(true);
    await this.onTrack?.(this.stream.getAudioTracks()[0] ?? null);
  }

  /**
   * Put a microphone that is not this PC's on the call: the phone's, during a Jarvis Remote call
   * (services/remote/remoteLink.ts). It is let go like any other when the voice is switched off.
   */
  async adopt(stream: MediaStream): Promise<void> {
    if (this.stream && this.stream !== stream) this.release();
    this.stream = stream;
    this.watchLevel(stream);
    this.enableMic(true);
    await this.onTrack?.(stream.getAudioTracks()[0] ?? null);
  }

  /** Settings picked another microphone while this one is open: swap the track in place. */
  private onDeviceChoice = (event: Event): void => {
    if ((event as CustomEvent<{ kind: AudioKind }>).detail?.kind !== 'mic' || !this.stream) return;
    void this.swap();
  };

  private async swap(): Promise<void> {
    const old = this.stream;
    let next: MediaStream;
    try {
      next = await openMic();
    } catch (err) {
      this.callbacks.onDeviceError?.(err);
      return;
    }
    if (this.stream !== old || !old) {
      for (const track of next.getTracks()) track.stop();
      return;
    }
    if (this.levelTimer) clearInterval(this.levelTimer);
    this.levelTimer = null;
    this.audioContext?.close().catch(() => {});
    this.audioContext = null;
    this.stream = next;
    for (const track of next.getAudioTracks()) track.enabled = this.micEnabled;
    this.watchLevel(next);
    await this.onTrack?.(next.getAudioTracks()[0] ?? null);
    for (const track of old.getTracks()) track.stop();
  }

  /** Take the microphone off the call and stop it (the system's "mic in use" light goes out). */
  release(): void {
    this.releases += 1;
    window.removeEventListener(AUDIO_EVENT, this.onDeviceChoice);
    if (this.levelTimer) clearInterval(this.levelTimer);
    this.levelTimer = null;
    this.audioContext?.close().catch(() => {});
    this.audioContext = null;
    this.level = 0;
    const stream = this.stream;
    this.stream = null;
    this.micEnabled = false;
    if (stream) {
      for (const track of stream.getTracks()) track.stop();
      Promise.resolve(this.onTrack?.(null)).catch(() => {});
    }
  }

  private async devices(kind: MediaDeviceKind): Promise<MediaDeviceInfo[]> {
    try {
      return (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === kind);
    } catch {
      return [];
    }
  }

  /** A rough input level (0–1) ten times a second, for the voice indicator. */
  private watchLevel(stream: MediaStream): void {
    const report = (value: number) => {
      this.level = value;
      this.callbacks.onLocalAudioLevel?.(value);
    };
    if (typeof AudioContext === 'undefined') return;
    try {
      const context = new AudioContext();
      const analyser = context.createAnalyser();
      analyser.fftSize = 512;
      context.createMediaStreamSource(stream).connect(analyser);
      const data = new Uint8Array(analyser.fftSize);
      this.audioContext = context;
      this.levelTimer = setInterval(() => {
        analyser.getByteTimeDomainData(data);
        let peak = 0;
        for (const v of data) peak = Math.max(peak, Math.abs(v - 128));
        report(this.micEnabled ? peak / 128 : 0);
      }, 100);
    } catch {
      /* the level is decoration only */
    }
  }
}
