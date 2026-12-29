import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { IpcClient } from '../../services/ipc';
import { NoteEditor } from './NotesPage';
import { TodoForm } from '../todos/TodosPage';

afterEach(cleanup);

function store() {
  let answer: (r: Response) => void = () => {};
  const fetchImpl = vi.fn((_url: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === 'POST') return new Promise<Response>((resolve) => { answer = resolve; });
    return Promise.resolve(new Response('[]'));
  });
  const ipc = { available: true, invoke: vi.fn(async () => ({ success: true, url: 'http://127.0.0.1:1', anonKey: 'k', accessToken: 't', userId: null })), on: () => () => {} } as unknown as IpcClient;
  return { ipc, fetchImpl, answer: (rows: unknown) => answer(new Response(JSON.stringify(rows), { status: 201 })) };
}

describe('notes and to-dos: input edges', () => {
  it('a second submit before the first answers does not save the note twice', async () => {
    const s = store();
    const onSaved = vi.fn();
    render(<NoteEditor ipc={s.ipc} fetchImpl={s.fetchImpl as never} note={null} onSaved={onSaved} onDeleted={() => {}} onCancel={() => {}} />);
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'বাজার 🛒' } });
    const form = screen.getByLabelText('Title').closest('form') as HTMLFormElement;
    fireEvent.submit(form);
    fireEvent.submit(form);
    await waitFor(() => expect(s.fetchImpl.mock.calls.filter(([, init]) => init?.method === 'POST').length).toBeGreaterThan(0));
    await new Promise((r) => setTimeout(r, 20));
    const posts = s.fetchImpl.mock.calls.filter(([, init]) => init?.method === 'POST');
    expect(posts).toHaveLength(1);
    expect(JSON.parse(String(posts[0][1]?.body)).title).toBe('বাজার 🛒');
    s.answer([{ id: '11111111-1111-4111-8111-111111111111', title: 'বাজার 🛒', body: '', pinned: false, updated_at: '2026-12-29T00:00:00Z' }]);
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
  });

  it('a note at the 20000 character limit says so (a long paste is cut there)', () => {
    const s = store();
    render(<NoteEditor ipc={s.ipc} fetchImpl={s.fetchImpl as never} note={null} onSaved={() => {}} onDeleted={() => {}} onCancel={() => {}} />);
    const box = screen.getByLabelText('Text');
    fireEvent.change(box, { target: { value: 'ক'.repeat(19999) } });
    expect(screen.queryByText(/at its limit/)).toBeNull();
    fireEvent.change(box, { target: { value: 'ক'.repeat(20000) } });
    expect(screen.getByText(/at its limit of 20000 characters/)).toBeTruthy();
  });

  it('a second submit of the to-do form before the first answers adds it once', async () => {
    let done: (v: string) => void = () => {};
    const onSubmit = vi.fn(() => new Promise<string>((resolve) => { done = resolve; }));
    render(<TodoForm initial={{ title: 'Pay the bill', date: '', time: '' }} submitLabel="Add" onSubmit={onSubmit} />);
    const form = screen.getByRole('button', { name: 'Add' }).closest('form') as HTMLFormElement;
    fireEvent.submit(form);
    fireEvent.submit(form);
    expect(onSubmit).toHaveBeenCalledTimes(1);
    done('');
    await waitFor(() => expect((screen.getByRole('button', { name: 'Add' }) as HTMLButtonElement).disabled).toBe(false));
  });
});
