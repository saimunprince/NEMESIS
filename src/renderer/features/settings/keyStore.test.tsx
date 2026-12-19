// Remediation S01 and S02 on the page (wave 2): Settings > AI keys says which saved items were
// written without a keyring (keys:store-status), and the account card says when a sign-in could
// not be saved (main's sessionSaved: false).
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { createIpcClient } from '../../services/ipc';
import { fakeBridge } from '../../test/fakes';
import { setLanguage } from '../../i18n';
import { KeyStoreNotice, readKeyStoreStatus } from './KeyStoreNotice';
import { AccountSection, sessionNotSavedText } from './AccountSection';
import { KEY_STORE_BN, KEY_STORE_EN, fileLabel } from './keyStoreStrings';

afterEach(() => {
  cleanup();
  setLanguage('en');
});

const status = (extra: Record<string, unknown> = {}) => ({ ok: true, available: true, protected: false, backend: 'basic_text', weakFiles: [], sessionOnlyFiles: [], ...extra });

describe('key store notice (Settings > AI keys)', () => {
  it('names the items written without a keyring and says what to do', async () => {
    const { bridge, invoke } = fakeBridge({ 'keys:store-status': status({ weakFiles: ['secret_key.json', 'account.json', 'odd-file.json'] }) });
    render(<KeyStoreNotice ipc={createIpcClient(bridge)} />);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Gemini key, account sign-in, odd-file.json');
    expect(alert.textContent).toContain('without a keyring');
    expect(screen.getByText(/install and start a keyring \(GNOME Keyring or KWallet\)/)).toBeTruthy();
    expect(invoke.mock.calls[0][0]).toBe('keys:store-status');
  });

  it('says which keys live only until the app closes', async () => {
    const { bridge } = fakeBridge({ 'keys:store-status': status({ sessionOnlyFiles: ['openrouter_key.json'] }) });
    render(<KeyStoreNotice ipc={createIpcClient(bridge)} />);
    expect(await screen.findByText(/Kept only until .* closes.*OpenRouter key/)).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows nothing when there is nothing to say, or when the state cannot be read', async () => {
    for (const answer of [status(), status({ protected: true, backend: 'gnome_libsecret' }), { ok: false, code: 'failed' }, undefined]) {
      const { bridge, invoke } = fakeBridge({ 'keys:store-status': answer });
      const { container } = render(<KeyStoreNotice ipc={createIpcClient(bridge)} />);
      await waitFor(() => expect(invoke).toHaveBeenCalled());
      expect(container.querySelector('[data-key-store-notice]')).toBeNull();
      cleanup();
    }
  });

  it('reads only names from the answer', () => {
    expect(readKeyStoreStatus({ ok: true, weakFiles: ['a.json', 7, ''], sessionOnlyFiles: 'x' })).toEqual({ ok: true, available: false, protected: false, backend: '', weakFiles: ['a.json'], sessionOnlyFiles: [] });
    expect(readKeyStoreStatus({ ok: false })).toBeNull();
  });

  it('has every string in Bangla too, and shows it in Bangla', async () => {
    expect(Object.keys(KEY_STORE_BN).sort()).toEqual(Object.keys(KEY_STORE_EN).sort());
    for (const text of Object.values(KEY_STORE_BN)) expect(text.length).toBeGreaterThan(0);
    setLanguage('bn');
    expect(fileLabel('secret_key.json')).toBe(KEY_STORE_BN['file.secret_key.json']);
    const { bridge } = fakeBridge({ 'keys:store-status': status({ weakFiles: ['secret_key.json'] }) });
    render(<KeyStoreNotice ipc={createIpcClient(bridge)} />);
    expect((await screen.findByRole('alert')).textContent).toContain('কিরিং ছাড়া');
  });
});

describe('account card: a sign-in that could not be saved', () => {
  const account = (extra: Record<string, unknown> = {}) => ({ configured: true, signedIn: true, email: 'me@x.com', ...extra });

  it('says so, with the keyring advice when the store is weak', async () => {
    const { bridge } = fakeBridge({ 'cloud-account:status': account({ sessionSaved: false, sessionCode: 'secure_storage_unprotected' }) });
    render(<AccountSection ipc={createIpcClient(bridge)} />);
    const note = await screen.findByRole('alert');
    expect(note.textContent).toContain('sign in again');
    expect(note.textContent).toContain('GNOME Keyring or KWallet');
  });

  it('a plain write failure gets the plain text; a saved session shows nothing', async () => {
    expect(sessionNotSavedText(account({ sessionSaved: false, sessionCode: 'write_failed' }) as never)).toBe(KEY_STORE_EN.sessionNotSaved);
    expect(sessionNotSavedText(account() as never)).toBe('');
    expect(sessionNotSavedText(account({ signedIn: false, sessionSaved: false }) as never)).toBe('');
    const { bridge } = fakeBridge({ 'cloud-account:status': account() });
    render(<AccountSection ipc={createIpcClient(bridge)} />);
    expect(await screen.findByText('me@x.com', { exact: false })).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('in Bangla too', async () => {
    setLanguage('bn');
    const { bridge } = fakeBridge({ 'cloud-account:status': account({ sessionSaved: false, sessionCode: 'write_failed' }) });
    render(<AccountSection ipc={createIpcClient(bridge)} />);
    expect((await screen.findByRole('alert')).textContent).toContain('সেভ করা যায়নি');
  });
});
