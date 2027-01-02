import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createIpcClient } from '../../services/ipc';
import { fakeBridge } from '../../test/fakes';
import { labelsOf, pick } from '../../test/select';
import { SettingsView, type SectionId } from './SettingsView';
import { brainPatch, checkKey, cleanLadder, keyCalls, mainChoices, maskHint } from './logic';
import type { VoiceConfig } from '../../types/ipc';

const FULL_KEY = 'AIzaSyD-THIS-IS-A-FULL-SECRET-KEY-9f3k';

function config(over: Partial<VoiceConfig> = {}): VoiceConfig {
  return {
    ok: true,
    mode: 'custom',
    provider: 'ollama',
    models: { gemini: 'gemini-3.5-flash', ollama: 'hunter-fast', openrouter: 'anthropic/claude-haiku' },
    ready: true,
    missing: [],
    keys: {
      gemini: { set: true, hint: '…9f3k', source: 'jarvis' },
      geminiBackup: { set: false, hint: '' },
      anthropic: { set: false, hint: '' },
      openrouter: { set: false, hint: '' },
      groq: { set: false, hint: '' },
    },
    availableProviders: ['anthropic', 'gemini', 'openrouter'],
    voice: 'live',
    speech: 'cloud',
    offlineEars: 'base',
    askBeforeIrreversible: false,
    ollama: { url: 'http://192.168.10.249:11434', set: true },
    fallback: [],
    ...over,
  };
}

function setup(section: SectionId, answers: Record<string, unknown> = {}, live = false) {
  let current = config();
  const bridge = fakeBridge({
    'voice-beta:get-config': () => current,
    'voice-beta:reminders': { ok: true, items: [] },
    'get-wake-word-enabled': false,
    'voice-beta:save-config': (patch: Partial<VoiceConfig>) => {
      current = { ...current, ...(patch as object) } as VoiceConfig;
      return current;
    },
    ...answers,
  });
  const user = userEvent.setup();
  render(
    <SettingsView
      ipc={createIpcClient(bridge.bridge)}
      open
      onClose={() => {}}
      speakReplies
      onSpeakReplies={() => {}}
      conversationLive={live}
      initialSection={section}
    />,
  );
  return { ...bridge, user };
}

describe('settings sections', () => {
  it('a section asked for while Settings is open is shown (openSettings while open)', async () => {
    // People is a section only with its speaker-print model on this PC (version 1): here it is.
    const people = { supported: true, available: true, enabled: false, speakerModel: true };
    const ipc = createIpcClient(fakeBridge({ 'identity:status': people, 'voice-beta:get-config': () => config(), 'voice-beta:reminders': { ok: true, items: [] }, 'get-wake-word-enabled': false }).bridge);
    const view = (section: SectionId) => <SettingsView ipc={ipc} open onClose={() => {}} speakReplies onSpeakReplies={() => {}} conversationLive={false} initialSection={section} />;
    const { container, rerender } = render(view('keys'));
    const current = () => container.querySelector('.nx-settings-tab[aria-current="page"]')?.getAttribute('data-section');
    expect(current()).toBe('keys');
    rerender(view('voice'));
    await waitFor(() => expect(current()).toBe('voice'));
    rerender(view('people'));
    await waitFor(() => expect(current()).toBe('people'));
  });
});

describe('Settings Back button', () => {
  it('appears after moving to another section and goes back one section at a time', async () => {
    const user = userEvent.setup();
    const ipc = createIpcClient(fakeBridge({ 'voice-beta:get-config': () => config(), 'voice-beta:reminders': { ok: true, items: [] }, 'get-wake-word-enabled': false }).bridge);
    const { container } = render(<SettingsView ipc={ipc} open onClose={() => {}} speakReplies onSpeakReplies={() => {}} conversationLive={false} initialSection="keys" />);
    const current = () => container.querySelector('.nx-settings-tab[aria-current="page"]')?.getAttribute('data-section');
    const backButton = () => screen.queryByRole('button', { name: /^Back$/ });
    expect(backButton()).toBeNull();
    await user.click(container.querySelector('[data-section="voice"]') as HTMLElement);
    await user.click(container.querySelector('[data-section="about"]') as HTMLElement);
    expect(current()).toBe('about');
    await user.click(backButton() as HTMLElement);
    expect(current()).toBe('voice');
    await user.click(backButton() as HTMLElement);
    expect(current()).toBe('keys');
    expect(backButton()).toBeNull();
  });
});

describe('key masking', () => {
  it('shows "not set", or at most the last 4 characters — never more', () => {
    expect(maskHint(undefined)).toBe('Not set');
    expect(maskHint({ set: false, hint: '…abcd' })).toBe('Not set');
    expect(maskHint({ set: true, hint: '…9f3k' })).toBe('Saved · ends in 9f3k');
    expect(maskHint({ set: true })).toBe('Saved');
    // Even if a whole key were ever handed over as the hint, only its tail is shown.
    expect(maskHint({ set: true, hint: FULL_KEY })).toBe('Saved · ends in 9f3k');
    expect(maskHint({ set: true, hint: FULL_KEY }).includes(FULL_KEY.slice(0, 8))).toBe(false);
  });

  it('checks typed keys', () => {
    expect(checkKey('  ')).toMatchObject({ ok: false });
    expect(checkKey('has space in it')).toMatchObject({ ok: false });
    expect(checkKey('short')).toMatchObject({ ok: false });
    expect(checkKey(` ${FULL_KEY} `)).toEqual({ ok: true, key: FULL_KEY });
  });

  it('routes each key to its own save call; removing Gemini also clears the old copy', () => {
    expect(keyCalls('gemini', 'k')).toEqual([{ channel: 'save-gemini-token', arg: 'k' }]);
    expect(keyCalls('gemini', '')).toEqual([{ channel: 'save-gemini-token', arg: '' }, { channel: 'voice-beta:save-config', arg: { keys: { gemini: '' } } }]);
    expect(keyCalls('openrouter', 'k')).toEqual([{ channel: 'save-openrouter-token', arg: 'k' }]);
    expect(keyCalls('anthropic', 'k')).toEqual([{ channel: 'voice-beta:save-config', arg: { keys: { anthropic: 'k' } } }]);
  });

  it('the keys screen never renders a full key, and a typed key leaves the screen after saving', async () => {
    const { invoke, user } = setup('keys', { 'save-gemini-token': { success: true } });
    await screen.findByText('Saved · ends in 9f3k');
    const field = screen.getByLabelText('Gemini') as HTMLInputElement;
    expect(field.type).toBe('password');
    await user.type(field, FULL_KEY);
    await user.click(within(field.closest('.nx-key-row') as HTMLElement).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('save-gemini-token', FULL_KEY));
    await waitFor(() => expect(field.value).toBe(''));
    expect(document.body.innerHTML.includes(FULL_KEY)).toBe(false);
    expect(document.body.textContent).toContain('applies from the next conversation');
  });

  it('a key that is not a key is refused without a save call', async () => {
    const { invoke, user } = setup('keys');
    const field = await screen.findByLabelText('Anthropic (Claude)');
    await user.type(field, 'oops{Enter}');
    expect(await screen.findByText('That is too short to be a key.')).toBeTruthy();
    expect(invoke.mock.calls.some(([c]) => c === 'voice-beta:save-config')).toBe(false);
  });
});

describe('AI brain', () => {
  it('builds the save payload, and refuses incomplete Ollama settings', () => {
    expect(brainPatch({ main: 'ollama', url: 'http://192.168.10.249:11434/', model: 'hunter-fast', ladder: [] })).toEqual({
      patch: { mode: 'custom', provider: 'ollama', fallback: [], ollamaUrl: 'http://192.168.10.249:11434', models: { ollama: 'hunter-fast' } },
    });
    expect(brainPatch({ main: 'ollama', url: '', model: 'x', ladder: [] })).toEqual({ error: 'Enter the Ollama server address first.' });
    expect(brainPatch({ main: 'gemini', url: 'ftp://x', model: '', ladder: [] })).toMatchObject({ error: expect.any(String) });
    expect(brainPatch({ main: 'gemini', url: '', model: '', ladder: ['gemini', 'anthropic'] })).toEqual({ patch: { mode: 'custom', provider: 'gemini', fallback: ['anthropic'], ollamaUrl: '' } });
    expect(cleanLadder(['anthropic', 'anthropic', 'nope', 'gemini', 'openrouter', 'ollama'], 'x')).toEqual(['anthropic', 'gemini', 'openrouter']);
    expect(mainChoices(config(), 'http://h:1')).toEqual(['gemini', 'ollama']);
  });

  it('shows the saved brain and saves a change of provider through voice-beta:save-config', async () => {
    const { invoke } = setup('brain');
    const main = (await screen.findByLabelText('Main brain')) as HTMLButtonElement;
    await waitFor(() => expect(main.value).toBe('ollama'));
    expect((screen.getByLabelText('Server address') as HTMLInputElement).value).toBe('http://192.168.10.249:11434');
    // Saves on its own, like the other sections: there is no "Save AI brain" button any more.
    pick(main, 'gemini');
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith('voice-beta:save-config', { mode: 'custom', provider: 'gemini', fallback: [], ollamaUrl: 'http://192.168.10.249:11434' }),
    );
    expect(await screen.findByText(/applies from the next conversation/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Save AI brain' })).toBeNull();
  });

  it('the server address saves when the field is left, not on every key; an incomplete Ollama setup is not saved', async () => {
    const { invoke, user } = setup('brain');
    const field = (await screen.findByLabelText('Server address')) as HTMLInputElement;
    await waitFor(() => expect(field.value).toBe('http://192.168.10.249:11434'));
    const saves = () => invoke.mock.calls.filter(([c]) => c === 'voice-beta:save-config');
    await user.clear(field);
    await user.type(field, 'http://10.0.0.9:11434');
    expect(saves()).toHaveLength(0);
    await user.tab();
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('voice-beta:save-config', expect.objectContaining({ provider: 'ollama', ollamaUrl: 'http://10.0.0.9:11434' })));
    const before = saves().length;
    await user.clear(field);
    await user.tab();
    expect(await screen.findByText('Enter the Ollama server address first.')).toBeTruthy();
    expect(saves()).toHaveLength(before);
  });

  it('Check lists the server models', async () => {
    const { invoke, user } = setup('brain', { 'voice-beta:ollama-models': { ok: true, url: 'http://192.168.10.249:11434', models: ['hunter-fast', 'qwen3:8b'] } });
    await user.click(await screen.findByRole('button', { name: 'Check' }));
    expect(await screen.findByText('Found 2 models on that server.')).toBeTruthy();
    expect(invoke).toHaveBeenCalledWith('voice-beta:ollama-models', { url: 'http://192.168.10.249:11434' });
    expect(labelsOf(screen.getByLabelText('Model'))).toEqual(['hunter-fast', 'qwen3:8b']);
  });
});

describe('voice and safety', () => {
  it('speech mode saves at once and says the open conversation keeps the old setting', async () => {
    const { invoke, user } = setup('voice', {}, true);
    const offline = await screen.findByRole('radio', { name: 'Offline' });
    await user.click(offline);
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('voice-beta:save-config', { speech: 'offline' }));
    expect(await screen.findByText(/conversation that is open now keeps the old setting/)).toBeTruthy();
    expect((screen.getByRole('radio', { name: 'Offline' }) as HTMLInputElement).checked).toBe(true);
  });

  it('the "Saved" note shows under the speech control that saved, not under the next block', async () => {
    const { user } = setup('voice', {}, true);
    const offline = await screen.findByRole('radio', { name: 'Offline' });
    await user.click(offline);
    const note = await screen.findByText(/conversation that is open now keeps the old setting/);
    const ears = screen.getByRole('radio', { name: 'Base' });
    // The note comes before the listening model's control in the page (it belongs to the speech path).
    expect(note.compareDocumentPosition(ears) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await user.click(screen.getByRole('radio', { name: 'Small' }));
    await waitFor(() => {
      const after = screen.getByText(/conversation that is open now keeps the old setting/);
      expect(after.compareDocumentPosition(screen.getByRole('radio', { name: 'Small' })) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
    });
  });

  it('push-to-talk mode goes through ptt:set-prefs', async () => {
    const { invoke, user } = setup('voice', { 'ptt:set-prefs': { ok: true, state: { mode: 'ptt', shortcut: { label: 'Ctrl + Space' } } } });
    await user.click(await screen.findByRole('radio', { name: 'Push to talk' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('ptt:set-prefs', { mode: 'ptt' }));
    // The current shortcut is shown as a key cap (the same words are also one of the four choices).
    await waitFor(() => expect(document.querySelector('.nx-kbd')?.textContent).toBe('Ctrl + Space'));
  });

  it('approvals start in full trust: no irreversible switch until "Ask me first" is picked', async () => {
    const { invoke, user } = setup('safety', { 'clipboard-actions:get': { enabled: false } });
    const trust = (await screen.findByRole('radio', { name: 'Full trust' })) as HTMLInputElement;
    expect(trust.checked).toBe(true);
    expect(screen.getByText(/Some safeties always stay/)).toBeTruthy();
    expect(screen.queryByRole('checkbox', { name: 'Ask before irreversible actions' })).toBeNull();
    await user.click(screen.getByRole('radio', { name: 'Ask me first' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('voice-beta:save-config', { approvals: 'ask' }));
    expect(await screen.findByRole('checkbox', { name: 'Ask before irreversible actions' })).toBeTruthy();
    await user.click(screen.getByRole('radio', { name: 'Full trust' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('voice-beta:save-config', { approvals: 'full-trust' }));
  });

  it('an older config with the irreversible switch on shows "Ask me first"', async () => {
    setup('safety', { 'voice-beta:get-config': () => config({ askBeforeIrreversible: true }), 'clipboard-actions:get': { enabled: false } });
    expect(((await screen.findByRole('radio', { name: 'Ask me first' })) as HTMLInputElement).checked).toBe(true);
  });

  it('the approval switch saves askBeforeIrreversible; clipboard actions their own switch', async () => {
    const { invoke, user } = setup('safety', { 'clipboard-actions:get': { enabled: false }, 'clipboard-actions:set': { success: true, enabled: true } });
    await user.click(await screen.findByRole('radio', { name: 'Ask me first' }));
    await user.click(await screen.findByRole('checkbox', { name: 'Ask before irreversible actions' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('voice-beta:save-config', { askBeforeIrreversible: true }));
    await user.click(await screen.findByRole('checkbox', { name: 'Clipboard quick actions' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('clipboard-actions:set', { enabled: true }));
  });

  it('a failed save shows the reason', async () => {
    const { user } = setup('safety', { 'voice-beta:save-config': { ok: false, code: 'save_failed' }, 'clipboard-actions:get': { enabled: false } });
    await user.click(await screen.findByRole('radio', { name: 'Ask me first' }));
    expect(await screen.findByText('Could not save the settings file.')).toBeTruthy();
  });

  it('a settings load failure offers Try again', async () => {
    const { user } = setup('voice', { 'voice-beta:get-config': { ok: false, code: 'no_access' }, 'ptt:get-state': { mode: 'conversation' } });
    expect(await screen.findByText('Jarvis is locked on this PC.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
  });
});

describe('notifications, startup, account', () => {
  it('quiet hours: switch and times save through notify:set-settings', async () => {
    const settings = { quietHours: { enabled: false, start: '22:00', end: '07:00' }, phoneAlerts: false, hardwareAlerts: true };
    const setSettings = vi.fn((partial: { quietHours?: object }) => ({ ok: true, settings: { ...settings, quietHours: { ...settings.quietHours, ...(partial.quietHours || {}) } } }));
    const { invoke, user } = setup('notify', { 'notify:get-settings': settings, 'notify:set-settings': setSettings });
    await user.click(await screen.findByRole('checkbox', { name: 'Quiet hours' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('notify:set-settings', { quietHours: { enabled: true } }));
    const from = screen.getByLabelText('From');
    await user.clear(from);
    await user.type(from, '23:30');
    await user.click(screen.getByRole('button', { name: 'Save times' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('notify:set-settings', { quietHours: { start: '23:30', end: '07:00' } }));
  });

  it('startup: shows the state and switches it', async () => {
    const { invoke, user } = setup('startup', { 'startup:get-state': { supported: true, enabled: false, dev: true }, 'startup:set-enabled': { ok: true, state: { supported: true, enabled: true, dev: true } } });
    await user.click(await screen.findByRole('checkbox', { name: 'Start Jarvis with Windows' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('startup:set-enabled', true));
    expect(await screen.findByText(/development copy/)).toBeTruthy();
  });

  it('account: signs in with email and password and never keeps the password on screen', async () => {
    const { invoke, user } = setup('account', { 'cloud-account:status': { configured: true, signedIn: false, email: '' }, 'cloud-account:sign-in': { ok: true, configured: true, signedIn: true, email: 'a@b.co' } });
    await user.type(await screen.findByLabelText('Email'), 'a@b.co');
    await user.type(screen.getByLabelText('Password'), 'secret-pass');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('cloud-account:sign-in', { email: 'a@b.co', password: 'secret-pass' }));
    expect(await screen.findByText('a@b.co')).toBeTruthy();
    expect(document.body.innerHTML.includes('secret-pass')).toBe(false);
  });

  it('account: signed in shows the email and Sign out', async () => {
    const { invoke, user } = setup('account', { 'cloud-account:status': { configured: true, signedIn: true, email: 'me@x.io' }, 'cloud-account:sign-out': { ok: true, configured: true, signedIn: false, email: '' } });
    expect(await screen.findByText('me@x.io')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Sign out' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('cloud-account:sign-out'));
  });

  it('the section list moves with the arrow keys', async () => {
    const { user } = setup('keys');
    const keys = screen.getByRole('button', { name: /^AI keys/ });
    expect(keys.getAttribute('aria-current')).toBe('page');
    keys.focus();
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('button', { name: /^AI brain/ }).getAttribute('aria-current')).toBe('page');
    expect(await screen.findByLabelText('Main brain')).toBeTruthy();
  });
});

// Plan D14: Settings keeps the keyboard inside it, also after a press on an empty part of it.
describe('Settings and the keyboard', () => {
  it('Shift+Tab from the page itself goes to its last control, and Tab from there back to the first', async () => {
    const { user } = setup('about');
    const page = await screen.findByRole('dialog', { name: 'Settings' });
    await screen.findByRole('button', { name: /^AI keys/ });
    page.focus();
    await user.tab({ shift: true });
    const last = document.activeElement as HTMLElement;
    expect(page.contains(last)).toBe(true);
    expect(last).not.toBe(page);
    await user.tab();
    expect(document.activeElement).toBe(within(page).getAllByRole('button')[0]);
  });
});
