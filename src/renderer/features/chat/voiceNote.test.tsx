import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { VoiceSession } from '../../services/voiceSession';
import { createIpcClient } from '../../services/ipc';
import { fakeBridge, fakeRtc } from '../../test/fakes';
import { resetVoiceNoteForTests, showVoiceNote, voiceNote } from '../../services/voiceNote';
import type { ChatAction } from '../../state/chatMachine';
import { initialChatState } from '../../state/chatMachine';
import { Composer } from './Composer';
import { t } from '../../i18n';

afterEach(() => {
  resetVoiceNoteForTests();
  vi.useRealTimers();
});

describe('"switched to the standard voice": a status line, not a chat message', () => {
  it('the engine note goes to the status line once per session; nothing is added to the conversation', async () => {
    const ipc = fakeBridge({});
    const rtc = fakeRtc();
    const actions: ChatAction[] = [];
    const session = new VoiceSession({ ipc: createIpcClient(ipc.bridge), dispatch: (a) => actions.push(a), history: () => [], createClient: rtc.factory, fetchImpl: vi.fn(async () => new Response('{}')), newId: () => 'x', now: () => 1, speakReplies: () => false });
    await session.send('hello');
    rtc.state.callbacks.onServerMessage?.({ type: 'jarvis-voice' });
    expect(voiceNote()).toBe(t('chat.voiceFallback'));
    expect(actions.some((a) => a.type === 'notice')).toBe(false);
    expect(showVoiceNote('again')).toBe(false);
  });

  it('shows under the chat box as a status and goes away on its own', () => {
    vi.useFakeTimers();
    render(<Composer state={initialChatState} onSend={() => {}} onStop={() => {}} />);
    expect(document.querySelector('.nx-voice-note')).toBeNull();
    act(() => void showVoiceNote(t('chat.voiceFallback'), 1000));
    expect(screen.getByRole('status').textContent).toBe(t('chat.voiceFallback'));
    act(() => void vi.advanceTimersByTime(1100));
    expect(document.querySelector('.nx-voice-note')).toBeNull();
  });
});
