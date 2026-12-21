import { describe, expect, it } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createIpcClient } from '../../services/ipc';
import { fakeBridge } from '../../test/fakes';
import { BrowserPanel } from './BrowserPanel';
import type { BrowserTab } from '../../types/ipc';

const WS = 'w_0123456789abcdef';
const tab = (over: Partial<BrowserTab> = {}): BrowserTab => ({
  id: 't_0000000000000001', workspaceId: WS, url: 'https://example.com/', title: 'Example', favicon: '', loading: false,
  canGoBack: true, canGoForward: false, zoom: 1, live: true, crashed: false, userControl: false, automating: false, position: 0, error: '', ...over,
});

function setup(answers: Record<string, unknown> = {}) {
  const fake = fakeBridge({
    'browser:restore': { ok: true, workspaceId: WS, activeId: 't_0000000000000001', tabs: [tab()] },
    'browser:list': { ok: true, workspaceId: WS, activeId: 't_0000000000000001', tabs: [tab()] },
    'browser:set-view': { ok: true, shown: true },
    'browser:overlay': { ok: true, hidden: false },
    'browser:navigate': { ok: true, tab: tab() },
    'browser:back': { ok: true, tabId: 't_0000000000000001' },
    'browser:release': { ok: true, tabId: 't_0000000000000001', userControl: false },
    ...answers,
  });
  render(<BrowserPanel workspaceId={WS} ipc={createIpcClient(fake.bridge)} />);
  return fake;
}

describe('BrowserPanel', () => {
  it('restores the workspace tabs and reports where the page goes', async () => {
    const fake = setup();
    expect((await screen.findByRole('tab', { selected: true })).textContent).toContain('Example');
    await waitFor(() => expect(fake.invoke).toHaveBeenCalledWith('browser:restore', { workspaceId: WS }));
    expect(fake.invoke.mock.calls.some(([ch]) => ch === 'browser:set-view')).toBe(true);
    expect((screen.getByLabelText('Address or search') as HTMLInputElement).value).toBe('https://example.com/');
  });

  it('navigates from the address bar and goes back', async () => {
    const fake = setup();
    await screen.findByRole('tab', { selected: true });
    const box = screen.getByLabelText('Address or search');
    await userEvent.clear(box);
    await userEvent.type(box, 'electric cars{enter}');
    expect(fake.invoke).toHaveBeenCalledWith('browser:navigate', { tabId: 't_0000000000000001', input: 'electric cars' });
    await userEvent.click(screen.getByLabelText('Back'));
    expect(fake.invoke).toHaveBeenCalledWith('browser:back', { tabId: 't_0000000000000001' });
  });

  it('shows a refusal in words, and the takeover banner with Release', async () => {
    const fake = setup({ 'browser:navigate': { ok: false, code: 'address_refused' } });
    await screen.findByRole('tab', { selected: true });
    const box = screen.getByLabelText('Address or search');
    await userEvent.clear(box);
    await userEvent.type(box, 'http://192.168.1.1{enter}');
    expect((await screen.findByRole('alert')).textContent).toMatch(/private or local network/);
    act(() => { fake.emit('browser:event', { type: 'tab-updated', at: 1, tab: tab({ userControl: true }), what: 'control' }); });
    await userEvent.click(await screen.findByRole('button', { name: 'Let Jarvis continue' }));
    expect(fake.invoke).toHaveBeenCalledWith('browser:release', { tabId: 't_0000000000000001' });
  });

  it('hides the page while its menu is open (a native view covers the DOM)', async () => {
    const fake = setup({ 'browser:bookmarks': { ok: true, bookmarks: [] } });
    await screen.findByRole('tab', { selected: true });
    await userEvent.click(screen.getByRole('button', { name: 'Bookmarks' }));
    expect(fake.invoke).toHaveBeenCalledWith('browser:overlay', { open: true, id: 'browser-menu' });
    expect(await screen.findByText('No bookmarks yet.')).toBeTruthy();
  });
});
