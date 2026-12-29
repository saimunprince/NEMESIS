import { describe, expect, it } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createIpcClient } from '../../services/ipc';
import { asStatus, chromeStatus, pairChrome } from '../../services/chromeControl';
import { fakeBridge } from '../../test/fakes';
import { ChromeFlag } from './ChromeFlag';
import { ChromeGroup } from './ChromeGroup';
import { CHROME_BN, CHROME_EN, chromeError } from './strings';

const base = {
  ok: true, enabled: false, locked: false, paired: false, connected: false, extensionVersion: '', port: 0,
  sites: [] as string[], tabs: [] as { id: number; site: string }[], problem: '', limits: { sites: 50, tabs: 3 },
};

const client = (answers: Record<string, unknown>) => {
  const fake = fakeBridge(answers);
  return { ipc: createIpcClient(fake.bridge), invoke: fake.invoke, emit: fake.emit };
};

describe('strings', () => {
  it('Bangla has every key, in Bengali script (except the example host)', () => {
    expect(Object.keys(CHROME_BN).sort()).toEqual(Object.keys(CHROME_EN).sort());
    for (const [key, value] of Object.entries(CHROME_BN)) if (key !== 'chrome.addPlaceholder') expect(value).toMatch(/[ঀ-৿]/);
  });
  it('maps error codes to sentences', () => {
    expect(chromeError({ code: 'bad_site' })).toBe(CHROME_EN['chrome.err.bad_site']);
    expect(chromeError({ code: 'port_busy' })).toBe(CHROME_EN['chrome.problem.port_busy']);
    expect(chromeError({ code: 'whatever' })).toBe(CHROME_EN['chrome.err.failed']);
  });
});

describe('services/chromeControl', () => {
  it('checks the status field by field', async () => {
    expect(asStatus({ ...base, tabs: [{ id: 1, site: 'a.com' }, { id: 'x' }] })?.tabs).toEqual([{ id: 1, site: 'a.com' }]);
    expect(asStatus({ ok: true })).toBeNull();
    expect(await chromeStatus(client({ 'chrome:status': { ok: false, code: 'locked' } }).ipc)).toEqual({ ok: false, code: 'locked' });
    expect((await chromeStatus(client({}).ipc)).ok).toBe(false);
    expect((await pairChrome(client({ 'chrome:pair': { ok: true, code: 'nope', status: base } }).ipc)).ok).toBe(false);
  });
});

describe('ChromeFlag', () => {
  it('shows nothing until a tab is handed over, then the site and Stop', async () => {
    let stopped = 0;
    const c = client({ 'chrome:status': { ...base, enabled: true }, 'chrome:stop': () => { stopped += 1; return { ...base, enabled: true }; } });
    render(<ChromeFlag ipc={c.ipc} />);
    await waitFor(() => expect(c.invoke).toHaveBeenCalledWith('chrome:status'));
    expect(screen.queryByTestId('chrome-flag')).toBeNull();
    act(() => c.emit('chrome:event', { type: 'changed', status: { ...base, enabled: true, connected: true, tabs: [{ id: 7, site: 'shop.example' }] } }));
    expect(screen.getByTestId('chrome-flag').textContent).toContain('Controlling Chrome: shop.example');
    await userEvent.click(screen.getByRole('button', { name: CHROME_EN['chrome.stop'] }));
    expect(stopped).toBe(1);
    act(() => c.emit('chrome:event', { type: 'changed', status: { ...base, enabled: true, tabs: [{ id: 7, site: 'a.com' }, { id: 8, site: 'b.com' }] } }));
    expect(screen.getByTestId('chrome-flag').textContent).toContain('b.com +1');
    act(() => c.emit('chrome:event', { type: 'changed', status: { ...base, enabled: true, locked: true, tabs: [{ id: 7, site: 'a.com' }] } }));
    expect(screen.queryByTestId('chrome-flag')).toBeNull();
  });
});

describe('ChromeGroup', () => {
  it('is off by default, explains itself, and switching on shows sites, set-up and pairing', async () => {
    let state = { ...base };
    const calls: [string, unknown][] = [];
    const c = client({
      'chrome:status': () => state,
      'chrome:set': (a: { enabled: boolean }) => { calls.push(['set', a]); state = { ...state, enabled: a.enabled }; return state; },
      'chrome:add-site': (a: { site: string }) => {
        calls.push(['add', a]);
        if (a.site === 'bad') return { ok: false, code: 'bad_site' };
        state = { ...state, sites: [...state.sites, a.site] };
        return state;
      },
      'chrome:remove-site': (a: { site: string }) => { calls.push(['remove', a]); state = { ...state, sites: state.sites.filter((s) => s !== a.site) }; return state; },
      'chrome:pair': () => { state = { ...state, paired: true }; return { ok: true, code: 'JARVIS-5555-abcdefghijklmnopqrstuvwx', status: state }; },
      'chrome:open-extension-folder': () => { calls.push(['folder', null]); return { ok: true }; },
    });
    render(<ChromeGroup ipc={c.ipc} />);
    const toggle = await screen.findByRole('checkbox', { name: CHROME_EN['chrome.enable'] });
    expect((toggle as HTMLInputElement).checked).toBe(false);
    expect(screen.getByText(CHROME_EN['chrome.enableHint'])).toBeTruthy();
    expect(screen.queryByText(CHROME_EN['chrome.sites'])).toBeNull();
    await userEvent.click(toggle);
    await screen.findByText(CHROME_EN['chrome.noSites']);
    const box = screen.getByRole('textbox', { name: CHROME_EN['chrome.sites'] });
    await userEvent.type(box, 'bad');
    await userEvent.click(screen.getByRole('button', { name: CHROME_EN['chrome.add'] }));
    await screen.findByText(CHROME_EN['chrome.err.bad_site']);
    await userEvent.clear(box);
    await userEvent.type(box, 'shop.example');
    await userEvent.click(screen.getByRole('button', { name: CHROME_EN['chrome.add'] }));
    await screen.findByText('shop.example');
    await userEvent.click(screen.getByRole('button', { name: CHROME_EN['chrome.openFolder'] }));
    await userEvent.click(screen.getByRole('button', { name: CHROME_EN['chrome.pair'] }));
    expect((await screen.findByTestId('chrome-code')).textContent).toContain('JARVIS-5555-');
    expect(screen.getByRole('button', { name: CHROME_EN['chrome.repair'] })).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: CHROME_EN['chrome.remove'] }));
    await screen.findByText(CHROME_EN['chrome.noSites']);
    expect(calls).toEqual([['set', { enabled: true }], ['add', { site: 'bad' }], ['add', { site: 'shop.example' }], ['folder', null], ['remove', { site: 'shop.example' }]]);
  });

  it('shows the tabs in use with Stop all, and hides everything while locked', async () => {
    const c = client({ 'chrome:status': { ...base, enabled: true, paired: true, connected: true, extensionVersion: '1.0.0', sites: ['shop.example'], tabs: [{ id: 7, site: 'shop.example' }] }, 'chrome:stop': { ...base, enabled: true } });
    render(<ChromeGroup ipc={c.ipc} />);
    await screen.findByText(CHROME_EN['chrome.state.connected'].replace('{version}', '1.0.0'));
    await userEvent.click(screen.getByRole('button', { name: CHROME_EN['chrome.stopAll'] }));
    await waitFor(() => expect(c.invoke).toHaveBeenCalledWith('chrome:stop'));
    act(() => c.emit('chrome:event', { type: 'changed', status: { ...base, enabled: true, locked: true } }));
    expect(screen.getByText(CHROME_EN['chrome.locked'])).toBeTruthy();
  });
});

describe('Chrome control refusals from main', () => {
  it('a site that is no longer on the list is said so, in English and Bangla', async () => {
    const { chromeError } = await import('./strings');
    const { setLanguage } = await import('../../i18n');
    expect(chromeError({ code: 'unknown_site', message: 'That site is not on the list.' })).toBe('That site is not on the list any more.');
    setLanguage('bn');
    try { expect(chromeError({ code: 'unknown_site' })).toBe('সাইটটি আর তালিকায় নেই।'); } finally { setLanguage('en'); }
  });
});
