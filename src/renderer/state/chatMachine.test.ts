import { describe, expect, it } from 'vitest';
import { chatReducer, historyOf, initialChatState, presenceOf, type ChatAction, type ChatState } from './chatMachine';

const run = (actions: ChatAction[], from: ChatState = initialChatState) => actions.reduce(chatReducer, from);
const online = run([{ type: 'connect-start' }, { type: 'connect-webrtc', agent: false }, { type: 'connected' }]);

describe('chat state machine', () => {
  it('walks the connection states', () => {
    let s = chatReducer(initialChatState, { type: 'connect-start' });
    expect(s.connection).toBe('starting');
    s = chatReducer(s, { type: 'connect-webrtc', agent: true });
    expect(s).toMatchObject({ connection: 'connecting', agent: true });
    s = chatReducer(s, { type: 'connected' });
    expect(s.connection).toBe('online');
    s = chatReducer(s, { type: 'disconnected' });
    expect(s.connection).toBe('offline');
  });

  it('queues a typed message while offline and shows it at once', () => {
    const s = chatReducer(initialChatState, { type: 'user-typed', id: 'u1', text: '  hello  ', at: 1 });
    expect(s.messages).toEqual([{ id: 'u1', role: 'user', text: 'hello', via: 'typed', at: 1 }]);
    expect(s.queue).toEqual(['hello']);
    expect(s.turn).toBe('waiting');
    expect(chatReducer(s, { type: 'queue-flushed' }).queue).toEqual([]);
  });

  it('ignores an empty message', () => {
    expect(chatReducer(initialChatState, { type: 'user-typed', id: 'u', text: '   ', at: 1 })).toBe(initialChatState);
  });

  it('streams a plain brain reply and ends the turn when it stops', () => {
    const s = run(
      [
        { type: 'user-typed', id: 'u1', text: 'What is 6 times 7?', at: 1 },
        { type: 'reply-start', id: 'a1', at: 2 },
        { type: 'reply-text', id: 'a1', text: '4', at: 3 },
        { type: 'reply-text', id: 'a1', text: '2', at: 4 },
      ],
      online,
    );
    expect(s.turn).toBe('replying');
    expect(s.messages.at(-1)).toMatchObject({ role: 'assistant', text: '42', live: true });
    const done = chatReducer(s, { type: 'reply-end' });
    expect(done.turn).toBe('idle');
    expect(done.messages.at(-1)).toMatchObject({ text: '42', live: false });
  });

  it('opens a bubble for text that arrives without a start', () => {
    const s = run([{ type: 'user-typed', id: 'u1', text: 'hi', at: 1 }, { type: 'reply-text', id: 'a1', text: 'Hello', at: 2 }], online);
    expect(s.messages.at(-1)).toMatchObject({ id: 'a1', role: 'assistant', text: 'Hello', live: true });
  });

  it('drops an empty reply bubble', () => {
    const s = run([{ type: 'user-typed', id: 'u1', text: 'hi', at: 1 }, { type: 'reply-start', id: 'a1', at: 2 }, { type: 'reply-end' }], online);
    expect(s.messages.map((m) => m.role)).toEqual(['user']);
  });

  it('keeps an agent turn open across replies and tools until idle', () => {
    const agentOnline = run([{ type: 'connect-webrtc', agent: true }, { type: 'connected' }]);
    let s = run(
      [
        { type: 'user-typed', id: 'u1', text: 'check the weather', at: 1 },
        { type: 'reply-start', id: 'a1', at: 2 },
        { type: 'reply-text', id: 'a1', text: 'Let me look.', at: 3 },
        { type: 'reply-end' },
        { type: 'tool-start', id: 'tool-1', label: 'Searching the web', at: 4 },
      ],
      agentOnline,
    );
    expect(s.turn).toBe('waiting');
    expect(presenceOf(s)).toBe('working');
    s = chatReducer(s, { type: 'tool-done', id: 'tool-1', ok: true });
    expect(s.messages.find((m) => m.id === 'tool-1')).toMatchObject({ live: false, failed: false });
    s = run([{ type: 'reply-start', id: 'a2', at: 5 }, { type: 'reply-text', id: 'a2', text: 'Sunny.', at: 6 }, { type: 'reply-end' }], s);
    expect(s.turn).toBe('waiting');
    s = chatReducer(s, { type: 'turn-idle' });
    expect(s.turn).toBe('idle');
    expect(s.messages.map((m) => m.role)).toEqual(['user', 'assistant', 'tool', 'assistant']);
  });

  it('marks a failed tool', () => {
    const s = run([{ type: 'tool-start', id: 't', label: 'Open file', at: 1 }, { type: 'tool-done', id: 't', ok: false }], online);
    expect(s.messages[0]).toMatchObject({ role: 'tool', failed: true, live: false });
  });

  it('stop drops the rest of the reply until the next turn', () => {
    let s = run([{ type: 'user-typed', id: 'u1', text: 'tell me a story', at: 1 }, { type: 'reply-start', id: 'a1', at: 2 }, { type: 'reply-text', id: 'a1', text: 'Once', at: 3 }], online);
    s = chatReducer(s, { type: 'stop' });
    expect(s.turn).toBe('idle');
    expect(s.muted).toBe(true);
    expect(s.messages.at(-1)).toMatchObject({ text: 'Once', stopped: true, live: false });
    s = chatReducer(s, { type: 'reply-text', id: 'a1', text: ' upon a time', at: 4 });
    expect(s.messages.at(-1)?.text).toBe('Once');
    s = chatReducer(s, { type: 'user-typed', id: 'u2', text: 'next', at: 5 });
    expect(s.muted).toBe(false);
    s = run([{ type: 'reply-start', id: 'a2', at: 6 }, { type: 'reply-text', id: 'a2', text: 'OK', at: 7 }], s);
    expect(s.messages.at(-1)).toMatchObject({ id: 'a2', text: 'OK' });
  });

  it('a cue the engine took after a Stop is shown (plain brains send no turn-idle)', () => {
    let s = run([{ type: 'user-typed', id: 'u1', text: 'tell me a story', at: 1 }, { type: 'reply-text', id: 'a1', text: 'Once', at: 2 }, { type: 'stop' }], online);
    expect(s.muted).toBe(true);
    s = run([{ type: 'cue' }, { type: 'reply-start', id: 'a2', at: 3 }, { type: 'reply-text', id: 'a2', text: 'Your meeting starts soon.', at: 4 }], s);
    expect(s.muted).toBe(false);
    expect(s.messages.at(-1)).toMatchObject({ id: 'a2', text: 'Your meeting starts soon.' });
    expect(chatReducer(online, { type: 'cue' })).toBe(online);
  });

  it('stop does nothing when idle', () => {
    expect(chatReducer(online, { type: 'stop' })).toBe(online);
  });

  it('a new message during a reply closes that reply as stopped', () => {
    const s = run([{ type: 'user-typed', id: 'u1', text: 'one', at: 1 }, { type: 'reply-text', id: 'a1', text: 'Part', at: 2 }, { type: 'user-typed', id: 'u2', text: 'two', at: 3 }], online);
    expect(s.messages.find((m) => m.id === 'a1')).toMatchObject({ stopped: true, live: false });
    expect(s.turn).toBe('waiting');
  });

  it('a fatal engine error ends the line and raises the banner', () => {
    const s = run([{ type: 'user-typed', id: 'u1', text: 'hi', at: 1 }, { type: 'error', id: 'e1', text: 'Listening failed', detail: 'gemini', fatal: true, at: 2 }], online);
    expect(s.connection).toBe('error');
    expect(s.turn).toBe('idle');
    expect(s.problem).toEqual({ title: 'Listening failed', detail: 'gemini' });
    expect(presenceOf(s)).toBe('error');
    expect(chatReducer(s, { type: 'dismiss-problem' })).toMatchObject({ problem: null, connection: 'offline' });
  });

  it('the same error twice in a row is one line', () => {
    const s = run([{ type: 'error', id: 'e1', text: 'The voice failed', detail: 'one', at: 1 }, { type: 'error', id: 'e2', text: 'The voice failed', detail: 'two', at: 2 }], online);
    expect(s.messages).toHaveLength(1);
    expect(s.messages[0]).toMatchObject({ id: 'e1', detail: 'two' });
  });

  it('a non-fatal error keeps the line', () => {
    const s = chatReducer(online, { type: 'error', id: 'e', text: 'The brain did not answer', at: 1 });
    expect(s.connection).toBe('online');
    expect(s.messages.at(-1)).toMatchObject({ role: 'error' });
  });

  it('connect failure clears the queue and ends the turn', () => {
    const s = run([{ type: 'user-typed', id: 'u1', text: 'hi', at: 1 }, { type: 'connect-start' }, { type: 'connect-failed', title: 'A key is missing' }]);
    expect(s).toMatchObject({ connection: 'error', turn: 'idle', queue: [], problem: { title: 'A key is missing' } });
  });

  it('the engine stopping under a live line takes the line down', () => {
    const s = run([{ type: 'voice', state: 'on' }, { type: 'engine', state: 'stopped' }], online);
    expect(s).toMatchObject({ connection: 'offline', voice: 'off', engine: 'stopped' });
    const err = chatReducer(online, { type: 'engine', state: 'error', error: 'exited' });
    expect(err).toMatchObject({ connection: 'error', engineError: 'exited' });
  });

  it('voice: transcripts, speaking flags and presence', () => {
    let s = run([{ type: 'voice', state: 'on' }], online);
    expect(presenceOf(s)).toBe('listening');
    s = chatReducer(s, { type: 'user-speaking', on: true });
    expect(presenceOf(s)).toBe('hearing');
    s = run([{ type: 'user-speaking', on: false }, { type: 'user-transcript', id: 'v1', text: 'hello there', at: 1 }], s);
    expect(s.messages.at(-1)).toMatchObject({ role: 'user', via: 'voice' });
    expect(presenceOf(s)).toBe('thinking');
    s = chatReducer(s, { type: 'bot-speaking', on: true });
    expect(presenceOf(s)).toBe('speaking');
    s = chatReducer(s, { type: 'voice', state: 'off' });
    expect(s.userSpeaking).toBe(false);
  });

  it('bot-output only fills in when no text streamed', () => {
    let s = run([{ type: 'user-typed', id: 'u1', text: 'hi', at: 1 }, { type: 'bot-output', id: 'o1', text: 'Hello', at: 2 }], online);
    expect(s.messages.at(-1)).toMatchObject({ role: 'assistant', text: 'Hello' });
    s = chatReducer(s, { type: 'bot-output', id: 'o2', text: 'Hello', at: 3 });
    expect(s.messages.filter((m) => m.role === 'assistant')).toHaveLength(1);
  });

  it('a spoken sentence of a reply already shown is not added again after a notice', () => {
    let s = run(
      [
        { type: 'user-typed', id: 'u1', text: 'What can you help me with?', at: 1 },
        { type: 'reply-start', id: 'r1', at: 2 },
        { type: 'reply-text', id: 'r1', text: 'I am here to help, Sir. I can manage your tasks.', at: 2 },
        { type: 'reply-end' },
        { type: 'notice', id: 'n1', text: 'The expressive voice is unavailable.', at: 3 },
      ],
      online,
    );
    s = chatReducer(s, { type: 'bot-output', id: 'o1', text: 'I am here to help, Sir.', at: 4 });
    expect(s.messages.filter((m) => m.role === 'assistant')).toHaveLength(1);
  });

  it('floor-quiet ends the turn without a reply', () => {
    const s = run([{ type: 'user-transcript', id: 'v', text: 'talking to someone else', at: 1 }, { type: 'floor-quiet' }], online);
    expect(s.turn).toBe('idle');
  });

  it('thinking text shows only during a turn', () => {
    expect(chatReducer(online, { type: 'thinking', text: 'hmm' }).thought).toBe('');
    const s = run([{ type: 'user-typed', id: 'u', text: 'q', at: 1 }, { type: 'thinking', text: 'Considering the question' }], online);
    expect(s.thought).toBe('Considering the question');
  });

  it('load and clear replace the conversation', () => {
    const s = chatReducer(online, { type: 'load', messages: [{ id: 'x', role: 'assistant', text: 'old', live: true, at: 1 }] });
    expect(s.messages[0].live).toBe(false);
    expect(chatReducer(s, { type: 'clear' }).messages).toEqual([]);
  });

  it('history keeps only user and assistant text, last 40', () => {
    const messages = Array.from({ length: 50 }, (_, i) => ({ id: `${i}`, role: i % 2 ? 'assistant' : 'user', text: `m${i}`, at: i }) as const);
    const h = historyOf([...messages, { id: 't', role: 'tool', text: 'x', at: 99 }]);
    expect(h).toHaveLength(40);
    expect(h[0]).toEqual({ role: 'user', text: 'm10' });
  });

  it('puts an app tool result under its activity line, or adds a line when there was none', () => {
    let s = run([{ type: 'user-typed', id: 'u', text: 'x', at: 1 }, { type: 'tool-start', id: 'tool-a', label: 'Saving to memory', tool: 'remember', at: 2 }], online);
    s = chatReducer(s, { type: 'tool-summary', id: 'app-1', tool: 'remember', label: 'Saving to memory', ok: true, summary: 'Saved: teal', at: 3 });
    expect(s.messages.filter((m) => m.role === 'tool')).toEqual([expect.objectContaining({ id: 'tool-a', detail: 'Saved: teal', tool: 'remember' })]);
    s = chatReducer(s, { type: 'tool-summary', id: 'app-2', tool: 'recall', label: 'Checking memory', ok: false, summary: 'Memory search failed', at: 4 });
    expect(s.messages.at(-1)).toMatchObject({ id: 'app-2', role: 'tool', text: 'Checking memory', detail: 'Memory search failed', failed: true, live: false });
  });

  // R3-AI-7: this test used to expect ONE row (the failed run's row was handed to the next run and lost
  // `failed`). The engine never reports a handed-back call (agent_gate.py `_tool_running` runs only for a
  // call that passed the gate), so a `tool-done` with ok false followed by a new id is a real failed run
  // and its retry: two rows. The handed-back case is in chatMachine.attempts.test.ts.
  it('a run that failed and the run after it are two rows; the result goes under the run it belongs to', () => {
    let s = run([
      { type: 'user-typed', id: 'u', text: 'remember teal', at: 1 },
      { type: 'tool-start', id: 'tool-a', label: 'Saving to memory', tool: 'remember', at: 2 },
      { type: 'tool-done', id: 'tool-a', ok: false },
      { type: 'tool-start', id: 'tool-b', label: 'Saving to memory', tool: 'remember', at: 3 },
      { type: 'tool-done', id: 'tool-b', ok: true },
    ], online);
    s = chatReducer(s, { type: 'tool-summary', id: 'app-1', tool: 'remember', label: 'Saving to memory', ok: true, summary: 'Saved: teal', at: 4 });
    const tools = s.messages.filter((m) => m.role === 'tool');
    expect(tools).toHaveLength(2);
    expect(tools[0]).toMatchObject({ id: 'tool-a', live: false, failed: true });
    expect(tools[0].detail).toBeUndefined();
    expect(tools[1]).toMatchObject({ id: 'tool-b', detail: 'Saved: teal', live: false });
    expect(tools[1].failed).toBeFalsy();
    // A new turn gets its own row again.
    s = run([{ type: 'turn-idle' }, { type: 'user-typed', id: 'u2', text: 'again', at: 5 }, { type: 'tool-start', id: 'tool-c', label: 'Saving to memory', tool: 'remember', at: 6 }], s);
    expect(s.messages.filter((m) => m.role === 'tool')).toHaveLength(3);
  });

  it('a line said before a tool call is not shown again after it', () => {
    const agentOnline = run([{ type: 'connect-start' }, { type: 'connect-webrtc', agent: true }, { type: 'connected' }]);
    let s = run([
      { type: 'user-typed', id: 'u', text: 'remember teal', at: 1 },
      { type: 'reply-start', id: 'r1', at: 2 },
      { type: 'reply-text', id: 'r1', text: '[warm] Sure, I will remember it.', at: 2 },
      { type: 'reply-end' },
      { type: 'tool-start', id: 'tool-a', label: 'Saving to memory', tool: 'remember', at: 3 },
      { type: 'tool-done', id: 'tool-a', ok: true },
      // The aggregated copy of the first line arrives after the tool line…
      { type: 'bot-output', id: 'o1', text: 'Sure, I will remember it.', at: 4 },
      // …and the brain repeats it in a new reply.
      { type: 'reply-start', id: 'r2', at: 5 },
      { type: 'reply-text', id: 'r2', text: 'Sure, I will  remember it.', at: 5 },
      { type: 'reply-end' },
      { type: 'reply-start', id: 'r3', at: 6 },
      { type: 'reply-text', id: 'r3', text: '[smiling] Done, sir.', at: 6 },
      { type: 'reply-end' },
      { type: 'turn-idle' },
    ], agentOnline);
    const said = s.messages.filter((m) => m.role === 'assistant').map((m) => m.id);
    expect(said).toEqual(['r1', 'r3']);
    // A reply that is only a direction leaves no empty bubble.
    s = run([{ type: 'user-typed', id: 'u2', text: 'hm', at: 7 }, { type: 'reply-start', id: 'r4', at: 8 }, { type: 'reply-text', id: 'r4', text: '[sigh]', at: 8 }, { type: 'reply-end' }], s);
    expect(s.messages.some((m) => m.id === 'r4')).toBe(false);
  });
});

