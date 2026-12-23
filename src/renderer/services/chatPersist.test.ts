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

const OLD = { id: 'older-1', title: 'Old chat', messages: [{ id: 'm', role: 'user', text: 'old', timestamp: 1, source: 'chat' }], timestamp: 1, model: 'Gemini' };

describe('chat file entries', () => {
  it('stores only what was said, in the chat file shape', () => {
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
  it('PS-02: sends only this chat; the file is neither read back nor sent whole', async () => {
    const fake = fakeBridge({ 'load-chats': [OLD], 'chats:upsert': { success: true } });
    expect(await persistChat(createIpcClient(fake.bridge), chat('c1'))).toMatchObject({ ok: true });
    const sent = fake.invoke.mock.calls.find(([c]) => c === 'chats:upsert')![1];
    expect(sent).toEqual(toStoredChat(chat('c1')));
    expect(fake.invoke.mock.calls.some(([c]) => c === 'load-chats' || c === 'save-chats')).toBe(false);
  });

  it('a refused or failed write is reported, not hidden', async () => {
    const failed = fakeBridge({ 'chats:upsert': { success: false, error: 'write_failed' } });
    expect(await persistChat(createIpcClient(failed.bridge), chat('c1'))).toMatchObject({ ok: false, text: expect.stringMatching(/could not be written/) });
    const thrown = fakeBridge({ 'chats:upsert': () => Promise.reject(new Error('EACCES')) });
    expect(await persistChat(createIpcClient(thrown.bridge), chat('c1'))).toMatchObject({ ok: false });
  });

  it('a chat with nothing said is not written', async () => {
    const fake = fakeBridge({ 'load-chats': [OLD] });
    expect(await persistChat(createIpcClient(fake.bridge), { id: 'e', title: '', messages: [], updatedAt: 1 })).toEqual({ ok: true, skipped: true });
    expect(fake.invoke).not.toHaveBeenCalled();
  });

  it('one writer: saves run in turn and a burst of the same chat collapses to its newest version', async () => {
    const fake = fakeBridge({ 'chats:upsert': { success: true } });
    const results: boolean[] = [];
    const persister = createChatPersister(createIpcClient(fake.bridge), (r) => results.push(r.ok));
    void persister.save(chat('c1', 'one'));
    void persister.save(chat('c2', 'a'));
    void persister.save(chat('c2', 'ab'));
    void persister.save(chat('c2', 'abc'));
    await persister.idle();
    const writes = fake.invoke.mock.calls.filter(([c]) => c === 'chats:upsert').map(([, one]) => one as { id: string; title?: string });
    expect(writes.map((c) => c.id)).toEqual(['c1', 'c2']);
    expect(writes[1].title).toBe('abc');
    expect(results).toEqual([true, true]);
  });
});
