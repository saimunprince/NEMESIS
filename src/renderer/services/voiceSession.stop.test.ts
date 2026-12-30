import { describe, expect, it, vi } from 'vitest';
import { createIpcClient } from './ipc';
import { VoiceSession } from './voiceSession';
import type { ChatAction } from '../state/chatMachine';
import { fakeBridge, fakeRtc } from '../test/fakes';

/**
 * Stop is shown at once (as "stopping"; "stopped" when the engine has answered). When the stop request never
 * reached the engine, the work may still be running: the conversation has to say so. It used to say
 * nothing and leave the turn looking stopped.
 */
describe('Stop that does not reach the engine', () => {
  const session = async (fetchImpl: (url: string) => Promise<Response>) => {
    const actions: ChatAction[] = [];
    const made = new VoiceSession({ ipc: createIpcClient(fakeBridge().bridge), dispatch: (a) => actions.push(a), history: () => [], createClient: fakeRtc().factory, fetchImpl: vi.fn(fetchImpl) as never });
    expect(await made.cue('Hello.')).toBeDefined();   // connects, so there is an engine to stop
    actions.length = 0;
    return { made, actions };
  };

  it('says the stop did not go through', async () => {
    const { made, actions } = await session(async (url) => {
      if (String(url).endsWith('/beta/interrupt')) throw new Error('connection refused');
      return new Response('{"ok":true,"delivered":true}');
    });
    await made.stop();
    expect(actions[0]).toEqual({ type: 'stop' });
    expect(actions.find((a) => a.type === 'error')).toMatchObject({ type: 'error', text: 'Stop did not reach Jarvis. The work may still be running.' });
  });

  it('says nothing more when the engine took the stop', async () => {
    const { made, actions } = await session(async () => new Response('{"ok":true,"delivered":true,"stopped":true}'));
    await made.stop();
    // Round 4 (R3-AI-8): the chat is told "stopped" only now, when the engine has answered the stop.
    expect(actions).toEqual([{ type: 'stop' }, { type: 'stop-settled' }]);
  });
});
