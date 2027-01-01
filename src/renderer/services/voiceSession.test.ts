import { afterEach, describe, expect, it, vi } from 'vitest';
import { MIC_QUIET_MS, VoiceSession } from './voiceSession';
import { createIpcClient } from './ipc';
import { fakeBridge, fakeRtc } from '../test/fakes';
import { MicManager } from './micManager';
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
    old.onLlmRawText?.({ text: 'late' } as never);
    expect(actions.length).toBe(before);
  });

  it('a missing voice runtime is told in plain words, not with folders and developer commands', async () => {
    const raw = 'Python (voice-runtime): voice-runtime folder not found. Run `npm run engines:setup`, or set JARVIS_VOICE_PYTHON. In dev these were also checked: C:\\x\\venv\\Scripts\\python.exe';
    const { ipc, actions, session } = make({ 'voice-beta:status': { ok: true, state: 'error', error: { code: 'runtime_missing', message: raw } } });
    await session.init();
    ipc.emit('voice-beta:state', { state: 'error', error: { code: 'runtime_missing', message: raw } });
    const engine = actions.filter((a) => a.type === 'engine') as Array<{ error?: string | null }>;
    expect(engine.length).toBe(2);
    for (const a of engine) {
      expect(a.error).toMatch(/voice engine/i);
      expect(a.error).not.toMatch(/engines:setup|JARVIS_VOICE_PYTHON|python\.exe/);
    }
  });

  it('other engine errors keep their own message', async () => {
    const { ipc, actions, session } = make();
    await session.init();
    ipc.emit('voice-beta:state', { state: 'error', error: { code: 'engine_exited', message: 'The engine stopped (code 1).' } });
    const last = actions.filter((a) => a.type === 'engine').pop() as { error?: string | null };
    expect(last.error).toBe('The engine stopped (code 1).');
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

function later<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

describe('voice on / off', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('voice off while the engine is still starting: the microphone never opens', async () => {
    const started = later<unknown>();
    const { rtc, actions, session } = make({ 'voice-beta:start': () => started.promise });
    const acquire = vi.spyOn(MicManager.prototype, 'acquire').mockResolvedValue(undefined);
    const on = session.startVoice();
    await vi.waitFor(() => expect(actions).toContainEqual({ type: 'connect-start' }));
    session.stopVoice();
    expect(actions.at(-1)).toEqual({ type: 'voice', state: 'off' });
    started.resolve({ ok: true, url: 'http://127.0.0.1:7777', token: 'tok', agent: false });
    await on;
    expect(acquire).not.toHaveBeenCalled();
    expect(rtc.state.micEnabled).not.toContain(true);
    expect(session.isVoiceOn).toBe(false);
    expect(actions.filter((a) => a.type === 'voice').at(-1)).toEqual({ type: 'voice', state: 'off' });
  });

  it('closes the microphone after 5 minutes without words; noise does not keep it open, words do', async () => {
    const log = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { rtc, actions, session } = make();
    vi.spyOn(MicManager.prototype, 'acquire').mockResolvedValue(undefined);
    const release = vi.spyOn(MicManager.prototype, 'release');
    vi.useFakeTimers();
    await session.startVoice(undefined, true, 'double clap');
    const say = (text: string) => rtc.state.callbacks.onUserInput?.({ text, final: true, input_type: 'transcription' } as never);
    vi.advanceTimersByTime(MIC_QUIET_MS - 1000);
    say('hello');
    vi.advanceTimersByTime(MIC_QUIET_MS - 1000);
    expect(session.isVoiceOn).toBe(true);
    rtc.state.callbacks.onUserStartedSpeaking?.();
    say(' ');
    release.mockClear();
    vi.advanceTimersByTime(1000);
    expect(session.isVoiceOn).toBe(false);
    expect(release).toHaveBeenCalled();
    expect(session.isOnline).toBe(true);
    expect(actions.slice(-2)).toMatchObject([{ type: 'voice', state: 'off' }, { type: 'notice' }]);
    expect(log.mock.calls.flat()).toEqual(['[Voice] microphone on (double clap)', '[Voice] microphone off (5 minutes without words)']);
  });

  it('switched off by hand: no late closing of the next conversation, and the phone keeps its own time', async () => {
    const { actions, session } = make();
    vi.spyOn(MicManager.prototype, 'acquire').mockResolvedValue(undefined);
    vi.spyOn(MicManager.prototype, 'adopt').mockResolvedValue(undefined);
    vi.useFakeTimers();
    await session.startVoice();
    session.stopVoice();
    vi.advanceTimersByTime(MIC_QUIET_MS * 2);
    expect(actions.some((a) => a.type === 'notice')).toBe(false);
    await session.startVoice({} as MediaStream);
    vi.advanceTimersByTime(MIC_QUIET_MS * 2);
    expect(session.isVoiceOn).toBe(true);
  });

  it('on, off, on while the engine is still starting: the last press counts', async () => {
    const started = later<unknown>();
    const { actions, session } = make({ 'voice-beta:start': () => started.promise });
    const acquire = vi.spyOn(MicManager.prototype, 'acquire').mockResolvedValue(undefined);
    const first = session.startVoice();
    await vi.waitFor(() => expect(actions).toContainEqual({ type: 'connect-start' }));
    session.stopVoice();
    const second = session.startVoice();
    session.stopVoice();
    const third = session.startVoice();
    started.resolve({ ok: true, url: 'http://127.0.0.1:7777', token: 'tok', agent: false });
    await Promise.all([first, second, third]);
    expect(acquire).toHaveBeenCalledTimes(1);
    expect(session.isVoiceOn).toBe(true);
    expect(actions.filter((a) => a.type === 'voice').at(-1)).toEqual({ type: 'voice', state: 'on' });
  });

  it('voice off while the microphone is opening: it is let go, not put on the call', async () => {
    const opened = later();
    const { rtc, session } = make();
    vi.spyOn(MicManager.prototype, 'acquire').mockReturnValue(opened.promise);
    const release = vi.spyOn(MicManager.prototype, 'release');
    const on = session.startVoice();
    await vi.waitFor(() => expect(rtc.state.mic).not.toBeNull());
    await Promise.resolve();
    session.stopVoice();
    opened.resolve();
    await on;
    expect(rtc.state.micEnabled).not.toContain(true);
    expect(session.isVoiceOn).toBe(false);
    expect(release.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it('a phone call while desk voice is on (or still opening) puts the phone microphone on the call', async () => {
    const { session } = make();
    vi.spyOn(MicManager.prototype, 'acquire').mockResolvedValue(undefined);
    const adopt = vi.spyOn(MicManager.prototype, 'adopt').mockResolvedValue(undefined);
    const phone = {} as MediaStream;
    await session.startVoice();
    expect(session.isVoiceOn).toBe(true);
    await session.startVoice(phone);
    expect(adopt).toHaveBeenCalledWith(phone);

    const other = make();
    const second = {} as MediaStream;
    await Promise.all([other.session.startVoice(), other.session.startVoice(second)]);
    expect(adopt).toHaveBeenLastCalledWith(second);
    expect(other.session.isVoiceOn).toBe(true);
  });

  it('greets a new empty chat, but not when a command follows (wake word with words)', async () => {
    const greeted = (greet: boolean) => {
      const ipc = fakeBridge();
      const session = new VoiceSession({ ipc: createIpcClient(ipc.bridge), dispatch: () => {}, history: () => [], createClient: fakeRtc().factory, fetchImpl: vi.fn(async () => new Response('{}')) });
      return session.startVoice(undefined, greet).then(() => (ipc.invoke.mock.calls.find(([c]) => c === 'voice-beta:start')![1] as { agent: { greet: boolean } }).agent.greet);
    };
    vi.spyOn(MicManager.prototype, 'acquire').mockResolvedValue(undefined);
    expect(await greeted(true)).toBe(true);
    expect(await greeted(false)).toBe(false);
  });

  it("Stop's mute ends after a second, keeps a Jarvis Remote call's quiet, and a second Stop restarts it", async () => {
    vi.useFakeTimers();
    const audio = document.createElement('audio');
    const session = new VoiceSession({ ipc: createIpcClient(fakeBridge().bridge), dispatch: () => {}, history: () => [], createClient: fakeRtc().factory, audioElement: () => audio });
    await session.stop();
    expect(audio.muted).toBe(true);
    vi.advanceTimersByTime(1000);
    await session.stop();
    vi.advanceTimersByTime(300);
    expect(audio.muted).toBe(true);
    vi.advanceTimersByTime(1000);
    expect(audio.muted).toBe(false);

    audio.muted = true;
    audio.dataset.quiet = '1';
    await session.stop();
    vi.advanceTimersByTime(1300);
    expect(audio.muted).toBe(true);
  });

  it('a delivered cue clears the Stop mute, so the reply is shown', async () => {
    const ipc = fakeBridge();
    const actions: ChatAction[] = [];
    const fetchImpl = vi.fn(async (url: string) => new Response(String(url).endsWith('/beta/cue') ? '{"ok":true,"delivered":true}' : '{}'));
    const session = new VoiceSession({ ipc: createIpcClient(ipc.bridge), dispatch: (a) => actions.push(a), history: () => [], createClient: fakeRtc().factory, fetchImpl });
    expect(await session.cue('Your meeting starts in five minutes.')).toBe(true);
    expect(actions.at(-1)).toEqual({ type: 'cue' });
  });

  it('counts the voice loop for the diagnostics panel, fresh for each call', async () => {
    const { ipc, rtc, session } = make();
    await session.init();
    vi.spyOn(MicManager.prototype, 'acquire').mockResolvedValue(undefined);
    await session.startVoice();
    let d = session.diagnostics();
    expect(d).toMatchObject({ online: true, micOpen: true, heard: 0, botStarts: 0, errors: 0, since: 1 });

    const cb = rtc.state.callbacks;
    cb.onUserStartedSpeaking?.();
    cb.onUserInput?.({ text: 'what time', final: false, input_type: 'transcription' } as never);
    cb.onUserInput?.({ text: 'what time is it', final: true, input_type: 'transcription' } as never);
    cb.onBotLlmStarted?.();
    cb.onBotStartedSpeaking?.();
    cb.onServerMessage?.({ type: 'jarvis-error', code: 'gemini_auth', part: 'ears', fatal: false, detail: 'bad key' });
    ipc.emit('voice-beta:state', { state: 'ready', error: null });
    d = session.diagnostics();
    expect(d).toMatchObject({ engine: 'ready', speechStarts: 1, heard: 1, lastHeard: 'what time is it', lastHeardAt: 1, interimAt: 1, replies: 1, botStarts: 1, errors: 1 });
    expect(d.lastError).toContain('The key was refused');

    // A new call starts its own count.
    session.stopVoice();
    await session.startVoice();
    expect(session.diagnostics()).toMatchObject({ heard: 0, botStarts: 0, errors: 0, lastError: '', engine: 'ready' });
  });
});
