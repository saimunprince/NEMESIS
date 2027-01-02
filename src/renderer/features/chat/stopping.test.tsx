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

  // Round 4, the check of the real app: Stop while an approval question was open. The only reply of the
  // turn was the line said before the tool ("Give me a second."), already finished, so nothing was live
  // to mark: the chat went back to ready and the turn read as an ordinary, finished answer.
  it('a turn stopped while it waited (a question open, a tool running) is marked stopped on its last reply', () => {
    const waiting = run([
      { type: 'user-typed', id: 'u0', text: 'hello', at: 1 },
      { type: 'reply-start', id: 'a0', at: 1 },
      { type: 'reply-text', id: 'a0', text: 'Hello.', at: 1 },
      { type: 'reply-end' },
      { type: 'turn-idle' },
      { type: 'user-typed', id: 'u', text: 'search the web for my card number', at: 2 },
      { type: 'reply-start', id: 'a', at: 3 },
      { type: 'reply-text', id: 'a', text: 'Give me a second.', at: 3 },
      { type: 'reply-end' },
    ], online);
    expect(waiting.turn).toBe('waiting');
    const after = chatReducer(waiting, { type: 'stop' });
    const row = (state: ChatState, id: string) => state.messages.find((m) => m.id === id)!;
    expect(row(after, 'a')).toMatchObject({ stopped: true, stopping: true, live: false });
    expect(row(after, 'a0').stopped).toBeUndefined();      // an earlier turn's reply is not touched
    const view = render(<MessageList messages={after.messages} />);
    expect([...document.querySelectorAll('.nx-msg-flag')].map((el) => el.textContent)).toEqual([' · stopping…']);
    const settled = chatReducer(after, { type: 'stop-settled' });
    expect(row(settled, 'a')).toMatchObject({ stopped: true });
    expect(row(settled, 'a').stopping).toBeUndefined();
    view.rerender(<MessageList messages={settled.messages} />);
    expect([...document.querySelectorAll('.nx-msg-flag')].map((el) => el.textContent)).toEqual([' · stopped']);
  });

  it('with a tool running after the interim line, the line is marked and the tool row says what the stop did', () => {
    const working = run([
      { type: 'user-typed', id: 'u', text: 'search it', at: 2 },
      { type: 'reply-start', id: 'a', at: 3 },
      { type: 'reply-text', id: 'a', text: 'Give me a second.', at: 3 },
      { type: 'reply-end' },
      { type: 'tool-start', id: 'tool-1', label: 'Searching the web', tool: 'web_search', at: 4 },
    ], online);
    const after = chatReducer(working, { type: 'stop' });
    expect(after.messages.find((m) => m.id === 'a')).toMatchObject({ stopped: true, stopping: true });
    expect(after.messages.find((m) => m.id === 'tool-1')).toMatchObject({ cut: 'asked' });
  });

  it('a reply cut in the middle is the one marked, not an earlier line of the turn; a finished turn is not marked', () => {
    const mid = run([
      { type: 'user-typed', id: 'u', text: 'search it', at: 2 },
      { type: 'reply-start', id: 'a', at: 3 },
      { type: 'reply-text', id: 'a', text: 'Give me a second.', at: 3 },
      { type: 'reply-end' },
      { type: 'reply-start', id: 'b', at: 5 },
      { type: 'reply-text', id: 'b', text: 'I found', at: 5 },
      { type: 'stop' },
    ], online);
    expect(mid.messages.find((m) => m.id === 'a')?.stopped).toBeUndefined();
    expect(mid.messages.find((m) => m.id === 'b')).toMatchObject({ stopped: true });
    // The turn is over and only its voice is still going: Stop silences it; the reply was not stopped.
    const spoken = run([
      { type: 'user-typed', id: 'u', text: 'hi', at: 2 },
      { type: 'reply-start', id: 'a', at: 3 },
      { type: 'reply-text', id: 'a', text: 'Hello there.', at: 3 },
      { type: 'reply-end' },
      { type: 'turn-idle' },
      { type: 'bot-speaking', on: true },
      { type: 'stop' },
    ], online);
    expect(spoken.messages.find((m) => m.id === 'a')?.stopped).toBeUndefined();
  });
});
