import { useEffect, useRef } from 'react';
import type { IpcClient } from '../../services/ipc';
import type { Message, Turn, Voice } from '../../state/chatMachine';
import { displayText } from '../../state/displayText';
import { readLane, type Lane } from '../../services/lane';
import type { RelaySubmit } from './protocol';
import { withAreaAsk } from './note';

/** A question with no end of its turn after this long is given up in its box (first value). */
export const RELAY_TIMEOUT_MS = 180_000;

/** The parts of the chat hook (hooks/useJarvis.ts) the relay uses. */
export interface RelayJarvis {
  state: { messages: Message[]; turn: Turn; voice: Voice };
  send: (text: string) => void;
  startVoice: (options?: { greet?: boolean }) => void;
}

/** The user line a sent question became: the newest typed line with exactly these words, at or after `since`. */
export function findSent(messages: readonly Message[], text: string, since: number): string | null {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i];
    if (m.role === 'user' && m.via === 'typed' && m.text === text && m.at >= since) return m.id;
  }
  return null;
}

/** The reply to the user line `userId` so far: its assistant lines (as the chat shows them), up to the next user line. */
export function replyAfter(messages: readonly Message[], userId: string): { found: boolean; text: string; failed: boolean } {
  const at = messages.findIndex((m) => m.id === userId);
  if (at < 0) return { found: false, text: '', failed: false };
  const parts: string[] = [];
  let failed = false;
  for (const m of messages.slice(at + 1)) {
    if (m.role === 'user') break;
    if (m.role === 'assistant') {
      const shown = displayText(m.text).trim();
      if (shown) parts.push(shown);
    }
    if (m.role === 'error') failed = true;
  }
  return { found: true, text: parts.join('\n\n'), failed };
}

interface Pending {
  id: string;
  text: string;
  since: number;
  started: number;
  userId: string | null;
  last: string;
}

/**
 * Plans R2 / R8, the main window's side: a question from the answer box beside the mouse or beside
 * a selected area (`ask-relay:submit`) is sent as a typed message, through the same path as the
 * chat box, and its reply goes back as it grows (`ask-relay:answer`), ending when the turn ends.
 * Behind the lock nothing is sent. A question about an area carries the note that tells the brain
 * to look at it with its screenshot tool (note.ts).
 */
export function useAskRelay(ipc: IpcClient, jarvis: RelayJarvis, locked: boolean, now: () => number = Date.now, lane: () => Lane = readLane): void {
  const live = useRef({ jarvis, locked });
  live.current = { jarvis, locked };
  const pending = useRef<Pending | null>(null);

  useEffect(() => {
    const answer = (id: string, text: string, done: boolean, error?: string) =>
      void ipc.invoke('ask-relay:answer', { id, text, done, ...(error ? { error } : {}) });
    const off = ipc.on('ask-relay:submit', (q: RelaySubmit) => {
      if (typeof q.id !== 'string' || typeof q.text !== 'string') return;
      const { jarvis: j, locked: shut } = live.current;
      if (shut) return answer(q.id, '', true, 'locked');
      // The classic lane sends typed lines to the background work desk, which answers later as a
      // report and has no `take_screenshot` with `area`: the box says so instead of a blank answer.
      if (lane() === 'classic') return answer(q.id, '', true, 'lane');
      const words = q.kind === 'area' ? withAreaAsk(q.text, typeof q.areaId === 'string' ? q.areaId : '', q.voice === true) : q.text.trim();
      if (!words) return answer(q.id, '', true, 'failed');
      // Taken: main stops waiting for the page and shows "waiting for the answer".
      answer(q.id, '', false);
      const at = now();
      pending.current = { id: q.id, text: words, since: at, started: at, userId: null, last: '' };
      if (q.voice === true && j.state.voice === 'off') j.startVoice({ greet: false });
      j.send(words);
    });
    const timer = setInterval(() => {
      const p = pending.current;
      if (p && now() - p.started > RELAY_TIMEOUT_MS) {
        pending.current = null;
        answer(p.id, p.last, true, 'timeout');
      }
    }, 5000);
    return () => {
      off();
      clearInterval(timer);
    };
  }, [ipc, now, lane]);

  const { messages, turn } = jarvis.state;
  useEffect(() => {
    const p = pending.current;
    if (!p) return;
    const finish = (text: string, error?: string) => {
      pending.current = null;
      void ipc.invoke('ask-relay:answer', { id: p.id, text, done: true, ...(error ? { error } : {}) });
    };
    if (!p.userId) {
      p.userId = findSent(messages, p.text, p.since);
      if (!p.userId) return;
    }
    const reply = replyAfter(messages, p.userId);
    // The conversation was changed under it (a new chat): the box keeps what it had.
    if (!reply.found) return finish(p.last, 'failed');
    // The turn ended: never "done" with nothing to show (the box would look answered when it was not).
    if (turn === 'idle') return finish(reply.text, reply.text ? undefined : 'failed');
    if (reply.text !== p.last) {
      p.last = reply.text;
      void ipc.invoke('ask-relay:answer', { id: p.id, text: reply.text, done: false });
    }
  }, [ipc, messages, turn]);
}
