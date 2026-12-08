import { describe, expect, it } from 'vitest';
import { initialChatState, type ChatState, type Message } from './chatMachine';
import { CORE_STATES, coreStateOf, subsystemsOf, toolKind, turnCompleted } from './coreState';

const chat = (patch: Partial<ChatState> = {}): ChatState => ({ ...initialChatState, ...patch });
const online = (patch: Partial<ChatState> = {}) => chat({ connection: 'online', engine: 'ready', ...patch });
const msg = (patch: Partial<Message>): Message => ({ id: String(Math.random()), role: 'assistant', text: 'x', at: 1, ...patch });
const tool = (name: string, patch: Partial<Message> = {}) => msg({ role: 'tool', tool: name, text: `running ${name}`, live: true, ...patch });
const core = (c: ChatState, approvals = 0, completedUntil = 0, now = 0) => coreStateOf({ chat: c, approvals, completedUntil, now });

describe('core state', () => {
  it('rests offline and idle', () => {
    expect(core(chat())).toBe('offline');
    expect(core(online())).toBe('idle');
  });

  it('shows starting while the engine or the line comes up', () => {
    expect(core(chat({ connection: 'starting' }))).toBe('starting');
    expect(core(chat({ connection: 'connecting' }))).toBe('starting');
    expect(core(chat({ engine: 'starting' }))).toBe('starting');
    expect(core(chat({ turn: 'waiting' }))).toBe('starting');
  });

  it('follows the voice', () => {
    expect(core(online({ voice: 'on' }))).toBe('listening');
    expect(core(online({ voice: 'on', userSpeaking: true }))).toBe('transcribing');
    expect(core(online({ voice: 'on', holding: true }))).toBe('transcribing');
    expect(core(online({ botSpeaking: true }))).toBe('speaking');
  });

  it('names what a running tool is doing from the tool itself', () => {
    expect(core(online({ turn: 'waiting' }))).toBe('thinking');
    expect(core(online({ turn: 'waiting', messages: [tool('mcp__jarvis__recall')] }))).toBe('memory');
    expect(core(online({ turn: 'waiting', messages: [tool('take_screenshot')] }))).toBe('vision');
    expect(core(online({ turn: 'waiting', messages: [tool('PowerShell')] }))).toBe('tool');
    // Looking at the screen wins over anything running beside it; memory beside other work is "tool".
    expect(core(online({ turn: 'waiting', messages: [tool('recall'), tool('mcp__computer__screenshot')] }))).toBe('vision');
    expect(core(online({ turn: 'waiting', messages: [tool('recall'), tool('Write')] }))).toBe('tool');
    // A finished tool is not running.
    expect(core(online({ turn: 'waiting', messages: [tool('recall', { live: false })] }))).toBe('thinking');
  });

  it('puts a failure first and a waiting question second', () => {
    expect(core(online({ connection: 'error', botSpeaking: true }), 2)).toBe('error');
    expect(core(chat({ engine: 'error' }))).toBe('error');
    expect(core(online({ botSpeaking: true }), 1)).toBe('approval');
    expect(core(chat(), 1)).toBe('approval');
  });

  it('shows completed only inside its window and never over real activity', () => {
    expect(core(online(), 0, 2000, 1000)).toBe('completed');
    expect(core(online(), 0, 2000, 2000)).toBe('idle');
    expect(core(online({ turn: 'waiting' }), 0, 2000, 1000)).toBe('thinking');
    expect(core(online({ voice: 'on' }), 0, 2000, 1000)).toBe('completed');
  });

  it('every state is reachable from real inputs', () => {
    const seen = new Set([
      core(chat()), core(chat({ connection: 'starting' })), core(online()), core(online({ voice: 'on' })),
      core(online({ voice: 'on', userSpeaking: true })), core(online({ turn: 'replying' })),
      core(online({ turn: 'waiting', messages: [tool('recall')] })), core(online({ turn: 'waiting', messages: [tool('zoom')] })),
      core(online({ turn: 'waiting', messages: [tool('Bash')] })), core(online({ botSpeaking: true })), core(online(), 1),
      core(online(), 0, 5, 1), core(chat({ connection: 'error' })),
    ]);
    expect([...seen].sort()).toEqual([...CORE_STATES].sort());
  });
});

describe('tool kinds', () => {
  it('reads the engine names with and without their server prefix', () => {
    expect(toolKind('mcp__memory__memory_recall')).toBe('memory');
    expect(toolKind('remember')).toBe('memory');
    expect(toolKind('mcp__browser__browse_read')).toBe('vision');
    // A click comes back with a fresh picture of the screen, so it counts as reading the screen.
    expect(toolKind('mcp__computer__left_click')).toBe('vision');
    expect(toolKind(undefined)).toBe('tool');
  });
});

describe('completed turn', () => {
  const user = msg({ role: 'user', text: 'save it' });
  it('is a turn that ended after a tool succeeded', () => {
    const before = online({ turn: 'waiting', messages: [user, tool('Write')] });
    expect(turnCompleted(before, online({ turn: 'idle', messages: [user, tool('Write', { live: false })] }))).toBe(true);
  });
  it('is not a plain answer, a failed tool, a stopped reply or an error', () => {
    const before = online({ turn: 'replying', messages: [user] });
    expect(turnCompleted(before, online({ messages: [user, msg({})] }))).toBe(false);
    expect(turnCompleted(before, online({ messages: [user, tool('Write', { live: false, failed: true })] }))).toBe(false);
    expect(turnCompleted(before, online({ messages: [user, tool('Write', { live: false }), msg({ stopped: true })] }))).toBe(false);
    expect(turnCompleted(before, online({ messages: [user, tool('Write', { live: false }), msg({ role: 'error' })] }))).toBe(false);
    // An older turn's tool does not count for this one.
    expect(turnCompleted(before, online({ messages: [tool('Write', { live: false }), user, msg({})] }))).toBe(false);
    // Nothing ended.
    expect(turnCompleted(online(), online())).toBe(false);
  });
});

describe('subsystems', () => {
  it('reports each one on its own', () => {
    const s = subsystemsOf(online({ voice: 'on', botSpeaking: true, turn: 'waiting', background: { count: 2, label: 'x' }, messages: [tool('recall'), tool('zoom')] }), 1);
    expect(s).toMatchObject({ mic: 'open', speaking: true, brain: 'thinking', memory: true, vision: true, background: 2, approvals: 1, engine: 'ready', line: 'online' });
    expect(s.tools).toEqual(['running recall', 'running zoom']);
    expect(subsystemsOf(chat(), 0)).toMatchObject({ mic: 'off', speaking: false, brain: 'idle', tools: [], memory: false, vision: false });
    expect(subsystemsOf(online({ voice: 'on', userSpeaking: true }), 0).mic).toBe('hearing');
  });
});
