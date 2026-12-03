/**
 * Earlier chats: the app's chat file (electron/services/chat-store.js, userData/chats.json), as the
 * classic interface wrote it. Read through load-chats; a delete writes the list back through
 * save-chats without the one chat, after reading the file again so nothing newer is lost.
 */
import type { IpcClient } from '../../services/ipc';
import { t } from '../../i18n';
import type { StoredChat } from '../../types/ipc';

export interface PastMessage {
  role: 'user' | 'assistant';
  text: string;
  at: number | null;
  voice: boolean;
}

export interface PastChat {
  id: string;
  title: string;
  messages: PastMessage[];
  /** Time of the last message (null when none has a time). */
  at: number | null;
}

const MAX_TITLE = 60;

export function normalizeChat(raw: StoredChat): PastChat | null {
  if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || !raw.id) return null;
  const messages: PastMessage[] = [];
  for (const m of Array.isArray(raw.messages) ? raw.messages : []) {
    if (!m || typeof m !== 'object') continue;
    if (m.role !== 'user' && m.role !== 'assistant') continue;
    const text = typeof m.text === 'string' ? m.text.trim() : '';
    if (!text) continue;
    messages.push({ role: m.role, text, at: typeof m.timestamp === 'number' && Number.isFinite(m.timestamp) ? m.timestamp : null, voice: m.source === 'voice' });
  }
  if (!messages.length) return null;
  const firstUser = messages.find((m) => m.role === 'user');
  const fallback = (firstUser?.text ?? messages[0].text).replace(/\s+/g, ' ');
  const given = typeof raw.title === 'string' ? raw.title.trim() : '';
  const title = given || (fallback.length > MAX_TITLE ? `${fallback.slice(0, MAX_TITLE - 1)}…` : fallback);
  const times = messages.map((m) => m.at).filter((t): t is number => t !== null);
  return { id: raw.id, title, messages, at: times.length ? Math.max(...times) : null };
}

/** Newest first; chats without any time go last, in file order. */
export function normalizeChats(raw: unknown): PastChat[] {
  if (!Array.isArray(raw)) return [];
  const out = raw.map((c) => normalizeChat(c as StoredChat)).filter((c): c is PastChat => c !== null);
  return out.map((c, i) => ({ c, i })).sort((a, b) => (b.c.at ?? -Infinity) - (a.c.at ?? -Infinity) || a.i - b.i).map(({ c }) => c);
}

export type PastResult = { ok: true; chats: PastChat[] } | { ok: false; text: string };

export async function loadPastChats(ipc: IpcClient): Promise<PastResult> {
  const res = await ipc.invoke('load-chats');
  if (Array.isArray(res)) return { ok: true, chats: normalizeChats(res) };
  // No file yet: load-chats answers null, which the client reports as `empty`.
  if (res && (res as { code?: string }).code === 'empty') return { ok: true, chats: [] };
  return { ok: false, text: (res as { message?: string })?.message || t('history.earlierError') };
}

/** Remove one chat from the file. Reads the file again first; refuses when it cannot. */
export async function deletePastChat(ipc: IpcClient, id: string): Promise<{ ok: true } | { ok: false; text: string }> {
  const res = await ipc.invoke('load-chats');
  if (!Array.isArray(res)) return { ok: false, text: t('pastChat.readFileError') };
  const kept = res.filter((c) => !(c && typeof c === 'object' && (c as StoredChat).id === id));
  if (kept.length === res.length) return { ok: true };
  const saved = await ipc.invoke('save-chats', kept);
  if (saved && (saved as { ok?: boolean; success?: boolean }).ok === false) return { ok: false, text: (saved as { message?: string }).message || t('pastChat.deleteError') };
  return { ok: true };
}
