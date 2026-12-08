import { describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createIpcClient } from '../../services/ipc';
import { fakeBridge } from '../../test/fakes';
import { dueFromForm, dueToForm, setTodoDone } from '../../services/personalData';
import { NotesPage, filterNotes } from './NotesPage';
import { TodosPage, dueLabel } from '../todos/TodosPage';
import { TodoPanel } from '../panels/Panels';

const STORE = { 'jarvis-cloud-supabase-config': { url: 'http://127.0.0.1:5555', anonKey: 'anon' }, 'jarvis-cloud-token': { success: false } };

/** A tiny PostgREST-style store: GET / POST / PATCH / DELETE on notes and tasks, `id=eq.` and `status=eq.` filters. */
function fakeStore(seed: { notes?: Record<string, unknown>[]; tasks?: Record<string, unknown>[] } = {}) {
  const tables: Record<string, Record<string, unknown>[]> = { notes: [...(seed.notes ?? [])], tasks: [...(seed.tasks ?? [])] };
  let n = 0;
  const calls: { method: string; table: string; query: string; body?: unknown }[] = [];
  const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
    const u = new URL(url);
    const table = u.pathname.split('/').pop()!;
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, table, query: u.search, body });
    const id = u.searchParams.get('id')?.replace(/^eq\./, '');
    const status = u.searchParams.get('status')?.replace(/^eq\./, '');
    const rows = tables[table];
    const match = (r: Record<string, unknown>) => (!id || r.id === id) && (!status || r.status === status);
    if (method === 'GET') return new Response(JSON.stringify(rows.filter(match)));
    if (method === 'POST') {
      const row = { id: `id-${String(++n).padStart(6, '0')}`, status: 'open', pinned: false, updated_at: '2026-12-03T10:00:00Z', ...body };
      rows.unshift(row);
      return new Response(JSON.stringify([row]));
    }
    if (method === 'PATCH') {
      const hit = rows.filter(match);
      hit.forEach((r) => Object.assign(r, body));
      return new Response(JSON.stringify(hit));
    }
    const hit = rows.filter(match);
    tables[table] = rows.filter((r) => !match(r));
    return new Response(JSON.stringify(hit));
  });
  return { tables: () => tables, fetchImpl, calls };
}

describe('due dates', () => {
  it('a day alone is all day; a day and time is exact; bad input is refused', () => {
    expect(dueFromForm('', '')).toEqual({ ok: true, dueAt: null, allDay: false });
    expect(dueFromForm('2026-12-24', '')).toEqual({ ok: true, dueAt: new Date('2026-12-24T00:00:00').toISOString(), allDay: true });
    expect(dueFromForm('2026-12-24', '09:30')).toEqual({ ok: true, dueAt: new Date('2026-12-24T09:30:00').toISOString(), allDay: false });
    expect(dueFromForm('', '09:30')).toMatchObject({ ok: false });
    expect(dueFromForm('24/12/2026', '')).toMatchObject({ ok: false });
    // Days and times that do not exist are refused, not rolled over to the next day or month.
    expect(dueFromForm('2026-02-31', '')).toEqual({ ok: false, error: 'That is not a valid date.' });
    expect(dueFromForm('2026-13-01', '')).toMatchObject({ ok: false });
    expect(dueFromForm('2026-12-24', '24:00')).toEqual({ ok: false, error: 'That is not a valid date.' });
    expect(dueFromForm('2026-12-24', '09:60')).toMatchObject({ ok: false });
    expect(dueFromForm('2028-02-29', '23:59')).toMatchObject({ ok: true, allDay: false });
    expect(dueToForm(new Date('2026-12-24T09:30:00').toISOString(), false)).toEqual({ date: '2026-12-24', time: '09:30' });
    expect(dueToForm(new Date('2026-12-24T00:00:00').toISOString(), true)).toEqual({ date: '2026-12-24', time: '' });
    expect(dueLabel({ dueAt: new Date(2026, 11, 3, 15).toISOString(), allDay: false }, new Date(2026, 11, 3, 9))).toMatch(/^Today, /);
  });
});

describe('the Notes page', () => {
  it('lists, searches, adds, edits and deletes (after asking) notes in the shared store', async () => {
    const store = fakeStore({ notes: [{ id: 'note-000001', title: 'Groceries', body: 'milk, eggs', pinned: false, updated_at: '2026-12-01T10:00:00Z' }] });
    const fake = fakeBridge(STORE);
    render(<NotesPage ipc={createIpcClient(fake.bridge)} fetchImpl={store.fetchImpl} onClose={() => {}} />);
    expect(await screen.findByText('Groceries')).toBeTruthy();

    await userEvent.type(screen.getByLabelText('Search notes'), 'zebra');
    expect(screen.getByText(/No note contains/)).toBeTruthy();
    await userEvent.clear(screen.getByLabelText('Search notes'));

    await userEvent.click(screen.getByRole('button', { name: /New note/ }));
    await userEvent.type(screen.getByLabelText('Title'), 'Trip');
    await userEvent.type(screen.getByLabelText('Text'), 'Pack the charger');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(store.tables().notes.some((r) => r.title === 'Trip' && r.body === 'Pack the charger')).toBe(true));
    expect(await screen.findByText('Saved.')).toBeTruthy();

    await userEvent.click(screen.getByRole('button', { name: /Groceries/ }));
    const title = screen.getByLabelText('Title');
    await userEvent.clear(title);
    await userEvent.type(title, 'Groceries (Fri)');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(store.tables().notes.find((r) => r.id === 'note-000001')?.title).toBe('Groceries (Fri)'));

    await userEvent.click(screen.getByRole('button', { name: /Delete/ }));
    expect(screen.getByText('Delete this note?')).toBeTruthy();
    expect(store.tables().notes.some((r) => r.id === 'note-000001')).toBe(true);
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(store.tables().notes.some((r) => r.id === 'note-000001')).toBe(false));
    expect(await screen.findByText('Note deleted.')).toBeTruthy();
  });

  it('a new note is in the editor and the list at once, before the list is read again', async () => {
    const store = fakeStore();
    let gets = 0;
    const slowAfterFirst = vi.fn((url: string, init?: RequestInit) => {
      if ((init?.method ?? 'GET') === 'GET' && ++gets > 1) return new Promise<Response>(() => {}); // the reload never answers
      return store.fetchImpl(url, init);
    });
    const fake = fakeBridge(STORE);
    render(<NotesPage ipc={createIpcClient(fake.bridge)} fetchImpl={slowAfterFirst} onClose={() => {}} />);
    await screen.findByText(/No notes yet/);
    await userEvent.click(screen.getByRole('button', { name: /New note/ }));
    await userEvent.type(screen.getByLabelText('Title'), 'Trip');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Saved.')).toBeTruthy();
    expect((screen.getByLabelText('Title') as HTMLInputElement).value).toBe('Trip');
    expect(screen.getByRole('heading', { name: 'Edit note' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Trip/ })).toBeTruthy();
  });

  it('says plainly when the store is not running', async () => {
    const fake = fakeBridge({ 'jarvis-cloud-supabase-config': { url: null, anonKey: null } });
    render(<NotesPage ipc={createIpcClient(fake.bridge)} fetchImpl={vi.fn()} onClose={() => {}} />);
    expect(await screen.findByText(/Notes could not be loaded: The notes and to-do store is not running/)).toBeTruthy();
  });

  it('search matches title and text', () => {
    const notes = [
      { id: 'a', title: 'Alpha', body: 'one', pinned: false, updatedAt: null },
      { id: 'b', title: 'Beta', body: 'Alpha inside', pinned: false, updatedAt: null },
    ];
    expect(filterNotes(notes, 'alpha').map((n) => n.id)).toEqual(['a', 'b']);
    expect(filterNotes(notes, '  ').length).toBe(2);
  });
});

describe('the To-dos page', () => {
  it('adds with a due date, edits, completes and deletes (after asking)', async () => {
    const store = fakeStore({ tasks: [{ id: 'task-000001', title: 'Pay rent', status: 'open', due_at: null, all_day: false }] });
    const fake = fakeBridge(STORE);
    const changed = vi.fn();
    render(<TodosPage ipc={createIpcClient(fake.bridge)} fetchImpl={store.fetchImpl} onClose={() => {}} onChanged={changed} />);
    expect(await screen.findByText('Pay rent')).toBeTruthy();

    const add = screen.getByRole('region', { name: 'Add a to-do' });
    await userEvent.type(within(add).getByLabelText('To-do'), 'Call the bank');
    await userEvent.type(within(add).getByLabelText(/Due/), '2026-12-24');
    await userEvent.click(within(add).getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(store.tables().tasks.find((r) => r.title === 'Call the bank')).toMatchObject({ all_day: true, due_at: new Date('2026-12-24T00:00:00').toISOString(), status: 'open' }));
    expect(await screen.findByText('Call the bank')).toBeTruthy();

    await userEvent.click(screen.getByRole('button', { name: 'Edit Pay rent' }));
    const rows = screen.getByRole('list', { name: 'Open to-dos' });
    const edit = within(rows).getByDisplayValue('Pay rent');
    await userEvent.clear(edit);
    await userEvent.type(edit, 'Pay rent today');
    await userEvent.click(within(rows).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(store.tables().tasks.find((r) => r.id === 'task-000001')?.title).toBe('Pay rent today'));

    await userEvent.click(await screen.findByRole('checkbox', { name: 'Done: Pay rent today' }));
    await waitFor(() => expect(store.tables().tasks.find((r) => r.id === 'task-000001')).toMatchObject({ status: 'done', completed_at: expect.any(String) }));
    expect(changed).toHaveBeenCalled();

    await userEvent.click(screen.getByRole('button', { name: 'Delete Call the bank' }));
    expect(screen.getByText('Delete it?')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(store.tables().tasks.some((r) => r.title === 'Call the bank')).toBe(false));
  });

  it('a slow answer for the other tab does not replace the list on screen', async () => {
    const store = fakeStore({
      tasks: [
        { id: 'task-000001', title: 'Water plants', status: 'open' },
        { id: 'task-000002', title: 'Old chore', status: 'done', completed_at: '2026-12-01T10:00:00Z' },
      ],
    });
    let openAnswer: (() => void) | null = null;
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      const res = await store.fetchImpl(url, init);
      // The first read of the Open tab is held back until the test lets it go.
      if ((init?.method ?? 'GET') === 'GET' && url.includes('status=eq.open') && !openAnswer) await new Promise<void>((resolve) => (openAnswer = resolve));
      return res;
    });
    const fake = fakeBridge(STORE);
    render(<TodosPage ipc={createIpcClient(fake.bridge)} fetchImpl={fetchImpl} onClose={() => {}} />);
    await waitFor(() => expect(openAnswer).not.toBeNull());
    await userEvent.click(screen.getByRole('radio', { name: 'Done' }));
    expect(await screen.findByText('Old chore')).toBeTruthy();
    await act(async () => openAnswer!());
    expect(screen.getByText('Old chore')).toBeTruthy();
    expect(screen.queryByText('Water plants')).toBeNull();
  });

  it('refuses a form without words, before anything is sent', async () => {
    const store = fakeStore();
    render(<TodosPage ipc={createIpcClient(fakeBridge(STORE).bridge)} fetchImpl={store.fetchImpl} onClose={() => {}} />);
    await screen.findByText(/Nothing open/);
    await userEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(screen.getByRole('alert').textContent).toBe('Write what to do first.');
    expect(store.calls.some((c) => c.method === 'POST')).toBe(false);
  });
});

describe('the left-rail to-do card', () => {
  it('has real checkboxes that tick items off', async () => {
    const onComplete = vi.fn();
    render(<TodoPanel todos={{ status: 'ready', value: [{ id: 'task-000001', title: 'Water plants', dueAt: null, allDay: false, focus: false }] }} onRefresh={() => {}} onComplete={onComplete} />);
    await userEvent.click(screen.getByRole('checkbox', { name: 'Done: Water plants' }));
    expect(onComplete).toHaveBeenCalledWith('task-000001');
  });

  it('setTodoDone patches status and completion time, and refuses a bad id', async () => {
    const store = fakeStore({ tasks: [{ id: 'task-000001', title: 'X', status: 'open' }] });
    const ipc = createIpcClient(fakeBridge(STORE).bridge);
    const res = await setTodoDone(ipc, 'task-000001', true, store.fetchImpl, () => new Date('2026-12-03T10:00:00Z'));
    expect(res).toMatchObject({ ok: true, value: { done: true } });
    expect(store.calls.at(-1)).toMatchObject({ method: 'PATCH', body: { status: 'done', completed_at: '2026-12-03T10:00:00.000Z' } });
    expect(await setTodoDone(ipc, 'x;drop', true, store.fetchImpl)).toMatchObject({ ok: false });
  });
});
