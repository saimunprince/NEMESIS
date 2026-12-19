import { describe, expect, it } from 'vitest';
import { chatReducer, initialChatState, type ChatAction, type ChatState } from './chatMachine';
import { coreStateOf, liveKinds, subsystemsOf, toolKind, turnCompleted } from './coreState';

/**
 * Event -> core state: each test plays the actions services/voiceSession.ts dispatches for the
 * engine's real events (jarvis-activity working / step_done / idle, RTVI speaking, the microphone,
 * voice-beta:approve) through the chat machine, and reads the state the orb shows.
 */
const play = (actions: ChatAction[], from: ChatState = initialChatState): ChatState => actions.reduce(chatReducer, from);
const online: ChatAction[] = [{ type: 'engine', state: 'ready' }, { type: 'connect-start' }, { type: 'connect-webrtc', agent: true }, { type: 'connected' }];
const core = (chat: ChatState, approvals = 0) => coreStateOf({ chat, approvals });
/** jarvis-activity working, as voiceSession dispatches it: short name, `screen` from the full name. */
const working = (id: string, full: string): ChatAction => {
  const tool = full.replace(/^mcp__.+?__/, '');
  return { type: 'tool-start', id: `tool-${id}`, label: tool, tool, at: 1, ...(full.startsWith('mcp__computer__') ? { screen: true } : null) };
};
const stepDone = (id: string, ok = true): ChatAction => ({ type: 'tool-done', id: `tool-${id}`, ok });

describe('the core from real events', () => {
  it('model thinking: a typed line opens the turn, nothing else running', () => {
    const s = play([...online, { type: 'user-typed', id: 'u1', text: 'hi', at: 1 }]);
    expect(core(s)).toBe('thinking');
    expect(subsystemsOf(s, 0).brain).toBe('thinking');
  });

  it('audio capture: the microphone on the call, then the engine hearing speech', () => {
    let s = play([...online, { type: 'voice', state: 'on' }]);
    expect(core(s)).toBe('listening');
    expect(subsystemsOf(s, 0).mic).toBe('open');
    s = play([{ type: 'user-speaking', on: true }], s);
    expect(core(s)).toBe('transcribing');
    expect(subsystemsOf(s, 0).mic).toBe('hearing');
    s = play([{ type: 'user-speaking', on: false }, { type: 'voice', state: 'off' }], s);
    expect(core(s)).toBe('idle');
    expect(subsystemsOf(s, 0).mic).toBe('off');
  });

  it('memory retrieval: the recall tool running', () => {
    const s = play([...online, { type: 'user-typed', id: 'u1', text: 'what did I say', at: 1 }, working('a', 'mcp__jarvis__recall')]);
    expect(core(s)).toBe('memory');
    expect(subsystemsOf(s, 0).memory).toBe(true);
  });

  it('screen capture: a screenshot, and a screen click (it may come back with a picture)', () => {
    const base = play([...online, { type: 'user-typed', id: 'u1', text: 'click save', at: 1 }]);
    expect(core(play([working('a', 'mcp__computer__screenshot')], base))).toBe('vision');
    const click = play([working('b', 'mcp__computer__left_click')], base);
    expect(core(click)).toBe('vision');
    expect(subsystemsOf(click, 0).vision).toBe(true);
    expect(core(play([working('c', 'mcp__computer__read_screen_text')], base))).toBe('vision');
  });

  it('a window move or an app launch is a tool, not a look at the screen', () => {
    const base = play([...online, { type: 'user-typed', id: 'u1', text: 'open notepad', at: 1 }]);
    for (const name of ['focus_window', 'minimise_window', 'move_window', 'close_window', 'launch_app']) {
      const s = play([working('w', `mcp__computer__${name}`)], base);
      expect(core(s), name).toBe('tool');
      expect(subsystemsOf(s, 0).vision, name).toBe(false);
    }
    // Listing the windows reads their titles: still a look.
    expect(core(play([working('l', 'mcp__computer__list_windows')], base))).toBe('vision');
  });

  it('a same-named tool that is not the engine\'s computer tool is a plain tool', () => {
    const s = play([...online, { type: 'user-typed', id: 'u1', text: 'x', at: 1 }, working('a', 'mcp__other__left_click')]);
    expect(liveKinds(s)).toEqual(['tool']);
    expect(core(s)).toBe('tool');
  });

  it('running tools: any other tool, and the core goes back to thinking when it ends', () => {
    let s = play([...online, { type: 'user-typed', id: 'u1', text: 'run it', at: 1 }, working('a', 'PowerShell')]);
    expect(core(s)).toBe('tool');
    s = play([stepDone('a')], s);
    expect(core(s)).toBe('thinking');
  });

  it('pending approvals: a waiting question comes before everything but a failure', () => {
    const s = play([...online, { type: 'user-typed', id: 'u1', text: 'delete it', at: 1 }, working('a', 'PowerShell'), { type: 'bot-speaking', on: true }]);
    expect(core(s, 1)).toBe('approval');
    expect(subsystemsOf(s, 2).approvals).toBe(2);
  });

  it('background work is a subsystem, never a guessed core state', () => {
    const s = play([...online, { type: 'background', count: 2, label: 'build' }]);
    expect(core(s)).toBe('idle');
    expect(subsystemsOf(s, 0).background).toBe(2);
  });

  it('completion: only a turn whose tool came back ok, and only when the engine ends the turn', () => {
    const running = play([...online, { type: 'user-typed', id: 'u1', text: 'save it', at: 1 }, working('a', 'Write')]);
    const done = play([stepDone('a', true)], running);
    expect(turnCompleted(running, done)).toBe(false);          // the turn is still open
    const ended = play([{ type: 'turn-idle' }], done);
    expect(turnCompleted(done, ended)).toBe(true);
    const failed = play([stepDone('a', false), { type: 'turn-idle' }], running);
    expect(turnCompleted(running, failed)).toBe(false);
  });
});

describe('tool kinds by name', () => {
  it('the engine\'s screen tools with their full names', () => {
    expect(toolKind('mcp__computer__wait_for_screen_change')).toBe('vision');
    expect(toolKind('mcp__computer__launch_app')).toBe('tool');
    expect(toolKind('launch_app')).toBe('tool');
    // The target resolver (wave 2): finding reads the screen even under its short name; click_text is a screen action.
    expect(toolKind('find_on_screen')).toBe('vision');
    expect(toolKind('mcp__computer__click_text')).toBe('vision');
  });
});
