import { describe, expect, it } from 'vitest';
import { chatReducer, initialChatState, type ChatAction, type ChatState } from './chatMachine';

const run = (actions: ChatAction[], from: ChatState = initialChatState) => actions.reduce(chatReducer, from);
const online = run([{ type: 'connect-start' }, { type: 'connect-webrtc', agent: true }, { type: 'connected' }]);
const working: ChatAction[] = [
  { type: 'user-typed', id: 'u', text: 'delete the file', at: 1 },
  { type: 'tool-start', id: 'tool-1', label: 'Running a command', tool: 'Bash', at: 2 },
];
const toolRow = (s: ChatState) => s.messages.find((m) => m.id === 'tool-1');

/**
 * A tool step that never got its result did not finish. It used to close as "Done" with a check mark
 * whenever the turn ended any other way than the user's own Stop (an engine error, the engine process
 * going away, the line dropping, the turn ending), while the steps panel showed the same step as failed.
 */
describe('a tool step with no result is never shown as done', () => {
  it('when the turn ends', () => {
    const s = run([...working, { type: 'turn-idle' }], online);
    expect(toolRow(s)).toMatchObject({ live: false, failed: true });
    expect(s.steps.find((step) => step.id === 'tool-1')).toMatchObject({ live: false, ok: false });
  });

  it('when an error ends the turn', () => {
    const s = run([...working, { type: 'error', id: 'e', text: 'The brain failed', at: 3 }], online);
    expect(toolRow(s)).toMatchObject({ live: false, failed: true });
  });

  it('when the engine process goes away', () => {
    const s = run([...working, { type: 'engine', state: 'error', error: 'exited' }], online);
    expect(toolRow(s)).toMatchObject({ live: false, failed: true });
  });

  // Round 4 (Stop limits): a step that was running at Stop is not called failed before its end is known.
  // It is "stop asked" until the engine says what the stop did to it, and never shown as done.
  it('when the user stops it: not done, and not called failed before its end is known', () => {
    const s = run([...working, { type: 'stop' }], online);
    expect(toolRow(s)).toMatchObject({ live: false, cut: 'asked' });
    expect(toolRow(s)?.failed).toBeUndefined();
  });

  it('a step that got its result keeps it', () => {
    const s = run([...working, { type: 'tool-done', id: 'tool-1', ok: true }, { type: 'turn-idle' }], online);
    expect(toolRow(s)).toMatchObject({ live: false, failed: false });
  });
});

/**
 * The engine process going away in the middle of a reply used to leave the half reply looking complete
 * and say nothing in the conversation, while the stage said "the conversation has the details".
 */
describe('the engine going away mid-reply', () => {
  const replying: ChatAction[] = [
    { type: 'user-typed', id: 'u', text: 'tell me a story', at: 1 },
    { type: 'reply-start', id: 'a1', at: 2 },
    { type: 'reply-text', id: 'a1', text: 'Once upon a', at: 3 },
  ];

  it('marks the half reply as cut off and says what happened', () => {
    const s = run([...replying, { type: 'engine', state: 'error', error: 'exited with code 1' }], online);
    expect(s.messages.find((m) => m.id === 'a1')).toMatchObject({ live: false, stopped: true });
    expect(s.problem).toEqual({ title: 'The voice engine reported a problem.', detail: 'exited with code 1' });
    expect(s.turn).toBe('idle');
  });

  it('a plain stop of the engine marks the half reply too, without a problem card', () => {
    const s = run([...replying, { type: 'engine', state: 'stopped' }], online);
    expect(s.messages.find((m) => m.id === 'a1')).toMatchObject({ live: false, stopped: true });
    expect(s.problem).toBeNull();
  });
});
