import { afterEach, describe, expect, it, vi } from 'vitest';
import { createIpcClient } from './ipc';
import { VoiceSession } from './voiceSession';
import { chatReducer, initialChatState, presenceOf, type ChatAction, type ChatState } from '../state/chatMachine';
import { fakeBridge, fakeRtc } from '../test/fakes';

/**
 * Round 4, the check of the real app: after Stop the status went READY, and about 2.5 s later back to
 * SPEAKING with Stop / Stop all shown again for 5 to 18 s, with no text added. The engine was still
 * speaking sentences the stopped reply had written before the stop (it is cut there now: engine
 * pipeline.py `_cut_voice`), and the page played them: its player was muted for 1.2 s only, and it
 * showed the late "speaking" of a stopped turn as if a new reply were being spoken.
 *
 * The page's own rule, whatever the engine does: speech that starts after Stop, before a new turn has
 * begun, belongs to the stopped turn. It is not played and not shown as speaking.
 */
describe("after Stop, the stopped turn's speech", () => {
  afterEach(() => vi.useRealTimers());

  const started = async () => {
    const actions: ChatAction[] = [];
    let state: ChatState = { ...initialChatState };
    const audio = document.createElement('audio');
    const rtc = fakeRtc();
    const session = new VoiceSession({
      ipc: createIpcClient(fakeBridge().bridge),
      dispatch: (a) => {
        actions.push(a);
        state = chatReducer(state, a);
      },
      history: () => [],
      createClient: rtc.factory,
      audioElement: () => audio,
      fetchImpl: vi.fn(async () => new Response('{"ok":true,"delivered":true,"stopped":true}')) as never,
    });
    await session.send('Write a long essay about tea.');
    const cb = rtc.state.callbacks;
    cb.onBotLlmStarted?.();
    cb.onLlmRawText?.({ text: 'The history of tea' });
    return { session, actions, audio, cb, presence: () => presenceOf(state), state: () => state };
  };

  it('is not shown as speaking again, and is not played, when it starts after the stop', async () => {
    const { session, audio, cb, presence, actions } = await started();
    vi.useFakeTimers();
    await session.stop();
    expect(audio.muted).toBe(true);
    cb.onServerMessage?.({ type: 'jarvis-activity', state: 'idle' });   // the engine: the stopped turn is over
    vi.advanceTimersByTime(1300);
    expect(audio.muted).toBe(false);                                    // nothing was being spoken: the mute ended
    actions.length = 0;
    vi.advanceTimersByTime(1200);
    cb.onBotStartedSpeaking?.();                                         // 2.5 s after Stop: a sentence written before it
    expect(presence()).not.toBe('speaking');
    expect(actions.filter((a) => a.type === 'bot-speaking' && a.on)).toEqual([]);
    expect(audio.muted).toBe(true);
    vi.advanceTimersByTime(8000);
    expect(audio.muted).toBe(true);
    cb.onBotStoppedSpeaking?.();
    expect(audio.muted).toBe(false);
    // The next sentence of the same stopped reply.
    cb.onBotStartedSpeaking?.();
    expect(audio.muted).toBe(true);
    expect(presence()).not.toBe('speaking');
  });

  it('stays muted past the short mute while it is still being spoken', async () => {
    const { session, audio, cb, presence } = await started();
    cb.onBotStartedSpeaking?.();
    expect(presence()).toBe('speaking');
    vi.useFakeTimers();
    await session.stop();
    expect(presence()).not.toBe('speaking');
    vi.advanceTimersByTime(5000);
    expect(audio.muted).toBe(true);
    cb.onBotStoppedSpeaking?.();
    expect(audio.muted).toBe(false);
  });

  it('a new turn is heard and shown as speaking again: a typed line', async () => {
    const { session, audio, cb, presence } = await started();
    vi.useFakeTimers();
    await session.stop();
    vi.advanceTimersByTime(1300);
    cb.onBotStartedSpeaking?.();                 // the stopped reply, late
    expect(audio.muted).toBe(true);
    vi.useRealTimers();
    await session.send('Reply with one word: ok');
    expect(audio.muted).toBe(false);
    cb.onBotLlmStarted?.();
    cb.onLlmRawText?.({ text: 'ok' });
    cb.onBotStartedSpeaking?.();
    expect(presence()).toBe('speaking');
    expect(audio.muted).toBe(false);
  });

  it('a new turn is heard and shown as speaking again: a reply Jarvis starts by itself after the stopped turn ended', async () => {
    const { session, audio, cb, presence } = await started();
    vi.useFakeTimers();
    await session.stop();
    vi.advanceTimersByTime(1300);
    cb.onBotStartedSpeaking?.();
    cb.onServerMessage?.({ type: 'jarvis-activity', state: 'idle' });
    expect(audio.muted).toBe(true);
    cb.onBotLlmStarted?.();                       // a reminder, a finished job: a new reply
    expect(audio.muted).toBe(false);
    cb.onBotStartedSpeaking?.();
    expect(presence()).toBe('speaking');
  });

  it('a reply start that was on its way when Stop was pressed does not bring the voice back', async () => {
    const { session, audio, cb, presence } = await started();
    vi.useFakeTimers();
    await session.stop();
    cb.onBotLlmStarted?.();                       // before the engine said the stopped turn is over
    cb.onBotStartedSpeaking?.();
    expect(audio.muted).toBe(true);
    expect(presence()).not.toBe('speaking');
  });

  it("keeps a Jarvis Remote call's quiet when the cut ends", async () => {
    const { session, audio, cb } = await started();
    audio.dataset.quiet = '1';
    vi.useFakeTimers();
    await session.stop();
    vi.advanceTimersByTime(1300);
    cb.onBotStartedSpeaking?.();
    cb.onBotStoppedSpeaking?.();
    expect(audio.muted).toBe(true);
    vi.useRealTimers();
    await session.send('again');
    expect(audio.muted).toBe(true);
  });
});
