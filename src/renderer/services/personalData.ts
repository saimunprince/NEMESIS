/**
 * Notes and to-dos for the Notes and To-dos pages and the left-rail checkboxes. Same tables and the
 * same store as the brain's manage_notes / manage_tasks tools (services/tools/dataStore.ts): the
 * local store on this PC or, signed in, the account's project. Every call answers; none throws.
 */
import type { IpcClient } from './ipc';
import type { FetchLike } from './engine';
import { ID_PATTERN, openDataStore, type DataStore, type StoreFailure } from './tools/dataStore';
import { t as say, type MessageKey } from '../i18n';

export interface Note {
  id: string;
  title: string;
  body: string;
  pinned: boolean;
  updatedAt: string | null;
}

export interface TodoItem {
  id: string;
  title: string;
  dueAt: string | null;
  allDay: boolean;
  done: boolean;
  focus: boolean;
  completedAt: string | null;
}

/**
 * `error` is a sentence in the interface language; `code` says which failure it is. A delete that
 * found the row already gone answers ok with `already: true`.
 */
export type DataCode =
  | 'store_off' | 'refused' | 'status' | 'unreachable'
  | 'bad_id' | 'note_empty' | 'note_gone' | 'save_not_confirmed'
  | 'todo_empty' | 'todo_needs_words' | 'todo_not_confirmed' | 'todo_gone' | 'not_deleted';
export type Failed = { ok: false; error: string; code: DataCode };
export type Answer<T> = { ok: true; value: T; already?: true } | Failed;

const WORDS: Record<Exclude<DataCode, 'refused' | 'status' | 'unreachable'>, MessageKey> = {
  store_off: 'data.err.storeOff',
  bad_id: 'data.err.badId',
  note_empty: 'data.err.noteEmpty',
  note_gone: 'data.err.noteGone',
  save_not_confirmed: 'data.err.saveNotConfirmed',
  todo_empty: 'data.err.todoEmpty',
  todo_needs_words: 'data.err.todoNeedsWords',
  todo_not_confirmed: 'data.err.todoNotConfirmed',
  todo_gone: 'data.err.todoGone',
  not_deleted: 'data.err.notDeleted',
};

const failed = (code: keyof typeof WORDS): Failed => ({ ok: false, code, error: say(WORDS[code]) });

/** A failed store call, in the interface language (the store's own detail stays as it came). */
function storeFailed(f: StoreFailure): Failed {
  if (f.code === 'store_off') return failed('store_off');
  if (f.code === 'refused') return { ok: false, code: 'refused', error: say('data.err.refused', { detail: f.detail ?? String(f.status ?? '') }) };
  if (f.code === 'status') return { ok: false, code: 'status', error: say('data.err.status', { status: f.status ?? 0 }) };
  return { ok: false, code: 'unreachable', error: f.detail ? say('data.err.unreachableDetail', { detail: f.detail }) : say('data.err.unreachable') };
}

const defaultFetch: FetchLike = (u, i) => fetch(u, i);

async function store(ipc: IpcClient, fetchImpl: FetchLike): Promise<DataStore | { error: string; code: 'store_off' }> {
  return openDataStore(ipc, fetchImpl ?? defaultFetch);
}

const str = (v: unknown) => (typeof v === 'string' ? v : '');

export function toNote(row: Record<string, unknown>): Note | null {
  if (typeof row.id !== 'string') return null;
  return { id: row.id, title: str(row.title), body: str(row.body), pinned: row.pinned === true, updatedAt: str(row.updated_at) || null };
}

export function toTodoItem(row: Record<string, unknown>): TodoItem | null {
  if (typeof row.id !== 'string') return null;
  return {
    id: row.id,
    title: str(row.title).trim(),
    dueAt: str(row.due_at) || null,
    allDay: row.all_day === true,
    done: row.status === 'done',
    focus: row.focus === true,
    completedAt: str(row.completed_at) || null,
  };
}

/**
 * A delete answers 200 with the rows it removed. No row has two meanings: the row was already gone
 * (fine, and a repeat delete from the phone or the cockpit must keep working), or the store kept it
 * (a row rule). One look tells them apart; a look that fails is a failure, never "gone".
 */
async function removeRow(s: DataStore, table: 'notes' | 'tasks', id: string): Promise<Answer<true>> {
  const got = await s.request('DELETE', table, `id=eq.${id}&select=id`);
  if (!got.ok) return storeFailed(got);
  if (got.rows.length) return { ok: true, value: true };
  const still = await s.request('GET', table, `select=id&id=eq.${id}&limit=1`);
  if (!still.ok) return storeFailed(still);
  return still.rows.length ? failed('not_deleted') : { ok: true, value: true, already: true };
}

// ── notes ──────────────────────────────────────────────────────────────────

export async function listNotes(ipc: IpcClient, fetchImpl: FetchLike = defaultFetch): Promise<Answer<Note[]>> {
  const s = await store(ipc, fetchImpl);
  if ('error' in s) return failed('store_off');
  const got = await s.request('GET', 'notes', 'select=id,title,body,pinned,updated_at&order=updated_at.desc&limit=500');
  if (!got.ok) return storeFailed(got);
  const notes = got.rows.map(toNote).filter((n): n is Note => n !== null);
  // Pinned first, the rest newest first (as the store sent them).
  return { ok: true, value: [...notes.filter((n) => n.pinned), ...notes.filter((n) => !n.pinned)] };
}

export async function saveNote(ipc: IpcClient, note: { id?: string; title: string; body: string }, fetchImpl: FetchLike = defaultFetch): Promise<Answer<Note>> {
  if (!note.title.trim() && !note.body.trim()) return failed('note_empty');
  if (note.id && !ID_PATTERN.test(note.id)) return failed('bad_id');
  const s = await store(ipc, fetchImpl);
  if ('error' in s) return failed('store_off');
  const fields = { title: note.title.trim(), body: note.body };
  const got = note.id
    ? await s.request('PATCH', 'notes', `id=eq.${note.id}&select=id,title,body,pinned,updated_at`, fields)
    : await s.request('POST', 'notes', 'select=id,title,body,pinned,updated_at', { ...fields, ...(s.userId ? { user_id: s.userId } : null) });
  if (!got.ok) return storeFailed(got);
  const saved = got.rows.map(toNote).find((n): n is Note => n !== null);
  return saved ? { ok: true, value: saved } : failed(note.id ? 'note_gone' : 'save_not_confirmed');
}

export async function deleteNote(ipc: IpcClient, id: string, fetchImpl: FetchLike = defaultFetch): Promise<Answer<true>> {
  if (!ID_PATTERN.test(id)) return failed('bad_id');
  const s = await store(ipc, fetchImpl);
  if ('error' in s) return failed('store_off');
  return removeRow(s, 'notes', id);
}

// ── to-dos ─────────────────────────────────────────────────────────────────

export async function listTodoItems(ipc: IpcClient, status: 'open' | 'done', fetchImpl: FetchLike = defaultFetch): Promise<Answer<TodoItem[]>> {
  const s = await store(ipc, fetchImpl);
  if ('error' in s) return failed('store_off');
  const order = status === 'done' ? 'completed_at.desc.nullslast' : 'position.asc';
  const got = await s.request('GET', 'tasks', `select=id,title,due_at,all_day,status,focus,completed_at&status=eq.${status}&archived_at=is.null&order=${order}&limit=200`);
  if (!got.ok) return storeFailed(got);
  return { ok: true, value: got.rows.map(toTodoItem).filter((t): t is TodoItem => t !== null && Boolean(t.title)) };
}

export interface TodoFields {
  title: string;
  dueAt: string | null;
  allDay: boolean;
}

export async function addTodo(ipc: IpcClient, fields: TodoFields, fetchImpl: FetchLike = defaultFetch): Promise<Answer<TodoItem>> {
  if (!fields.title.trim()) return failed('todo_empty');
  const s = await store(ipc, fetchImpl);
  if ('error' in s) return failed('store_off');
  const row = { title: fields.title.trim(), status: 'open', due_at: fields.dueAt, all_day: fields.dueAt ? fields.allDay : false, ...(s.userId ? { user_id: s.userId } : null) };
  const got = await s.request('POST', 'tasks', 'select=id,title,due_at,all_day,status,focus,completed_at', row);
  if (!got.ok) return storeFailed(got);
  const made = got.rows.map(toTodoItem).find((t): t is TodoItem => t !== null);
  return made ? { ok: true, value: made } : failed('todo_not_confirmed');
}

export async function updateTodo(ipc: IpcClient, id: string, fields: TodoFields, fetchImpl: FetchLike = defaultFetch): Promise<Answer<TodoItem>> {
  if (!ID_PATTERN.test(id)) return failed('bad_id');
  if (!fields.title.trim()) return failed('todo_needs_words');
  return patchTodo(ipc, id, { title: fields.title.trim(), due_at: fields.dueAt, all_day: fields.dueAt ? fields.allDay : false }, fetchImpl);
}

/** Tick a to-do off (done = true) or open it again. */
export async function setTodoDone(ipc: IpcClient, id: string, done: boolean, fetchImpl: FetchLike = defaultFetch, now = () => new Date()): Promise<Answer<TodoItem>> {
  if (!ID_PATTERN.test(id)) return failed('bad_id');
  return patchTodo(ipc, id, { status: done ? 'done' : 'open', completed_at: done ? now().toISOString() : null }, fetchImpl);
}

export async function deleteTodo(ipc: IpcClient, id: string, fetchImpl: FetchLike = defaultFetch): Promise<Answer<true>> {
  if (!ID_PATTERN.test(id)) return failed('bad_id');
  const s = await store(ipc, fetchImpl);
  if ('error' in s) return failed('store_off');
  return removeRow(s, 'tasks', id);
}

async function patchTodo(ipc: IpcClient, id: string, patch: Record<string, unknown>, fetchImpl: FetchLike): Promise<Answer<TodoItem>> {
  const s = await store(ipc, fetchImpl);
  if ('error' in s) return failed('store_off');
  const got = await s.request('PATCH', 'tasks', `id=eq.${id}&select=id,title,due_at,all_day,status,focus,completed_at`, patch);
  if (!got.ok) return storeFailed(got);
  const item = got.rows.map(toTodoItem).find((t): t is TodoItem => t !== null);
  return item ? { ok: true, value: item } : failed('todo_gone');
}

// ── due dates in the form ──────────────────────────────────────────────────

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^\d{2}:\d{2}$/;

/** Form fields → what the store keeps. A day alone is "all day" (local midnight, as manage_tasks does). */
export function dueFromForm(date: string, time: string): { ok: true; dueAt: string | null; allDay: boolean } | { ok: false; error: string } {
  const d = date.trim();
  const t = time.trim();
  if (!d && !t) return { ok: true, dueAt: null, allDay: false };
  if (!d) return { ok: false, error: say('data.err.pickDay') };
  if (!DATE.test(d) || (t && !TIME.test(t))) return { ok: false, error: say('data.err.badDate') };
  const at = new Date(`${d}T${t || '00:00'}:00`);
  if (Number.isNaN(at.getTime())) return { ok: false, error: say('data.err.badDate') };
  // 2026-02-31 or 24:00 would roll over to another day: refuse them instead.
  const [year, month, day] = d.split('-').map(Number);
  const [hour, minute] = (t || '00:00').split(':').map(Number);
  if (at.getFullYear() !== year || at.getMonth() !== month - 1 || at.getDate() !== day || at.getHours() !== hour || at.getMinutes() !== minute) return { ok: false, error: say('data.err.badDate') };
  return { ok: true, dueAt: at.toISOString(), allDay: !t };
}

const pad = (n: number) => String(n).padStart(2, '0');

/** What the store keeps → the form's date and time fields (local time). */
export function dueToForm(dueAt: string | null, allDay: boolean): { date: string; time: string } {
  if (!dueAt) return { date: '', time: '' };
  const at = new Date(dueAt);
  if (Number.isNaN(at.getTime())) return { date: '', time: '' };
  const date = `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
  return { date, time: allDay ? '' : `${pad(at.getHours())}:${pad(at.getMinutes())}` };
}
