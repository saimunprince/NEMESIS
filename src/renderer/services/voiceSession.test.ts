import { describe, expect, it, vi } from 'vitest';
import { VoiceSession } from './voiceSession';
import { createIpcClient } from './ipc';
import { fakeBridge, fakeRtc } from '../test/fakes';
import type { ChatAction } from '../state/chatMachine';

function make(answers: Record<string, unknown> = {}) {
  const ipc = fakeBridge(answers);
  const rtc = fakeRtc();
  const actions: ChatAction[] = [];
  let n = 0;
  const session = new VoiceSession({
    ipc: createIpcClient(ipc.bridge),
    dispatch: (a) => actions.push(a),
    history: () => [{ role: 'user', text: 'earlier' }],
    createClient: rtc.factory,
    fetchImpl: vi.fn(async () => new Response('{}')),
    newId: () => `id${++n}`,
    now: () => 1,
    speakReplies: () => false,
  });
  return { ipc, rtc, actions, session };
}

describe('voice session', () => {
  it('passes the chat history to a new engine session and honours "speak replies" off', async () => {
    const { ipc, rtc, session } = make();
    await session.send('hello');
    const start = ipc.invoke.mock.calls.find(([c]) => c === 'voice-beta:start')!;
    expect(start[1]).toMatchObject({ agent: { greet: false, history: [{ role: 'user', text: 'earlier' }] } });
    expect(rtc.state.sent[0]).toEqual({ text: 'hello', options: { run_immediately: true, audio_response: false } });
  });

  it('connects once for messages sent while connecting', async () => {
    const { rtc, session } = make();
    await Promise.all([session.send('one'), session.send('two')]);
    expect(rtc.factory).toHaveBeenCalledTimes(1);
    expect(rtc.state.sent.map((s) => s.text)).toEqual(['one', 'two']);
  });

  it('drops the call when the engine stops, and ignores the old call afterwards', async () => {
    const { ipc, rtc, actions, session } = make();
    await session.init();
    await session.send('hi');
    const old = rtc.state.callbacks;
    ipc.emit('voice-beta:state', { state: 'stopped', error: null });
    expect(session.isOnline).toBe(false);
    expect(rtc.state.disconnected).toBe(1);
    const before = actions.length;
    old.onBotLlmText?.({ text: 'late' } as never);
    expect(actions.length).toBe(before);
  });

  it('a fatal engine error ends the call', async () => {
    const { rtc, actions, session } = make();
    await session.send('hi');
    rtc.state.callbacks.onServerMessage?.({ type: 'jarvis-error', code: 'gemini_auth', part: 'ears', fatal: true, detail: 'bad key' });
    expect(session.isOnline).toBe(false);
    expect(actions.at(-1)).toMatchObject({ type: 'error', fatal: true, text: 'Listening failed' });
  });

  it('push-to-talk posts turn start / end only while voice is on', async () => {
    const { session } = make();
    const fetchImpl = (session as unknown as { opts: { fetchImpl: ReturnType<typeof vi.fn> } }).opts.fetchImpl;
    await session.talk(true);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('dispose hangs up a live call', async () => {
    const { ipc, session } = make();
    await session.send('hi');
    session.dispose();
    expect(ipc.invoke.mock.calls.some(([c]) => c === 'voice-beta:hangup')).toBe(true);
  });

  it('options given as undefined keep their defaults, and a client that cannot be built fails cleanly', async () => {
    const ipc = fakeBridge();
    const actions: ChatAction[] = [];
    const session = new VoiceSession({
      ipc: createIpcClient(ipc.bridge),
      dispatch: (a) => actions.push(a),
      history: () => [],
      createClient: () => {
        throw new Error('no WebRTC here');
      },
      newId: undefined,
      now: undefined,
    });
    await session.send('hi');
    expect(actions[0]).toMatchObject({ type: 'user-typed', text: 'hi' });
    expect(typeof (actions[0] as { id: string }).id).toBe('string');
    expect(actions.at(-1)).toMatchObject({ type: 'connect-failed' });
    expect(session.isOnline).toBe(false);
  });
});
