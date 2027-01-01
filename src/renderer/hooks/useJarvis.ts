import { createContext, useCallback, useContext, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { chatReducer, historyOf, initialChatState, type ChatAction, type ChatState } from '../state/chatMachine';
import { logs } from '../services/logs';
import { consoleLog } from '../services/consoleLog';
import { loadChats, saveChats, upsertChat, type Chat } from '../state/chats';
import { ipc as sharedIpc, type IpcClient } from '../services/ipc';
import { VoiceSession, type ClientFactory, type VoiceDiagnostics } from '../services/voiceSession';
import type { FetchLike } from '../services/engine';
import { createChatPersister } from '../services/chatPersist';
import { readLane, useLane, type Lane } from '../services/lane';
import { deskFor } from '../services/workDesk';
import { createDeskChat } from '../features/lane/deskChat';
import { lx } from '../features/lane/strings';
import { attachRoutineChat } from '../features/routines/chat';
import { useDailyBrief } from '../features/routines/dailyBrief';
import { RECAST_OPEN_MS, greetCue, onRecastDone, releaseSpeaker } from '../services/recast';
import { speakerName } from '../services/persona';
import { sendProblems, turnProblems, watchPageErrors } from '../services/problemWatch';

/** What the session needs from outside; tests swap in fakes through this context. */
export interface SessionDeps {
  ipc?: IpcClient;
  createClient?: ClientFactory;
  fetchImpl?: FetchLike;
}

export const SessionDepsContext = createContext<SessionDeps>({});

const SPEAK_KEY = 'jarvis-next:speak-replies';

function readSpeak(): boolean {
  try {
    return localStorage.getItem(SPEAK_KEY) !== '0';
  } catch {
    return true;
  }
}

let chatCounter = 0;
const newChatId = () => `chat-${Date.now().toString(36)}-${++chatCounter}`;

export interface Jarvis {
  state: ChatState;
  chats: Chat[];
  activeChatId: string;
  speakReplies: boolean;
  audioRef: React.RefObject<HTMLAudioElement>;
  levels: () => { mic: number; bot: number };
  /** Live voice loop counters for the diagnostics panel (VoiceSession.diagnostics). */
  diagnostics: () => VoiceDiagnostics;
  send: (text: string) => void;
  stop: () => void;
  /** `greet: false` when a line follows at once (a wake word with a command). */
  /** `by`: what opened the microphone, for the app log. */
  startVoice: (options?: { greet?: boolean; by?: string }) => void;
  /** A line answered here without the AI (a quick command): shown in the chat as a turn. */
  localTurn: (text: string, reply: string) => void;
  /** Jarvis Remote: talk with a microphone that is not this PC's (the phone's). True when the voice is on. */
  startRemoteVoice: (microphone: MediaStream) => Promise<boolean>;
  stopVoice: () => void;
  talk: (holding: boolean) => void;
  hangup: () => void;
  newChat: () => void;
  openChat: (id: string) => void;
  /** A chat deleted from the file (Earlier): out of this session's list too; the open one gives way to a new chat. */
  forgetChat: (id: string) => void;
  dismissProblem: () => void;
  setSpeakReplies: (on: boolean) => void;
  /** Settings changed how Jarvis listens (push-to-talk or open mic). */
  setListenMode: (mode: 'conversation' | 'ptt') => void;
  /** Why the last save to the app's chat file failed ('' when it worked). */
  saveError: string;
  /** Awareness: hand Jarvis a line to say first. True when the engine took it. */
  cue: (text: string) => Promise<boolean>;
}

export function useJarvis(): Jarvis {
  const deps = useContext(SessionDepsContext);
  const [state, rawDispatch] = useReducer(chatReducer, initialChatState);
  // Every action also leaves a line in the window's log (Status → Logs) and the side panel's Console; what was said is not in either.
  const dispatch = useCallback((action: ChatAction) => {
    logs().recordAction(action);
    consoleLog().recordAction(action);
    rawDispatch(action);
  }, []);
  const [chats, setChats] = useState<Chat[]>(() => loadChats());
  const [activeChatId, setActiveChatId] = useState<string>(newChatId);
  const activeChatRef = useRef(activeChatId);
  activeChatRef.current = activeChatId;
  const [speakReplies, setSpeak] = useState<boolean>(readSpeak);
  const [saveError, setSaveError] = useState('');
  const audioRef = useRef<HTMLAudioElement>(null);

  const stateRef = useRef(state);
  stateRef.current = state;
  const speakRef = useRef(speakReplies);
  speakRef.current = speakReplies;

  const session = useMemo(
    () =>
      new VoiceSession({
        ipc: deps.ipc ?? sharedIpc(),
        dispatch,
        history: () => historyOf(stateRef.current.messages, speakerName()),
        createClient: deps.createClient,
        fetchImpl: deps.fetchImpl,
        speakReplies: () => speakRef.current,
        audioElement: () => audioRef.current,
        chatId: () => activeChatRef.current,
      }),
    // One session object for the page's lifetime.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  // Chats also go to the app's chat file, so they are there after a restart (services/chatPersist).
  const persister = useMemo(
    () => createChatPersister(deps.ipc ?? sharedIpc(), (result) => setSaveError(result.ok ? '' : result.text)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  const savedSig = useRef(new Map<string, string>());
  const persist = useCallback(
    (id: string, messages: ChatState['messages']) => {
      const chat = upsertChat([], id, messages, Date.now())[0];
      if (!chat) return;
      // Only when something changed (opening a chat again does not rewrite it).
      const last = chat.messages[chat.messages.length - 1];
      const sig = `${chat.messages.length}:${last?.id}:${last?.text.length}`;
      if (savedSig.current.get(id) === sig) return;
      savedSig.current.set(id, sig);
      void persister.save(chat);
    },
    [persister],
  );

  useEffect(() => {
    void session.init();
    return () => session.dispose();
  }, [session]);

  // Status → Problems (services/problemWatch.ts): when a turn settles, its errors, failed tools and
  // "could not do it" replies are recorded once; so are the page's own uncaught errors.
  const problemSeen = useRef(new Set<string>());
  const problemSince = useRef(Date.now());
  useEffect(() => watchPageErrors(deps.ipc ?? sharedIpc()), [deps.ipc]);
  useEffect(() => {
    if (state.turn !== 'idle') return;
    sendProblems(deps.ipc ?? sharedIpc(), turnProblems(state.messages, problemSeen.current, problemSince.current));
  }, [state.turn, state.messages, deps.ipc]);

  // A character switch asked for in the conversation (tools/character.ts, services/recast.ts): the reply
  // under way finishes, then the call is opened again so the new character answers in its own voice and
  // says hello. The microphone comes back if it was on. A newer switch takes over from an older one.
  const recasts = useRef(0);
  useEffect(
    () =>
      onRecastDone((detail) => {
        const mine = ++recasts.current;
        const current = () => mine === recasts.current;
        void (async () => {
          const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
          const settled = () => stateRef.current.turn === 'idle' && !stateRef.current.botSpeaking;
          // Let the tool's answer reach the brain and its last words end (at most 15 s).
          await pause(400);
          for (let waited = 0; !settled() && waited < 15_000 && current(); waited += 200) await pause(200);
          if (!current()) return;
          // The orb is still opening out in the new look: the call changes under it.
          await pause(Math.round(RECAST_OPEN_MS / 2));
          if (!current()) return;
          const voice = session.isVoiceOn;
          // No conversation going (a switch on the Character page): the next one starts with the new character.
          if (!session.isOnline && !voice) {
            releaseSpeaker();
            return;
          }
          await session.hangup();
          // The old character's call is over: from here the replies are the new one's.
          releaseSpeaker();
          if (!current()) return;
          if (voice) await session.startVoice(undefined, false, 'character change');
          if (!current()) return;
          await session.cue(greetCue(detail.toName));
        })();
      }),
    [session],
  );

  // The classic lane (services/lane.ts): typed jobs go to the background work desk instead of the voice line.
  const lane = useLane();
  const desk = useMemo(() => deskFor(deps.ipc ?? sharedIpc()), [deps.ipc]);
  const deskChat = useMemo(
    () => createDeskChat({ desk, ipc: deps.ipc ?? sharedIpc(), dispatch, newId: () => `desk-${Date.now().toString(36)}-${++chatCounter}` }),
    [desk, deps.ipc, dispatch],
  );
  useEffect(() => deskChat.attach(), [deskChat]);

  // Routines (features/routines): their results, and the automatic daily brief, arrive as replies in the chat.
  useEffect(() => attachRoutineChat({ ipc: deps.ipc ?? sharedIpc(), dispatch, newId: () => `routine-${Date.now().toString(36)}-${++chatCounter}` }), [deps.ipc, dispatch]);
  useDailyBrief({ ipc: deps.ipc ?? sharedIpc(), fetchImpl: deps.fetchImpl, dispatch, newId: () => `dbrief-${Date.now().toString(36)}-${++chatCounter}` });

  const laneBefore = useRef<Lane | null>(null);
  useEffect(() => {
    const before = laneBefore.current;
    laneBefore.current = lane;
    if (before === null) {
      // Page start: nothing is started for the lane, but a job that ran through a reload is found again.
      void desk.recover();
      return;
    }
    if (before === lane) return;
    if (lane === 'classic') {
      // The work desk takes no speech, so the Jarvis Voice call ends; the desk gets ready.
      if (stateRef.current.connection !== 'offline' || stateRef.current.voice !== 'off') void session.hangup();
      void desk.warm();
    } else {
      // A running job goes on in the background; the engine may rest once it is done.
      void desk.idle();
    }
  }, [lane, desk, session]);

  // Leaving the page (a reload or the window closing): the engine is not kept warm for this lane.
  useEffect(() => {
    const onHide = () => {
      if (readLane() === 'classic') void desk.idle();
    };
    window.addEventListener('pagehide', onHide);
    return () => window.removeEventListener('pagehide', onHide);
  }, [desk]);

  // Keep the History rail in step with the open chat once a turn settles. At most one save a second
  // (the interpreter adds a line per sentence): the first at once, the rest gathered into the next.
  const chatsRef = useRef(chats);
  chatsRef.current = chats;
  const pendingSave = useRef<{ id: string; messages: ChatState['messages'] } | null>(null);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const writeSave = useCallback(() => {
    const due = pendingSave.current;
    pendingSave.current = null;
    if (!due) return;
    // Written here, not in a state updater, so it also lands when the page is going away.
    const next = upsertChat(chatsRef.current, due.id, due.messages, Date.now());
    chatsRef.current = next;
    saveChats(next);
    setChats(next);
    persist(due.id, due.messages);
  }, [persist]);
  const flushSave = useCallback(() => {
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = null;
    writeSave();
  }, [writeSave]);
  useEffect(() => {
    if (state.turn !== 'idle') return;
    pendingSave.current = { id: activeChatId, messages: state.messages };
    if (saveTimer.current) return;
    writeSave();
    // An empty chat (page start, a new chat) starts no wait.
    if (!state.messages.length) return;
    // The quiet second after a save: changes in it are saved together at its end.
    const quiet = () => {
      saveTimer.current = setTimeout(() => {
        saveTimer.current = null;
        if (!pendingSave.current) return;
        writeSave();
        quiet();
      }, 1000);
    };
    quiet();
  }, [state.turn, state.messages, activeChatId, writeSave]);
  useEffect(() => {
    window.addEventListener('pagehide', flushSave);
    return () => {
      window.removeEventListener('pagehide', flushSave);
      flushSave();
    };
  }, [flushSave]);

  const send = useCallback((text: string) => void (readLane() === 'classic' ? deskChat.send(text) : session.send(text)), [session, deskChat]);
  const stop = useCallback(() => void session.stop(), [session]);
  const startVoice = useCallback((options?: { greet?: boolean; by?: string }) => {
    if (readLane() !== 'classic') return void session.startVoice(undefined, options?.greet !== false, options?.by);
    // Wake word, clap or shortcut in the classic lane: say why no microphone opens (once, not per try).
    const last = stateRef.current.messages[stateRef.current.messages.length - 1];
    const text = lx('lane.micOff');
    if (!(last && last.role === 'notice' && last.text === text)) dispatch({ type: 'notice', id: `lane-${Date.now().toString(36)}-${++chatCounter}`, text, at: Date.now() });
  }, [session, dispatch]);
  const stopVoice = useCallback(() => session.stopVoice(), [session]);
  const localTurn = useCallback((text: string, reply: string) => dispatch({ type: 'local-turn', id: `quick-${Date.now().toString(36)}-${++chatCounter}`, text, reply, at: Date.now() }), [dispatch]);
  // A call from the phone always talks to Jarvis Voice, whichever lane the home screen shows.
  const startRemoteVoice = useCallback(
    async (microphone: MediaStream) => {
      await session.startVoice(microphone);
      return session.isVoiceOn;
    },
    [session],
  );
  const talk = useCallback((holding: boolean) => void session.talk(holding), [session]);
  const hangup = useCallback(() => void session.hangup(), [session]);
  // In the classic lane nobody speaks in this interface, so a cue is not taken.
  const cue = useCallback((text: string) => (readLane() === 'classic' ? Promise.resolve(false) : session.cue(text)), [session]);
  const dismissProblem = useCallback(() => dispatch({ type: 'dismiss-problem' }), []);

  /** A different chat means a different conversation: the engine session starts over with its history. */
  const switchTo = useCallback(
    (id: string, messages: ChatState['messages']) => {
      // The open chat is saved just below with its latest lines; a waiting save of it is not needed.
      pendingSave.current = null;
      setChats((list) => {
        const next = upsertChat(list, activeChatId, stateRef.current.messages, Date.now());
        saveChats(next);
        return next;
      });
      persist(activeChatId, stateRef.current.messages);
      // Also while a connect is still under way: its reply must not land in the chat being opened.
      void session.hangup();
      activeChatRef.current = id;
      setActiveChatId(id);
      dispatch({ type: 'load', messages });
    },
    [activeChatId, session, persist],
  );

  const newChat = useCallback(() => {
    if (!stateRef.current.messages.length) return;
    switchTo(newChatId(), []);
  }, [switchTo]);

  const openChat = useCallback(
    (id: string) => {
      if (id === activeChatId) return;
      const chat = chats.find((c) => c.id === id);
      if (chat) switchTo(id, chat.messages);
    },
    [activeChatId, chats, switchTo],
  );

  const forgetChat = useCallback(
    (id: string) => {
      savedSig.current.delete(id);
      if (id === activeChatRef.current) {
        // Not saved on the way out (switchTo would write it back): a new, empty chat takes its place.
        pendingSave.current = null;
        void session.hangup();
        const fresh = newChatId();
        activeChatRef.current = fresh;
        setActiveChatId(fresh);
        dispatch({ type: 'load', messages: [] });
      } else if (pendingSave.current?.id === id) pendingSave.current = null;
      const next = chatsRef.current.filter((c) => c.id !== id);
      chatsRef.current = next;
      saveChats(next);
      setChats(next);
    },
    [session],
  );

  const setSpeakReplies = useCallback((on: boolean) => {
    setSpeak(on);
    try {
      localStorage.setItem(SPEAK_KEY, on ? '1' : '0');
    } catch {
      /* not kept */
    }
  }, []);

  const levels = useCallback(() => session.levels(), [session]);
  const diagnostics = useCallback(() => session.diagnostics(), [session]);
  const setListenMode = useCallback((mode: 'conversation' | 'ptt') => dispatch({ type: 'listen-mode', mode }), []);

  return { state, chats, activeChatId, speakReplies, audioRef, levels, diagnostics, send, stop, startVoice, startRemoteVoice, stopVoice, localTurn, talk, hangup, newChat, openChat, forgetChat, dismissProblem, setSpeakReplies, setListenMode, saveError, cue };
}
