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

  it('a refused clear does not say "cleared", and a refused history clear keeps the list', async () => {
    const entry = { id: 'h1', url: 'https://example.com/a', title: 'Page A', at: 1 };
    setup({
      'browser:history': { ok: true, entries: [entry] },
      'browser:clear-data': { ok: false, code: 'forbidden' },
      'browser:history-clear': { ok: false, code: 'forbidden' },
    });
    await screen.findByRole('tab', { selected: true });
    await userEvent.click(screen.getByRole('button', { name: 'History' }));
    await screen.findByText('Page A');
    await userEvent.click(screen.getByText('Clear cookies and site data'));
    expect((await screen.findByRole('alert')).textContent).not.toMatch(/cleared/);
    await userEvent.click(screen.getByText('Clear history'));
    await screen.findByRole('alert');
    expect(screen.getByText('Page A')).toBeTruthy();
  });

  it('Escape closes the bookmarks list and gives the focus back to its button', async () => {
    setup({ 'browser:bookmarks': { ok: true, bookmarks: [{ id: 'b1', url: 'https://example.com/b', title: 'Saved page' }] } });
    await screen.findByRole('tab', { selected: true });
    const opener = screen.getByRole('button', { name: 'Bookmarks' });
    await userEvent.click(opener);
    (await screen.findByText('Saved page')).focus();
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it('a bookmark opens in a new tab when no tab is open', async () => {
    const fake = setup({
      'browser:restore': { ok: true, workspaceId: WS, activeId: null, tabs: [] },
      'browser:list': { ok: true, workspaceId: WS, activeId: null, tabs: [] },
      'browser:bookmarks': { ok: true, bookmarks: [{ id: 'b1', url: 'https://example.com/b', title: 'Saved page' }] },
      'browser:new-tab': { ok: true, tab: tab() },
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Bookmarks' }));
    await userEvent.click(await screen.findByText('Saved page'));
    await waitFor(() => expect(fake.invoke).toHaveBeenCalledWith('browser:new-tab', { workspaceId: WS, url: 'https://example.com/b', activate: true }));
  });

  it('asks a site\'s permission in a banner, with the page moved aside, and sends the answer', async () => {
    const fake = setup({ 'browser:permission-answer': { ok: true, id: 'q_000000000001', allow: true }, 'browser:permission-pending': { ok: true, asks: [] } });
    await screen.findByRole('tab', { selected: true });
    act(() => { fake.emit('browser:event', { type: 'permission', at: 1, workspaceId: WS, tabId: 't_0000000000000001', ask: { id: 'q_000000000001', origin: 'https://meet.example', permissions: ['camera', 'microphone'] } }); });
    const banner = await screen.findByRole('alertdialog', { name: 'Site permissions (Jarvis Browser)' });
    expect(banner.textContent).toMatch(/https:\/\/meet\.example wants to use your camera and use your microphone/);
    await waitFor(() => expect(fake.invoke.mock.calls.some(([ch, a]) => ch === 'browser:overlay' && (a as { open: boolean; id: string }).open && /^browser-permission/.test((a as { id: string }).id))).toBe(true));
    await userEvent.click(screen.getByRole('button', { name: 'Allow' }));
    expect(fake.invoke).toHaveBeenCalledWith('browser:permission-answer', { id: 'q_000000000001', allow: true });
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(fake.invoke.mock.calls.some(([ch, a]) => ch === 'browser:overlay' && !(a as { open: boolean }).open && /^browser-permission/.test((a as { id: string }).id))).toBe(true);
  });

  it('shows a question asked before it mounted; another workspace\'s question and a dropped one go away', async () => {
    const fake = setup({ 'browser:permission-pending': { ok: true, asks: [{ id: 'q_000000000002', tabId: 't_0000000000000001', origin: 'https://maps.example', permissions: ['geolocation'] }] } });
    expect(await screen.findByText(/https:\/\/maps\.example wants to know your location/)).toBeTruthy();
    act(() => { fake.emit('browser:event', { type: 'permission', at: 1, workspaceId: 'w_ffffffffffffffff', ask: { id: 'q_000000000003', origin: 'https://x.example', permissions: ['notifications'] } }); });
    act(() => { fake.emit('browser:event', { type: 'permission-done', at: 2, workspaceId: WS, id: 'q_000000000002', allow: false, reason: 'automation' }); });
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  });
});
