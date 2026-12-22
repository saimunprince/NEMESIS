import { describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createIpcClient } from '../../services/ipc';
import { createConsoleStore } from '../../services/consoleLog';
import { fakeBridge } from '../../test/fakes';
import { ConsolePanel } from './ConsolePanel';
import type { ProblemItem } from '../../types/ipc';

const item: ProblemItem = { id: 7, kind: 'failed', source: 'engine', title: 'Brain call failed: 429', detail: '', where: '', why: 'The AI provider refused: the free quota or rate limit is used up.', fix: '', asks: [], count: 1, firstAt: 0, lastAt: Date.now() + 1000 };

function setup(answers: Record<string, unknown> = {}, active = true) {
  const bridge = fakeBridge({ 'clipboard-write': { success: true }, 'problems:list': { ok: true, items: [], summary: {}, file: '' }, ...answers });
  const store = createConsoleStore(500, () => 0);
  store.add({ level: 'info', kind: 'turn', text: 'Turn started (typed message)', at: 1000 });
  store.add({ level: 'ok', kind: 'tool', text: '✓ Searching the web · web_search', args: 'query=weather', detail: 'Sunny, 31°', excerpt: true, at: 2000 });
  store.add({ level: 'error', kind: 'note', text: 'The brain refused', detail: '429 rate limit', at: 3000 });
  const user = userEvent.setup();
  const view = render(<ConsolePanel ipc={createIpcClient(bridge.bridge)} store={store} active={active} />);
  return { bridge, store, user, view };
}

const list = () => screen.getByRole('list', { name: 'Console: what Jarvis is doing' });

describe('console panel', () => {
  it('shows each line with its time, level, arguments and a marked excerpt', () => {
    setup();
    const rows = within(list()).getAllByRole('listitem');
    expect(rows).toHaveLength(3);
    expect(rows[1].getAttribute('data-level')).toBe('ok');
    expect(within(rows[1]).getByText('query=weather')).toBeTruthy();
    expect(within(rows[1]).getByText('excerpt')).toBeTruthy();
    expect(rows[1].textContent).toContain('“Sunny, 31°”');
    expect(rows[2].getAttribute('data-level')).toBe('error');
    expect(screen.getByText(/3 lines/)).toBeTruthy();
  });

  it('filters to tools or errors', async () => {
    const { user } = setup();
    await user.click(screen.getByRole('button', { name: 'Tools' }));
    expect(within(list()).getAllByRole('listitem')).toHaveLength(1);
    expect(screen.getByText(/1 of 3 lines/)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Errors' }));
    expect(within(list()).getByText('The brain refused')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Errors' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('shows new lines live, clears, and copies the lines shown', async () => {
    const { store, user, bridge } = setup();
    act(() => store.add({ level: 'warn', kind: 'link', text: 'Disconnected', at: 4000 }));
    expect(within(list()).getByText('Disconnected')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Tools' }));
    await user.click(screen.getByRole('button', { name: 'Copy' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Copied' })).toBeTruthy());
    const call = bridge.invoke.mock.calls.find(([channel]) => channel === 'clipboard-write')!;
    const text = (call[1] as { text: string }).text;
    expect(text).toContain('✓ Searching the web · web_search');
    expect(text).not.toContain('Disconnected');
    await user.click(screen.getByRole('button', { name: 'Clear' }));
    expect(store.entries()).toHaveLength(0);
    expect(screen.getByText(/Nothing yet/)).toBeTruthy();
  });

  it('stops following the newest line when scrolled up, and comes back on request', async () => {
    const { store, user } = setup();
    const el = list();
    Object.defineProperty(el, 'scrollHeight', { configurable: true, value: 1000 });
    Object.defineProperty(el, 'clientHeight', { configurable: true, value: 200 });
    el.scrollTop = 100;
    act(() => {
      el.dispatchEvent(new Event('scroll'));
    });
    expect(screen.getByRole('button', { name: 'Jump to latest' })).toBeTruthy();
    act(() => store.add({ level: 'info', kind: 'note', text: 'more', at: 5000 }));
    expect(el.scrollTop).toBe(100);
    await user.click(screen.getByRole('button', { name: 'Jump to latest' }));
    expect(el.scrollTop).toBe(1000);
    expect(screen.queryByRole('button', { name: 'Jump to latest' })).toBeNull();
  });

  it('shows approvals and problems as they arrive, through the existing channels', async () => {
    const { bridge } = setup({ 'problems:list': { ok: true, items: [item], summary: {}, file: '' } });
    await waitFor(() => expect(within(list()).getByText('Problem [engine]: Brain call failed: 429')).toBeTruthy());
    expect(bridge.invoke).toHaveBeenCalledWith('problems:list', expect.objectContaining({ since: expect.any(Number) }));
    act(() => bridge.emit('voice-beta:approve', { id: 'a1', summary: 'Delete the file report.docx', timeoutSecs: 30 }));
    expect(within(list()).getByText('Delete the file report.docx')).toBeTruthy();
    act(() => bridge.emit('voice-beta:approve-closed', { id: 'a1' }));
    expect(within(list()).getByText('Approval question closed')).toBeTruthy();
  });

  it('draws nothing and does not read problems while it is off screen, but keeps collecting', () => {
    vi.useFakeTimers();
    try {
      const { bridge, store } = setup({}, false);
      vi.advanceTimersByTime(10000);
      expect(bridge.invoke.mock.calls.some(([channel]) => channel === 'problems:list')).toBe(false);
      expect(screen.queryByRole('list')).toBeNull();
      act(() => bridge.emit('voice-beta:approve', { id: 'a2', summary: 'Send the mail', timeoutSecs: 30 }));
      expect(store.entries().some((l) => l.detail === 'Send the mail')).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});
