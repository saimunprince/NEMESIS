import { describe, expect, it, vi } from 'vitest';
import { VoiceSession } from './voiceSession';
import { createIpcClient } from './ipc';
import { fakeBridge, fakeRtc } from '../test/fakes';
import type { ChatAction } from '../state/chatMachine';

function make(answers: Record<string, unknown> = {}, chatId?: () => string) {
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
    chatId,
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

  it('names the open chat when a conversation starts, and leaves it out when there is none', async () => {
    const named = make({}, () => 'chat-abc-1');
    await named.session.send('hello');
    const start = named.ipc.invoke.mock.calls.find(([c]) => c === 'voice-beta:start')!;
    expect((start[1] as { agent: { chat?: string } }).agent.chat).toBe('chat-abc-1');
    const plain = make();
    await plain.session.send('hello');
    const bare = plain.ipc.invoke.mock.calls.find(([c]) => c === 'voice-beta:start')!;
    expect((bare[1] as { agent: Record<string, unknown> }).agent).not.toHaveProperty('chat');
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
    expect(actions.at(-1)).toMatchObject({ type: 'error', fatal: true, text: 'The key was refused. Check it in Settings → AI keys.' });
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

  it('offers the app tools to the engine with every new session', async () => {
    const { ipc, session } = make();
    await session.send('hello');
    const start = ipc.invoke.mock.calls.find(([c]) => c === 'voice-beta:start')!;
    const tools = (start[1] as { agent: { tools: { name: string }[] } }).agent.tools.map((t) => t.name);
    expect(tools).toContain('remember');
    expect(tools).toContain('manage_tasks');
    expect(tools).toContain('show_visual');
  });

  it('runs a tool the engine asks for, answers /beta/tool-result and shows the result line', async () => {
    const ipc = fakeBridge({ 'memory:remember': { ok: true, id: 1, message: 'Saved.' } });
    const rtc = fakeRtc();
    const actions: ChatAction[] = [];
    const fetchImpl = vi.fn(async (_url: string, _init?: RequestInit) => new Response('{"ok":true,"delivered":true}'));
    const session = new VoiceSession({
      ipc: createIpcClient(ipc.bridge),
      dispatch: (a) => actions.push(a),
      history: () => [],
      createClient: rtc.factory,
      fetchImpl,
      newId: () => 'x',
      now: () => 1,
    });
    await session.send('remember teal');
    rtc.state.callbacks.onServerMessage?.({ type: 'jarvis-activity', state: 'working', id: 'a1', tool: 'mcp__jarvis__remember', label: 'Saving to memory' });
    rtc.state.callbacks.onServerMessage?.({ type: 'jarvis-tool-call', id: 'call-1', name: 'remember', args: { text: 'Favourite colour is teal.' } });
    await vi.waitFor(() => expect(actions.some((a) => a.type === 'tool-summary')).toBe(true));
    expect(ipc.invoke).toHaveBeenCalledWith('memory:remember', { text: 'Favourite colour is teal.', source: 'voice' });
    const post = fetchImpl.mock.calls.find(([url]) => String(url).endsWith('/beta/tool-result'))!;
    expect(JSON.parse(String(post[1]?.body))).toEqual({ id: 'call-1', ok: true, text: 'Saved.' });
    expect((post[1]?.headers as Record<string, string>)['x-jarvis-voice-token']).toBe('tok');
    expect(actions.find((a) => a.type === 'tool-start')).toMatchObject({ tool: 'remember' });
    expect(actions.find((a) => a.type === 'tool-summary')).toMatchObject({ tool: 'remember', ok: true, summary: 'Saved: Favourite colour is teal.' });
  });

  it('a line that is not a quick command answers the engine but shows nothing in the chat', async () => {
    const ipc = fakeBridge({});
    const rtc = fakeRtc();
    const actions: ChatAction[] = [];
    const fetchImpl = vi.fn(async (_url: string, _init?: RequestInit) => new Response('{"ok":true,"delivered":true}'));
    const session = new VoiceSession({
      ipc: createIpcClient(ipc.bridge),
      dispatch: (a) => actions.push(a),
      history: () => [],
      createClient: rtc.factory,
      fetchImpl,
      newId: () => 'x',
      now: () => 1,
    });
    await session.send('What can you help me with?');
    rtc.state.callbacks.onServerMessage?.({ type: 'jarvis-tool-call', id: 'q-1', name: 'quick_command', args: { line: 'What can you help me with?' } });
    await vi.waitFor(() => expect(fetchImpl.mock.calls.some(([url]) => String(url).endsWith('/beta/tool-result'))).toBe(true));
    const post = fetchImpl.mock.calls.find(([url]) => String(url).endsWith('/beta/tool-result'))!;
    expect(JSON.parse(String(post[1]?.body))).toMatchObject({ id: 'q-1', ok: false, text: 'NOT_QUICK' });
    expect(actions.some((a) => a.type === 'tool-summary')).toBe(false);
  });

  it('a tool call with bad arguments is answered as a failure, without touching memory', async () => {
    const ipc = fakeBridge();
    const rtc = fakeRtc();
    const fetchImpl = vi.fn(async (_url: string, _init?: RequestInit) => new Response('{}'));
    const session = new VoiceSession({ ipc: createIpcClient(ipc.bridge), dispatch: () => {}, history: () => [], createClient: rtc.factory, fetchImpl, newId: () => 'x', now: () => 1 });
    await session.send('hi');
    rtc.state.callbacks.onServerMessage?.({ type: 'jarvis-tool-call', id: 'call-2', name: 'remember', args: { text: '' } });
    await vi.waitFor(() => expect(fetchImpl.mock.calls.some(([url]) => String(url).endsWith('/beta/tool-result'))).toBe(true));
    const post = fetchImpl.mock.calls.find(([url]) => String(url).endsWith('/beta/tool-result'))!;
    expect(JSON.parse(String(post[1]?.body))).toMatchObject({ id: 'call-2', ok: false });
    expect(ipc.invoke.mock.calls.some(([c]) => c === 'memory:remember')).toBe(false);
  });
});
