import { useEffect, useRef, useState } from 'react';
import type { IpcClient } from '../../services/ipc';
import type { CoreState } from '../../state/coreState';
import type { Chat } from '../../state/chats';
import { tokenSubject } from '../../services/tools/dataStore';
import { pastedPictures, withAttachments } from '../../services/attachments';
import { CHARACTER_EVENT, activate, activeCharacter, findCharacter, listCharacters, shownName, touchFor } from '../../services/persona';
import { RemoteChannel, type ChannelStatus } from '../../services/remote/realtime';
import { assistantName } from '../../i18n/name';
import { RemoteLink, type PeerLike, type Phase } from '../../services/remote/remoteLink';
import { routeMessage, wireDeviceEvents } from '../../services/remote/deviceGate';
import { makeSignedSend } from '../../services/remote/signedSend';
import { addTodo, deleteNote, saveNote, setTodoDone } from '../../services/personalData';
import type { DeviceDataChange } from '../../types/ipc';
import { LOCAL_ONLY_EVENT } from '../../services/localOnlyEvent';

/**
 * Jarvis Remote on this PC: while signed in, this window sits on the account's private channel so
 * the phone page can find this PC, call it and talk to Jarvis (services/remote). Signed out, or on
 * the local store, nothing is opened. Only an enrolled phone is listened to: every message passes
 * the trusted-device gate first (services/remote/deviceGate.ts, docs/DEVICE_PROTOCOL.md).
 */

const DEVICE_KEY = 'jarvis-next:device-id';
/** How often the account is looked at again (a sign-in or sign-out in Settings). */
const ACCOUNT_CHECK_MS = 30_000;
const PHOTO_ASK = 'I am showing you a photo from my phone. Look at it and tell me what you see.';

/** One to-do or note change a linked phone asked for, written to the same store this PC's pages use. */
export async function writePhoneChange(ipc: IpcClient, change: DeviceDataChange): Promise<boolean> {
  if (change.kind === 'todo') {
    const done = change.op === 'add' ? await addTodo(ipc, { title: change.title, dueAt: null, allDay: false }) : await setTodoDone(ipc, change.id, change.done);
    return done.ok;
  }
  const done = change.op === 'save' ? await saveNote(ipc, { ...(change.id ? { id: change.id } : {}), title: change.title, body: change.body }) : await deleteNote(ipc, change.id);
  return done.ok;
}

export function deviceId(storage: Pick<Storage, 'getItem' | 'setItem'> | null = typeof localStorage === 'undefined' ? null : localStorage): string {
  try {
    const saved = storage?.getItem(DEVICE_KEY);
    if (saved && /^[A-Za-z0-9_-]{8,80}$/.test(saved)) return saved;
    const fresh = `pc-${crypto.randomUUID()}`;
    storage?.setItem(DEVICE_KEY, fresh);
    return fresh;
  } catch {
    return `pc-${Date.now().toString(36)}`;
  }
}

/** The name the phone shows for this PC, from what the platform layer says it is (`platform:capabilities`). */
export function deviceLabel(os: string): string {
  if (os === 'windows') return 'Windows PC';
  if (os === 'macos') return 'Mac';
  if (os === 'linux') return 'Linux PC';
  return 'Your PC';
}

/** What the phone shows for the state of Jarvis's core. */
export function phaseOf(core: CoreState): Phase {
  if (core === 'listening' || core === 'transcribing') return 'listening';
  if (core === 'thinking') return 'thinking';
  if (core === 'speaking') return 'speaking';
  if (core === 'tool' || core === 'memory' || core === 'approval') return 'working';
  return 'idle';
}

/**
 * Local-only mode: nothing leaves this PC, so the account channel stays shut, and one that is open
 * is closed. An answer that cannot be read is treated as "on" (no outside connection on a guess).
 */
export function localOnlyShuts(answer: unknown): boolean {
  const read = answer && typeof answer === 'object' ? (answer as { ok?: unknown; on?: unknown }) : null;
  return !(read && read.ok === true && read.on === false);
}

/** A phone is enrolled on this PC and not revoked. A list that could not be read is not a yes. */
export function hasEnrolledPhone(list: unknown): boolean {
  const devices = list && typeof list === 'object' && (list as { ok?: unknown }).ok === true ? (list as { devices?: unknown }).devices : null;
  return Array.isArray(devices) && devices.some((d) => Boolean(d) && typeof d === 'object' && (d as { revoked?: unknown }).revoked === false);
}

/**
 * Who this PC is, as the phone page reads it. The account's channel is kept by an outside service,
 * so the conversations (their titles are the first words the user wrote) are said only once a phone
 * is enrolled on this PC (`paired`), never just because the user signed in.
 */
export function presenceOf(id: string, label: string, chats: readonly Chat[], activeChatId: string, paired: boolean): Record<string, unknown> {
  const active = activeCharacter();
  return {
    role: 'desktop',
    deviceId: id,
    label,
    // Plan R9: the assistant's name as set on this PC; the phone page shows it in place of "Jarvis".
    app: assistantName(),
    online_at: new Date().toISOString(),
    soul: {
      active: { id: active.id, name: shownName(active, touchFor(active.id)) },
      characters: listCharacters().slice(0, 40).map((c) => ({ id: c.id, name: shownName(c, touchFor(c.id)) })),
    },
    sessions: paired
      ? { activeId: activeChatId, list: chats.slice(0, 20).map((c) => ({ id: c.id, title: (c.title || 'Conversation').slice(0, 80) })) }
      : { activeId: '', list: [] },
  };
}

interface Jarvis {
  state: { voice: string };
  chats: Chat[];
  activeChatId: string;
  audioRef: React.RefObject<HTMLAudioElement>;
  send: (text: string) => void;
  stopVoice: () => void;
  startRemoteVoice: (microphone: MediaStream) => Promise<boolean>;
  newChat: () => void;
  openChat: (id: string) => void;
}

export interface RemoteLinkState {
  status: ChannelStatus;
  inCall: boolean;
}

export function useRemoteLink(ipc: IpcClient, jarvis: Jarvis, core: CoreState, activity: string, locked: boolean): RemoteLinkState {
  const [status, setStatus] = useState<ChannelStatus>('off');
  const [inCall, setInCall] = useState(false);
  const live = useRef({ jarvis, locked, core, activity });
  live.current = { jarvis, locked, core, activity };
  const link = useRef<RemoteLink | null>(null);
  const channel = useRef<RemoteChannel | null>(null);
  const sender = useRef<((event: string, payload: unknown) => boolean) | null>(null);
  const id = useRef(deviceId());
  const label = useRef(deviceLabel(''));
  // A phone is enrolled on this PC: only then are the conversations said on the channel.
  const paired = useRef(false);
  const [pairedNow, setPairedNow] = useState(false);

  // The channel: opened for the signed-in account, closed when it changes or the window goes.
  useEffect(() => {
    let gone = false;
    let account = '';
    let timer: ReturnType<typeof setInterval> | null = null;

    const pumps: HTMLAudioElement[] = [];
    const voiceTrack = () => {
      const stream = live.current.jarvis.audioRef.current?.srcObject;
      return stream instanceof MediaStream ? stream.getAudioTracks()[0] ?? null : null;
    };

    const close = () => {
      link.current?.end('ended', true);
      link.current = null;
      channel.current?.close();
      channel.current = null;
      sender.current = null;
      account = '';
      setInCall(false);
    };

    const readPaired = async () => {
      const list = await ipc.invoke('devices:list').catch(() => null);
      if (gone) return;
      paired.current = hasEnrolledPhone(list);
      setPairedNow(paired.current);
    };

    const check = async () => {
      const state = await ipc.invoke('cloud-account:status');
      if (gone) return;
      await readPaired();
      if (gone) return;
      const signedIn = Boolean(state && 'signedIn' in state && state.signedIn);
      if (!signedIn) return close();
      if (localOnlyShuts(await ipc.invoke('local-only:get').catch(() => null))) return close();
      if (gone) return;
      const config = (await ipc.invoke('jarvis-cloud-supabase-config')) as { url?: string | null; anonKey?: string | null };
      const token = await ipc.invoke('jarvis-cloud-token');
      if (gone) return;
      const jwt = token && 'success' in token && token.success ? token.token : '';
      const user = tokenSubject(jwt);
      // The local store (signed out) has no phone to reach.
      if (!config?.url || !config.anonKey || !user || /^https?:\/\/(127\.0\.0\.1|localhost)[:/]/i.test(config.url)) return close();
      const platform = await ipc.invoke('platform:capabilities');
      if (gone) return;
      if (platform && 'os' in platform) label.current = deviceLabel(platform.os);
      const key = `${config.url}|${user}`;
      if (key === account && channel.current) return;
      close();
      account = key;

      const made = new RemoteChannel({
        url: config.url,
        apiKey: config.anonKey,
        topic: `remote-${user}`,
        presenceKey: 'desktop',
        token: async () => {
          const fresh = await ipc.invoke('jarvis-cloud-token');
          return fresh && 'success' in fresh && fresh.success ? fresh.token : null;
        },
        onStatus: (next) => !gone && setStatus(next),
        onBroadcast: (event, payload) => {
          const current = link.current;
          if (!current) return;
          void routeMessage(event, payload, {
            self: id.current,
            ipc,
            send: toPhone,
            handle: (name, body, device) => current.handle(name, body, device),
            change: (change) => writePhoneChange(ipc, change),
          })
            .catch(() => undefined)
            .then(() => !gone && setInCall(Boolean(link.current?.inCall)));
        },
      });
      // Everything this PC tells a phone is signed by the main process first (signedSend.ts).
      const toPhone = makeSignedSend({ ipc, self: () => id.current, send: (name, body) => made.send(name, body), ready: () => made.state === 'joined' });
      channel.current = made;
      sender.current = toPhone;
      link.current = new RemoteLink({
        deviceId: id.current,
        send: toPhone,
        createPeer: (cfg) => new RTCPeerConnection(cfg) as unknown as PeerLike,
        locked: () => live.current.locked,
        startVoice: (microphone) => {
          // A stream that arrives over a call is only decoded while something plays it. A silent
          // player keeps the phone's microphone flowing on to the engine without any gap.
          const pump = new Audio();
          pump.muted = true;
          pump.srcObject = microphone;
          void pump.play().catch(() => undefined);
          pumps.push(pump);
          return live.current.jarvis.startRemoteVoice(microphone);
        },
        stopVoice: () => {
          for (const pump of pumps.splice(0)) pump.srcObject = null;
          live.current.jarvis.stopVoice();
        },
        voiceTrack,
        quietHere: (quiet) => {
          const audio = live.current.jarvis.audioRef.current;
          if (!audio) return;
          audio.muted = quiet;
          // Stop's short mute (services/voiceSession.ts) ends on this, not on sound.
          audio.dataset.quiet = quiet ? '1' : '';
        },
        setCharacter: (characterId) => {
          const entry = findCharacter(characterId);
          if (entry) void activate(ipc, entry);
        },
        newChat: () => live.current.jarvis.newChat(),
        openChat: (chatId) => live.current.jarvis.openChat(chatId),
        photo: async (bytes) => {
          const file = new File([bytes.slice().buffer as ArrayBuffer], 'phone-photo.jpg', { type: 'image/jpeg' });
          const saved = await pastedPictures(ipc, [file]);
          if (!saved.ok || !saved.files.length) return { ok: false, reason: 'bad_image' };
          live.current.jarvis.send(withAttachments(PHOTO_ASK, saved.files));
          return { ok: true };
        },
      });
      made.track(presenceOf(id.current, label.current, live.current.jarvis.chats, live.current.jarvis.activeChatId, paired.current));
      await made.open();
    };

    void check();
    timer = setInterval(() => void check(), ACCOUNT_CHECK_MS);
    // Enrolled, refused, revoked or permissions changed on this PC: the phone is told, and a
    // revoked device's call ends at once.
    const offDevices = wireDeviceEvents(ipc, {
      self: () => id.current,
      send: (name, body) => sender.current?.(name, body) ?? false,
      revoked: (deviceId) => link.current?.revoked(deviceId),
      permissionsChanged: (deviceId, permissions) => link.current?.permissionsChanged(deviceId, permissions),
      changed: () => !gone && setInCall(Boolean(link.current?.inCall)),
    });
    // A phone was enrolled or revoked: what this PC says about itself follows at once.
    const onLocalOnly = () => void check();
    window.addEventListener(LOCAL_ONLY_EVENT, onLocalOnly);
    const offPaired = [ipc.on('devices:enrolled', () => void readPaired()), ipc.on('devices:revoked', () => void readPaired())];
    return () => {
      gone = true;
      offDevices();
      for (const off of offPaired) off();
      window.removeEventListener(LOCAL_ONLY_EVENT, onLocalOnly);
      if (timer) clearInterval(timer);
      close();
    };
  }, [ipc]);

  // Who this PC is changes with the character and the conversations.
  const chatKey = jarvis.chats.slice(0, 20).map((c) => `${c.id}:${c.title}`).join('|');
  useEffect(() => {
    const again = () => channel.current?.track(presenceOf(id.current, label.current, live.current.jarvis.chats, live.current.jarvis.activeChatId, paired.current));
    again();
    window.addEventListener(CHARACTER_EVENT, again);
    return () => window.removeEventListener(CHARACTER_EVENT, again);
  }, [chatKey, jarvis.activeChatId, status, pairedNow]);

  // During a call: the phone hears what Jarvis is doing, and gets Jarvis's voice when it arrives.
  useEffect(() => {
    if (!inCall) return undefined;
    const active = activeCharacter();
    link.current?.say(phaseOf(core), { name: shownName(active, touchFor(active.id)), activity: phaseOf(core) === 'working' ? activity : '' });
    // Jarvis's voice goes to the phone the moment it arrives here: on the player's own events, and
    // on a short timer in case an event is missed. (It was a 300 ms timer alone, which could clip
    // the first word of a reply.)
    let last: MediaStreamTrack | null = null;
    const audio = live.current.jarvis.audioRef.current;
    const hand = () => {
      const stream = live.current.jarvis.audioRef.current?.srcObject;
      const track = stream instanceof MediaStream ? stream.getAudioTracks()[0] ?? null : null;
      if (track !== last) {
        last = track;
        void link.current?.setVoiceTrack(track);
      }
    };
    hand();
    const events = ['loadstart', 'loadedmetadata', 'playing', 'emptied'] as const;
    for (const name of events) audio?.addEventListener(name, hand);
    const follow = setInterval(hand, 100);
    return () => {
      clearInterval(follow);
      for (const name of events) audio?.removeEventListener(name, hand);
    };
  }, [inCall, core, activity]);

  // The voice was switched off on this PC, or Jarvis was locked: the call ends.
  useEffect(() => {
    if (inCall && locked) {
      link.current?.end('locked', true);
      setInCall(false);
    }
  }, [inCall, locked]);

  return { status, inCall };
}
