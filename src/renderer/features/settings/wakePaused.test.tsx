import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { IpcClient } from '../../services/ipc';
import { wakePausedText } from './logic';
import { setLanguage } from '../../i18n';
import { bn as bangla } from '../../i18n/bn';
import { VoiceSection } from './VoiceSection';
import type { VoiceConfigApi } from './useVoiceConfig';

afterEach(() => { cleanup(); setLanguage('en'); });

describe('wake word switch: saved is not the same as listening', () => {
  it('names the reason main gives, and nothing when it is listening or off', () => {
    expect(wakePausedText('no_pack')).toBe('Saved, but the wake word is not listening yet: the offline speech pack is not installed (Settings > Voice).');
    expect(wakePausedText('local_only')).toContain('Local-only mode is on');
    expect(wakePausedText('runtime')).toContain('runtime is missing');
    expect(wakePausedText(null)).toBe('');
    expect(wakePausedText(undefined)).toBe('');
    expect(wakePausedText('something_else')).toBe('');
  });

  it('switching it on without the offline speech pack says so instead of "Saved"', async () => {
    const invoke = vi.fn(async (channel: string) => {
      if (channel === 'get-wake-word-enabled') return false;
      if (channel === 'set-wake-word-enabled') return { success: true, enabled: true, paused: 'no_pack' };
      return { ok: false, code: 'not_here' };
    });
    const ipc = { available: true, invoke, on: () => () => {} } as unknown as IpcClient;
    const voice = { state: { kind: 'loading' }, save: vi.fn(), reload: vi.fn() } as unknown as VoiceConfigApi;
    render(<VoiceSection ipc={ipc} voice={voice} conversationLive={false} speakReplies onSpeakReplies={() => {}} />);
    await userEvent.click(await screen.findByRole('checkbox', { name: /^Wake word/ }));
    expect(await screen.findByText(/not listening yet: the offline speech pack is not installed/)).toBeTruthy();
    expect(screen.queryByText('Saved.')).toBeNull();
  });

  /** A bridge whose events the test can fire (main's `wake-word:state`). */
  const live = () => {
    const listeners = new Map<string, Set<(p: unknown) => void>>();
    const invoke = vi.fn(async (channel: string) => {
      if (channel === 'get-wake-word-enabled') return false;
      if (channel === 'set-wake-word-enabled') return { success: true, enabled: true, paused: 'no_pack' };
      return { ok: false, code: 'not_here' };
    });
    const on = (channel: string, cb: (p: unknown) => void) => {
      if (!listeners.has(channel)) listeners.set(channel, new Set());
      listeners.get(channel)!.add(cb);
      return () => listeners.get(channel)?.delete(cb);
    };
    const emit = (channel: string, payload: unknown) => act(() => listeners.get(channel)?.forEach((cb) => cb(payload)));
    const voice = { state: { kind: 'loading' }, save: vi.fn(), reload: vi.fn() } as unknown as VoiceConfigApi;
    render(<VoiceSection ipc={{ available: true, invoke, on } as unknown as IpcClient} voice={voice} conversationLive={false} speakReplies onSpeakReplies={() => {}} />);
    return { emit, invoke };
  };

  it('the line follows main: once the pack is installed and the listener starts, it says so without reopening Settings', async () => {
    const { emit, invoke } = live();
    await userEvent.click(await screen.findByRole('checkbox', { name: /^Wake word/ }));
    expect(await screen.findByText(/not listening yet: the offline speech pack is not installed/)).toBeTruthy();
    const asked = invoke.mock.calls.length;
    await emit('wake-word:state', { enabled: true, running: true, paused: null });
    expect(screen.queryByText(/not listening yet/)).toBeNull();
    expect(screen.getByText('The wake word is listening now.')).toBeTruthy();
    expect((screen.getByRole('checkbox', { name: /^Wake word/ }) as HTMLInputElement).checked).toBe(true);
    expect(invoke.mock.calls.length, 'the event is enough: nothing is asked or saved again').toBe(asked);
    // The pack was removed again: the reason is back.
    await emit('wake-word:state', { enabled: true, running: false, paused: 'no_pack' });
    expect(screen.getByText(/not listening yet: the offline speech pack is not installed/)).toBeTruthy();
    // Local-only switched on elsewhere: its own reason.
    await emit('wake-word:state', { enabled: true, running: false, paused: 'local_only' });
    expect(screen.getByText(/Local-only mode is on/)).toBeTruthy();
  });

  it('an event that is not a wake state changes nothing; the listening line is Bangla in a Bangla interface', async () => {
    const { emit } = live();
    await userEvent.click(await screen.findByRole('checkbox', { name: /^Wake word/ }));
    await screen.findByText(/not listening yet/);
    await emit('wake-word:state', null);
    await emit('wake-word:state', { enabled: 'yes' });
    expect(screen.getByText(/not listening yet/)).toBeTruthy();
    setLanguage('bn');
    await emit('wake-word:state', { enabled: true, running: true, paused: null });
    expect(screen.getByText((bangla as Record<string, string>)['wake.listeningNow'])).toBeTruthy();
  });
});
