import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { IpcClient } from '../../services/ipc';
import { wakePausedText } from './logic';
import { VoiceSection } from './VoiceSection';
import type { VoiceConfigApi } from './useVoiceConfig';

afterEach(cleanup);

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
});
