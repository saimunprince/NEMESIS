/**
 * Earlier chats: the app's chat file (electron/services/chat-store.js, userData/chats.json).
 * Read through load-chats. A delete or a rename is one request to the main process
 * (chats:delete, chats:rename), which changes the stored list itself: this page never writes
 * the whole list back, so a save of the live chat that is on its way cannot be lost (BL-07).
 */
import type { IpcClient } from '../../services/ipc';
import { t } from '../../i18n';
import { cx } from '../chat/strings';
import type { StoredChat } from '../../types/ipc';

export interface PastMessage {
  role: 'user' | 'assistant';
  text: string;
  at: number | null;
  voice: boolean;
  /** assistant: the reply was cut off (stopped by the user, or the engine went away). */
  stopped: boolean;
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
    messages.push({ role: m.role, text, at: typeof m.timestamp === 'number' && Number.isFinite(m.timestamp) ? m.timestamp : null, voice: m.source === 'voice', stopped: m.role === 'assistant' && m.stopped === true });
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

type Answer = { ok?: boolean; success?: boolean; error?: string; code?: string; message?: string; title?: string } | null | undefined;
const refusedBy = (res: Answer): boolean => !res || res.ok === false || res.success !== true;

/** Remove one chat from the file (main does it on the stored list). A chat that is already gone counts as removed. */
export async function deletePastChat(ipc: IpcClient, id: string): Promise<{ ok: true } | { ok: false; text: string }> {
  const res = (await ipc.invoke('chats:delete', { id })) as Answer;
  if (refusedBy(res)) {
    if (res?.error === 'read_failed') return { ok: false, text: t('pastChat.readFileError') };
    return { ok: false, text: res?.message || t('pastChat.deleteError') };
  }
  return { ok: true };
}

/** Titles this page has changed: the file is written in the background, so lists use these until the next read shows them. */
const renamed = new Map<string, string>();
const renameListeners = new Set<() => void>();
let renameRound = 0;

export const renamedTitle = (id: string): string | undefined => renamed.get(id);
export const renameVersion = (): number => renameRound;
export function onRename(listener: () => void): () => void {
  renameListeners.add(listener);
  return () => renameListeners.delete(listener);
}

/** Tests only: forget the titles changed on this page. */
export function resetRenamesForTests(): void {
  renamed.clear();
  renameRound += 1;
}

/** Give one saved chat a new title (main does it on the stored list); every other chat and field stays untouched. */
export async function renamePastChat(ipc: IpcClient, id: string, title: string): Promise<{ ok: true; title: string } | { ok: false; text: string }> {
  const clean = title.replace(/\s+/g, ' ').trim().slice(0, 120);
  if (!clean) return { ok: false, text: cx('pastChat.renameEmpty') };
  // Main marks the title as set by the user (titleSet), so the chat's next turn keeps it instead of the automatic one.
  const res = (await ipc.invoke('chats:rename', { id, title: clean })) as Answer;
  if (refusedBy(res)) {
    if (res?.error === 'not_found') return { ok: false, text: cx('pastChat.renameGone') };
    if (res?.error === 'read_failed') return { ok: false, text: cx('pastChat.renameReadError') };
    if (res?.error === 'bad_title') return { ok: false, text: cx('pastChat.renameEmpty') };
    return { ok: false, text: res?.message || cx('pastChat.renameError') };
  }
  renamed.set(id, clean);
  renameRound += 1;
  renameListeners.forEach((fn) => fn());
  return { ok: true, title: clean };
}

/** Does the chat's title or any of its messages hold these words? (case ignored; every word must be there) */
export function chatMatches(chat: { title: string; messages: readonly { text: string }[] }, query: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = `${chat.title}\n${chat.messages.map((m) => m.text).join('\n')}`.toLowerCase();
  return words.every((w) => hay.includes(w));
}

/** One chat as a plain Markdown text: title, then each message with who said it and when. */
export function chatAsText(chat: PastChat, names: { you: string; jarvis: string }, when: (at: number) => string): string {
  const lines = [`# ${chat.title}`, ''];
  for (const m of chat.messages) {
    lines.push(`**${m.role === 'user' ? names.you : names.jarvis}**${m.at ? ` (${when(m.at)})` : ''}`, m.text, '');
  }
  return `${lines.join('\n').trimEnd()}\n`;
}

/** A safe file name from a chat title. */
export function chatFileName(title: string): string {
  const base = title
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60)
    .replace(/[. ]+$/, '');
  return `${base || 'chat'}.md`;
}

/**
 * Hand a text to the app's own download path (it asks where to save). False when this page cannot
 * make a file link at all.
 */
export function downloadText(name: string, text: string): boolean {
  if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function' || typeof document === 'undefined') return false;
  const url = URL.createObjectURL(new Blob([text], { type: 'text/markdown;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.style.display = 'none';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return true;
}
