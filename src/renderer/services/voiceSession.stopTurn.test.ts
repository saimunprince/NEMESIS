import { afterEach, describe, expect, it, vi } from 'vitest';
import { createIpcClient } from './ipc';
import { VoiceSession } from './voiceSession';
import type { ChatAction } from '../state/chatMachine';
import type { ToolRegistry } from './tools/registry';
import type { ToolResult } from './tools/types';
import { fakeBridge, fakeRtc } from '../test/fakes';

/**
 * R3-AI-8 (round 4), the page's part of an ordinary Stop:
 *   - the questions the app asks for the tools this page runs are answered no in main (`voice-beta:turn-stop`);
 *   - a tool call of the stopped turn that has not started does not start;
 *   - a new turn's tool waits until the stopped ones came back, so its question is not taken for theirs;
 *   - the chat is told "stopped" only when the engine has answered the stop.
 */
type Fetched = { url: string; body: Record<string, unknown> };

function make(interrupt: () => Promise<Response> | Response = () => new Response('{"ok":true,"stopped":true}'), agent = false) {
  const ipc = fakeBridge({ 'voice-beta:turn-stop': { ok: true, declined: 0 }, 'voice-beta:start': { ok: true, url: 'http://127.0.0.1:7777', token: 'tok', agent, clip: false } });
  const rtc = fakeRtc();
  const actions: ChatAction[] = [];
  const fetched: Fetched[] = [];
  const runs: { name: string; finish: (result?: Partial<ToolResult>) => void }[] = [];
  const tools: ToolRegistry = {
    definitions: () => [],
    has: () => true,
    run: (name) => new Promise<ToolResult>((resolve) => {
      // Like a real tool: it calls main (which may ask on the banner) and waits for the answer.
      void ipc.bridge.invoke(`tool:${name}` as never, undefined as never);
      runs.push({ name, finish: (result = {}) => resolve({ ok: true, text: 'done', summary: 'Done', ...result } as ToolResult) });
    }),
  };
  const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
    fetched.push({ url: String(url).replace(/^.*\/beta\//, ''), body: JSON.parse(String(init?.body || '{}')) });
    return String(url).endsWith('/beta/interrupt') ? interrupt() : new Response('{"ok":true,"delivered":true}');
  });
  const session = new VoiceSession({ ipc: createIpcClient(ipc.bridge), dispatch: (a) => actions.push(a), history: () => [], createClient: rtc.factory, fetchImpl: fetchImpl as never, tools });
  const call = (id: string, name = 'send_mail') => rtc.state.callbacks.onServerMessage?.({ type: 'jarvis-tool-call', id, name, args: {} });
  const channels = () => ipc.invoke.mock.calls.map(([c, a]) => (c === 'voice-beta:turn-stop' ? `turn-stop:${(a as { phase: string }).phase}` : String(c))).filter((c) => c.startsWith('turn-stop') || c.startsWith('tool:'));
  const results = () => fetched.filter((f) => f.url === 'tool-result').map((f) => [f.body.id, f.body.ok]);
  const flush = async () => { for (let i = 0; i < 12; i += 1) await Promise.resolve(); };
  return { ipc, rtc, actions, session, call, runs, channels, results, fetched, flush };
}

afterEach(() => vi.useRealTimers());

describe('Stop and the tools this page runs', () => {
  it('tells main to answer the page turn\'s open questions with no, and says so again when the stopped tool came back', async () => {
    const { session, call, runs, channels, flush } = make();
    await session.send('mail Rahim');
    call('c1');
    await flush();
    await session.stop();
    expect(channels()).toEqual(['tool:send_mail', 'turn-stop:stop']);
    runs[0].finish({ ok: false, text: 'declined' });
    await flush();
    expect(channels()).toEqual(['tool:send_mail', 'turn-stop:stop', 'turn-stop:settled']);
  });

  it('with no tool of the page running, main is not asked to answer anything', async () => {
    const { session, channels } = make();
    await session.send('hello');
    await session.stop();
    expect(channels()).toEqual([]);
  });

  it('a tool call of the stopped turn that arrives after the stop is not run; the engine is told it was stopped', async () => {
    const { session, call, runs, results, actions, flush } = make();
    await session.send('mail Rahim');
    await session.stop();
    call('late');
    await flush();
    expect(runs).toHaveLength(0);
    expect(results()).toEqual([['late', false]]);
    // Round 4 (Stop limits): the chat says that this call was not started, instead of showing nothing of it.
    expect(actions.filter((a) => a.type === 'tool-summary')).toEqual([expect.objectContaining({ tool: 'send_mail', ok: false, stopped: 'not-started', summary: 'Stopped before it started. Nothing was done.' })]);
  });

  it('the next message starts a new turn: its tools run again', async () => {
    const { session, call, runs, flush } = make();
    await session.send('mail Rahim');
    await session.stop();
    await session.send('now mail Karim');
    call('c2');
    await flush();
    expect(runs.map((r) => r.name)).toEqual(['send_mail']);
  });

  it('the engine saying the stopped turn is over lets the next tool call run (a cue, a reminder)', async () => {
    const { session, call, runs, rtc, flush } = make();
    await session.send('mail Rahim');
    await session.stop();
    rtc.state.callbacks.onServerMessage?.({ type: 'jarvis-activity', state: 'idle' });
    call('c2');
    await flush();
    expect(runs).toHaveLength(1);
  });

  it('a new turn\'s tool waits for the stopped one to come back, so main never has both at once', async () => {
    const { session, call, runs, channels, flush } = make();
    await session.send('mail Rahim');
    call('old');
    await flush();
    await session.stop();
    await session.send('now mail Karim');
    call('new', 'add_event');
    await flush();
    expect(channels()).toEqual(['tool:send_mail', 'turn-stop:stop']);
    runs[0].finish();
    await flush();
    expect(channels()).toEqual(['tool:send_mail', 'turn-stop:stop', 'turn-stop:settled', 'tool:add_event']);
  });

  it('a stopped tool that never comes back holds the next turn\'s tool only for a while', async () => {
    vi.useFakeTimers();
    const { session, call, runs, channels, flush } = make();
    await session.send('search');
    call('old', 'web_search');
    await flush();
    await session.stop();
    await session.send('mail Karim');
    call('new', 'send_mail');
    await flush();
    expect(runs.map((r) => r.name)).toEqual(['web_search']);
    await vi.advanceTimersByTimeAsync(21_000);
    await flush();
    expect(runs.map((r) => r.name)).toEqual(['web_search', 'send_mail']);
    // Main is told the wait is over before the new tool starts, so its question is asked.
    expect(channels()).toEqual(['tool:web_search', 'turn-stop:stop', 'turn-stop:settled', 'tool:send_mail']);
  });

  it('Stop twice, and Stop again while the stopped tool is still out: one "settled", after the last tool came back', async () => {
    const { session, call, runs, channels, actions, flush } = make();
    await session.send('mail Rahim');
    call('c1');
    await flush();
    await session.stop();
    await session.stop();
    expect(actions.filter((a) => a.type === 'stop')).toHaveLength(2);
    expect(channels()).toEqual(['tool:send_mail', 'turn-stop:stop', 'turn-stop:stop']);
    runs[0].finish();
    await flush();
    expect(channels().filter((c) => c === 'turn-stop:settled')).toHaveLength(1);
    await session.stop();
    expect(channels().at(-1)).toBe('turn-stop:settled');
  });

  it('a stopped tool\'s result still goes back to the engine, and is not shown as a new line of the chat', async () => {
    const { session, call, runs, results, flush } = make();
    await session.send('mail Rahim');
    call('c1');
    await flush();
    await session.stop();
    runs[0].finish({ ok: false, text: 'declined' });
    await flush();
    expect(results()).toEqual([['c1', false]]);
  });
});

describe('Stop is shown as stopped only when the engine has answered', () => {
  it('"stop" at once, "stop-settled" only after the engine\'s answer', async () => {
    let answer: (r: Response) => void = () => {};
    const { session, actions, flush } = make(() => new Promise<Response>((resolve) => { answer = resolve; }));
    await session.send('hello');
    actions.length = 0;
    const stopping = session.stop();
    await flush();
    expect(actions).toEqual([{ type: 'stop' }]);
    answer(new Response('{"ok":true,"stopped":true}'));
    await stopping;
    expect(actions).toEqual([{ type: 'stop' }, { type: 'stop-settled' }]);
  });

  it('no engine to ask (nothing connected): settled at once', async () => {
    const { session, actions } = make();
    await session.stop();
    expect(actions).toEqual([{ type: 'stop' }, { type: 'stop-settled' }]);
  });

  it('a stop that never reached the engine says so and is not called settled', async () => {
    const { session, actions } = make(() => { throw new Error('connection refused'); });
    await session.send('hello');
    actions.length = 0;
    await session.stop();
    expect(actions.map((a) => a.type)).toEqual(['stop', 'error']);
  });

  it('a stop that arrived before the engine had begun the turn is sent again, until the engine stopped it', async () => {
    vi.useFakeTimers();
    const answers = ['{"ok":true,"stopped":false}', '{"ok":true,"stopped":false}', '{"ok":true,"stopped":true}'];
    const { session, actions, fetched } = make(() => new Response(answers.shift() || '{"ok":true,"stopped":false}'));
    await session.send('delete the folder');
    actions.length = 0;
    const stopping = session.stop();
    await vi.advanceTimersByTimeAsync(5000);
    await stopping;
    expect(fetched.filter((f) => f.url === 'interrupt')).toHaveLength(3);
    expect(actions.map((a) => a.type)).toEqual(['stop', 'stop-settled']);
  });

  it('it is not sent again once the engine has shown the turn running, or a new turn began', async () => {
    vi.useFakeTimers();
    const first = make(() => new Response('{"ok":true,"stopped":false}'));
    await first.session.send('hello');
    first.rtc.state.callbacks.onServerMessage?.({ type: 'jarvis-thinking', text: 'hm' });
    const one = first.session.stop();
    await vi.advanceTimersByTimeAsync(5000);
    await one;
    expect(first.fetched.filter((f) => f.url === 'interrupt')).toHaveLength(1);

    const second = make(() => new Response('{"ok":true,"stopped":false}'));
    await second.session.send('hello');
    const two = second.session.stop();
    await second.session.send('something else');     // the new turn must not be stopped by the old Stop
    await vi.advanceTimersByTimeAsync(5000);
    await two;
    expect(second.fetched.filter((f) => f.url === 'interrupt')).toHaveLength(1);
  });

  it('a brain that cannot be stopped in the middle of an answer: the chat says so instead of calling it stopped work', async () => {
    // Round 4 (Stop limits): the engine now cuts such an answer itself and says so (`stopped: true`); this line
    // is left for a stop the engine did not confirm, and is worded as that.
    const said = 'Jarvis did not confirm that this answer was ended on the AI side: the AI may keep writing until its answer is finished. The rest is not shown here.';
    const plain = make(() => new Response('{"ok":true,"stopped":false}'));
    await plain.session.send('tell me a story');
    plain.rtc.state.callbacks.onBotLlmStarted?.();
    plain.actions.length = 0;
    await plain.session.stop();
    expect(plain.actions).toEqual([{ type: 'stop' }, expect.objectContaining({ type: 'notice', text: said }), { type: 'stop-settled' }]);

    // Nothing was being written: nothing to say. And the agent brain is stopped by the engine: no such line.
    const idle = make(() => new Response('{"ok":true,"stopped":false}'));
    await idle.session.send('hello');
    idle.rtc.state.callbacks.onBotLlmStarted?.();
    idle.rtc.state.callbacks.onBotLlmStopped?.();
    idle.actions.length = 0;
    await idle.session.stop();
    expect(idle.actions.map((a) => a.type)).toEqual(['stop', 'stop-settled']);
    const agent = make(() => new Response('{"ok":true,"stopped":true}'), true);
    await agent.session.send('tell me a story');
    agent.rtc.state.callbacks.onBotLlmStarted?.();
    agent.actions.length = 0;
    await agent.session.stop();
    expect(agent.actions.map((a) => a.type)).toEqual(['stop', 'stop-settled']);
  });
});
