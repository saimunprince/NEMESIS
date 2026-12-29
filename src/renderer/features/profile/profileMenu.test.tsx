import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createIpcClient } from '../../services/ipc';
import { resetBrainHealthForTests, watchBrainHealth } from '../../services/brainHealth';
import { fakeBridge } from '../../test/fakes';
import { pick, valuesOf } from '../../test/select';
import { t, type MessageKey } from '../../i18n';
import { brainHealthLine } from '../settings/logic';
import { SettingsView } from '../settings/SettingsView';
import { ProfileMenu } from './ProfileMenu';
import { PROFILE_EVENT, initialOf, photoUrl, profileFailed, savedName } from './logic';

// Strings that are new with this feature: read through t(), so the test holds before and after they are in the tables.
const k = (key: string, vars?: Record<string, string | number>) => t(key as MessageKey, vars);

const CONFIG = { ok: true, mode: 'custom', provider: 'gemini', models: {}, ready: true, missing: [], speech: 'auto', offlineEars: 'small', askBeforeIrreversible: false, availableProviders: ['gemini'], keys: { gemini: { set: true } } };

function setup(answers: Record<string, unknown> = {}, props: Partial<Parameters<typeof ProfileMenu>[0]> = {}) {
  let config: Record<string, unknown> = { ...CONFIG };
  const fake = fakeBridge({
    'load-user-profile': { name: 'rahim Ahmed', location: 'Dhaka', bio: 'kept' },
    'save-user-profile': { success: true },
    'auth-get-profile': { email: 'me@x.io', name: 'Me', avatar: null },
    'cloud-account:status': { configured: true, signedIn: true, email: 'me@x.io' },
    'language:get': { mode: 'auto' },
    'language:set': (arg: unknown) => ({ success: true, mode: (arg as { mode: string }).mode, changed: true }),
    'voice-beta:get-config': () => config,
    'voice-beta:save-config': (patch: unknown) => {
      config = { ...config, ...(patch as object) };
      // As main answers: the saved server address comes back as ollama.url.
      const url = (patch as { ollamaUrl?: string }).ollamaUrl;
      if (typeof url === 'string') config = { ...config, ollama: { url } };
      return config;
    },
    'clipboard-actions:get': { success: true, enabled: false },
    'clipboard-actions:set': (arg: unknown) => ({ success: true, enabled: (arg as { enabled: boolean }).enabled }),
    ...answers,
  });
  const ipc = createIpcClient(fake.bridge);
  const onSettings = vi.fn();
  const onStatus = vi.fn();
  render(<ProfileMenu ipc={ipc} onSettings={onSettings} onStatus={onStatus} conversationLive={false} {...props} />);
  return { ...fake, ipc, onSettings, onStatus };
}

const avatarButton = () => screen.getByRole('button', { name: 'Profile' });
const openPanel = async () => {
  fireEvent.click(avatarButton());
  await act(async () => {});
  await act(async () => {});
};

afterEach(() => {
  cleanup();
  resetBrainHealthForTests();
});

describe('profile helpers', () => {
  it('takes the first letter of the saved name, and nothing when there is no name', () => {
    expect(initialOf('rahim Ahmed')).toBe('R');
    expect(initialOf('  করিম')).toBe('ক');
    expect(initialOf('')).toBe('');
    expect(savedName({ name: '  Rahim   Ahmed ' })).toBe('Rahim Ahmed');
    expect(savedName({ ok: false, code: 'empty' })).toBe('');
    expect(savedName(null)).toBe('');
  });

  it('the picture is the account picture (https only)', () => {
    expect(photoUrl({ avatarUrl: 'https://pics.example/a.jpg' })).toBe('https://pics.example/a.jpg');
    expect(photoUrl({ avatarUrl: 'http://pics.example/a.jpg' })).toBe('');
    expect(photoUrl({ avatar: null })).toBe('');
  });

  it('an empty profile is not a failure; a refused read is', () => {
    expect(profileFailed({ ok: false, code: 'empty' })).toBe(false);
    expect(profileFailed({ location: 'Dhaka' })).toBe(false);
    expect(profileFailed({ ok: false, code: 'not_allowed' })).toBe(true);
  });

  it('the health line is about the chosen brain only', () => {
    const health = { providers: { gemini: { state: 'closed', avg_latency_ms: 420, calls: 10, fail: 2 } } };
    const line = brainHealthLine(health, 'gemini');
    expect(line).toContain(k('brain.health', { state: 'OK' }));
    expect(line).toContain('420 ms');
    expect(line).toContain('2 failed');
    expect(brainHealthLine(health, 'ollama')).toBe(k('brain.healthNone'));
    expect(brainHealthLine(null, 'gemini')).toBe(k('brain.healthNone'));
  });
});

describe('the profile button', () => {
  it('follows "Show advanced settings": without it the panel has no AI brain card and no Never-run list, with it both', async () => {
    const KEY = 'jarvis-next:settings-advanced';
    localStorage.removeItem(KEY);
    try {
      setup();
      await openPanel();
      // The everyday cards are there.
      await waitFor(() => expect(document.getElementById('nx-set-safety-title')).not.toBeNull());
      await waitFor(() => expect(document.getElementById('nx-set-account-title')).not.toBeNull());
      // What Settings keeps behind the switch is not.
      expect(document.getElementById('nx-set-brain-title')).toBeNull();
      expect(screen.queryByText(t('blocked.title'))).toBeNull();
      cleanup();
      // Settings itself, same switch off: the same two are hidden there.
      render(<SettingsView ipc={createIpcClient(fakeBridge({ 'voice-beta:get-config': CONFIG }).bridge)} open onClose={() => {}} speakReplies onSpeakReplies={() => {}} conversationLive={false} initialSection="safety" />);
      await act(async () => {});
      expect(document.querySelector('.nx-settings-tab[data-section="brain"]')).toBeNull();
      expect(screen.queryByText(t('blocked.title'))).toBeNull();
      cleanup();
      localStorage.setItem(KEY, '1');
      setup();
      await openPanel();
      await waitFor(() => expect(document.getElementById('nx-set-brain-title')).not.toBeNull());
      await waitFor(() => expect(screen.queryByText(t('blocked.title'))).not.toBeNull());
    } finally {
      localStorage.setItem(KEY, '1');
    }
  });

  it('shows the initial of the saved name', async () => {
    setup();
    await waitFor(() => expect(avatarButton().textContent).toBe('R'));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('shows the account picture when the account has one, and the initial when it does not load', async () => {
    setup({ 'auth-get-profile': { email: 'me@x.io', avatarUrl: 'https://pics.example/me.jpg' } });
    await waitFor(() => expect(avatarButton().querySelector('img')?.getAttribute('src')).toBe('https://pics.example/me.jpg'));
    fireEvent.error(avatarButton().querySelector('img') as HTMLImageElement);
    expect(avatarButton().querySelector('img')).toBeNull();
    expect(avatarButton().textContent).toBe('R');
  });

  it('shows a person icon, never a made-up name, when no name is saved', async () => {
    const { invoke } = setup({ 'load-user-profile': { ok: false, code: 'empty' } });
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('load-user-profile'));
    await act(async () => {});
    expect(avatarButton().textContent).toBe('');
    expect(avatarButton().querySelector('svg')).toBeTruthy();
    await openPanel();
    expect(screen.getByText(k('prof.noName'))).toBeTruthy();
  });

  it('with Settings open it shows the Profile section there instead of a second copy', async () => {
    const { onSettings } = setup({}, { settingsOpen: true });
    fireEvent.click(avatarButton());
    expect(onSettings).toHaveBeenCalledWith('profile');
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('the profile panel', () => {
  it('header: the saved name and whether the Jarvis account is signed in', async () => {
    const { invoke } = setup();
    await openPanel();
    const panel = screen.getByRole('dialog', { name: 'Profile' });
    expect(panel.querySelector('.nx-prof-name')?.textContent).toBe('rahim Ahmed');
    expect(invoke).toHaveBeenCalledWith('cloud-account:status');
    expect(panel.querySelector('.nx-prof-state')?.textContent).toBe(`${k('account.signedIn')} · me@x.io`);
    expect(panel.querySelector('.nx-prof-state')?.getAttribute('data-state')).toBe('approved');
  });

  it('header: says Not signed in after a sign-out, and Local account when accounts are not set up', async () => {
    setup({ 'cloud-account:status': { configured: true, signedIn: false, email: '' } });
    await openPanel();
    let panel = screen.getByRole('dialog', { name: 'Profile' });
    expect(panel.querySelector('.nx-prof-state')?.textContent).toBe(k('account.notSignedIn'));
    expect(panel.querySelector('.nx-prof-state')?.getAttribute('data-state')).toBe('not-approved');
    cleanup();
    setup({ 'cloud-account:status': { configured: false, signedIn: false, email: '' } });
    await openPanel();
    panel = screen.getByRole('dialog', { name: 'Profile' });
    expect(panel.querySelector('.nx-prof-state')?.textContent).toBe(k('prof.localOnly'));
  });

  it('header: Unavailable when the app does not say, never a made-up state', async () => {
    setup({ 'load-user-profile': { ok: false, code: 'not_allowed' }, 'cloud-account:status': { ok: false, code: 'x' } });
    await openPanel();
    const panel = screen.getByRole('dialog', { name: 'Profile' });
    expect(panel.querySelector('.nx-prof-name')?.textContent).toBe('Unavailable');
    expect(panel.querySelector('.nx-prof-state')?.textContent).toBe('Unavailable');
    expect(panel.querySelector('.nx-prof-state')?.getAttribute('data-state')).toBeNull();
  });

  it('identity details: saves name, location and profession, keeps the rest of the file, and the avatar follows', async () => {
    const { invoke } = setup();
    await openPanel();
    expect(((await screen.findByLabelText('Location')) as HTMLInputElement).value).toBe('Dhaka');
    fireEvent.change(screen.getByLabelText('Full name'), { target: { value: 'Karim' } });
    fireEvent.change(screen.getByLabelText('Profession'), { target: { value: 'Engineer' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('save-user-profile', { name: 'Karim', location: 'Dhaka', profession: 'Engineer', bio: 'kept' }));
  });

  it('reads the name again after the profile is saved', async () => {
    let name = 'Rahim';
    setup({ 'load-user-profile': () => ({ name }) });
    await waitFor(() => expect(avatarButton().textContent).toBe('R'));
    name = 'Karim';
    act(() => {
      window.dispatchEvent(new Event(PROFILE_EVENT));
    });
    await waitFor(() => expect(avatarButton().textContent).toBe('K'));
  });

  it('language, clipboard and approval are real controls on the shared channels', async () => {
    const { invoke } = setup();
    await openPanel();
    expect((screen.getByRole('radio', { name: 'Both' }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByRole('radio', { name: 'বাংলা' }));
    await act(async () => {});
    expect(invoke).toHaveBeenCalledWith('language:set', { mode: 'bn' });
    expect(screen.getByText('Saved. The window reloads in a moment.')).toBeTruthy();

    const clip = screen.getByRole('checkbox', { name: 'Clipboard quick actions' }) as HTMLInputElement;
    expect(clip.checked).toBe(false);
    fireEvent.click(clip);
    await act(async () => {});
    expect(invoke).toHaveBeenCalledWith('clipboard-actions:set', { enabled: true });
    expect((screen.getByRole('checkbox', { name: 'Clipboard quick actions' }) as HTMLInputElement).checked).toBe(true);

    expect((screen.getByRole('radio', { name: 'Full trust' }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByRole('radio', { name: 'Ask me first' }));
    await act(async () => {});
    expect(invoke).toHaveBeenCalledWith('voice-beta:save-config', { approvals: 'ask' });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Ask before irreversible actions' }));
    await act(async () => {});
    expect(invoke).toHaveBeenCalledWith('voice-beta:save-config', { askBeforeIrreversible: true });
    expect((screen.getByRole('checkbox', { name: 'Ask before irreversible actions' }) as HTMLInputElement).checked).toBe(true);
  });

  it('voice without internet: shows what is saved and saves the speech path and the listening model', async () => {
    const { invoke } = setup();
    await openPanel();
    expect((screen.getByRole('radio', { name: 'Auto' }) as HTMLInputElement).checked).toBe(true);
    expect((screen.getByRole('radio', { name: 'Small' }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByRole('radio', { name: 'Offline' }));
    await act(async () => {});
    expect(invoke).toHaveBeenCalledWith('voice-beta:save-config', { speech: 'offline' });
    fireEvent.click(screen.getByRole('radio', { name: 'Base' }));
    await act(async () => {});
    expect(invoke).toHaveBeenCalledWith('voice-beta:save-config', { offlineEars: 'base' });
    expect((screen.getByRole('radio', { name: 'Offline' }) as HTMLInputElement).checked).toBe(true);
  });

  it('AI brain: the main brain with its health line, the Ollama check (models come from the server) and saving on its own', async () => {
    const { invoke } = setup({
      'voice-beta:usage': { ok: true, usage: {}, health: { providers: { gemini: { state: 'open', avg_latency_ms: 1500, calls: 4, fail: 3 } } } },
      'voice-beta:ollama-models': { ok: true, models: ['model-a', 'model-b'] },
    });
    await openPanel();
    expect((screen.getByLabelText('Main brain') as HTMLButtonElement).value).toBe('gemini');
    await waitFor(() => expect(document.querySelector('[data-brain-health="gemini"]')?.textContent).toContain('1.5 s'));
    expect(document.querySelector('[data-brain-health="gemini"]')?.textContent).toContain(k('brain.health', { state: 'Resting' }));
    fireEvent.change(screen.getByLabelText('Server address'), { target: { value: 'http://10.0.0.5:11434' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    await act(async () => {});
    expect(invoke).toHaveBeenCalledWith('voice-beta:ollama-models', { url: 'http://10.0.0.5:11434' });
    expect(valuesOf(screen.getByLabelText('Model'))).toEqual(['model-a', 'model-b']);
    // AI brain saves on its own as soon as a choice changes (no separate Save button).
    pick(screen.getByLabelText('Main brain'), 'ollama');
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('voice-beta:save-config', { mode: 'custom', provider: 'ollama', fallback: [], ollamaUrl: 'http://10.0.0.5:11434', models: { ollama: 'model-a' } }));
  });

  it('the health line follows the engine live', async () => {
    const { ipc, emit } = setup();
    const stop = watchBrainHealth(ipc);
    await openPanel();
    const line = () => document.querySelector('[data-brain-health="gemini"]')?.textContent ?? '';
    expect(line()).toBe(k('brain.healthNone'));
    act(() => emit('voice-beta:brain-health', { changed: 'gemini', state: 'closed', providers: { gemini: { state: 'closed', avg_latency_ms: 300, calls: 5, fail: 0 } } }));
    expect(line()).toContain(k('brain.health', { state: 'OK' }));
    expect(line()).toContain('300 ms');
    stop();
  });

  it('a card whose value the app did not give says so and offers no switch for it', async () => {
    setup({ 'voice-beta:get-config': { ok: false, code: 'no_access' }, 'clipboard-actions:get': { ok: false, code: 'no_access' } });
    await openPanel();
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.queryByRole('radio', { name: 'Offline' })).toBeNull();
    expect(screen.queryByLabelText('Main brain')).toBeNull();
    expect(screen.getAllByRole('alert').length).toBeGreaterThanOrEqual(3);
  });

  it('Jarvis account: signed in shows the email and signs out; signed out offers sign in, Google and Create account', async () => {
    const first = setup({ 'cloud-account:sign-out': { ok: true, configured: true, signedIn: false, email: '' } });
    await openPanel();
    expect(screen.getByText('me@x.io')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    await waitFor(() => expect(first.invoke).toHaveBeenCalledWith('cloud-account:sign-out'));
    cleanup();
    setup({ 'cloud-account:status': { configured: true, signedIn: false, email: '' } });
    await openPanel();
    for (const name of ['Sign in', 'Continue with Google', k('account.create')]) expect(screen.getByRole('button', { name })).toBeTruthy();
  });

  it('Open status opens the Status page; Settings opens Settings; both close the panel', async () => {
    const { onSettings, onStatus } = setup();
    await openPanel();
    fireEvent.click(document.querySelector('[data-prof="status"]') as HTMLElement);
    expect(onStatus).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();
    await openPanel();
    fireEvent.click(document.querySelector('[data-prof="settings"]') as HTMLElement);
    expect(onSettings).toHaveBeenCalledWith('profile');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('the billing slot is drawn under the header only when something is passed in', async () => {
    setup();
    await openPanel();
    expect(document.querySelector('.nx-prof-billing')).toBeNull();
    cleanup();
    setup({}, { billing: <button type="button">slot content</button> });
    await openPanel();
    const slot = document.querySelector('.nx-prof-billing') as HTMLElement;
    expect(slot.textContent).toBe('slot content');
    expect(slot.previousElementSibling?.className).toBe('nx-prof-head');
  });

  it('closes when a slot button opens a dialog (Manage Billing), not for other slot buttons', async () => {
    const onOpen = vi.fn();
    setup(
      {},
      {
        billing: (
          <>
            <button type="button">plain</button>
            <button type="button" aria-haspopup="dialog" onClick={onOpen}>
              Manage Billing
            </button>
          </>
        ),
      },
    );
    await openPanel();
    fireEvent.click(screen.getByRole('button', { name: 'plain' }));
    expect(document.querySelector('.nx-prof-pop')).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Manage Billing' }));
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(document.querySelector('.nx-prof-pop')).toBeNull();
  });

  it('closes on Escape and on a click outside', async () => {
    setup();
    await openPanel();
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(avatarButton());
    await openPanel();
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('what Settings shares with the profile panel', () => {
  const settings = (section: 'account' | 'brain', answers: Record<string, unknown>) => {
    const fake = fakeBridge({ 'voice-beta:get-config': CONFIG, ...answers });
    render(<SettingsView ipc={createIpcClient(fake.bridge)} open onClose={() => {}} speakReplies onSpeakReplies={() => {}} conversationLive={false} initialSection={section} />);
    return fake;
  };

  it('account: Create account sends the typed email and password to the sign-up channel', async () => {
    const { invoke } = settings('account', {
      'cloud-account:status': { configured: true, signedIn: false, email: '' },
      'cloud-account:sign-up': { ok: true, needsConfirmation: true, configured: true, signedIn: false, email: '' },
    });
    fireEvent.change(await screen.findByLabelText('Email'), { target: { value: 'new@x.io' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'secret-pass' } });
    fireEvent.click(screen.getByRole('button', { name: k('account.create') }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('cloud-account:sign-up', { email: 'new@x.io', password: 'secret-pass' }));
    expect(await screen.findByText('Check your email to confirm the account, then sign in.')).toBeTruthy();
    expect(document.body.innerHTML.includes('secret-pass')).toBe(false);
    expect(invoke).not.toHaveBeenCalledWith('cloud-account:sign-in', expect.anything());
  });

  it('account: Create account checks the email and password before anything is sent', async () => {
    const { invoke } = settings('account', { 'cloud-account:status': { configured: true, signedIn: false, email: '' } });
    fireEvent.click(await screen.findByRole('button', { name: k('account.create') }));
    expect(await screen.findByText('Enter your email address.')).toBeTruthy();
    expect(invoke).not.toHaveBeenCalledWith('cloud-account:sign-up', expect.anything());
  });

  it('AI brain: a health line under the main brain', async () => {
    settings('brain', { 'voice-beta:usage': { ok: true, usage: {}, health: { providers: { gemini: { state: 'closed', avg_latency_ms: 250, calls: 3, fail: 0 } } } } });
    await screen.findByLabelText('Main brain');
    await waitFor(() => expect(document.querySelector('[data-brain-health="gemini"]')?.textContent).toContain('250 ms'));
    expect(document.querySelector('[data-brain-health="gemini"]')?.textContent).toContain(k('brain.health', { state: 'OK' }));
  });
});
