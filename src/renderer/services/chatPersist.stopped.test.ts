import { describe, expect, it } from 'vitest';
import type { Chat } from '../state/chats';
import { normalizeChat } from '../features/history/pastChats';
import { toStoredChat } from './chatPersist';

// R3-AI-9: a reply that was cut off (the user's Stop, or the engine going away) was stored like a
// whole one, so after a restart it read as a finished answer.
describe('a stopped reply stays marked in the stored chat', () => {
  const chat: Chat = {
    id: 'c1',
    title: 'Trip',
    updatedAt: 5,
    messages: [
      { id: 'u1', role: 'user', text: 'Plan the trip', at: 1 },
      { id: 'a1', role: 'assistant', text: 'First, the flights are', at: 2, stopped: true },
      { id: 'u2', role: 'user', text: 'Go on', at: 3 },
      { id: 'a2', role: 'assistant', text: 'Done.', at: 4 },
    ],
  } as Chat;

  it('is written with the message, and only for a stopped one', () => {
    const stored = toStoredChat(chat)!;
    expect(stored.messages!.map((m) => m.stopped)).toEqual([undefined, true, undefined, undefined]);
    expect(Object.keys(stored.messages![3])).not.toContain('stopped');
  });

  it('is read back for the past-chat view', () => {
    const past = normalizeChat(toStoredChat(chat)!)!;
    expect(past.messages.map((m) => m.stopped)).toEqual([false, true, false, false]);
  });

  it('a chat stored before this has no stopped message', () => {
    const past = normalizeChat({ id: 'old', title: 'x', messages: [{ role: 'user', text: 'hi' }, { role: 'assistant', text: 'hello', stopped: 'yes' }] })!;
    expect(past.messages.every((m) => m.stopped === false)).toBe(true);
  });
});
