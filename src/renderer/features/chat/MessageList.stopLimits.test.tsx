import { describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';
import { MessageList } from './MessageList';
import { chatReducer, initialChatState, type ChatAction, type ChatState } from '../../state/chatMachine';

const run = (actions: ChatAction[], from: ChatState = initialChatState) => actions.reduce(chatReducer, from);
const online = run([{ type: 'connect-start' }, { type: 'connect-webrtc', agent: true }, { type: 'connected' }]);
const working: ChatAction[] = [
  { type: 'user-typed', id: 'u', text: 'run the tests', at: 1 },
  { type: 'tool-start', id: 'tool-a', label: 'Running a command', tool: 'Bash', at: 2 },
];
const row = () => {
  const li = document.querySelector('.nx-tool');
  return [li?.getAttribute('data-state'), li?.getAttribute('data-cut'), li?.textContent || ''] as const;
};
const shown = (actions: ChatAction[]) => {
  const view = render(<MessageList messages={run([...working, ...actions], online).messages} />);
  const got = row();
  view.unmount();
  return got;
};

/** Round 4, the limits of Stop: a row never reads "stopped" for a run whose end is not known. */
describe('a tool row after Stop says what is known of its run', () => {
  it('Stop pressed, the engine has not answered: "stopping", not stopped and not failed', () => {
    const [state, cut, text] = shown([{ type: 'stop' }]);
    expect([state, cut]).toEqual(['open', 'asked']);
    expect(text).toContain('stopping');
    expect(text).not.toContain('stopped');
  });

  it('the stop was answered and nothing came back for the run: it may still be running', () => {
    const [state, cut, text] = shown([{ type: 'stop' }, { type: 'stop-settled' }]);
    expect([state, cut]).toEqual(['open', 'unknown']);
    expect(text).toContain('it may still be running');
    expect(text).not.toContain('stopped');
  });

  it('the engine says the stop ended it: stopped', () => {
    const [state, cut, text] = shown([{ type: 'stop' }, { type: 'tool-done', id: 'tool-a', ok: false, cut: 'ended' }]);
    expect([state, cut]).toEqual(['stopped', 'ended']);
    expect(text).toContain('stopped');
  });

  it('the engine says it had been handed to the app: not stopped', () => {
    const [state, cut, text] = shown([{ type: 'stop' }, { type: 'tool-done', id: 'tool-a', ok: false, cut: 'handed' }]);
    expect([state, cut]).toEqual(['open', 'handed']);
    expect(text).toContain('not stopped');
  });

  it('a run that ended by itself after Stop shows its own result', () => {
    const [state, cut] = shown([{ type: 'stop' }, { type: 'tool-done', id: 'tool-a', ok: true }]);
    expect([state, cut]).toEqual(['done', null]);
  });

  it('Stop pressed twice changes nothing more', () => {
    const once = run([...working, { type: 'stop' }], online);
    const twice = run([{ type: 'stop' }, { type: 'stop' }], once);
    expect(twice.messages).toEqual(once.messages);
  });
});
