import { afterEach, describe, expect, it, vi } from 'vitest';
import { createIpcClient } from './ipc';
import { fakeBridge } from '../test/fakes';
import { setLanguage } from '../i18n';
import { addTodo, deleteNote, deleteTodo, listNotes, saveNote } from './personalData';

const STORE = { 'jarvis-cloud-supabase-config': { url: 'http://127.0.0.1:5555', anonKey: 'anon' }, 'jarvis-cloud-token': { success: false } };

/** A PostgREST-style store. `keep` holds ids the store refuses to delete (a row rule): the DELETE answers 200 with no rows. */
function fakeStore(seed: { notes?: Record<string, unknown>[]; tasks?: Record<string, unknown>[] }, keep: string[] = [], failGet = false) {
  const tables: Record<string, Record<string, unknown>[]> = { notes: [...(seed.notes ?? [])], tasks: [...(seed.tasks ?? [])] };
  const calls: string[] = [];
  const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
    const u = new URL(url);
    const table = u.pathname.split('/').pop()!;
    const method = init?.method ?? 'GET';
    calls.push(method);
    const id = u.searchParams.get('id')?.replace(/^eq\./, '');
    const match = (r: Record<string, unknown>) => !id || r.id === id;
    if (method === 'GET') return failGet ? new Response('{}', { status: 503 }) : new Response(JSON.stringify(tables[table].filter(match)));
    if (method === 'DELETE') {
      const hit = tables[table].filter((r) => match(r) && !keep.includes(String(r.id)));
      tables[table] = tables[table].filter((r) => !hit.includes(r));
      return new Response(JSON.stringify(hit));
    }
    return new Response('[]');
  });
  return { fetchImpl, calls, tables: () => tables };
}

const ipc = () => createIpcClient(fakeBridge(STORE).bridge);

afterEach(() => setLanguage('en'));

describe('deleting a note or a to-do', () => {
  it('a row that was deleted is a plain success, with no second look', async () => {
    const store = fakeStore({ notes: [{ id: 'note-000001' }], tasks: [{ id: 'task-000001' }] });
    expect(await deleteNote(ipc(), 'note-000001', store.fetchImpl)).toEqual({ ok: true, value: true });
    expect(await deleteTodo(ipc(), 'task-000001', store.fetchImpl)).toEqual({ ok: true, value: true });
    expect(store.calls).toEqual(['DELETE', 'DELETE']);
  });

  it('a row that was already gone is a success marked "already" (a repeat delete keeps working)', async () => {
    const store = fakeStore({});
    expect(await deleteNote(ipc(), 'note-000001', store.fetchImpl)).toEqual({ ok: true, value: true, already: true });
    expect(await deleteTodo(ipc(), 'task-000001', store.fetchImpl)).toEqual({ ok: true, value: true, already: true });
  });

  it('a row the store refused to delete is a failure, said in English and in Bangla', async () => {
    const store = fakeStore({ notes: [{ id: 'note-000001' }], tasks: [{ id: 'task-000001' }] }, ['note-000001', 'task-000001']);
    const note = await deleteNote(ipc(), 'note-000001', store.fetchImpl);
    expect(note).toMatchObject({ ok: false, code: 'not_deleted' });
    expect(note.ok ? '' : note.error).toMatch(/nothing was deleted/i);
    expect(store.tables().notes).toHaveLength(1);
    setLanguage('bn');
    const todo = await deleteTodo(ipc(), 'task-000001', store.fetchImpl);
    expect(todo).toMatchObject({ ok: false, code: 'not_deleted' });
    expect(todo.ok ? '' : todo.error).toMatch(/মোছা হয়নি/);
  });

  it('when the second look fails, it does not claim the row is gone', async () => {
    const store = fakeStore({ notes: [{ id: 'note-000001' }] }, ['note-000001'], true);
    expect(await deleteNote(ipc(), 'note-000001', store.fetchImpl)).toMatchObject({ ok: false, code: 'status' });
  });
});

describe('store failures carry a code and words in the interface language', () => {
  it('store not running, a bad id, an empty note, an empty to-do', async () => {
    const off = createIpcClient(fakeBridge({ 'jarvis-cloud-supabase-config': { url: null, anonKey: null } }).bridge);
    expect(await listNotes(off)).toEqual({ ok: false, code: 'store_off', error: 'The notes and to-do store is not running.' });
    expect(await deleteNote(ipc(), 'x')).toMatchObject({ ok: false, code: 'bad_id' });
    setLanguage('bn');
    expect(await listNotes(off)).toMatchObject({ ok: false, code: 'store_off', error: expect.stringMatching(/চালু নেই/) });
    expect(await saveNote(ipc(), { title: ' ', body: '' })).toMatchObject({ ok: false, code: 'note_empty', error: expect.stringMatching(/শিরোনাম/) });
    expect(await addTodo(ipc(), { title: '', dueAt: null, allDay: false })).toMatchObject({ ok: false, code: 'todo_empty' });
  });

  it('an answer that is not 200, and a store that cannot be reached', async () => {
    const refused = vi.fn(async () => new Response(JSON.stringify({ message: 'row rule' }), { status: 403 }));
    expect(await listNotes(ipc(), refused)).toEqual({ ok: false, code: 'refused', error: 'The store refused this (403: row rule).' });
    const bare = vi.fn(async () => new Response('', { status: 500 }));
    expect(await listNotes(ipc(), bare)).toEqual({ ok: false, code: 'status', error: 'The store answered 500.' });
    const down = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    });
    expect(await listNotes(ipc(), down)).toMatchObject({ ok: false, code: 'unreachable', error: 'The store could not be reached (Failed to fetch).' });
  });
});
