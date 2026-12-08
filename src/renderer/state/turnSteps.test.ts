import { describe, expect, it } from 'vitest';
import { chatReducer, initialChatState, type ChatState } from './chatMachine';
import { closeSteps, endStep, isControlStep, startStep, stepTarget } from './turnSteps';

describe('where a step acts', () => {
  it('reads places, keys, scrolls and regions from the arguments', () => {
    expect(stepTarget('left_click', { target: 'the Save button' })).toBe('the Save button');
    expect(stepTarget('left_click', { target: [512.4, 300] })).toBe('512, 300');
    expect(stepTarget('left_click_drag', { start_target: 'file icon', target: 'Trash' })).toBe('file icon → Trash');
    expect(stepTarget('key', { text: 'ctrl+s', repeat: 2 })).toBe('ctrl+s × 2');
    expect(stepTarget('scroll', { scroll_direction: 'down', scroll_amount: 3, target: 'the list' })).toBe('down 3 · the list');
    expect(stepTarget('zoom', { region: [0, 0, 100, 50] })).toBe('0, 0 – 100, 50');
    expect(stepTarget('screenshot', {})).toBe('');
    expect(stepTarget('left_click', null)).toBe('');
  });

  it('never shows typed text, and only the host of an address', () => {
    expect(stepTarget('type', { text: 'hunter2!' })).toBe('8 characters');
    expect(stepTarget('browse_type', { selector: '#password', text: 'hunter2!' })).toBe('#password · 8 characters');
    expect(stepTarget('browse_open', { url: 'https://bank.example/account/12345?token=abc' })).toBe('bank.example');
  });

  it('knows the screen and browser tools from the rest', () => {
    expect(['screenshot', 'left_click', 'type', 'browse_open', 'take_screenshot'].every(isControlStep)).toBe(true);
    expect(['recall', 'web_search', 'manage_notes', 'show_screen'].some(isControlStep)).toBe(false);
  });
});

describe('steps of a turn', () => {
  it('keeps every call, patches a repeat of the same id, and closes what never finished', () => {
    let steps = startStep([], { id: 'a', tool: 'screenshot', label: 'Looking', target: '' });
    steps = endStep(steps, 'a', true, 420);
    steps = startStep(steps, { id: 'b', tool: 'left_click', label: 'Clicking', target: 'OK' });
    steps = startStep(steps, { id: 'b', tool: 'left_click', label: 'Clicking', target: '' });
    expect(steps).toEqual([
      { id: 'a', tool: 'screenshot', label: 'Looking', target: '', live: false, ok: true, ms: 420 },
      { id: 'b', tool: 'left_click', label: 'Clicking', target: 'OK', live: true },
    ]);
    expect(closeSteps(steps)[1]).toMatchObject({ live: false, ok: false });
  });

  it('the chat machine records two clicks as two steps and empties them on the next message', () => {
    let s: ChatState = { ...initialChatState, connection: 'online', voice: 'on' };
    s = chatReducer(s, { type: 'user-typed', id: 'u1', text: 'click twice', at: 1 });
    s = chatReducer(s, { type: 'tool-start', id: 't1', label: 'Clicking', tool: 'left_click', target: 'A', at: 2 });
    s = chatReducer(s, { type: 'tool-done', id: 't1', ok: true, ms: 90 });
    s = chatReducer(s, { type: 'tool-start', id: 't2', label: 'Clicking', tool: 'left_click', target: 'B', at: 3 });
    expect(s.steps.map((x) => [x.target, x.live, x.ms])).toEqual([['A', false, 90], ['B', true, undefined]]);
    s = chatReducer(s, { type: 'turn-idle' });
    expect(s.steps[1]).toMatchObject({ live: false, ok: false });
    s = chatReducer(s, { type: 'user-typed', id: 'u2', text: 'next', at: 4 });
    expect(s.steps).toEqual([]);
  });

  it('keeps the words heard so far until the sentence is final or the microphone closes', () => {
    let s: ChatState = { ...initialChatState, connection: 'online', voice: 'on' };
    s = chatReducer(s, { type: 'user-interim', text: '  open the  ' });
    expect(s.hearing).toBe('open the');
    s = chatReducer(s, { type: 'user-transcript', id: 'u', text: 'open the door', at: 1 });
    expect(s.hearing).toBe('');
    s = chatReducer(s, { type: 'user-interim', text: 'and' });
    s = chatReducer(s, { type: 'voice', state: 'off' });
    expect(s.hearing).toBe('');
    expect(chatReducer(s, { type: 'user-interim', text: 'late' }).hearing).toBe('');
  });
});
