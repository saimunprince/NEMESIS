import { describe, expect, it } from 'vitest';
import { chatReducer, initialChatState, type ChatAction, type ChatState } from './chatMachine';
import { loadChats, saveChats, upsertChat } from './chats';

const run = (actions: ChatAction[], from: ChatState = initialChatState) => actions.reduce(chatReducer, from);
const online = run([{ type: 'connect-start' }, { type: 'connect-webrtc', agent: true }, { type: 'connected' }]);
const replying: ChatAction[] = [
  { type: 'user-typed', id: 'u', text: 'tell me a story', at: 1 },
  { type: 'reply-start', id: 'a', at: 2 },
  { type: 'reply-text', id: 'a', text: 'Once upon', at: 2 },
];
const reply = (s: ChatState) => s.messages.find((m) => m.id === 'a');

/**
 * R3-AI-8: the chat said "stopped" the moment Stop was pressed, before the engine had answered. It now
 * says "stopping" until the engine has (`stop-settled`), the turn's end arrived, or the conversation
 * moved on; when the stop never reached the engine, the error line says so (R3-AI-5).
 */
describe('stopping, then stopped', () => {
  it('Stop marks the reply as being stopped; the engine\'s answer makes it stopped', () => {
    let s = run([...replying, { type: 'stop' }], online);
    expect(s).toMatchObject({ stopping: true, turn: 'idle', muted: true });
    expect(reply(s)).toMatchObject({ stopped: true, stopping: true, live: false });
    s = chatReducer(s, { type: 'stop-settled' });
    expect(s.stopping).toBe(false);
    expect(reply(s)).toMatchObject({ stopped: true });
    expect(reply(s)).not.toHaveProperty('stopping');
  });

  it('the engine\'s end of the turn, a new message, an error and a lost line all end "stopping"', () => {
    const stopped = run([...replying, { type: 'stop' }], online);
    const ends: ChatAction[] = [
      { type: 'turn-idle' },
      { type: 'user-typed', id: 'u2', text: 'next', at: 5 },
      { type: 'user-transcript', id: 'u3', text: 'next', at: 5 },
      { type: 'error', id: 'e', text: 'Stop did not reach Jarvis. The work may still be running.', at: 5 },
      { type: 'disconnected' },
      { type: 'engine', state: 'stopped' },
      { type: 'cue' },
      { type: 'clear' },
    ];
    for (const action of ends) {
      const s = chatReducer(stopped, action);
      expect(s.stopping, action.type).toBe(false);
      expect(s.messages.some((m) => m.stopping), action.type).toBe(false);
    }
  });

  it('pressing Stop again while it is stopping changes nothing, and Stop with nothing running does nothing', () => {
    const once = run([...replying, { type: 'stop' }], online);
    expect(chatReducer(once, { type: 'stop' })).toBe(once);
    expect(chatReducer(online, { type: 'stop' })).toBe(online);
    expect(chatReducer(online, { type: 'stop-settled' })).toBe(online);
  });

  it('what the stopped turn still sends is not shown, and a late "settled" after a new turn began touches nothing of it', () => {
    let s = run([...replying, { type: 'stop' }, { type: 'reply-text', id: 'a', text: ' a time', at: 3 }, { type: 'tool-start', id: 'tool-x', label: 'Running', tool: 'Bash', at: 3 }], online);
    expect(reply(s)?.text).toBe('Once upon');
    expect(s.messages.some((m) => m.role === 'tool')).toBe(false);
    s = run([{ type: 'user-typed', id: 'u2', text: 'next', at: 5 }, { type: 'reply-start', id: 'b', at: 6 }, { type: 'stop-settled' }], s);
    expect(s).toMatchObject({ stopping: false, turn: 'replying', muted: false });
    expect(s.messages.find((m) => m.id === 'b')).toMatchObject({ live: true });
  });

  it('a chat saved while it was stopping reads back as stopped, never as still stopping', () => {
    const s = run([...replying, { type: 'stop' }], online);
    const kept = new Map<string, string>();
    const storage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) };
    saveChats(upsertChat([], 'c1', s.messages, 10), storage);
    const back = run([{ type: 'load', messages: loadChats(storage)[0].messages }], online);
    expect(back.stopping).toBe(false);
    expect(reply(back)).toMatchObject({ stopped: true });
    expect(reply(back)).not.toHaveProperty('stopping');
  });
});
