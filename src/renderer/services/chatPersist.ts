/**
 * Chats typed or spoken in this interface go into the app's chat file (userData/chats.json, the
 * same file the classic interface writes), so they show under "Earlier" after a restart.
 *
 * Read-modify-write, carefully: the file is read again before every write, the one chat is put in
 * (replaced by id, or added at the top), and the rest goes back untouched. If the file cannot be
 * read, nothing is written — an unreadable file is never replaced by a short list.
 */
import type { IpcClient } from './ipc';
import type { StoredChat, StoredMessage } from '../types/ipc';
import type { Chat } from '../state/chats';

/** The shape the classic interface writes (id, title, messages, timestamp). */
export function toStoredChat(chat: Chat): StoredChat | null {
  const messages: StoredMessage[] = [];
  for (const m of chat.messages) {
    if ((m.role !== 'user' && m.role !== 'assistant') || !m.text.trim()) continue;
    messages.push({ id: m.id, role: m.role, text: m.text, timestamp: m.at, source: m.via === 'voice' ? 'voice' : 'chat' });
  }
  if (!messages.some((m) => m.role === 'user')) return null;
  return { id: chat.id, title: chat.title || 'New Chat', messages, timestamp: chat.updatedAt, ui: 'next' };
}

/** The file's list with this chat in it: replaced where it was, else first. Other entries are kept as they are. */
export function mergeStoredChat(existing: readonly unknown[], chat: StoredChat): unknown[] {
  const at = existing.findIndex((c) => c !== null && typeof c === 'object' && (c as StoredChat).id === chat.id);
  if (at < 0) return [chat, ...existing];
  const next = [...existing];
  next[at] = { ...(existing[at] as object), ...chat };
  return next;
}

export type PersistResult = { ok: true; skipped?: boolean } | { ok: false; text: string };

/**
 * Write one chat into the file. Never throws; refuses when the file cannot be read.
 * `alsoKeep`: chats this page wrote earlier. The main process writes in the background, so a read
 * right after a write can still see the older file; putting them in again means none gets lost.
 */
export async function persistChat(ipc: IpcClient, chat: Chat, alsoKeep: readonly StoredChat[] = []): Promise<PersistResult & { stored?: StoredChat }> {
  const stored = toStoredChat(chat);
  if (!stored) return { ok: true, skipped: true };
  const res = await ipc.invoke('load-chats');
  let existing: unknown[];
  if (Array.isArray(res)) existing = res;
  // No file yet: load-chats answers null, which the IPC client reports as `empty`.
  else if (res && (res as { code?: string }).code === 'empty') existing = [];
  else return { ok: false, text: 'The chat file could not be read, so this chat was not saved to it.' };
  let merged = existing;
  for (const kept of alsoKeep) if (kept.id !== stored.id) merged = mergeStoredChat(merged, kept);
  merged = mergeStoredChat(merged, stored);
  if (merged.length < existing.length) return { ok: false, text: 'Saving would have dropped chats, so nothing was written.' };
  const saved = await ipc.invoke('save-chats', merged);
  if (!saved || (saved as { ok?: boolean }).ok === false || (saved as { success?: boolean }).success === false) {
    return { ok: false, text: (saved as { message?: string })?.message || 'The chat file could not be written.' };
  }
  return { ok: true, stored };
}

/**
 * One writer for the page: saves run one after another, and while one runs only the newest
 * version of each chat waits (a burst of turns becomes one more write, not many).
 */
export function createChatPersister(ipc: IpcClient, onResult: (result: PersistResult) => void = () => {}) {
  const waiting = new Map<string, Chat>();
  const written = new Map<string, StoredChat>();
  let running: Promise<void> | null = null;

  const drain = async () => {
    while (waiting.size) {
      const [id, chat] = waiting.entries().next().value as [string, Chat];
      waiting.delete(id);
      const result = await persistChat(ipc, chat, [...written.values()]);
      if (result.ok && result.stored) written.set(id, result.stored);
      onResult(result);
    }
    running = null;
  };

  return {
    save(chat: Chat): Promise<void> {
      waiting.set(chat.id, chat);
      if (!running) running = drain();
      return running;
    },
    /** Resolves when nothing is waiting (tests). */
    idle(): Promise<void> {
      return running ?? Promise.resolve();
    },
  };
}
