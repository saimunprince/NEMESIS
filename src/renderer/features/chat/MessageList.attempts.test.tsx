import { describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';
import { MessageList } from './MessageList';
import { ActionTrail } from '../command/ActionTrail';
import { chatReducer, initialChatState, type ChatAction, type ChatState } from '../../state/chatMachine';

const run = (actions: ChatAction[], from: ChatState = initialChatState) => actions.reduce(chatReducer, from);
const online = run([{ type: 'connect-start' }, { type: 'connect-webrtc', agent: true }, { type: 'connected' }]);
const attempt = (id: string, at: number, ok: boolean): ChatAction[] => [
  { type: 'tool-start', id, label: 'Running a command', tool: 'Bash', at },
  { type: 'tool-done', id, ok, ms: 50 },
];
const rows = () => [...document.querySelectorAll('.nx-tool')].map((li) => li.getAttribute('data-state'));

/** R3-AI-7, as the chat draws it: a failed run stays on screen when the same tool is run again. */
describe('the chat shows every run of a tool', () => {
  it('failed, then done: two lines, the failed one first', () => {
    const s = run([{ type: 'user-typed', id: 'u', text: 'build it', at: 1 }, ...attempt('tool-a', 2, false), ...attempt('tool-b', 3, true), { type: 'turn-idle' }], online);
    render(<MessageList messages={s.messages} />);
    expect(rows()).toEqual(['failed', 'done']);
  });

  it('failed twice, then done: three lines; a call handed back first and then run: one', () => {
    const three = run([{ type: 'user-typed', id: 'u', text: 'build it', at: 1 }, ...attempt('tool-a', 2, false), ...attempt('tool-b', 3, false), ...attempt('tool-c', 4, true), { type: 'turn-idle' }], online);
    const view = render(<MessageList messages={three.messages} />);
    expect(rows()).toEqual(['failed', 'failed', 'done']);
    view.unmount();
    const one = run([{ type: 'user-typed', id: 'u', text: 'remember teal', at: 1 }, ...attempt('tool-b', 3, true), { type: 'turn-idle' }], online);
    render(<MessageList messages={one.messages} />);
    expect(rows()).toEqual(['done']);
  });

  it('the steps panel lists the same runs with the same outcomes', () => {
    const s = run([{ type: 'user-typed', id: 'u', text: 'click', at: 1 }, { type: 'tool-start', id: 'tool-a', label: 'Clicking', tool: 'left_click', target: 'Save', at: 2 }, { type: 'tool-done', id: 'tool-a', ok: false }, { type: 'tool-start', id: 'tool-b', label: 'Clicking', tool: 'left_click', target: 'Save', at: 3 }, { type: 'tool-done', id: 'tool-b', ok: true }], online);
    expect(s.steps.map((x) => [x.id, x.ok])).toEqual([['tool-a', false], ['tool-b', true]]);
    render(<ActionTrail steps={s.steps} ipc={{ invoke: async () => null, on: () => () => {} } as never} />);
    expect([...document.querySelectorAll('.nx-trail-step')].map((li) => li.getAttribute('data-state'))).toEqual(['failed', 'done']);
  });
});
