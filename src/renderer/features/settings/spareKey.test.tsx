import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createIpcClient } from '../../services/ipc';
import { fakeBridge } from '../../test/fakes';
import { SettingsView } from './SettingsView';
import { KEY_SLOTS, keyCalls, tx } from './logic';
import { DRAFT_CHECK_DELAY_MS } from './providerCheck';
import { t } from '../../i18n';
import type { VoiceConfig } from '../../types/ipc';

// P14: the spare Gemini key (Settings > AI keys > Gemini (backup)). The live voice moves to it when
// the main key hits its limit (engine live_keys.py). Fakes only: no key leaves the test.
const SPARE = 'AIzaSyD-SPARE-KEY-FOR-THE-LIVE-VOICE-77aa';

function config(over: Partial<VoiceConfig> = {}): VoiceConfig {
  return {
    ok: true,
    mode: 'custom',
    provider: 'gemini',
    models: { gemini: 'gemini-a' },
    ready: true,
    missing: [],
    keys: { gemini: { set: true, hint: '…9f3k' }, geminiBackup: { set: false, hint: '' }, anthropic: { set: false, hint: '' }, openrouter: { set: false, hint: '' }, groq: { set: false, hint: '' } },
    availableProviders: ['anthropic', 'gemini', 'openrouter'],
    ollama: { url: '', set: false },
    fallback: [],
    ...over,
  };
}

function setup(start: VoiceConfig = config(), answers: Record<string, unknown> = {}) {
  let current = start;
  const bridge = fakeBridge({
    'voice-beta:get-config': () => current,
    'voice-beta:reminders': { ok: true, items: [] },
    'get-wake-word-enabled': false,
    'voice-beta:check-provider': { ok: true, models: [] },
    'voice-beta:save-config': (patch: { keys?: Record<string, string> }) => {
      const spare = patch.keys?.geminiBackup;
      if (typeof spare === 'string') current = { ...current, keys: { ...current.keys, geminiBackup: { set: Boolean(spare), hint: spare.slice(-4) } } } as VoiceConfig;
      return current;
    },
    ...answers,
  });
  const user = userEvent.setup();
  render(
    <SettingsView ipc={createIpcClient(bridge.bridge)} open onClose={() => {}} onClassic={() => {}} switching={false} switchError={null} speakReplies onSpeakReplies={() => {}} conversationLive={false} initialSection="keys" />,
  );
  return { ...bridge, user };
}

const row = (name: string) => document.querySelector(`#nx-key-${name}`)!.closest('.nx-key-row') as HTMLElement;
const badge = (name: string) => document.querySelector(`[data-key-badge="${name}"]`)?.textContent;
const checks = (invoke: { mock: { calls: unknown[][] } }) => invoke.mock.calls.filter(([c]) => c === 'voice-beta:check-provider').map(([, arg]) => arg);

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('Settings > AI keys: the spare Gemini key', () => {
  it('is a slot of its own, right after Gemini, explained in one line, saved in the voice settings', () => {
    const names = KEY_SLOTS.map((s) => s.name);
    expect(names.indexOf('geminiBackup')).toBe(names.indexOf('gemini') + 1);
    const slot = KEY_SLOTS.find((s) => s.name === 'geminiBackup')!;
    expect(slot.label).toBe(t('settings.keys.geminiBackup.label'));
    expect(slot.hint).toBe(t('settings.keys.geminiBackup.hint'));
    expect(slot.checkAs).toBe('gemini');
    expect(keyCalls('geminiBackup', 'k')).toEqual([{ channel: 'voice-beta:save-config', arg: { keys: { geminiBackup: 'k' } } }]);
    expect(keyCalls('geminiBackup', '')).toEqual([{ channel: 'voice-beta:save-config', arg: { keys: { geminiBackup: '' } } }]);
  });

  it('shows as optional when none is saved, and a typed key is checked as a Gemini key', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { invoke, user } = setup();
    const field = (await screen.findByLabelText(t('settings.keys.geminiBackup.label'))) as HTMLInputElement;
    expect(badge('geminiBackup')).toBe(tx('keys.badge.optional'));
    await user.type(field, SPARE);
    await act(async () => { vi.advanceTimersByTime(DRAFT_CHECK_DELAY_MS + 50); });
    await waitFor(() => expect(checks(invoke)).toContainEqual({ provider: 'gemini', key: SPARE }));
    // A saved check of the spare slot is not asked while none is saved.
    expect(checks(invoke)).not.toContainEqual({ provider: 'geminiBackup' });
  });

  it('Save sends it to the voice settings; the field empties and the key never stays on screen', async () => {
    const { invoke, user } = setup();
    const field = (await screen.findByLabelText(t('settings.keys.geminiBackup.label'))) as HTMLInputElement;
    await user.type(field, SPARE);
    await user.click(within(row('geminiBackup')).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('voice-beta:save-config', { keys: { geminiBackup: SPARE } }));
    await waitFor(() => expect(field.value).toBe(''));
    expect(document.body.innerHTML.includes(SPARE)).toBe(false);
    // Saved: its own check (the main process checks the saved spare as Gemini).
    await waitFor(() => expect(checks(invoke)).toContainEqual({ provider: 'geminiBackup' }));
  });

  it('Remove clears only the spare key', async () => {
    const { invoke, user } = setup(config({ keys: { ...config().keys, geminiBackup: { set: true, hint: '77aa' } } }));
    await screen.findByLabelText(t('settings.keys.geminiBackup.label'));
    await user.click(within(row('geminiBackup')).getByRole('button', { name: t('settings.keys.removeLabel', { name: t('settings.keys.geminiBackup.label') }) }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('voice-beta:save-config', { keys: { geminiBackup: '' } }));
    expect(invoke).not.toHaveBeenCalledWith('save-gemini-token', '');
  });
});
