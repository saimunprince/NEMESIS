import { describe, expect, it } from 'vitest';
import { chatReducer, historyOf, initialChatState, type Message } from './chatMachine';

const msg = (m: Partial<Message> & Pick<Message, 'role' | 'text'>): Message => ({ id: Math.random().toString(36), at: 1, ...m });

describe('one conversation, many characters', () => {
  it('a reply keeps the name of the character who said it', () => {
    const s = chatReducer(initialChatState, { type: 'reply-start', id: 'r1', at: 1, by: 'Bro' });
    expect(s.messages.at(-1)).toMatchObject({ role: 'assistant', by: 'Bro' });
  });

  it("the history marks another character's lines with its name, not the one in use", () => {
    const messages = [
      msg({ role: 'user', text: 'kemon acho' }),
      msg({ role: 'assistant', text: 'bhalo achi jaan', by: 'Girlfriend' }),
      msg({ role: 'user', text: 'switch to Jarvis' }),
      msg({ role: 'assistant', text: 'At your service.', by: 'Jarvis' }),
      msg({ role: 'assistant', text: 'old line', by: undefined }),
    ];
    const h = historyOf(messages, 'Jarvis');
    expect(h[1]).toEqual({ role: 'assistant', text: '[Girlfriend said:] bhalo achi jaan' });
    expect(h[3]).toEqual({ role: 'assistant', text: 'At your service.' });
    expect(h[4].text).toBe('old line');
    // As Girlfriend, her own line is plain and Jarvis's is marked.
    const g = historyOf(messages, 'girlfriend');
    expect(g[1].text).toBe('bhalo achi jaan');
    expect(g[3].text).toBe('[Jarvis said:] At your service.');
  });
});
