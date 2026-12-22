import { describe, expect, it } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createIpcClient } from '../../services/ipc';
import { fakeBridge } from '../../test/fakes';
import { pick, valuesOf } from '../../test/select';
import type { BrowserSettings } from '../../types/ipc';
import { BrowserDownloadsGroup, BrowserSettingsGroup } from './BrowserSettingsGroup';

// QA-INV-05: the Jarvis Browser settings and downloads had main-side handlers but no page controls.

const DEFAULTS: BrowserSettings = { persistProfile: false, recordHistory: true, downloadsDir: '', searchEngine: 'duckduckgo' };

function settingsBridge(start: BrowserSettings = DEFAULTS) {
  let current = start;
  return fakeBridge({
    'browser:settings-get': () => ({ ok: true, settings: current }),
    'browser:settings-set': (patch: Partial<BrowserSettings>) => {
      current = { ...current, ...patch };
      return { ok: true, settings: current };
    },
  });
}

describe('Settings: Jarvis Browser settings', () => {
  it('shows the saved settings without changing them', async () => {
    const fake = settingsBridge();
    render(<BrowserSettingsGroup ipc={createIpcClient(fake.bridge)} />);
    const history = (await screen.findByRole('checkbox', { name: 'Keep a list of the pages I visit' })) as HTMLInputElement;
    expect(history.checked).toBe(true);
    expect((screen.getByRole('checkbox', { name: 'Stay signed in to sites between runs' }) as HTMLInputElement).checked).toBe(false);
    expect(screen.getByLabelText('Search with').textContent).toContain('DuckDuckGo');
    expect(screen.getByTestId('browser-downloads-folder').textContent).toBe('Downloads are saved in your Downloads folder.');
    expect(fake.invoke).not.toHaveBeenCalledWith('browser:settings-set', expect.anything());
    // The app's own drop-down, never a native one.
    expect(document.querySelector('select')).toBeNull();
  });

  it('turns history off, keeps logins, and picks the search engine', async () => {
    const fake = settingsBridge();
    render(<BrowserSettingsGroup ipc={createIpcClient(fake.bridge)} />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('checkbox', { name: 'Keep a list of the pages I visit' }));
    expect(fake.invoke).toHaveBeenCalledWith('browser:settings-set', { recordHistory: false });
    await waitFor(() => expect((screen.getByRole('checkbox', { name: 'Keep a list of the pages I visit' }) as HTMLInputElement).checked).toBe(false));

    await user.click(screen.getByRole('checkbox', { name: 'Stay signed in to sites between runs' }));
    expect(fake.invoke).toHaveBeenCalledWith('browser:settings-set', { persistProfile: true });
    await waitFor(() => expect((screen.getByRole('checkbox', { name: 'Stay signed in to sites between runs' }) as HTMLInputElement).checked).toBe(true));

    const engine = screen.getByLabelText('Search with');
    await waitFor(() => expect(engine.hasAttribute('disabled')).toBe(false));
    expect(valuesOf(engine)).toEqual(['duckduckgo', 'google', 'bing']);
    pick(engine, 'bing');
    expect(fake.invoke).toHaveBeenCalledWith('browser:settings-set', { searchEngine: 'bing' });
    await waitFor(() => expect(screen.getByLabelText('Search with').textContent).toContain('Bing'));
  });

  it('says when a change was not saved, and when the settings cannot be read', async () => {
    const refusing = fakeBridge({
      'browser:settings-get': { ok: true, settings: DEFAULTS },
      'browser:settings-set': { ok: false, code: 'locked' },
    });
    const { unmount } = render(<BrowserSettingsGroup ipc={createIpcClient(refusing.bridge)} />);
    await userEvent.click(await screen.findByRole('checkbox', { name: 'Keep a list of the pages I visit' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect((screen.getByRole('checkbox', { name: 'Keep a list of the pages I visit' }) as HTMLInputElement).checked).toBe(true);
    unmount();
    const broken = fakeBridge({ 'browser:settings-get': { ok: false, code: 'not_ready' } });
    render(<BrowserSettingsGroup ipc={createIpcClient(broken.bridge)} />);
    expect(await screen.findByText('The Jarvis Browser settings could not be read.')).toBeTruthy();
  });

  it('names a chosen downloads folder', async () => {
    const fake = settingsBridge({ ...DEFAULTS, downloadsDir: 'D:\\Saved' });
    render(<BrowserSettingsGroup ipc={createIpcClient(fake.bridge)} />);
    expect((await screen.findByTestId('browser-downloads-folder')).textContent).toBe('Downloads are saved in D:\\Saved.');
  });
});

describe('Settings: Jarvis Browser downloads', () => {
  it('lists the downloads and cancels one still going; a finished one has no Cancel', async () => {
    let downloads = [
      { id: 'dl-1', tabId: 't1', url: 'https://a.example/big.zip', fileName: 'big.zip', state: 'progressing', received: 10, total: 100 },
      { id: 'dl-2', tabId: 't1', url: 'https://a.example/done.pdf', fileName: 'done.pdf', state: 'completed' },
    ];
    const fake = fakeBridge({
      'browser:downloads': () => ({ ok: true, downloads }),
      'browser:download-cancel': ({ id }: { id: string }) => {
        downloads = downloads.map((d) => (d.id === id ? { ...d, state: 'cancelled' } : d));
        return { ok: true, id };
      },
    });
    render(<BrowserDownloadsGroup ipc={createIpcClient(fake.bridge)} />);
    expect(await screen.findByText('big.zip')).toBeTruthy();
    expect(screen.getByText('Downloading')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Cancel the download of done.pdf' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Cancel the download of big.zip' }));
    expect(fake.invoke).toHaveBeenCalledWith('browser:download-cancel', { id: 'dl-1' });
    await waitFor(() => expect(screen.getByText('Cancelled')).toBeTruthy());
    expect(screen.queryByRole('button', { name: 'Cancel the download of big.zip' })).toBeNull();
  });

  it('reads the list again when a download changes, and says when there is none', async () => {
    let downloads: unknown[] = [];
    const fake = fakeBridge({ 'browser:downloads': () => ({ ok: true, downloads }) });
    render(<BrowserDownloadsGroup ipc={createIpcClient(fake.bridge)} />);
    expect(await screen.findByText('Nothing has been downloaded since the app started.')).toBeTruthy();
    downloads = [{ id: null, tabId: null, url: 'http://10.0.0.1/x.exe', fileName: 'x.exe', state: 'refused', reason: 'address_refused' }];
    act(() => fake.emit('browser:event', { type: 'download', at: 1 }));
    expect(await screen.findByText('x.exe')).toBeTruthy();
    expect(screen.getByText('Refused')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Cancel/ })).toBeNull();
  });
});
