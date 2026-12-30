/**
 * Chats typed or spoken in this interface go into the app's chat file (userData/chats.json), so
 * they show under "Earlier" after a restart.
 *
 * PS-02: each save sends ONE chat (`chats:upsert`). The main process keeps the list, puts the chat
 * in (replaced by id with its other fields kept, or added first), applies the size limit (older
 * chats go to an archive file, never deleted) and writes a moment later. The page no longer reads
 * the whole file back and sends the whole list on every turn.
 */
import type { IpcClient } from './ipc';
import type { StoredChat, StoredMessage } from '../types/ipc';
import type { Chat } from '../state/chats';

/** The chat file's shape (id, title, messages, timestamp). */
export function toStoredChat(chat: Chat): StoredChat | null {
  const messages: StoredMessage[] = [];
  for (const m of chat.messages) {
    if ((m.role !== 'user' && m.role !== 'assistant') || !m.text.trim()) continue;
    // `stopped` is kept, so a reply that was cut off does not read as a whole answer after a restart.
    messages.push({ id: m.id, role: m.role, text: m.text, timestamp: m.at, source: m.via === 'voice' ? 'voice' : 'chat', ...(m.role === 'assistant' && m.stopped ? { stopped: true } : {}) });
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

/** Write one chat into the file. Never throws. */
export async function persistChat(ipc: IpcClient, chat: Chat): Promise<PersistResult & { stored?: StoredChat }> {
  const stored = toStoredChat(chat);
  if (!stored) return { ok: true, skipped: true };
  const saved = await ipc.invoke('chats:upsert', stored);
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
  let running: Promise<void> | null = null;

  const drain = async () => {
    while (waiting.size) {
      const [id, chat] = waiting.entries().next().value as [string, Chat];
      waiting.delete(id);
      onResult(await persistChat(ipc, chat));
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
