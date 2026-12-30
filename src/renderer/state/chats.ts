/**
 * The chats of this app session (the History rail). Kept in sessionStorage, so a reload or an
 * interface switch does not lose them; closing the app does. Full history is a later round.
 */
import type { Message } from './chatMachine';

export interface Chat {
  id: string;
  title: string;
  messages: Message[];
  updatedAt: number;
}

const KEY = 'jarvis-next:chats';
const MAX_CHATS = 30;
const MAX_TITLE = 60;

export function titleOf(messages: Message[]): string {
  const first = messages.find((m) => m.role === 'user' && m.text.trim());
  if (!first) return '';
  const line = first.text.trim().replace(/\s+/g, ' ');
  return line.length > MAX_TITLE ? `${line.slice(0, MAX_TITLE - 1)}…` : line;
}

/** Put the current chat's messages into the list (newest first). Empty chats are not listed. */
export function upsertChat(chats: Chat[], id: string, messages: Message[], now: number): Chat[] {
  // `stopping` is a state of the running page, never of a kept chat: it reads back as stopped.
  const kept = messages.filter((m) => m.role !== 'notice').map((m) => {
    const rest: Message = { ...m, live: false };
    delete rest.stopping;
    // A tool whose end was still awaited when the chat was kept: no answer for it is known.
    if (rest.cut === 'asked') rest.cut = 'unknown';
    return rest;
  });
  const rest = chats.filter((c) => c.id !== id);
  if (!kept.some((m) => m.role === 'user')) return rest;
  return [{ id, title: titleOf(kept), messages: kept, updatedAt: now }, ...rest].slice(0, MAX_CHATS);
}

export function loadChats(storage: Pick<Storage, 'getItem'> | null = safeStorage()): Chat[] {
  try {
    const raw = storage?.getItem(KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((c) => c && typeof c.id === 'string' && Array.isArray(c.messages)) : [];
  } catch {
    return [];
  }
}

/**
 * Keep the list for a reload. sessionStorage holds ~5 MB: when the list is bigger, fewer whole chats
 * are kept (the newest first), never part of one — a reload would bring a cut chat back as the whole
 * of it and it would be saved over its full history (chats.json keeps every chat in full).
 * Returns how many chats were kept.
 */
export function saveChats(chats: Chat[], storage: Pick<Storage, 'setItem'> | null = safeStorage()): number {
  if (!storage) return 0;
  for (let keep = chats.length; ; keep = Math.floor(keep / 2)) {
    try {
      storage.setItem(KEY, JSON.stringify(chats.slice(0, keep)));
      return keep;
    } catch {
      if (keep === 0) return 0; // blocked: the list just is not kept
    }
  }
}

function safeStorage(): Storage | null {
  try {
    return typeof sessionStorage === 'undefined' ? null : sessionStorage;
  } catch {
    return null;
  }
}
