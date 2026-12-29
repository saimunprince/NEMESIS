import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { saysCouldNot, turnProblems } from '../../services/problemWatch';
import type { Message } from '../../state/chatMachine';
import type { IpcClient } from '../../services/ipc';
import { ProblemsView } from './ProblemsView';

const m = (x: Partial<Message> & Pick<Message, 'id' | 'role' | 'text'>): Message => ({ at: 10, ...x });

describe('what counts as a problem in a turn', () => {
  it('"could not" in English, Bangla and Banglish; ordinary replies do not', () => {
    expect(saysCouldNot("Sorry, I can't open that site.")).toBe(true);
    expect(saysCouldNot('The web search quota has been exceeded.')).toBe(true);
    expect(saysCouldNot('দুঃখিত স্যার, এখন এটি জানাতে পারছি না।')).toBe(true);
    expect(saysCouldNot('ami eta korte parchi na')).toBe(true);
    expect(saysCouldNot('Done. I opened Calculator.')).toBe(false);
    expect(saysCouldNot('জি স্যার, আমি প্রস্তুত।')).toBe(false);
  });

  it('errors, failed tools and a "could not" reply, each once, with what was asked', () => {
    const seen = new Set<string>();
    const turn: Message[] = [
      m({ id: 'u1', role: 'user', text: 'Dhaka weather?' }),
      m({ id: 't1', role: 'tool', text: 'Searching the web', failed: true, tool: 'web_search', detail: 'quota', reason: 'HTTP 429 from the search provider' }),
      m({ id: 'a1', role: 'assistant', text: 'Sorry, the web search quota has been exceeded.', by: 'Jarvis' }),
    ];
    const first = turnProblems(turn, seen);
    expect(first.map((r) => r.kind)).toEqual(['failed', 'unmet']);
    expect(first[0]).toMatchObject({ source: 'tool', ask: 'Dhaka weather?', where: 'tool web_search', detail: 'quota\nHTTP 429 from the search provider' });
    expect(first[1]).toMatchObject({ title: 'Jarvis could not do what was asked (a step failed)', ask: 'Dhaka weather?' });
    expect(turnProblems(turn, seen)).toEqual([]);
  });

  it('a chat opened from history is not reported; a reply still streaming waits', () => {
    const seen = new Set<string>();
    const old = [m({ id: 'e0', role: 'error', text: 'Old error', at: 1 })];
    expect(turnProblems(old, seen, 5)).toEqual([]);
    const live = [m({ id: 'a2', role: 'assistant', text: 'I cannot', live: true, at: 9 })];
    expect(turnProblems(live, seen, 5)).toEqual([]);
    expect(turnProblems([{ ...live[0], live: false }], seen, 5).map((r) => r.kind)).toEqual(['unmet']);
  });
});

describe('Status → Problems', () => {
  const items = [
    { id: 1, kind: 'error', source: 'engine', title: 'KeyError: model', detail: 'Traceback', where: 'jarvis_voice/brain.py:40', why: 'A bug in the code.', fix: 'Fix it in the code.', asks: [], count: 3, firstAt: 1, lastAt: 2 },
    { id: 2, kind: 'unmet', source: 'conversation', title: 'Jarvis said it could not do what was asked', detail: 'quota', where: '', why: 'The AI provider refused.', fix: '', asks: ['Dhaka weather?'], count: 1, firstAt: 1, lastAt: 3 },
  ];
  const ipcWith = () => {
    const invoke = vi.fn(async (ch: string) => {
      if (ch === 'problems:list') return { ok: true, items, summary: { error: 3, failed: 0, unmet: 1, warning: 0 }, file: '' };
      if (ch === 'problems:report') return { ok: true, text: '# Jarvis problem report' };
      if (ch === 'problems:save') return { ok: true, path: '/tmp/r.md' };
      if (ch === 'clipboard-actions:copy') return { success: true };
      return { ok: true };
    });
    return { ipc: { invoke, on: () => () => {} } as unknown as IpcClient, invoke };
  };

  it('lists them with counts and details; copy and download make the report', async () => {
    const { ipc, invoke } = ipcWith();
    render(<ProblemsView ipc={ipc} />);
    expect(await screen.findByText('KeyError: model')).toBeTruthy();
    expect(screen.getByText('×3')).toBeTruthy();
    // Where and why are on every row without opening it.
    expect(screen.getByText(/jarvis_voice\/brain\.py:40/)).toBeTruthy();
    expect(screen.getByText(/A bug in the code\./)).toBeTruthy();
    expect(screen.getByText(/conversation/, { selector: '.nx-problems-cause' })).toBeTruthy();
    expect(screen.getByText(/3 errors · 0 failed · 1 could not do/)).toBeTruthy();
    const user = userEvent.setup();
    // Newest first: the "could not do it" entry is on top.
    await user.click(screen.getAllByRole('button', { name: 'Details' })[0]);
    expect(screen.getByText(/Dhaka weather\?/)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Download report' }));
    await waitFor(() => expect(screen.getByText('Saved to /tmp/r.md')).toBeTruthy());
    await user.click(screen.getByRole('button', { name: 'Copy report' }));
    expect(invoke).toHaveBeenCalledWith('problems:report', expect.objectContaining({ kinds: ['error', 'failed', 'unmet', 'warning'] }));
  });

  it('clear asks first', async () => {
    const { ipc, invoke } = ipcWith();
    render(<ProblemsView ipc={ipc} />);
    await screen.findByText('KeyError: model');
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Clear' }));
    expect(invoke).not.toHaveBeenCalledWith('problems:clear');
    await user.click(screen.getByRole('button', { name: 'Clear all' }));
    expect(invoke).toHaveBeenCalledWith('problems:clear');
  });

  it('a Clear that main refuses, or that fails, says so (the list is read again and still shows the entries)', async () => {
    for (const answer of [{ ok: false, code: 'locked' }, null, 'throws'] as const) {
      const { ipc, invoke } = ipcWith();
      (invoke as unknown as { mockImplementation: (f: (ch: string) => Promise<unknown>) => void }).mockImplementation(async (ch: string) => {
        if (ch === 'problems:list') return { ok: true, items, summary: { error: 3, failed: 0, unmet: 1, warning: 0 }, file: '' };
        if (ch === 'problems:clear') {
          if (answer === 'throws') throw new Error('no handler');
          return answer;
        }
        return { ok: true };
      });
      const view = render(<ProblemsView ipc={ipc} />);
      await screen.findByText('KeyError: model');
      const user = userEvent.setup();
      await user.click(screen.getByRole('button', { name: 'Clear' }));
      await user.click(screen.getByRole('button', { name: 'Clear all' }));
      expect(await screen.findByText('The list could not be cleared.')).toBeTruthy();
      expect(screen.getByText('KeyError: model')).toBeTruthy();
      view.unmount();
    }
  });

  it('hides entries older than today by default (also for the counts); off shows the chosen range', async () => {
    const { ipc, invoke } = ipcWith();
    const NOW = new Date(2026, 11, 23, 15, 30).getTime();
    const midnight = new Date(2026, 11, 23).getTime();
    render(<ProblemsView ipc={ipc} now={() => NOW} />);
    await screen.findByText('KeyError: model');
    expect(invoke).toHaveBeenCalledWith('problems:list', { since: midnight });
    const box = screen.getByRole('checkbox', { name: 'Hide older than today' }) as HTMLInputElement;
    expect(box.checked).toBe(true);
    const user = userEvent.setup();
    await user.click(box);
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('problems:list', { since: NOW - 7 * 24 * 3600_000 }));
  });

  it('"Mark as fixed" takes one entry off the list', async () => {
    const { ipc, invoke } = ipcWith();
    render(<ProblemsView ipc={ipc} />);
    await screen.findByText('KeyError: model');
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Fixed: take "KeyError: model" off the list' }));
    expect(invoke).toHaveBeenCalledWith('problems:resolve', { id: 1 });
    expect(invoke).not.toHaveBeenCalledWith('problems:clear');
  });
});
