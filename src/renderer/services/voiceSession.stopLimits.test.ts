import { afterEach, describe, expect, it, vi } from 'vitest';
import { createIpcClient } from './ipc';
import { VoiceSession } from './voiceSession';
import { chatReducer, initialChatState, type ChatAction, type ChatState } from '../state/chatMachine';
import type { ToolRegistry } from './tools/registry';
import type { ToolResult } from './tools/types';
import { fakeBridge, fakeRtc } from '../test/fakes';

/**
 * Round 4, the limits of Stop, on the page:
 *   - a tool that was running at Stop is never cut in half, and when it has finished the chat shows what it
 *     really did, though the turn was stopped;
 *   - a call that arrives after Stop is not run, and its line says "not started";
 *   - the engine's word on a run that was cut (`cut: ended | handed`) and its stop report reach the chat;
 *   - a Stop pressed before the engine showed anything of a typed line names that line to the engine.
 */
type Fetched = { url: string; body: Record<string, unknown> };

function make(interrupt: () => Promise<Response> | Response = () => new Response('{"ok":true,"stopped":true}'), agent = true) {
  const ipc = fakeBridge({ 'voice-beta:turn-stop': { ok: true, declined: 0 }, 'voice-beta:start': { ok: true, url: 'http://127.0.0.1:7777', token: 'tok', agent, clip: false } });
  const rtc = fakeRtc();
  const actions: ChatAction[] = [];
  let state: ChatState = initialChatState;
  const fetched: Fetched[] = [];
  const runs: { name: string; finish: (result?: Partial<ToolResult>) => void }[] = [];
  const tools: ToolRegistry = {
    definitions: () => [],
    has: () => true,
    run: (name) => new Promise<ToolResult>((resolve) => {
      runs.push({ name, finish: (result = {}) => resolve({ ok: true, text: 'done', summary: 'Sent to Rahim', ...result } as ToolResult) });
    }),
  };
  const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
    fetched.push({ url: String(url).replace(/^.*\/beta\//, ''), body: JSON.parse(String(init?.body || '{}')) });
    return String(url).endsWith('/beta/interrupt') ? interrupt() : new Response('{"ok":true,"delivered":true}');
  });
  const dispatch = (a: ChatAction) => {
    actions.push(a);
    state = chatReducer(state, a);
  };
  const session = new VoiceSession({ ipc: createIpcClient(ipc.bridge), dispatch, history: () => [], createClient: rtc.factory, fetchImpl: fetchImpl as never, tools });
  const server = (message: Record<string, unknown>) => rtc.state.callbacks.onServerMessage?.(message);
  const flush = async () => { for (let i = 0; i < 12; i += 1) await Promise.resolve(); };
  const rows = () => state.messages.filter((m) => m.role === 'tool');
  return { rtc, actions, session, server, runs, fetched, flush, rows, state: () => state };
}

afterEach(() => vi.useRealTimers());

describe('a tool of the page that was running when Stop was pressed', () => {
  it('runs to its end, and the chat then shows what it really did (not "stopped", not "did not finish")', async () => {
    const { session, server, runs, flush, rows } = make();
    await session.send('mail Rahim');
    server({ type: 'jarvis-activity', state: 'working', id: 'e1', tool: 'mcp__jarvis__send_mail', label: 'Sending the mail' });
    server({ type: 'jarvis-tool-call', id: 'c1', name: 'send_mail', args: {} });
    await flush();
    await session.stop();
    // The engine: the call was running and had been handed to the app.
    server({ type: 'jarvis-activity', state: 'stopped', running: [{ id: 'e1', tool: 'send_mail', cut: 'handed' }], jobs: [], jobs_ended: [], confirmed: true });
    server({ type: 'jarvis-activity', state: 'step_done', id: 'e1', ok: false, output: 'The user does not want to proceed', cut: 'handed' });
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toMatchObject({ live: false, cut: 'handed' });
    expect(rows()[0].failed).toBeFalsy();
    // The mail went out a moment later: the row says so.
    runs[0].finish({ ok: true, summary: 'Sent to Rahim' });
    await flush();
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toMatchObject({ live: false, failed: false, afterStop: true, detail: 'Sent to Rahim' });
    expect(rows()[0].cut).toBeUndefined();
  });

  it('that failed after the stop is shown as failed, with its own reason', async () => {
    const { session, server, runs, flush, rows } = make();
    await session.send('mail Rahim');
    server({ type: 'jarvis-activity', state: 'working', id: 'e1', tool: 'mcp__jarvis__send_mail', label: 'Sending the mail' });
    server({ type: 'jarvis-tool-call', id: 'c1', name: 'send_mail', args: {} });
    await flush();
    await session.stop();
    runs[0].finish({ ok: false, text: 'You said no on the banner.', summary: 'Not sent' });
    await flush();
    expect(rows()[0]).toMatchObject({ live: false, failed: true, afterStop: true, detail: 'Not sent' });
  });

  it('whose engine line arrives after its real result keeps the real result', async () => {
    const { session, server, runs, flush, rows } = make();
    await session.send('mail Rahim');
    server({ type: 'jarvis-activity', state: 'working', id: 'e1', tool: 'mcp__jarvis__send_mail', label: 'Sending the mail' });
    server({ type: 'jarvis-tool-call', id: 'c1', name: 'send_mail', args: {} });
    await flush();
    await session.stop();
    runs[0].finish({ ok: true, summary: 'Sent to Rahim' });
    await flush();
    server({ type: 'jarvis-activity', state: 'step_done', id: 'e1', ok: false, cut: 'handed' });
    expect(rows()[0]).toMatchObject({ failed: false, afterStop: true, detail: 'Sent to Rahim' });
    expect(rows()[0].cut).toBeUndefined();
  });

  it('with a brain that sends no step lines still gets a row for what it did after the stop', async () => {
    const { session, server, runs, flush, rows } = make(() => new Response('{"ok":true,"stopped":true}'), false);
    await session.send('mail Rahim');
    server({ type: 'jarvis-tool-call', id: 'c1', name: 'send_mail', args: {} });
    await flush();
    await session.stop();
    expect(rows()).toHaveLength(0);
    runs[0].finish({ ok: true, summary: 'Sent to Rahim' });
    await flush();
    expect(rows()).toEqual([expect.objectContaining({ tool: 'send_mail', detail: 'Sent to Rahim', afterStop: true, live: false })]);
  });
});

describe('a call that arrives after Stop', () => {
  it('is not run and its line says it was not started', async () => {
    const { session, server, runs, flush, rows } = make();
    await session.send('mail Rahim');
    server({ type: 'jarvis-activity', state: 'working', id: 'e1', tool: 'mcp__jarvis__send_mail', label: 'Sending the mail' });
    await session.stop();
    server({ type: 'jarvis-activity', state: 'step_done', id: 'e1', ok: false, cut: 'handed' });
    server({ type: 'jarvis-tool-call', id: 'c1', name: 'send_mail', args: {} });
    await flush();
    expect(runs).toHaveLength(0);
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toMatchObject({ live: false, cut: 'not-started', detail: 'Stopped before it started. Nothing was done.' });
    expect(rows()[0].failed).toBeFalsy();
  });

  it('the quick matcher of a stopped line leaves no row', async () => {
    const { session, server, flush, rows } = make();
    await session.send('open notes');
    await session.stop();
    server({ type: 'jarvis-tool-call', id: 'q1', name: 'quick_command', args: {} });
    await flush();
    expect(rows()).toHaveLength(0);
  });
});

describe('the engine says what the stop did to a run', () => {
  it('a shell command the stop ended is "stopped", never "did not finish"', async () => {
    const { session, server, rows } = make();
    await session.send('run the tests');
    server({ type: 'jarvis-activity', state: 'working', id: 'b1', tool: 'Bash', label: 'Running a command' });
    await session.stop();
    expect(rows()[0]).toMatchObject({ live: false, cut: 'unknown' });   // the stop was answered, its own end not yet
    server({ type: 'jarvis-activity', state: 'step_done', id: 'b1', ok: false, ms: 4200, cut: 'ended' });
    expect(rows()[0]).toMatchObject({ live: false, cut: 'ended', ms: 4200 });
    expect(rows()[0].failed).toBeFalsy();
  });

  it('a run that finished just before the stop reached it is done', async () => {
    const { session, server, rows } = make();
    await session.send('read it');
    server({ type: 'jarvis-activity', state: 'working', id: 'r1', tool: 'Read', label: 'Reading' });
    await session.stop();
    server({ type: 'jarvis-activity', state: 'step_done', id: 'r1', ok: true });
    expect(rows()[0]).toMatchObject({ live: false, failed: false });
    expect(rows()[0].cut).toBeUndefined();
  });

  it('background work that goes on is named, and a stop the engine did not confirm is said', async () => {
    const { session, server, actions } = make();
    await session.send('run the tests');
    await session.stop();
    actions.length = 0;
    server({ type: 'jarvis-activity', state: 'stopped', running: [], jobs: ['npm run dev'], jobs_ended: ['pytest -q'], confirmed: false });
    expect(actions).toEqual([
      expect.objectContaining({ type: 'notice', text: 'Stop did not end what runs in the background: npm run dev. Ask Jarvis to stop it if you want it ended.' }),
      expect.objectContaining({ type: 'error', text: 'Jarvis did not confirm the stop. The work may still be running.' }),
    ]);
    actions.length = 0;
    server({ type: 'jarvis-activity', state: 'stopped', running: 'junk', jobs: [7, '', null], confirmed: true });
    expect(actions).toEqual([]);
  });
});

describe('Stop pressed before the engine showed anything of a typed line', () => {
  it('names the line, so the engine can refuse it whenever it arrives, and does not ask again once it said stopped', async () => {
    vi.useFakeTimers();
    const { session, fetched, actions } = make(() => new Response('{"ok":true,"stopped":true}'));
    await session.send('delete the old reports');
    const stopping = session.stop();
    await vi.advanceTimersByTimeAsync(5000);
    await stopping;
    expect(fetched.filter((f) => f.url === 'interrupt').map((f) => f.body)).toEqual([{ pending: 'delete the old reports' }]);
    expect(actions.map((a) => a.type).slice(-2)).toEqual(['stop', 'stop-settled']);
  });

  it('names no line once the engine has shown the turn, and none for a spoken line', async () => {
    const shown = make();
    await shown.session.send('delete the old reports');
    shown.server({ type: 'jarvis-thinking', text: 'hm' });
    await shown.session.stop();
    expect(shown.fetched.filter((f) => f.url === 'interrupt').map((f) => f.body)).toEqual([{}]);

    vi.useFakeTimers();
    const spoken = make(() => new Response('{"ok":true,"stopped":false}'));
    await spoken.session.send('first');
    spoken.rtc.state.callbacks.onBotLlmStarted?.();
    spoken.rtc.state.callbacks.onUserTranscript?.({ text: 'and now this', final: true } as never);
    const stopping = spoken.session.stop();
    await vi.advanceTimersByTimeAsync(5000);
    await stopping;
    // The old typed line is never named for the spoken one (it would trap the same words typed again).
    expect(spoken.fetched.filter((f) => f.url === 'interrupt').every((f) => !('pending' in f.body))).toBe(true);
  });

  it('Stop pressed again and again, and a new line right after, stay safe', async () => {
    vi.useFakeTimers();
    const { session, fetched, actions, state } = make(() => new Response('{"ok":true,"stopped":false}'));
    await session.send('one');
    const a = session.stop();
    const b = session.stop();
    const c = session.stop();
    await session.send('two');
    await vi.advanceTimersByTimeAsync(5000);
    await Promise.all([a, b, c]);
    // Each press asks the engine once; none is repeated after the new line began, and none names the new line.
    const asked = fetched.filter((f) => f.url === 'interrupt').map((f) => f.body.pending);
    expect(asked).toEqual(['one', 'one', 'one']);
    expect(actions.filter((x) => x.type === 'error')).toEqual([]);
    expect(state().stopping).toBe(false);
    expect(state().turn).toBe('waiting');
  });
});
