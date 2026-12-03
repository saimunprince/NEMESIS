import { describe, expect, it } from 'vitest';
import { createIpcClient } from './ipc';
import { fakeBridge } from '../test/fakes';
import { createChatPersister, mergeStoredChat, persistChat, toStoredChat } from './chatPersist';
import type { Chat } from '../state/chats';

const chat = (id: string, text = 'hello'): Chat => ({
  id,
  title: text,
  updatedAt: 50,
  messages: [
    { id: `${id}-u`, role: 'user', text, via: 'typed', at: 10 },
    { id: `${id}-a`, role: 'assistant', text: 'Hi there.', at: 20 },
    { id: `${id}-t`, role: 'tool', text: 'Memory', at: 21 },
  ],
});

const OLD = { id: 'classic-1', title: 'Old chat', messages: [{ id: 'm', role: 'user', text: 'old', timestamp: 1, source: 'chat' }], timestamp: 1, model: 'Gemini' };

describe('chat file entries', () => {
  it('stores only what was said, in the classic file shape', () => {
    expect(toStoredChat(chat('c1'))).toEqual({
      id: 'c1',
      title: 'hello',
      timestamp: 50,
      ui: 'next',
      messages: [
        { id: 'c1-u', role: 'user', text: 'hello', timestamp: 10, source: 'chat' },
        { id: 'c1-a', role: 'assistant', text: 'Hi there.', timestamp: 20, source: 'chat' },
      ],
    });
    expect(toStoredChat({ id: 'x', title: '', updatedAt: 1, messages: [{ id: 'n', role: 'notice', text: 'x', at: 1 }] })).toBeNull();
  });

  it('merge replaces the same chat in place, otherwise adds it first, and keeps everything else as it was', () => {
    const stored = toStoredChat(chat('c1'))!;
    expect(mergeStoredChat([OLD], stored)).toEqual([stored, OLD]);
    const updated = toStoredChat(chat('c1', 'changed'))!;
    const merged = mergeStoredChat([OLD, { ...stored, betaSession: 'keep-me' }], updated);
    expect(merged[0]).toBe(OLD);
    expect(merged[1]).toMatchObject({ id: 'c1', title: 'changed', betaSession: 'keep-me' });
  });
});

describe('saving to the chat file', () => {
  it('reads the file again and writes it back with the chat in it', async () => {
    const fake = fakeBridge({ 'load-chats': [OLD], 'save-chats': { success: true } });
    expect(await persistChat(createIpcClient(fake.bridge), chat('c1'))).toMatchObject({ ok: true });
    const written = fake.invoke.mock.calls.find(([c]) => c === 'save-chats')![1] as unknown[];
    expect(written).toHaveLength(2);
    expect(written[1]).toEqual(OLD);
  });

  it('no file yet: starts the list', async () => {
    const fake = fakeBridge({ 'load-chats': null, 'save-chats': { success: true } });
    expect(await persistChat(createIpcClient(fake.bridge), chat('c1'))).toMatchObject({ ok: true });
    expect(fake.invoke.mock.calls.find(([c]) => c === 'save-chats')![1]).toHaveLength(1);
  });

  it('never overwrites a file it could not read', async () => {
    const fake = fakeBridge({ 'load-chats': () => Promise.reject(new Error('EACCES')), 'save-chats': { success: true } });
    expect(await persistChat(createIpcClient(fake.bridge), chat('c1'))).toMatchObject({ ok: false, text: expect.stringMatching(/could not be read/) });
    const odd = fakeBridge({ 'load-chats': { ok: false, code: 'ipc_failed' } });
    expect(await persistChat(createIpcClient(odd.bridge), chat('c1'))).toMatchObject({ ok: false });
    expect(fake.invoke.mock.calls.some(([c]) => c === 'save-chats')).toBe(false);
    expect(odd.invoke.mock.calls.some(([c]) => c === 'save-chats')).toBe(false);
  });

  it('a chat with nothing said is not written', async () => {
    const fake = fakeBridge({ 'load-chats': [OLD] });
    expect(await persistChat(createIpcClient(fake.bridge), { id: 'e', title: '', messages: [], updatedAt: 1 })).toEqual({ ok: true, skipped: true });
    expect(fake.invoke).not.toHaveBeenCalled();
  });

  it('one writer: saves run in turn, bursts collapse, and chats written earlier survive a stale read', async () => {
    // The file never changes here, as if every background write were still pending.
    const fake = fakeBridge({ 'load-chats': [OLD], 'save-chats': { success: true } });
    const results: boolean[] = [];
    const persister = createChatPersister(createIpcClient(fake.bridge), (r) => results.push(r.ok));
    void persister.save(chat('c1', 'one'));
    void persister.save(chat('c2', 'a'));
    void persister.save(chat('c2', 'ab'));
    void persister.save(chat('c2', 'abc'));
    await persister.idle();
    const writes = fake.invoke.mock.calls.filter(([c]) => c === 'save-chats').map(([, list]) => list as { id: string; title?: string }[]);
    expect(writes).toHaveLength(2);
    expect(writes[1].map((c) => c.id)).toEqual(['c2', 'c1', 'classic-1']);
    expect(writes[1][0].title).toBe('abc');
    expect(results).toEqual([true, true]);
  });
});
