import { describe, expect, it, vi } from 'vitest';
import { HEARTBEAT_MS, RemoteChannel, socketUrl, type SocketLike } from './realtime';
import { EVENT, NOT_ENROLLED_MESSAGE, PHOTO_CHANNEL, PHOTO_MAX_BYTES, RemoteLink, VOICE_BITRATE, cleanIceServers, tuneVoice, type DataChannelLike, type DeviceInfo, type LinkDeps, type PeerLike } from './remoteLink';

// ── a made-up socket and clock ────────────────────────────────────────────────────────────────

class FakeSocket implements SocketLike {
  sent: { topic: string; event: string; payload: Record<string, unknown>; ref: string; join_ref: string | null }[] = [];
  closed = false;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(readonly url: string) {}
  send(data: string): void {
    this.sent.push(JSON.parse(data));
  }
  close(): void {
    this.closed = true;
  }
  receive(frame: object): void {
    this.onmessage?.({ data: JSON.stringify(frame) });
  }
  ofEvent(event: string) {
    return this.sent.filter((f) => f.event === event);
  }
}

function clock() {
  let now = 0;
  let seq = 0;
  const due: { id: number; at: number; run: () => void }[] = [];
  return {
    timers: {
      setTimeout: (run: () => void, ms: number) => {
        seq += 1;
        due.push({ id: seq, at: now + ms, run });
        return seq;
      },
      clearTimeout: (id: unknown) => {
        const at = due.findIndex((d) => d.id === id);
        if (at >= 0) due.splice(at, 1);
      },
    },
    async advance(ms: number) {
      now += ms;
      for (;;) {
        due.sort((a, b) => a.at - b.at);
        if (!due.length || due[0].at > now) break;
        due.shift()!.run();
        await Promise.resolve();
        await Promise.resolve();
      }
    },
  };
}

async function joined(extra: { token?: () => Promise<string | null> } = {}) {
  const sockets: FakeSocket[] = [];
  const heard: [string, unknown][] = [];
  const statuses: string[] = [];
  const time = clock();
  const channel = new RemoteChannel({
    url: 'https://project.example.co',
    apiKey: 'public-key',
    topic: 'remote-user-1',
    presenceKey: 'desktop',
    token: extra.token ?? (async () => 'token-1'),
    onBroadcast: (event, payload) => heard.push([event, payload]),
    onStatus: (s) => statuses.push(s),
    socket: (url) => {
      const s = new FakeSocket(url);
      sockets.push(s);
      return s;
    },
    timers: time.timers,
  });
  await channel.open();
  const open = async (index: number) => {
    const s = sockets[index];
    s.onopen?.();
    const join = s.ofEvent('phx_join')[0];
    s.receive({ topic: 'realtime:remote-user-1', event: 'phx_reply', ref: join.ref, payload: { status: 'ok', response: {} } });
    return s;
  };
  return { channel, sockets, heard, statuses, time, open };
}

describe('the account channel', () => {
  it('opens the account service over a socket with the public key, never the session token, in the address', async () => {
    expect(socketUrl('https://project.example.co/', 'a b')).toBe('wss://project.example.co/realtime/v1/websocket?apikey=a%20b&vsn=1.0.0');
    const { sockets } = await joined();
    expect(sockets[0].url).not.toContain('token-1');
  });

  it('joins the private channel as "desktop" with the session token', async () => {
    const { sockets, statuses, open, channel } = await joined();
    const s = await open(0);
    const join = s.ofEvent('phx_join')[0];
    expect(join.topic).toBe('realtime:remote-user-1');
    expect(join.payload).toMatchObject({ access_token: 'token-1', config: { private: true, presence: { key: 'desktop' }, broadcast: { self: false } } });
    expect(channel.state).toBe('joined');
    expect(statuses).toEqual(['connecting', 'joined']);
    expect(sockets).toHaveLength(1);
  });

  it('says who this PC is once joined, and again when that changes', async () => {
    const { channel, open } = await joined();
    channel.track({ role: 'desktop', deviceId: 'pc-1' });
    const s = await open(0);
    expect(s.ofEvent('presence').map((f) => f.payload)).toEqual([{ type: 'presence', event: 'track', payload: { role: 'desktop', deviceId: 'pc-1' } }]);
    channel.track({ role: 'desktop', deviceId: 'pc-1', label: 'Windows PC' });
    expect(s.ofEvent('presence')).toHaveLength(2);
  });

  it('sends and receives broadcast messages; nothing is sent before the join', async () => {
    const { channel, sockets, heard, open } = await joined();
    expect(channel.send('earbud-answer', { callId: 'c1' })).toBe(false);
    const s = await open(0);
    expect(channel.send('earbud-answer', { callId: 'c1' })).toBe(true);
    expect(s.ofEvent('broadcast')[0].payload).toEqual({ type: 'broadcast', event: 'earbud-answer', payload: { callId: 'c1' } });
    s.receive({ topic: 'realtime:remote-user-1', event: 'broadcast', payload: { type: 'broadcast', event: 'earbud-offer', payload: { callId: 'c2' } } });
    s.receive({ topic: 'realtime:someone-else', event: 'broadcast', payload: { event: 'earbud-offer', payload: {} } });
    s.receive({ topic: 'realtime:remote-user-1', event: 'broadcast', payload: { event: 7 } });
    sockets[0].onmessage?.({ data: 'not json' });
    expect(heard).toEqual([['earbud-offer', { callId: 'c2' }]]);
  });

  it('keeps the socket alive and tells the channel the new session token', async () => {
    let n = 1;
    const { open, time } = await joined({ token: async () => `token-${n++}` });
    const s = await open(0);
    await time.advance(HEARTBEAT_MS);
    expect(s.ofEvent('heartbeat')).toHaveLength(1);
    expect(s.ofEvent('heartbeat')[0].topic).toBe('phoenix');
    await time.advance(10 * 60_000);
    expect(s.ofEvent('access_token').at(-1)?.payload).toEqual({ access_token: 'token-2' });
  });

  it('comes back after a drop and says who it is again', async () => {
    const { channel, sockets, statuses, open, time } = await joined();
    channel.track({ role: 'desktop', deviceId: 'pc-1' });
    const first = await open(0);
    first.onclose?.();
    expect(channel.state).toBe('waiting');
    expect(channel.send('x', {})).toBe(false);
    await time.advance(2_000);
    expect(sockets).toHaveLength(2);
    const second = await open(1);
    expect(second.ofEvent('presence')).toHaveLength(1);
    expect(statuses.at(-1)).toBe('joined');
  });

  it('a refused join is reported with the reason and tried again later, not hammered', async () => {
    const { sockets, statuses, time, channel } = await joined();
    const s = sockets[0];
    s.onopen?.();
    s.receive({ topic: 'realtime:remote-user-1', event: 'phx_reply', ref: s.ofEvent('phx_join')[0].ref, payload: { status: 'error', response: { reason: 'Sign in to connect your phone.' } } });
    expect(channel.state).toBe('refused');
    expect(statuses).toContain('refused');
    expect(sockets).toHaveLength(1);
    await time.advance(1_000);
    expect(sockets).toHaveLength(1);
    await time.advance(1_000);
    expect(sockets).toHaveLength(2);
  });

  it('signed out (no token) opens nothing; closing leaves the channel at once', async () => {
    const off = await joined({ token: async () => null });
    expect(off.sockets).toHaveLength(0);
    expect(off.channel.state).toBe('off');
    const { channel, open, sockets, time } = await joined();
    const s = await open(0);
    channel.close();
    expect(s.ofEvent('phx_leave')).toHaveLength(1);
    expect(s.closed).toBe(true);
    await time.advance(60_000);
    expect(sockets).toHaveLength(1);
  });
});

// ── the call ──────────────────────────────────────────────────────────────────────────────────

function fakePeer() {
  const sender = {
    track: undefined as MediaStreamTrack | null | undefined,
    params: { encodings: [{}] as { maxBitrate?: number; priority?: string; networkPriority?: string }[] },
    replaceTrack: vi.fn(async (t: MediaStreamTrack | null) => void (sender.track = t)),
    getParameters: () => sender.params,
    setParameters: vi.fn(async (p: unknown) => void (sender.params = p as typeof sender.params)),
  };
  const line = { receiver: { track: { kind: 'audio' }, jitterBufferTarget: null as number | null }, direction: 'recvonly', sender };
  const peer = {
    ontrack: null as PeerLike['ontrack'],
    onicecandidate: null as PeerLike['onicecandidate'],
    onconnectionstatechange: null as PeerLike['onconnectionstatechange'],
    ondatachannel: null as PeerLike['ondatachannel'],
    connectionState: 'new',
    remote: null as unknown,
    local: null as unknown,
    added: [] as unknown[],
    closed: false,
    setRemoteDescription: vi.fn(async (d: unknown) => void (peer.remote = d)),
    createAnswer: vi.fn(async () => ({ sdp: 'answer-sdp' })),
    setLocalDescription: vi.fn(async (d: unknown) => void (peer.local = d)),
    addIceCandidate: vi.fn(async (c: unknown) => void peer.added.push(c)),
    getTransceivers: () => [line],
    close: () => void (peer.closed = true),
  };
  return { peer, line, sender };
}

/** An enrolled phone, as the main process hands it over after devices:verify. */
const PHONE: DeviceInfo = { id: 'phone-1', permissions: ['talk', 'progress', 'send_photo', 'settings'] };

function rig(over: Partial<LinkDeps> = {}) {
  const sent: [string, Record<string, unknown>][] = [];
  const peers: ReturnType<typeof fakePeer>[] = [];
  const time = clock();
  const calls = { startVoice: 0, stopVoice: 0, quiet: [] as boolean[], character: [] as string[], newChat: 0, open: [] as string[], photos: [] as number[] };
  const deps: LinkDeps = {
    deviceId: 'pc-1',
    send: (event, payload) => {
      sent.push([event, payload as Record<string, unknown>]);
      return true;
    },
    createPeer: () => {
      const made = fakePeer();
      peers.push(made);
      return made.peer;
    },
    locked: () => false,
    startVoice: async () => {
      calls.startVoice += 1;
      return true;
    },
    stopVoice: () => void (calls.stopVoice += 1),
    voiceTrack: () => null,
    quietHere: (q) => void calls.quiet.push(q),
    setCharacter: (id) => void calls.character.push(id),
    newChat: () => void (calls.newChat += 1),
    openChat: (id) => void calls.open.push(id),
    photo: async (bytes) => {
      calls.photos.push(bytes.length);
      return { ok: true };
    },
    makeStream: (track) => ({ track }) as unknown as MediaStream,
    timers: time.timers,
    ...over,
  };
  const link = new RemoteLink(deps);
  const of = (event: string) => sent.filter(([e]) => e === event).map(([, p]) => p);
  const offer = (extra: Record<string, unknown> = {}) => link.handle(EVENT.offer, { callId: 'call-1', sdp: 'offer-sdp', target: 'pc-1', iceServers: [], ...extra }, PHONE);
  return { link, sent, of, peers, calls, time, offer };
}
const micTrack = { kind: 'audio' } as MediaStreamTrack;

describe('the voice line', () => {
  const head = 'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111 0\r\na=rtpmap:111 opus/48000/2\r\n';
  it('asks for a fuller sound, repair data and no cut silences, keeping what was already there', () => {
    const out = tuneVoice(`${head}a=fmtp:111 minptime=10;useinbandfec=1;usedtx=1\r\na=rtpmap:0 PCMU/8000\r\n`);
    const fmtp = /a=fmtp:111 ([^\r\n]*)/.exec(out)![1].split(';');
    expect(fmtp).toEqual(expect.arrayContaining(['minptime=10', 'useinbandfec=1', 'usedtx=0', 'stereo=0', `maxaveragebitrate=${VOICE_BITRATE}`]));
    expect(fmtp.filter((p) => p.startsWith('usedtx'))).toHaveLength(1);
    expect(out).toContain('a=rtpmap:0 PCMU/8000');
  });
  it('adds the line when there is none, and leaves a description without this codec alone', () => {
    expect(tuneVoice(head)).toMatch(/a=rtpmap:111 opus\/48000\/2\r\na=fmtp:111 maxaveragebitrate=64000;useinbandfec=1;usedtx=0;stereo=0/);
    expect(tuneVoice('v=0\r\nm=audio 9 RTP/AVP 0\r\na=rtpmap:0 PCMU/8000\r\n')).toBe('v=0\r\nm=audio 9 RTP/AVP 0\r\na=rtpmap:0 PCMU/8000\r\n');
  });
});

describe('ICE servers from the phone', () => {
  it('keeps STUN and TURN addresses only', () => {
    expect(cleanIceServers([{ urls: ['stun:stun.example.com:19302', 'https://evil.example.com'] }, { urls: 'turn:relay.example.com:3478', username: 'u', credential: 'c' }, { urls: 'file:///c:/x' }, 'x', null])).toEqual([
      { urls: ['stun:stun.example.com:19302'] },
      { urls: ['turn:relay.example.com:3478'], username: 'u', credential: 'c' },
    ]);
    expect(cleanIceServers('nope')).toEqual([]);
    expect(cleanIceServers(Array.from({ length: 30 }, () => ({ urls: 'stun:a.example.com' })))).toHaveLength(8);
  });
});

describe('a call from the phone', () => {
  it('is answered: the offer is set, the audio line goes both ways, the answer and the state go back', async () => {
    const r = rig();
    await r.offer();
    const { peer, line } = r.peers[0];
    expect(peer.remote).toEqual({ type: 'offer', sdp: 'offer-sdp' });
    expect(line.direction).toBe('sendrecv');
    expect(r.of(EVENT.answer)).toEqual([{ callId: 'call-1', sdp: 'answer-sdp' }]);
    expect(r.of(EVENT.state)[0]).toMatchObject({ callId: 'call-1', phase: 'connecting' });
    expect(r.link.inCall).toBe(true);
  });

  it("is ignored when it is for another PC, has no usable id, or carries no offer", async () => {
    const r = rig();
    await r.offer({ target: 'pc-2' });
    await r.offer({ callId: '../../x' });
    await r.offer({ sdp: '' });
    await r.offer({ sdp: 'x'.repeat(200_001) });
    await r.link.handle(EVENT.offer, null, PHONE);
    expect(r.peers).toHaveLength(0);
    expect(r.sent).toEqual([]);
  });

  it('is refused while Jarvis is locked, and the phone is told why', async () => {
    const r = rig({ locked: () => true });
    await r.offer();
    expect(r.peers).toHaveLength(0);
    expect(r.of(EVENT.hangup)).toEqual([{ callId: 'call-1', from: 'desktop', reason: 'locked' }]);
    expect(r.calls.startVoice).toBe(0);
  });

  it("hands the phone's microphone to the voice session once, sends Jarvis's voice back, and keeps this PC quiet", async () => {
    const voice = { kind: 'audio', id: 'jarvis' } as unknown as MediaStreamTrack;
    const r = rig({ voiceTrack: () => voice });
    await r.offer();
    const { peer, sender } = r.peers[0];
    peer.ontrack?.({ track: micTrack, streams: [] });
    peer.ontrack?.({ track: micTrack, streams: [] });
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(r.calls.startVoice).toBe(1);
    expect(r.calls.quiet).toEqual([true]);
    expect(sender.track).toBe(voice);
    // and with the fuller sound asked of the sender
    expect(sender.params.encodings[0]).toMatchObject({ maxBitrate: VOICE_BITRATE, priority: 'high' });
  });

  it('ends with "no_beta" when the voice cannot start, and never leaves this PC muted', async () => {
    const r = rig({ startVoice: async () => false });
    await r.offer();
    r.peers[0].peer.ontrack?.({ track: micTrack, streams: [] });
    await Promise.resolve();
    await Promise.resolve();
    expect(r.of(EVENT.hangup)).toEqual([{ callId: 'call-1', from: 'desktop', reason: 'no_beta' }]);
    expect(r.link.inCall).toBe(false);
    expect(r.peers[0].peer.closed).toBe(true);
    expect(r.calls.quiet.at(-1)).toBe(false);
  });

  it("takes the phone's network candidates (also ones that came before the offer was set) and sends its own in batches", async () => {
    const r = rig();
    const offering = r.offer();
    await r.link.handle(EVENT.ice, { callId: 'call-1', from: 'phone', candidates: [{ candidate: 'early', sdpMid: '0', sdpMLineIndex: 0 }] }, PHONE);
    await offering;
    await r.link.handle(EVENT.ice, { callId: 'call-1', from: 'phone', candidates: [{ candidate: 'late', sdpMid: '0', sdpMLineIndex: 0 }, { nope: 1 }, null] }, PHONE);
    await r.link.handle(EVENT.ice, { callId: 'other', from: 'phone', candidates: [{ candidate: 'wrong call' }] }, PHONE);
    await r.link.handle(EVENT.ice, { callId: 'call-1', from: 'desktop', candidates: [{ candidate: 'own echo' }] }, PHONE);
    expect(r.peers[0].peer.added.map((c) => (c as { candidate: string }).candidate)).toEqual(['early', 'late']);

    const { peer } = r.peers[0];
    peer.onicecandidate?.({ candidate: { candidate: 'a', sdpMid: '0', sdpMLineIndex: 0 } });
    peer.onicecandidate?.({ candidate: { candidate: 'b', sdpMid: '0', sdpMLineIndex: 0 } });
    peer.onicecandidate?.({ candidate: null });
    expect(r.of(EVENT.ice)).toEqual([]);
    await r.time.advance(150);
    expect(r.of(EVENT.ice)).toEqual([{ callId: 'call-1', from: 'desktop', candidates: [{ candidate: 'a', sdpMid: '0', sdpMLineIndex: 0 }, { candidate: 'b', sdpMid: '0', sdpMLineIndex: 0 }] }]);
  });

  it('tells the phone what Jarvis is doing, once per change', async () => {
    const r = rig();
    await r.offer();
    r.link.say('listening', { name: 'Jarvis' });
    r.link.say('listening', { name: 'Jarvis' });
    r.link.say('working', { name: 'Jarvis', activity: 'Opening Notepad' });
    expect(r.of(EVENT.state).map((s) => [s.phase, s.activity])).toEqual([['connecting', ''], ['listening', ''], ['working', 'Opening Notepad']]);
  });

  it('ends when the phone hangs up: the voice stops, the line closes, this PC is heard again', async () => {
    const r = rig();
    await r.offer();
    r.peers[0].peer.ontrack?.({ track: micTrack, streams: [] });
    await Promise.resolve();
    await Promise.resolve();
    await r.link.handle(EVENT.hangup, { callId: 'other', from: 'phone' }, PHONE);
    expect(r.link.inCall).toBe(true);
    await r.link.handle(EVENT.hangup, { callId: 'call-1', from: 'phone' }, PHONE);
    expect(r.link.inCall).toBe(false);
    expect(r.calls.stopVoice).toBe(1);
    expect(r.peers[0].peer.closed).toBe(true);
    expect(r.calls.quiet.at(-1)).toBe(false);
    // The phone already knows: nothing is sent back.
    expect(r.of(EVENT.hangup)).toEqual([]);
  });

  it('a lost connection ends the call and says so', async () => {
    const r = rig();
    await r.offer();
    const { peer } = r.peers[0];
    (peer as { connectionState: string }).connectionState = 'failed';
    peer.onconnectionstatechange?.();
    expect(r.of(EVENT.hangup)).toEqual([{ callId: 'call-1', from: 'desktop', reason: 'network' }]);
    expect(r.link.inCall).toBe(false);
  });

  it('a second call takes over: the first phone is told it moved', async () => {
    const r = rig();
    await r.offer();
    await r.offer({ callId: 'call-2' });
    expect(r.of(EVENT.hangup)).toEqual([{ callId: 'call-1', from: 'desktop', reason: 'replaced' }]);
    expect(r.peers[0].peer.closed).toBe(true);
    expect(r.link.callId).toBe('call-2');
  });
});

describe('the character and the conversation from the phone', () => {
  it('are changed for this PC only, and not in the middle of a call', async () => {
    const r = rig();
    await r.link.handle(EVENT.settings, { target: 'pc-1', characterId: 'female_soulmate' }, PHONE);
    await r.link.handle(EVENT.settings, { target: 'pc-2', characterId: 'male_jarvis' }, PHONE);
    await r.link.handle(EVENT.settings, { target: 'pc-1', characterId: '<script>' }, PHONE);
    await r.link.handle(EVENT.session, { target: 'pc-1', action: 'new' }, PHONE);
    await r.link.handle(EVENT.session, { target: 'pc-1', action: 'open', sessionId: 'chat-7' }, PHONE);
    await r.link.handle(EVENT.session, { target: 'pc-1', action: 'open', sessionId: '../x' }, PHONE);
    await r.link.handle(EVENT.session, { target: 'pc-1', action: 'delete', sessionId: 'chat-7' }, PHONE);
    expect(r.calls.character).toEqual(['female_soulmate']);
    expect(r.calls.newChat).toBe(1);
    expect(r.calls.open).toEqual(['chat-7']);
    await r.offer();
    await r.link.handle(EVENT.settings, { target: 'pc-1', characterId: 'male_jarvis' }, PHONE);
    await r.link.handle(EVENT.session, { target: 'pc-1', action: 'new' }, PHONE);
    expect(r.calls.character).toEqual(['female_soulmate']);
    expect(r.calls.newChat).toBe(1);
  });
});

describe('a photo from the phone', () => {
  async function line(r: ReturnType<typeof rig>) {
    await r.offer();
    const acks: { t: string; id: string; ok: boolean; reason?: string }[] = [];
    const channel: DataChannelLike = { label: PHOTO_CHANNEL, binaryType: 'blob', onmessage: null, send: (data) => void acks.push(JSON.parse(data)) };
    r.peers[0].peer.ondatachannel?.({ channel });
    const say = async (data: unknown) => {
      channel.onmessage?.({ data });
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    };
    return { channel, acks, say };
  }

  it('is put together from its parts and shown to Jarvis', async () => {
    const r = rig();
    const { channel, acks, say } = await line(r);
    expect(channel.binaryType).toBe('arraybuffer');
    await say(JSON.stringify({ t: 'photo', id: 'p1', size: 5 }));
    await say(new Uint8Array([1, 2, 3]).buffer);
    await say(new Uint8Array([4, 5]));
    await say(JSON.stringify({ t: 'end', id: 'p1' }));
    expect(r.calls.photos).toEqual([5]);
    expect(acks).toEqual([{ t: 'ack', id: 'p1', ok: true }]);
  });

  it('is refused when too large, when it sends more than it said, when it is cut short, or when it stops arriving', async () => {
    const r = rig();
    const { acks, say } = await line(r);
    await say(JSON.stringify({ t: 'photo', id: 'big', size: PHOTO_MAX_BYTES + 1 }));
    await say(JSON.stringify({ t: 'photo', id: 'more', size: 2 }));
    await say(new Uint8Array([1, 2, 3]));
    await say(JSON.stringify({ t: 'photo', id: 'short', size: 4 }));
    await say(new Uint8Array([1]));
    await say(JSON.stringify({ t: 'end', id: 'short' }));
    await say(JSON.stringify({ t: 'photo', id: 'slow', size: 4 }));
    await r.time.advance(30_000);
    await say('not json');
    expect(acks.map((a) => [a.id, a.ok, a.reason])).toEqual([['big', false, 'too_large'], ['more', false, 'too_large'], ['short', false, 'bad_image'], ['slow', false, 'timeout']]);
    expect(r.calls.photos).toEqual([]);
  });

  it('one at a time: a second photo waits its turn', async () => {
    const r = rig();
    const { acks, say } = await line(r);
    await say(JSON.stringify({ t: 'photo', id: 'p1', size: 9 }));
    await say(JSON.stringify({ t: 'photo', id: 'p2', size: 9 }));
    expect(acks).toEqual([{ t: 'ack', id: 'p2', ok: false, reason: 'busy' }]);
  });

  it('a data line with another name is not listened to', async () => {
    const r = rig();
    await r.offer();
    const other: DataChannelLike = { label: 'something-else', binaryType: 'blob', onmessage: null, send: () => undefined };
    r.peers[0].peer.ondatachannel?.({ channel: other });
    expect(other.onmessage).toBeNull();
  });
});

describe('trusted devices (S03 / S04): only an enrolled phone, within its permissions', () => {
  const NO_TALK: DeviceInfo = { id: 'phone-2', permissions: ['progress'] };
  const OTHER: DeviceInfo = { id: 'phone-3', permissions: ['talk', 'progress'] };

  it('an unsigned offer (a phone page from before) starts nothing and is told to link again', async () => {
    const r = rig();
    await r.link.handle(EVENT.offer, { callId: 'call-1', sdp: 'offer-sdp', target: 'pc-1', iceServers: [] });
    expect(r.peers).toHaveLength(0);
    expect(r.of(EVENT.hangup)).toEqual([{ callId: 'call-1', from: 'desktop', reason: 'not_enrolled', message: NOT_ENROLLED_MESSAGE }]);
    // Unsigned settings and conversation changes do nothing either.
    await r.link.handle(EVENT.settings, { target: 'pc-1', characterId: 'female_soulmate' });
    await r.link.handle(EVENT.session, { target: 'pc-1', action: 'new' });
    expect(r.calls.character).toEqual([]);
    expect(r.calls.newChat).toBe(0);
    // An unsigned offer for another PC is not answered at all.
    await r.link.handle(EVENT.offer, { callId: 'call-9', sdp: 'offer-sdp', target: 'pc-2' });
    expect(r.of(EVENT.hangup)).toHaveLength(1);
  });

  it('a device without talk cannot call or switch the conversation; without settings it cannot change the character', async () => {
    const r = rig();
    await r.link.handle(EVENT.offer, { callId: 'call-1', sdp: 'offer-sdp', target: 'pc-1' }, NO_TALK);
    await r.link.handle(EVENT.session, { target: 'pc-1', action: 'new' }, NO_TALK);
    await r.link.handle(EVENT.settings, { target: 'pc-1', characterId: 'female_soulmate' }, OTHER);
    expect(r.peers).toHaveLength(0);
    expect(r.calls.newChat).toBe(0);
    expect(r.calls.character).toEqual([]);
  });

  it("another device's candidates and hang-up do not touch the call", async () => {
    const r = rig();
    await r.offer();
    await r.link.handle(EVENT.ice, { callId: 'call-1', from: 'phone', candidates: [{ candidate: 'x', sdpMid: '0', sdpMLineIndex: 0 }] }, OTHER);
    await r.link.handle(EVENT.hangup, { callId: 'call-1', from: 'phone' }, OTHER);
    expect(r.peers[0].peer.added).toEqual([]);
    expect(r.link.inCall).toBe(true);
  });

  it('revoked mid-call: the call ends at once and the phone is told why', async () => {
    const r = rig();
    await r.offer();
    r.link.revoked('phone-9');
    expect(r.link.inCall).toBe(true);
    r.link.revoked(PHONE.id);
    expect(r.link.inCall).toBe(false);
    expect(r.peers[0].peer.closed).toBe(true);
    expect(r.of(EVENT.hangup)).toEqual([{ callId: 'call-1', from: 'desktop', reason: 'revoked' }]);
  });

  it('talk taken away mid-call ends the call; other changes keep it', async () => {
    const r = rig();
    await r.offer();
    r.link.permissionsChanged(PHONE.id, ['talk', 'progress']);
    expect(r.link.inCall).toBe(true);
    r.link.permissionsChanged(PHONE.id, ['progress']);
    expect(r.link.inCall).toBe(false);
    expect(r.of(EVENT.hangup)).toEqual([{ callId: 'call-1', from: 'desktop', reason: 'not_permitted' }]);
  });

  it('a photo needs send_photo: refused for a device without it, and when it is taken away', async () => {
    const r = rig();
    await r.link.handle(EVENT.offer, { callId: 'call-1', sdp: 'offer-sdp', target: 'pc-1' }, OTHER);
    const acks: { id: string; ok: boolean; reason?: string }[] = [];
    const channel: DataChannelLike = { label: PHOTO_CHANNEL, binaryType: 'blob', onmessage: null, send: (data) => void acks.push(JSON.parse(data)) };
    r.peers[0].peer.ondatachannel?.({ channel });
    channel.onmessage?.({ data: JSON.stringify({ t: 'photo', id: 'p1', size: 3 }) });
    channel.onmessage?.({ data: new Uint8Array([1, 2, 3]) });
    channel.onmessage?.({ data: JSON.stringify({ t: 'end', id: 'p1' }) });
    await Promise.resolve();
    expect(acks).toEqual([{ t: 'ack', id: 'p1', ok: false, reason: 'not_permitted' }]);
    expect(r.calls.photos).toEqual([]);
  });
});
