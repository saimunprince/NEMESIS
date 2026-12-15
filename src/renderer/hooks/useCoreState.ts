import { useEffect, useMemo, useRef, useState } from 'react';
import type { ChatState } from '../state/chatMachine';
import { COMPLETED_MS, coreStateOf, subsystemsOf, turnCompleted, type CoreState, type Subsystems } from '../state/coreState';
import type { IpcClient } from '../services/ipc';

export const WAKE_FLASH_MS = 2500;

/**
 * The core's state for the page: the pure machine (state/coreState.ts) plus the two things that
 * need a clock: the short "completed" pulse after a turn whose tool succeeded, and the note that
 * the wake word was just heard (the real `wake-word-detected` event from the listener).
 */
export function useCoreState(chat: ChatState, approvals: number, ipc: IpcClient, onWake?: (message?: unknown) => void): { core: CoreState; sub: Subsystems; wakeWord: boolean | null; wakeHeard: boolean } {
  const [completedUntil, setCompletedUntil] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const [wakeWord, setWakeWord] = useState<boolean | null>(null);
  const [wakeHeard, setWakeHeard] = useState(false);
  const before = useRef(chat);
  const onWakeRef = useRef(onWake);
  onWakeRef.current = onWake;

  useEffect(() => {
    const prev = before.current;
    before.current = chat;
    if (!turnCompleted(prev, chat)) return;
    setNow(Date.now());
    setCompletedUntil(Date.now() + COMPLETED_MS);
  }, [chat]);

  // The pulse's own clock. It must not hang on `chat`: chat changes again right after a turn
  // (levels, the next transcript), and a timer cleared by that change left "Done" up for good.
  useEffect(() => {
    if (!completedUntil) return;
    const wait = completedUntil - Date.now();
    if (wait <= 0) {
      setNow(Date.now());
      return;
    }
    const timer = setTimeout(() => setNow(Date.now()), wait + 20);
    return () => clearTimeout(timer);
  }, [completedUntil]);

  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const read = () =>
      void ipc.invoke('get-wake-word-enabled').then((res) => {
        if (live) setWakeWord(typeof res === 'boolean' ? res : null);
      });
    read();
    window.addEventListener('focus', read);
    window.addEventListener('jarvis:wake-word', read);
    const off = ipc.on('wake-word-detected', (message?: unknown) => {
      setWakeHeard(true);
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => setWakeHeard(false), WAKE_FLASH_MS);
      onWakeRef.current?.(message);
    });
    return () => {
      live = false;
      if (timer) clearTimeout(timer);
      window.removeEventListener('focus', read);
      window.removeEventListener('jarvis:wake-word', read);
      off();
    };
  }, [ipc]);

  const core = coreStateOf({ chat, approvals, completedUntil, now });
  const sub = useMemo(() => subsystemsOf(chat, approvals), [chat, approvals]);
  return { core, sub, wakeWord, wakeHeard };
}
