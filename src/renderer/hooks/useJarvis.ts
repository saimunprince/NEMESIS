import { createContext, useCallback, useContext, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { chatReducer, historyOf, initialChatState, type ChatAction, type ChatState } from '../state/chatMachine';
import { logs } from '../services/logs';
import { loadChats, saveChats, upsertChat, type Chat } from '../state/chats';
import { ipc as sharedIpc, type IpcClient } from '../services/ipc';
import { VoiceSession, type ClientFactory } from '../services/voiceSession';
import type { FetchLike } from '../services/engine';
import { createChatPersister } from '../services/chatPersist';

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
  send: (text: string) => void;
  stop: () => void;
  startVoice: () => void;
  stopVoice: () => void;
  talk: (holding: boolean) => void;
  hangup: () => void;
  newChat: () => void;
  openChat: (id: string) => void;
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
  // Every action also leaves a line in the window's log (Status → Logs); what was said is not in it.
  const dispatch = useCallback((action: ChatAction) => {
    logs().recordAction(action);
    rawDispatch(action);
  }, []);
  const [chats, setChats] = useState<Chat[]>(() => loadChats());
  const [activeChatId, setActiveChatId] = useState<string>(newChatId);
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
        history: () => historyOf(stateRef.current.messages),
        createClient: deps.createClient,
        fetchImpl: deps.fetchImpl,
        speakReplies: () => speakRef.current,
        audioElement: () => audioRef.current,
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

  // Keep the History rail in step with the open chat once a turn settles.
  useEffect(() => {
    if (state.turn !== 'idle') return;
    setChats((list) => {
      const next = upsertChat(list, activeChatId, state.messages, Date.now());
      saveChats(next);
      return next;
    });
    persist(activeChatId, state.messages);
  }, [state.turn, state.messages, activeChatId, persist]);

  const send = useCallback((text: string) => void session.send(text), [session]);
  const stop = useCallback(() => void session.stop(), [session]);
  const startVoice = useCallback(() => void session.startVoice(), [session]);
  const stopVoice = useCallback(() => session.stopVoice(), [session]);
  const talk = useCallback((holding: boolean) => void session.talk(holding), [session]);
  const hangup = useCallback(() => void session.hangup(), [session]);
  const cue = useCallback((text: string) => session.cue(text), [session]);
  const dismissProblem = useCallback(() => dispatch({ type: 'dismiss-problem' }), []);

  /** A different chat means a different conversation: the engine session starts over with its history. */
  const switchTo = useCallback(
    (id: string, messages: ChatState['messages']) => {
      setChats((list) => {
        const next = upsertChat(list, activeChatId, stateRef.current.messages, Date.now());
        saveChats(next);
        return next;
      });
      persist(activeChatId, stateRef.current.messages);
      // Also while a connect is still under way: its reply must not land in the chat being opened.
      void session.hangup();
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

  const setSpeakReplies = useCallback((on: boolean) => {
    setSpeak(on);
    try {
      localStorage.setItem(SPEAK_KEY, on ? '1' : '0');
    } catch {
      /* not kept */
    }
  }, []);

  const levels = useCallback(() => session.levels(), [session]);
  const setListenMode = useCallback((mode: 'conversation' | 'ptt') => dispatch({ type: 'listen-mode', mode }), []);

  return { state, chats, activeChatId, speakReplies, audioRef, levels, send, stop, startVoice, stopVoice, talk, hangup, newChat, openChat, dismissProblem, setSpeakReplies, setListenMode, saveError, cue };
}
