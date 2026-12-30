import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MessageList } from './MessageList';
import { Composer } from './Composer';
import { chatReducer, initialChatState, type ChatAction, type ChatState } from '../../state/chatMachine';

const run = (actions: ChatAction[], from: ChatState = initialChatState) => actions.reduce(chatReducer, from);
const online = run([{ type: 'connect-start' }, { type: 'connect-webrtc', agent: true }, { type: 'connected' }]);
const stopped = run([
  { type: 'user-typed', id: 'u', text: 'tell me a story', at: 1 },
  { type: 'reply-start', id: 'a', at: 2 },
  { type: 'reply-text', id: 'a', text: 'Once upon', at: 2 },
  { type: 'stop' },
], online);

/** R3-AI-8: what the user reads after pressing Stop, before and after the engine has answered. */
describe('Stop on screen', () => {
  it('the reply says "stopping" until the engine has answered, then "stopped"', () => {
    const view = render(<MessageList messages={stopped.messages} />);
    expect(document.querySelector('.nx-msg-flag')?.textContent).toContain('stopping');
    const settled = chatReducer(stopped, { type: 'stop-settled' });
    view.rerender(<MessageList messages={settled.messages} />);
    expect(document.querySelector('.nx-msg-flag')?.textContent).toMatch(/stopped$/);
  });

  it('the box under the chat says "Stopping…" for as long, also when the turn had no reply to mark', () => {
    const noReply = run([{ type: 'user-typed', id: 'u', text: 'delete it', at: 1 }, { type: 'tool-start', id: 'tool-1', label: 'Running a command', tool: 'Bash', at: 2 }, { type: 'stop' }], online);
    const view = render(<Composer state={noReply} onSend={() => {}} onStop={() => {}} />);
    expect(screen.getByText('Stopping…').getAttribute('role')).toBe('status');
    view.rerender(<Composer state={chatReducer(noReply, { type: 'stop-settled' })} onSend={() => {}} onStop={() => {}} />);
    expect(screen.queryByText('Stopping…')).toBeNull();
  });
});
