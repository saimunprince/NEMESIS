import { stagePictures, withAttachments } from '../../services/attachments';
import { useEffect, useRef } from 'react';
import type { IpcClient } from '../../services/ipc';
import type { Message, Turn, Voice } from '../../state/chatMachine';
import { displayText } from '../../state/displayText';
import { readLane, type Lane } from '../../services/lane';
import type { RelaySubmit } from './protocol';
import { withAreaAsk } from './note';

/** A question with no end of its turn after this long is given up in its box (first value). */
export const RELAY_TIMEOUT_MS = 180_000;
/** How long the cockpit's chat waits for the work desk's report. After that the report comes as a notice, like any other. */
export const DESK_WAIT_MS = 300_000;

/** The parts of the chat hook (hooks/useJarvis.ts) the relay uses. */
export interface RelayJarvis {
  state: { messages: Message[]; turn: Turn; voice: Voice };
  send: (text: string) => void;
  startVoice: (options?: { greet?: boolean; by?: string }) => void;
  newChat?: () => void;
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

/** Work desk: what it said on taking the job, and its report or its failure once there is one. */
export function deskAfter(messages: readonly Message[], userId: string): { found: boolean; taken: string; report: string; failed: string } {
  const at = messages.findIndex((m) => m.id === userId);
  const out = { found: at >= 0, taken: '', report: '', failed: '' };
  if (at < 0) return out;
  for (const m of messages.slice(at + 1)) {
    if (m.role === 'user') break;
    if (m.role === 'assistant') out.report = displayText(m.text).trim() || out.report;
    else if (m.role === 'error') out.failed = m.text;
    // The first notice says the desk has the job; one after it says that it stopped or failed.
    else if (m.role === 'notice') { if (out.taken) out.failed = m.text; else out.taken = m.text; }
  }
  return out;
}

interface Pending {
  desk: boolean;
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
    /** The cockpit's files as the chat box sends them: pictures staged first, others by their own path. */
    const attached = async (q: RelaySubmit): Promise<string | null> => {
      const files = q.files ?? [];
      const staged = await stagePictures(ipc, files.flatMap((f) => ('data' in f ? [f] : [])));
      if (!staged.ok) return null;
      let next = 0;
      return withAttachments(q.text, files.map((f) => ('data' in f ? staged.files[next++] : f)));
    };
    const take = async (q: RelaySubmit): Promise<void> => {
      if (typeof q.id !== 'string' || typeof q.text !== 'string') return;
      const { jarvis: j, locked: shut } = live.current;
      if (shut) return answer(q.id, '', true, 'locked');
      // The classic lane sends typed lines to the background work desk, which answers later as a
      // report and has no `take_screenshot` with `area`: the box says so instead of a blank answer.
      const desk = lane() === 'classic';
      if (desk && q.kind !== 'cockpit') return answer(q.id, '', true, 'lane');
      const withFiles = q.kind === 'cockpit' && q.files?.length ? await attached(q).catch(() => null) : undefined;
      if (withFiles === null) return answer(q.id, '', true, 'failed');
      if (q.kind === 'cockpit' && q.fresh === true && j.state.voice === 'off') {
        j.newChat?.();
        // The new, empty conversation is there from the next drawing on.
        await new Promise((done) => setTimeout(done, 60));
        if (live.current.locked) return answer(q.id, '', true, 'locked');
      }
      const words = withFiles !== undefined ? withFiles : q.kind === 'area' ? withAreaAsk(q.text, typeof q.areaId === 'string' ? q.areaId : '', q.voice === true) : q.text.trim();
      if (!words) return answer(q.id, '', true, 'failed');
      // Taken: main stops waiting for the page and shows "waiting for the answer".
      answer(q.id, '', false);
      const at = now();
      pending.current = { desk, id: q.id, text: words, since: at, started: at, userId: null, last: '' };
      if (q.voice === true && j.state.voice === 'off') j.startVoice({ greet: false, by: 'ask box' });
      live.current.jarvis.send(words);
    };
    const off = ipc.on('ask-relay:submit', (q: RelaySubmit) => void take(q));
    const timer = setInterval(() => {
      const p = pending.current;
      if (p && now() - p.started > (p.desk ? DESK_WAIT_MS : RELAY_TIMEOUT_MS)) {
        pending.current = null;
        // The desk has the job and goes on with it: that is no failure.
        if (p.desk && p.last) answer(p.id, p.last, true);
        else answer(p.id, p.last, true, 'timeout');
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
    if (p.desk) {
      const d = deskAfter(messages, p.userId);
      if (!d.found) return finish(p.last, 'failed');
      if (d.report || d.failed) return finish(d.report || d.failed);
      if (d.taken && d.taken !== p.last) {
        p.last = d.taken;
        void ipc.invoke('ask-relay:answer', { id: p.id, text: d.taken, done: false });
      }
      return;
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
