import { describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { App } from '../../app/App';
import { SessionDepsContext } from '../../hooks/useJarvis';
import { createIpcClient } from '../../services/ipc';
import { fakeBridge, fakeRtc } from '../../test/fakes';

// The app opens behind the sign-in gate (features/signin): these tests start signed in.
const SIGNED_IN = { configured: true, signedIn: true, email: 'me@example.com', userId: 'u1', phoneUrl: '' };

async function setup(answers: Record<string, unknown> = {}, rtcOptions: Parameters<typeof fakeRtc>[0] = {}) {
  const ipc = fakeBridge({ 'cloud-account:status': SIGNED_IN, ...answers });
  const rtc = fakeRtc(rtcOptions);
  const fetchImpl = vi.fn(async () => new Response('{"ok":true}'));
  const user = userEvent.setup();
  render(
    <SessionDepsContext.Provider value={{ ipc: createIpcClient(ipc.bridge), createClient: rtc.factory, fetchImpl }}>
      <App />
    </SessionDepsContext.Provider>,
  );
  await screen.findByLabelText('Message to Jarvis');
  return { ipc, rtc, fetchImpl, user };
}

const input = () => screen.getByLabelText('Message to Jarvis');
const log = () => screen.getByRole('log');

describe('chat panel', () => {
  it('shows the empty state and the engine status from voice-beta:status', async () => {
    await setup({ 'voice-beta:status': { ok: true, state: 'ready', error: null, running: true } });
    expect(screen.getByText('What can I do for you?')).toBeTruthy();
    await waitFor(() => expect(screen.getByText('Ready')).toBeTruthy());
    expect(screen.getByText('Not connected')).toBeTruthy();
  });

  it('sends a typed message: start → connect → sendText, then streams the reply', async () => {
    const { ipc, rtc, user } = await setup();
    await user.type(input(), 'What is 6 times 7?{Enter}');

    expect(within(log()).getByText('What is 6 times 7?')).toBeTruthy();
    await waitFor(() => expect(rtc.state.sent).toHaveLength(1));
    // Typing warms the engine first (a start with no character); the conversation's own start follows.
    const starts = ipc.invoke.mock.calls.filter(([channel]) => channel === 'voice-beta:start');
    expect(starts[0][1]).toEqual({});
    const start = starts.find(([, args]) => Boolean((args as { character?: unknown } | undefined)?.character))!;
    expect(start[1]).toMatchObject({ character: { id: 'male_jarvis', name: 'Jarvis' }, agent: { greet: false } });
    const params = rtc.state.connectParams as { webrtcRequestParams: { endpoint: string; headers: Headers } };
    expect(params.webrtcRequestParams.endpoint).toBe('http://127.0.0.1:7777/api/offer');
    expect(params.webrtcRequestParams.headers.get('x-jarvis-voice-token')).toBe('tok');
    expect(rtc.state.sent[0]).toEqual({ text: 'What is 6 times 7?', options: { run_immediately: true, audio_response: true } });
    expect(screen.getByText('Connected')).toBeTruthy();
    expect((input() as HTMLTextAreaElement).value).toBe('');

    act(() => {
      rtc.state.callbacks.onBotLlmStarted?.();
      rtc.state.callbacks.onLlmRawText?.({ text: '4' } as never);
      rtc.state.callbacks.onLlmRawText?.({ text: '2' } as never);
    });
    expect(within(log()).getByText('42')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Stop' })).toBeTruthy();
    act(() => rtc.state.callbacks.onBotLlmStopped?.());
    expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull();
    // The finished chat is listed in the History rail.
    expect(within(screen.getByRole('list', { name: 'This session' })).getByText('What is 6 times 7?')).toBeTruthy();
  });

  it('shows tool activity lines and errors from the engine', async () => {
    const { rtc, user } = await setup({ 'voice-beta:start': { ok: true, url: 'http://127.0.0.1:7777', token: 'tok', agent: true, clip: false } });
    await user.type(input(), 'Search the news{Enter}');
    await waitFor(() => expect(rtc.state.sent).toHaveLength(1));
    act(() => rtc.state.callbacks.onServerMessage?.({ type: 'jarvis-activity', state: 'working', id: '7', tool: 'web_search', label: 'Searching the web' }));
    expect(within(log()).getByText('Searching the web')).toBeTruthy();
    expect(screen.getByText('Working')).toBeTruthy();
    act(() => rtc.state.callbacks.onServerMessage?.({ type: 'jarvis-activity', state: 'step_done', id: '7', ok: false }));
    expect(within(log()).getByText('did not finish')).toBeTruthy();
    act(() => rtc.state.callbacks.onServerMessage?.({ type: 'jarvis-error', code: 'ollama_timeout', part: 'brain', provider: 'ollama', detail: 'no answer in 60 s', fatal: false }));
    expect(within(log()).getByRole('alert').textContent).toContain('The brain did not answer');
    expect(within(log()).getByRole('alert').textContent).toContain('ollama · no answer in 60 s');
  });

  it('answers app tool calls at once (not wired here yet)', async () => {
    const { rtc, user, fetchImpl } = await setup();
    await user.type(input(), 'hi{Enter}');
    await waitFor(() => expect(rtc.state.sent).toHaveLength(1));
    act(() => rtc.state.callbacks.onServerMessage?.({ type: 'jarvis-tool-call', id: 'c1', name: 'save_note', args: {} }));
    await waitFor(() => expect(fetchImpl).toHaveBeenCalled());
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('http://127.0.0.1:7777/beta/tool-result');
    expect(JSON.parse(String(init.body))).toMatchObject({ id: 'c1', ok: false });
  });

  it('Stop drops the rest of the reply and interrupts the engine', async () => {
    const { rtc, user, fetchImpl } = await setup();
    await user.type(input(), 'Tell me a long story{Enter}');
    await waitFor(() => expect(rtc.state.sent).toHaveLength(1));
    act(() => {
      rtc.state.callbacks.onBotLlmStarted?.();
      rtc.state.callbacks.onLlmRawText?.({ text: 'Once upon' } as never);
    });
    await user.click(screen.getByRole('button', { name: 'Stop' }));
    act(() => rtc.state.callbacks.onLlmRawText?.({ text: ' a time' } as never));
    expect(within(log()).getByText('Once upon')).toBeTruthy();
    expect(within(log()).getByText(/stopped/)).toBeTruthy();
    expect((fetchImpl.mock.calls as unknown as [string][]).some(([url]) => String(url).endsWith('/beta/interrupt'))).toBe(true);
  });

  it('a missing key shows a clear banner', async () => {
    const { user } = await setup({ 'voice-beta:start': { ok: false, code: 'key_missing', missing: ['gemini'] } });
    await user.type(input(), 'hello{Enter}');
    const banner = await screen.findByText('A key is missing: Gemini.');
    expect(banner).toBeTruthy();
    expect(screen.getByText('Failed')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByText('A key is missing: Gemini.')).toBeNull();
  });

  it('a refused WebRTC offer is explained', async () => {
    const refused = new Response(JSON.stringify({ ok: false, code: 'key_missing', missing: ['gemini'] }), { status: 409 });
    const { user } = await setup({}, { failConnect: Object.assign(new Error('WebRTC offer rejected with status 409'), { cause: refused }) });
    await user.type(input(), 'hello{Enter}');
    expect(await screen.findByText('A key is missing: Gemini.')).toBeTruthy();
  });

  it('follows voice-beta:state events', async () => {
    const { ipc } = await setup();
    await waitFor(() => expect(screen.getByText('Asleep')).toBeTruthy());
    act(() => ipc.emit('voice-beta:state', { state: 'starting', error: null }));
    expect(screen.getByText('Waking up')).toBeTruthy();
    act(() => ipc.emit('voice-beta:state', { state: 'error', error: { code: 'engine_exited', message: 'Engine exited' } }));
    expect(screen.getByText('Problem')).toBeTruthy();
  });

  it('voice: asks for the mic, shows listening, and ends cleanly', async () => {
    const { rtc, user } = await setup();
    const getUserMedia = vi.fn(async () => ({ getAudioTracks: () => [{ enabled: true, stop: vi.fn() }], getTracks: () => [{ stop: vi.fn() }] }));
    Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia, enumerateDevices: async () => [] }, configurable: true });
    await user.click(await screen.findByRole('button', { name: 'Start voice' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'End voice' })).toBeTruthy());
    expect(getUserMedia).toHaveBeenCalled();
    expect(rtc.state.micEnabled).toEqual([true]);
    expect(screen.getByText('Listening')).toBeTruthy();
    act(() => rtc.state.callbacks.onUserInput?.({ text: 'hello jarvis', final: true, input_type: 'transcription' } as never));
    expect(within(log()).getByText('hello jarvis')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'End voice' }));
    expect(rtc.state.micEnabled).toEqual([true, false]);
    expect(screen.getByRole('button', { name: 'Start voice' })).toBeTruthy();
  });

  it('voice: a refused microphone is explained', async () => {
    const { user } = await setup();
    const denied = Object.assign(new Error('Permission denied'), { name: 'NotAllowedError' });
    Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia: vi.fn().mockRejectedValue(denied) }, configurable: true });
    await user.click(await screen.findByRole('button', { name: 'Start voice' }));
    // Said in the conversation and, since nothing has happened after it, on the home line too.
    expect((await screen.findAllByText('Microphone access was refused.')).length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: 'Start voice' })).toBeTruthy();
  });

  it('Hang up ends the line through voice-beta:hangup', async () => {
    const { ipc, rtc, user } = await setup();
    await user.type(input(), 'hi{Enter}');
    await waitFor(() => expect(rtc.state.sent).toHaveLength(1));
    await user.click(screen.getByRole('button', { name: /Hang up/ }));
    expect(ipc.invoke.mock.calls.some(([channel]) => channel === 'voice-beta:hangup')).toBe(true);
    expect(rtc.state.disconnected).toBe(1);
    expect(screen.getByText('Not connected')).toBeTruthy();
  });

  it('settings page: opens, closes on Escape, and its Interface section opens', async () => {
    const { user } = await setup();
    await user.click(await screen.findByRole('button', { name: 'Settings' }));
    const dialog = screen.getByRole('dialog', { name: 'Settings' });
    expect(dialog).toBeTruthy();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Settings' }));
    await user.click(screen.getByRole('button', { name: /^Interface/ }));
    expect(screen.getByRole('heading', { name: 'Interface' })).toBeTruthy();
  });

  it('the top bar has no button for the removed classic interface', async () => {
    await setup();
    await screen.findByRole('button', { name: 'Settings' });
    expect(screen.queryByRole('button', { name: /classic interface/i })).toBeNull();
    expect(document.querySelector('[data-tour="classic"]')).toBeNull();
  });

  it('New chat starts over and keeps the old chat in the rail', async () => {
    const { rtc, user } = await setup();
    await user.type(input(), 'first question{Enter}');
    await waitFor(() => expect(rtc.state.sent).toHaveLength(1));
    act(() => {
      rtc.state.callbacks.onLlmRawText?.({ text: 'first answer' } as never);
      rtc.state.callbacks.onBotLlmStopped?.();
    });
    await user.click(screen.getByRole('button', { name: 'New chat' }));
    expect(screen.getByText('What can I do for you?')).toBeTruthy();
    const rail = screen.getByRole('list', { name: 'This session' });
    await user.click(within(rail).getByText('first question'));
    expect(within(log()).getByText('first answer')).toBeTruthy();
  });
});

describe('a typed line while Jarvis works on the screen (plan D7)', () => {
  const quickRuns = (ipc: Awaited<ReturnType<typeof setup>>['ipc']) => ipc.invoke.mock.calls.filter(([channel]) => channel === 'quick:run');

  it('steers that work like a spoken line; with no screen work it is a quick command again', async () => {
    const { ipc, rtc, user } = await setup({ 'voice-beta:start': { ok: true, url: 'http://127.0.0.1:7777', token: 'tok', agent: true, clip: false }, 'quick:run': { ok: true } });
    await user.type(input(), 'Fill in the form on screen{Enter}');
    await waitFor(() => expect(rtc.state.sent).toHaveLength(1));
    act(() => rtc.state.callbacks.onServerMessage?.({ type: 'jarvis-activity', state: 'working', id: '1', tool: 'mcp__computer__left_click', label: 'Clicking' }));

    // "mute" is a quick command, but now it goes to the engine, which stops the hands and hands it to the brain.
    await user.type(input(), 'mute{Enter}');
    await waitFor(() => expect(rtc.state.sent.map((s) => s.text)).toEqual(['Fill in the form on screen', 'mute']));
    expect(quickRuns(ipc)).toEqual([]);

    // The turn ends: the same line is a quick command again, done here with no AI.
    act(() => rtc.state.callbacks.onServerMessage?.({ type: 'jarvis-activity', state: 'idle' }));
    await user.type(input(), 'mute{Enter}');
    await waitFor(() => expect(quickRuns(ipc)).toHaveLength(1));
    expect(rtc.state.sent).toHaveLength(2);
  });

  it('other work (a web search) does not change a quick command', async () => {
    const { ipc, rtc, user } = await setup({ 'voice-beta:start': { ok: true, url: 'http://127.0.0.1:7777', token: 'tok', agent: true, clip: false }, 'quick:run': { ok: true } });
    await user.type(input(), 'Search the news{Enter}');
    await waitFor(() => expect(rtc.state.sent).toHaveLength(1));
    act(() => rtc.state.callbacks.onServerMessage?.({ type: 'jarvis-activity', state: 'working', id: '7', tool: 'web_search', label: 'Searching the web' }));
    await user.type(input(), 'mute{Enter}');
    await waitFor(() => expect(quickRuns(ipc)).toHaveLength(1));
    expect(rtc.state.sent).toHaveLength(1);
  });
});
