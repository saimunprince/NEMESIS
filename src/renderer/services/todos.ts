/**
 * Open to-dos for the left panel. They live in the same tables the classic interface uses: the local
 * store (services/local-data.js, a PostgREST-style server on 127.0.0.1) or, when signed in, the
 * account's project. The main process hands over the address and key (`jarvis-cloud-supabase-config`)
 * and the session token (`jarvis-cloud-token`). Read-only here.
 */
import type { IpcClient } from './ipc';
import type { FetchLike } from './engine';

export interface Todo {
  id: string;
  title: string;
  dueAt: string | null;
  allDay: boolean;
  focus: boolean;
}

/** `todos` is the first few for the panel; `total` is how many open to-dos there are (of the 50 read). */
export type TodoLoad = { ok: true; todos: Todo[]; total: number } | { ok: false; reason: string };

const MAX = 8;

export async function loadOpenTodos(ipc: IpcClient, fetchImpl: FetchLike = (u, i) => fetch(u, i)): Promise<TodoLoad> {
  const config = (await ipc.invoke('jarvis-cloud-supabase-config')) as { url?: string | null; anonKey?: string | null };
  if (!config?.url || !config.anonKey) return { ok: false, reason: 'no_store' };
  const token = await ipc.invoke('jarvis-cloud-token');
  const headers: Record<string, string> = { apikey: config.anonKey };
  if (token && 'success' in token && token.success) headers.authorization = `Bearer ${token.token}`;
  const query = 'select=id,title,due_at,all_day,focus,status&status=eq.open&archived_at=is.null&order=position.asc&limit=50';
  try {
    const res = await fetchImpl(`${config.url}/rest/v1/tasks?${query}`, { headers });
    if (!res.ok) return { ok: false, reason: `http_${res.status}` };
    const rows = (await res.json()) as Array<Record<string, unknown>>;
    if (!Array.isArray(rows)) return { ok: false, reason: 'bad_answer' };
    const all = sortTodos(rows.map(toTodo).filter((t): t is Todo => t !== null));
    return { ok: true, todos: all.slice(0, MAX), total: all.length };
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : 'unreachable' };
  }
}

function toTodo(row: Record<string, unknown>): Todo | null {
  if (typeof row.id !== 'string' || typeof row.title !== 'string' || !row.title.trim()) return null;
  return {
    id: row.id,
    title: row.title.trim(),
    dueAt: typeof row.due_at === 'string' ? row.due_at : null,
    allDay: row.all_day === true,
    focus: row.focus === true,
  };
}

/** Focus first, then overdue / due soonest, then the rest in their own order. */
export function sortTodos(todos: Todo[]): Todo[] {
  const due = (t: Todo) => (t.dueAt ? Date.parse(t.dueAt) : Number.POSITIVE_INFINITY);
  return [...todos].sort((a, b) => Number(b.focus) - Number(a.focus) || due(a) - due(b));
}

export type DueKind = 'overdue' | 'today' | 'later' | 'none';

/** How a due date reads today. All-day dates count by calendar day in local time. */
export function dueKind(todo: Todo, now = new Date()): DueKind {
  if (!todo.dueAt) return 'none';
  const at = new Date(todo.dueAt);
  if (Number.isNaN(at.getTime())) return 'none';
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  // Not +24 h: a day is 23 or 25 hours long when the clock changes.
  const startOfTomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime();
  if (todo.allDay) {
    const day = new Date(at.getFullYear(), at.getMonth(), at.getDate()).getTime();
    return day < startOfToday ? 'overdue' : day < startOfTomorrow ? 'today' : 'later';
  }
  if (at.getTime() < now.getTime()) return 'overdue';
  return at.getTime() < startOfTomorrow ? 'today' : 'later';
}
