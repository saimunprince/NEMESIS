/**
 * Jarvis Remote, the PC's side: the phone page (phone/app.js) calls, this answers.
 *
 * The phone offers a WebRTC call on the account's private channel. This PC answers it, hands the
 * phone's microphone to the voice session as if it were this PC's microphone, and sends Jarvis's
 * voice back. While the call lasts the phone is told what Jarvis is doing. The phone can also
 * pick the character and the conversation, and show Jarvis a photo.
 *
 * Messages (the names the phone page uses):
 *   in   earbud-offer   { callId, sdp, target, iceServers }
 *        earbud-ice     { callId, from: 'phone', candidates: [{ candidate, sdpMid, sdpMLineIndex }] }
 *        earbud-hangup  { callId, from: 'phone' }
 *        settings-set   { target, characterId }
 *        session-set    { target, action: 'new' } | { target, action: 'open', sessionId }
 *   out  earbud-answer  { callId, sdp }
 *        earbud-ice     { callId, from: 'desktop', candidates }
 *        earbud-state   { callId, phase, name, heard, activity }
 *        earbud-hangup  { callId, from: 'desktop', reason }
 *   photo data channel "jarvis-photo": { t: 'photo', id, size } · bytes… · { t: 'end', id } → { t: 'ack', id, ok, reason }
 *
 * Who may call (S03 / S04, docs/DEVICE_PROTOCOL.md): only a phone enrolled on this PC. Every
 * message from the phone arrives as a signed request that the main process checks first
 * (devices:verify); `handle` is given the checked device and its permissions. A message without
 * one (a phone page from before 19 Dec 2026) starts nothing: an offer from it is answered with a
 * hang-up whose reason is `not_enrolled`. A call is refused while Jarvis is locked. Everything
 * that arrives is checked for shape and size before it is used. This file has no page code in it:
 * the peer connection, the voice session and the channel are handed in, so it runs in tests as it
 * runs in the app.
 */

export const EVENT = {
  offer: 'earbud-offer',
  answer: 'earbud-answer',
  ice: 'earbud-ice',
  hangup: 'earbud-hangup',
  state: 'earbud-state',
  settings: 'settings-set',
  session: 'session-set',
} as const;

export const PHOTO_CHANNEL = 'jarvis-photo';
export const PHOTO_MAX_BYTES = 3 * 1024 * 1024;
/** A photo that stops arriving is given up after this long. */
export const PHOTO_TIMEOUT_MS = 30_000;
const MAX_SDP = 200_000;
const ID = /^[A-Za-z0-9_-]{1,80}$/;

export type Phase = 'connecting' | 'listening' | 'thinking' | 'speaking' | 'working' | 'idle';
export type EndReason = 'locked' | 'network' | 'timeout' | 'replaced' | 'ended' | 'no_beta' | 'hangup' | 'revoked' | 'not_permitted' | 'not_enrolled';

/** The phone a message came from, as the main process checked it (devices:verify). */
export interface DeviceInfo {
  id: string;
  permissions: readonly string[];
}

/** What an old phone page (no device key) is told when it tries to call. */
export const NOT_ENROLLED_MESSAGE = 'This phone must be linked to your PC again. Reload this page and tap "Link this phone", then confirm the code on your PC.';

export interface PeerLike {
  ontrack: ((event: { track: MediaStreamTrack; streams: readonly MediaStream[] }) => void) | null;
  onicecandidate: ((event: { candidate: { candidate: string; sdpMid: string | null; sdpMLineIndex: number | null } | null }) => void) | null;
  onconnectionstatechange: (() => void) | null;
  ondatachannel: ((event: { channel: DataChannelLike }) => void) | null;
  connectionState: string;
  setRemoteDescription(desc: { type: 'offer'; sdp: string }): Promise<void>;
  createAnswer(): Promise<{ sdp?: string }>;
  setLocalDescription(desc: { type: 'answer'; sdp?: string }): Promise<void>;
  addIceCandidate(candidate: unknown): Promise<void>;
  getTransceivers(): {
    receiver: { track: { kind: string }; jitterBufferTarget?: number | null };
    direction: string;
    sender: {
      replaceTrack(track: MediaStreamTrack | null): Promise<void>;
      getParameters?: () => { encodings?: { maxBitrate?: number; priority?: string; networkPriority?: string }[] };
      setParameters?: (params: unknown) => Promise<void>;
    };
  }[];
  close(): void;
}

export interface DataChannelLike {
  label: string;
  binaryType: string;
  onmessage: ((event: { data: unknown }) => void) | null;
  send(data: string): void;
}

export interface LinkDeps {
  /** This PC's id on the channel (the phone's `target`). */
  deviceId: string;
  send: (event: string, payload: unknown) => boolean;
  createPeer: (config: { iceServers: RTCIceServer[]; bundlePolicy: 'max-bundle' }) => PeerLike;
  /** Jarvis is locked (Face Lock): no call is taken. */
  locked: () => boolean;
  /** Start the voice session with the phone's microphone. False when it could not start. */
  startVoice: (microphone: MediaStream) => Promise<boolean>;
  stopVoice: () => void;
  /** Jarvis's voice as it arrives from the engine, or null before it has. */
  voiceTrack: () => MediaStreamTrack | null;
  /** While a phone call is on, Jarvis's voice plays on the phone and not on this PC. */
  quietHere: (quiet: boolean) => void;
  setCharacter: (id: string) => void;
  newChat: () => void;
  openChat: (id: string) => void;
  /** Show Jarvis a photo from the phone. */
  photo: (bytes: Uint8Array) => Promise<{ ok: true } | { ok: false; reason: 'busy' | 'bad_image' | 'too_large' }>;
  makeStream?: (track: MediaStreamTrack) => MediaStream;
  timers?: { setTimeout: (run: () => void, ms: number) => unknown; clearTimeout: (id: unknown) => void };
}

/** Speech both ways at this many bits a second (the browser's own choice is about half). */
export const VOICE_BITRATE = 64_000;

/**
 * The voice line's settings in a call description: a fuller sound (64 kbit/s), repair data for
 * lost packets (in-band FEC, which matters on mobile data), and no gaps cut out of quiet moments
 * (DTX off: it clips the first sound of a word). What one side writes here is what the OTHER side
 * sends, so the phone page does the same to its offer.
 */
export function tuneVoice(sdp: string): string {
  const opus = /a=rtpmap:(\d+) opus\/48000[^\r\n]*/i.exec(sdp);
  if (!opus) return sdp;
  const pt = opus[1];
  const want: Record<string, string> = { maxaveragebitrate: String(VOICE_BITRATE), useinbandfec: '1', usedtx: '0', stereo: '0' };
  const line = new RegExp(`a=fmtp:${pt} ([^\\r\\n]*)`);
  const found = line.exec(sdp);
  if (!found) return sdp.replace(opus[0], `${opus[0]}\r\na=fmtp:${pt} ${Object.entries(want).map(([k, v]) => `${k}=${v}`).join(';')}`);
  const have = new Map(found[1].split(';').map((part) => part.trim()).filter(Boolean).map((part) => part.split('=') as [string, string]));
  for (const [k, v] of Object.entries(want)) have.set(k, v);
  return sdp.replace(found[0], `a=fmtp:${pt} ${[...have].map(([k, v]) => (v === undefined ? k : `${k}=${v}`)).join(';')}`);
}

const text = (v: unknown, max: number): string => (typeof v === 'string' && v.length <= max ? v : '');

/** Only STUN and TURN servers, a few of them, with short fields: the list comes from the phone. */
export function cleanIceServers(raw: unknown): RTCIceServer[] {
  if (!Array.isArray(raw)) return [];
  const out: RTCIceServer[] = [];
  for (const entry of raw.slice(0, 8)) {
    if (!entry || typeof entry !== 'object') continue;
    const e = entry as { urls?: unknown; username?: unknown; credential?: unknown };
    const urls = (Array.isArray(e.urls) ? e.urls : [e.urls]).filter((u): u is string => typeof u === 'string' && u.length <= 300 && /^(stun|stuns|turn|turns):/i.test(u)).slice(0, 6);
    if (!urls.length) continue;
    const server: RTCIceServer = { urls };
    if (typeof e.username === 'string' && e.username.length <= 300) server.username = e.username;
    if (typeof e.credential === 'string' && e.credential.length <= 600) server.credential = e.credential;
    out.push(server);
  }
  return out;
}

interface Call {
  id: string;
  /** The enrolled phone this call belongs to, and what it may do. */
  device: string;
  permissions: readonly string[];
  peer: PeerLike;
  /** Candidates that arrived before the offer was set. */
  early: unknown[];
  ready: boolean;
  outgoing: { candidate: string; sdpMid: string | null; sdpMLineIndex: number | null }[];
  flush: unknown;
  voiceStarted: boolean;
  lastState: string;
}

export class RemoteLink {
  private call: Call | null = null;
  private photo: { id: string; size: number; parts: Uint8Array[]; got: number; timer: unknown } | null = null;
  private photoBusy = false;
  private readonly timers: NonNullable<LinkDeps['timers']>;

  constructor(private readonly deps: LinkDeps) {
    this.timers = deps.timers ?? { setTimeout: (run, ms) => setTimeout(run, ms), clearTimeout: (id) => clearTimeout(id as ReturnType<typeof setTimeout>) };
  }

  get inCall(): boolean {
    return this.call !== null;
  }

  get callId(): string | null {
    return this.call?.id ?? null;
  }

  /**
   * One message from the channel. `device`: the enrolled phone it came from, after the main
   * process checked its signature, counter, time, session and permission. Without it the message
   * is not acted on. Anything not understood is ignored.
   */
  async handle(event: string, payload: unknown, device?: DeviceInfo): Promise<void> {
    if (!payload || typeof payload !== 'object') return;
    const p = payload as Record<string, unknown>;
    if (!device) {
      // A phone page from before trusted devices: it is told to link again, and nothing starts.
      const callId = text(p.callId, 80);
      if (event === EVENT.offer && ID.test(callId) && p.target === this.deps.deviceId) {
        this.deps.send(EVENT.hangup, { callId, from: 'desktop', reason: 'not_enrolled', message: NOT_ENROLLED_MESSAGE });
      }
      return;
    }
    const may = (permission: string) => device.permissions.includes(permission);
    if (event === EVENT.offer) return may('talk') ? this.onOffer(p, device) : undefined;
    // Candidates and hang-ups only from the phone the call belongs to.
    if (event === EVENT.ice) return this.call && this.call.device === device.id ? this.onIce(p) : undefined;
    if (event === EVENT.hangup) {
      if (this.call && this.call.device === device.id && p.callId === this.call.id && p.from === 'phone') this.end('hangup', false);
      return;
    }
    if (p.target !== this.deps.deviceId) return;
    if (event === EVENT.settings) {
      const id = text(p.characterId, 80);
      // Not in the middle of a call: the voice would change under the speaker.
      if (may('settings') && id && ID.test(id) && !this.call) this.deps.setCharacter(id);
      return;
    }
    if (event === EVENT.session && !this.call && may('talk')) {
      if (p.action === 'new') this.deps.newChat();
      else if (p.action === 'open' && ID.test(text(p.sessionId, 80))) this.deps.openChat(String(p.sessionId));
    }
  }

  /** The device was revoked on this PC: its call ends now. */
  revoked(deviceId: string): void {
    if (this.call?.device === deviceId) this.end('revoked', true);
  }

  /** The device's permissions changed on this PC: without `talk` its call ends. */
  permissionsChanged(deviceId: string, permissions: readonly string[]): void {
    const call = this.call;
    if (!call || call.device !== deviceId) return;
    call.permissions = [...permissions];
    if (!permissions.includes('talk')) this.end('not_permitted', true);
  }

  private async onOffer(p: Record<string, unknown>, device: DeviceInfo): Promise<void> {
    const callId = text(p.callId, 80);
    const sdp = text(p.sdp, MAX_SDP);
    if (!ID.test(callId) || !sdp || p.target !== this.deps.deviceId) return;
    if (this.deps.locked()) {
      this.deps.send(EVENT.hangup, { callId, from: 'desktop', reason: 'locked' });
      return;
    }
    // A second phone (or the same one again) takes the call over.
    if (this.call) this.end('replaced', true);

    const peer = this.deps.createPeer({ iceServers: cleanIceServers(p.iceServers), bundlePolicy: 'max-bundle' });
    const call: Call = { id: callId, device: device.id, permissions: [...device.permissions], peer, early: [], ready: false, outgoing: [], flush: null, voiceStarted: false, lastState: '' };
    this.call = call;
    const live = () => this.call === call;

    peer.ontrack = (event) => {
      if (!live() || event.track.kind !== 'audio' || call.voiceStarted) return;
      call.voiceStarted = true;
      const microphone = event.streams[0] ?? (this.deps.makeStream ?? ((track) => new MediaStream([track])))(event.track);
      void this.deps
        .startVoice(microphone)
        .then((ok) => {
          if (!live()) return;
          if (!ok) return this.end('no_beta', true);
          this.deps.quietHere(true);
          void this.setVoiceTrack(this.deps.voiceTrack());
        })
        .catch(() => live() && this.end('no_beta', true));
    };
    peer.onicecandidate = (event) => {
      if (!live() || !event.candidate) return;
      call.outgoing.push({ candidate: event.candidate.candidate, sdpMid: event.candidate.sdpMid, sdpMLineIndex: event.candidate.sdpMLineIndex });
      if (call.flush != null) this.timers.clearTimeout(call.flush);
      call.flush = this.timers.setTimeout(() => {
        call.flush = null;
        if (live() && call.outgoing.length) this.deps.send(EVENT.ice, { callId: call.id, from: 'desktop', candidates: call.outgoing.splice(0, 50) });
      }, 150);
    };
    peer.onconnectionstatechange = () => {
      if (live() && (peer.connectionState === 'failed' || peer.connectionState === 'closed')) this.end('network', true);
    };
    peer.ondatachannel = (event) => {
      if (!live() || event.channel.label !== PHOTO_CHANNEL) return;
      event.channel.binaryType = 'arraybuffer';
      event.channel.onmessage = (message) => void this.onPhoto(event.channel, message.data, call);
    };

    try {
      await peer.setRemoteDescription({ type: 'offer', sdp });
      if (!live()) return;
      // The phone's audio line carries Jarvis's voice back on the same line.
      for (const line of peer.getTransceivers()) {
        if (line.receiver.track.kind !== 'audio') continue;
        line.direction = 'sendrecv';
        // The words go on to the engine, which waits for the end of a sentence anyway: a short
        // buffer here keeps the delay down.
        try {
          line.receiver.jitterBufferTarget = 40;
        } catch {
          /* an older browser: its own buffer is used */
        }
      }
      call.ready = true;
      for (const candidate of call.early.splice(0)) await peer.addIceCandidate(candidate).catch(() => undefined);
      const answer = await peer.createAnswer();
      if (!live()) return;
      const sdpOut = answer.sdp ? tuneVoice(answer.sdp) : answer.sdp;
      await peer.setLocalDescription({ type: 'answer', sdp: sdpOut });
      if (!live()) return;
      this.deps.send(EVENT.answer, { callId, sdp: sdpOut });
      this.say('connecting');
    } catch {
      if (live()) this.end('network', true);
    }
  }

  private async onIce(p: Record<string, unknown>): Promise<void> {
    const call = this.call;
    if (!call || p.callId !== call.id || p.from !== 'phone' || !Array.isArray(p.candidates)) return;
    for (const candidate of p.candidates.slice(0, 50)) {
      if (!candidate || typeof candidate !== 'object' || text((candidate as { candidate?: unknown }).candidate, 2000) === '') continue;
      if (!call.ready) call.early.push(candidate);
      else await call.peer.addIceCandidate(candidate).catch(() => undefined);
    }
  }

  /** Jarvis's voice arrived (or changed, or went): put it on the line to the phone. */
  async setVoiceTrack(track: MediaStreamTrack | null): Promise<void> {
    const call = this.call;
    if (!call) return;
    for (const line of call.peer.getTransceivers()) {
      if (line.receiver.track.kind !== 'audio') continue;
      await line.sender.replaceTrack(track).catch(() => undefined);
      // Jarvis's voice to the phone: the same fuller sound, sent ahead of anything else on the line.
      try {
        const params = line.sender.getParameters?.();
        if (params?.encodings?.length && params.encodings[0].maxBitrate !== VOICE_BITRATE) {
          params.encodings[0].maxBitrate = VOICE_BITRATE;
          params.encodings[0].priority = 'high';
          params.encodings[0].networkPriority = 'high';
          await line.sender.setParameters?.(params);
        }
      } catch {
        /* the browser's own settings stay */
      }
    }
  }

  /** Tell the phone what Jarvis is doing. The same thing twice is said once. */
  say(phase: Phase, more: { name?: string; heard?: string; activity?: string } = {}): void {
    const call = this.call;
    if (!call) return;
    const body = { callId: call.id, phase, name: (more.name || '').slice(0, 60), heard: (more.heard || '').slice(0, 300), activity: (more.activity || '').slice(0, 200) };
    const key = JSON.stringify(body);
    if (key === call.lastState) return;
    call.lastState = key;
    this.deps.send(EVENT.state, body);
  }

  /** End the call. `tell`: the phone does not know yet. */
  end(reason: EndReason, tell = true): void {
    const call = this.call;
    if (!call) return;
    this.call = null;
    if (call.flush != null) this.timers.clearTimeout(call.flush);
    this.dropPhoto();
    if (tell) this.deps.send(EVENT.hangup, { callId: call.id, from: 'desktop', reason });
    call.peer.ontrack = call.peer.onicecandidate = call.peer.onconnectionstatechange = call.peer.ondatachannel = null;
    try {
      call.peer.close();
    } catch {
      /* already closed */
    }
    if (call.voiceStarted) this.deps.stopVoice();
    this.deps.quietHere(false);
  }

  // ── a photo from the phone ────────────────────────────────────────────────────────────────

  private dropPhoto(): void {
    if (this.photo?.timer != null) this.timers.clearTimeout(this.photo.timer);
    this.photo = null;
  }

  private async onPhoto(channel: DataChannelLike, data: unknown, call: Call): Promise<void> {
    const ack = (id: string, ok: boolean, reason?: string) => {
      try {
        channel.send(JSON.stringify(ok ? { t: 'ack', id, ok: true } : { t: 'ack', id, ok: false, reason }));
      } catch {
        /* the line closed */
      }
    };
    if (typeof data === 'string') {
      let note: { t?: unknown; id?: unknown; size?: unknown };
      try {
        note = JSON.parse(data);
      } catch {
        return;
      }
      const id = text(note?.id, 80);
      if (!ID.test(id)) return;
      if (note.t === 'photo') {
        // Only a phone allowed to send photos (permission `send_photo`), on its own live call.
        if (this.call !== call || !call.permissions.includes('send_photo')) return ack(id, false, 'not_permitted');
        const size = Number(note.size);
        if (this.photo || this.photoBusy) return ack(id, false, 'busy');
        if (!Number.isInteger(size) || size <= 0 || size > PHOTO_MAX_BYTES) return ack(id, false, 'too_large');
        const timer = this.timers.setTimeout(() => {
          if (this.photo?.id !== id) return;
          this.photo = null;
          ack(id, false, 'timeout');
        }, PHOTO_TIMEOUT_MS);
        this.photo = { id, size, parts: [], got: 0, timer };
        return;
      }
      if (note.t === 'end' && this.photo?.id === id) {
        const photo = this.photo;
        this.dropPhoto();
        if (photo.got !== photo.size) return ack(id, false, 'bad_image');
        const bytes = new Uint8Array(photo.size);
        let at = 0;
        for (const part of photo.parts) {
          bytes.set(part, at);
          at += part.length;
        }
        this.photoBusy = true;
        try {
          const result = await this.deps.photo(bytes);
          ack(id, result.ok, result.ok ? undefined : result.reason);
        } catch {
          ack(id, false, 'bad_image');
        } finally {
          this.photoBusy = false;
        }
      }
      return;
    }
    const photo = this.photo;
    if (!photo) return;
    const part = data instanceof ArrayBuffer ? new Uint8Array(data) : ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : null;
    if (!part) return;
    photo.got += part.length;
    // More than it said it would send: stop taking it.
    if (photo.got > photo.size) {
      this.dropPhoto();
      return ack(photo.id, false, 'too_large');
    }
    photo.parts.push(part.slice());
  }
}
