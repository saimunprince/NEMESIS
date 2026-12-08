import { describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import { App } from '../../app/App';
import { SessionDepsContext } from '../../hooks/useJarvis';
import { createIpcClient } from '../../services/ipc';
import { dueKind, loadOpenTodos, sortTodos } from '../../services/todos';
import { fakeBridge, fakeRtc } from '../../test/fakes';
import { TodoPanel } from './Panels';

const STORE = { url: 'http://127.0.0.1:5555', anonKey: 'anon' };

describe('to-dos service', () => {
  it('reads open to-dos from the store with the key and token', async () => {
    const ipc = fakeBridge({ 'jarvis-cloud-supabase-config': STORE, 'jarvis-cloud-token': { success: true, token: 'jwt', local: true } });
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify([{ id: 'a', title: 'Buy milk', due_at: null, all_day: false, focus: false, status: 'open' }, { id: 'b', title: ' ', status: 'open' }])));
    const result = await loadOpenTodos(createIpcClient(ipc.bridge), fetchImpl);
    expect(result).toEqual({ ok: true, todos: [{ id: 'a', title: 'Buy milk', dueAt: null, allDay: false, focus: false }], total: 1 });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toContain('http://127.0.0.1:5555/rest/v1/tasks?');
    expect(url).toContain('status=eq.open');
    expect(init.headers).toEqual({ apikey: 'anon', authorization: 'Bearer jwt' });
  });

  it('hands over the first eight and the full count; the panel badge shows the full count', async () => {
    const ipc = fakeBridge({ 'jarvis-cloud-supabase-config': STORE, 'jarvis-cloud-token': { success: false } });
    const rows = Array.from({ length: 11 }, (_, i) => ({ id: `t${i}`, title: `Task ${i}`, status: 'open' }));
    const result = await loadOpenTodos(createIpcClient(ipc.bridge), vi.fn(async () => new Response(JSON.stringify(rows))));
    expect(result).toMatchObject({ ok: true, total: 11 });
    if (!result.ok) return;
    expect(result.todos).toHaveLength(8);
    const { unmount } = render(<TodoPanel todos={{ status: 'ready', value: result.todos }} total={result.total} onRefresh={() => {}} />);
    expect(within(screen.getByRole('heading', { name: /To-do/ })).getByText('11')).toBeTruthy();
    unmount();
  });

  it('tomorrow starts at the next local midnight, also when the day is not 24 hours long', () => {
    const now = new Date(2026, 2, 29, 12, 0);
    const item = { id: '1', title: 'x', focus: false, allDay: true };
    expect(dueKind({ ...item, dueAt: new Date(2026, 2, 29).toISOString() }, now)).toBe('today');
    expect(dueKind({ ...item, dueAt: new Date(2026, 2, 30).toISOString() }, now)).toBe('later');
    expect(dueKind({ ...item, allDay: false, dueAt: new Date(2026, 2, 29, 23, 59).toISOString() }, now)).toBe('today');
    expect(dueKind({ ...item, allDay: false, dueAt: new Date(2026, 2, 30, 0, 0).toISOString() }, now)).toBe('later');
  });

  it('is honest when there is no store', async () => {
    const ipc = fakeBridge({ 'jarvis-cloud-supabase-config': { url: null, anonKey: null } });
    expect(await loadOpenTodos(createIpcClient(ipc.bridge), vi.fn())).toEqual({ ok: false, reason: 'no_store' });
  });

  it('sorts focus first, then by due date; reads due dates against today', () => {
    const now = new Date(2026, 11, 3, 12, 0);
    const todos = [
      { id: '1', title: 'later', dueAt: new Date(2026, 11, 9).toISOString(), allDay: true, focus: false },
      { id: '2', title: 'none', dueAt: null, allDay: false, focus: false },
      { id: '3', title: 'focus', dueAt: null, allDay: false, focus: true },
      { id: '4', title: 'late', dueAt: new Date(2026, 11, 1).toISOString(), allDay: true, focus: false },
    ];
    expect(sortTodos(todos).map((t) => t.title)).toEqual(['focus', 'late', 'later', 'none']);
    expect(dueKind(todos[3], now)).toBe('overdue');
    expect(dueKind({ ...todos[0], dueAt: new Date(2026, 11, 3).toISOString() }, now)).toBe('today');
    expect(dueKind({ ...todos[0], allDay: false, dueAt: new Date(2026, 11, 3, 18).toISOString() }, now)).toBe('today');
    expect(dueKind(todos[0], now)).toBe('later');
    expect(dueKind(todos[1], now)).toBe('none');
  });
});

describe('side panels and readouts', () => {
  function renderApp(answers: Record<string, unknown>, rows: unknown[] = []) {
    const ipc = fakeBridge({ 'jarvis-cloud-supabase-config': STORE, 'jarvis-cloud-token': { success: true, token: 'jwt' }, ...answers });
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify(rows)));
    render(
      <SessionDepsContext.Provider value={{ ipc: createIpcClient(ipc.bridge), createClient: fakeRtc().factory, fetchImpl }}>
        <App />
      </SessionDepsContext.Provider>,
    );
    return ipc;
  }

  it('shows real to-dos, background tasks and the configured brain', async () => {
    const ipc = renderApp(
      {
        'voice-beta:get-config': { ok: true, mode: 'custom', provider: 'ollama', models: { ollama: 'hunter-fast:latest' }, ready: true, missing: [] },
        'voice-beta:tasks': { ok: true, tasks: [{ id: 't1', agent: 'researcher', goal: 'Compare laptops', status: 'running', progress: 'step 2 of 5', question: '', result: '' }, { id: 't2', agent: 'x', goal: 'Old', status: 'done', progress: '', question: '', result: '' }] },
      },
      [{ id: 'a', title: 'Pay the electricity bill', due_at: null, all_day: false, focus: true, status: 'open' }],
    );
    expect(await screen.findByText('Pay the electricity bill')).toBeTruthy();
    expect(await screen.findByText('Compare laptops')).toBeTruthy();
    expect(screen.queryByText('Old')).toBeNull();
    expect(screen.getByText('step 2 of 5')).toBeTruthy();
    expect(await screen.findByText('Ollama · hunter-fast')).toBeTruthy();
    // A task update from the engine moves the list.
    act(() => ipc.emit('voice-beta:task', { id: 't1', agent: 'researcher', goal: 'Compare laptops', status: 'done', progress: '', question: '', result: '' }));
    await waitFor(() => expect(screen.queryByText('Compare laptops')).toBeNull());
    expect(screen.getByText('No background work running.')).toBeTruthy();
  });

  it('empty and unavailable states say so plainly', async () => {
    renderApp({ 'voice-beta:get-config': { ok: false, code: 'not_ready' }, 'voice-beta:tasks': { ok: false, code: 'not_ready' } }, []);
    expect(await screen.findByText('Nothing open. Ask Jarvis to add something.')).toBeTruthy();
    expect(await screen.findByText('Background work is not available right now.')).toBeTruthy();
    const readouts = screen.getByRole('complementary', { name: 'Intelligence' });
    await waitFor(() => expect(within(readouts).getByText('Not set')).toBeTruthy());
  });

  it('suggestion chips send a message', async () => {
    renderApp({});
    const chip = await screen.findByRole('button', { name: 'What can you help me with?' });
    act(() => chip.click());
    expect(await within(screen.getByRole('log')).findByText('What can you help me with?')).toBeTruthy();
  });
});
