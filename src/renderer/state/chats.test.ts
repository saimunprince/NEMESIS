import { describe, expect, it } from 'vitest';
import { loadChats, saveChats, type Chat } from './chats';

const chat = (id: string, size: number): Chat => ({
  id,
  title: id,
  updatedAt: 1,
  messages: [{ id: `${id}-m`, role: 'user', text: 'x'.repeat(size), at: 1 }],
});

/** sessionStorage with a quota, like the browser's ~5 MB one. */
function storage(quota: number) {
  const items = new Map<string, string>();
  return {
    items,
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (value.length > quota) throw new DOMException('quota', 'QuotaExceededError');
      items.set(key, value);
    },
  };
}

describe('the chat list kept for a reload', () => {
  it('keeps every chat while it fits', () => {
    const store = storage(10_000);
    expect(saveChats([chat('a', 100), chat('b', 100)], store)).toBe(2);
    expect(loadChats(store).map((c) => c.id)).toEqual(['a', 'b']);
  });

  it('too big: keeps fewer whole chats, the newest first, never part of one', () => {
    const store = storage(5_000);
    const chats = [chat('newest', 2_000), chat('older', 2_000), chat('oldest', 2_000)];
    expect(saveChats(chats, store)).toBe(1);
    const kept = loadChats(store);
    expect(kept.map((c) => c.id)).toEqual(['newest']);
    expect(kept[0].messages[0].text).toHaveLength(2_000);
  });

  it('one chat bigger than the whole store: nothing is kept, nothing throws', () => {
    const store = storage(1_000);
    expect(saveChats([chat('huge', 5_000)], store)).toBe(0);
    expect(loadChats(store)).toEqual([]);
  });

  it('no storage at all', () => {
    expect(saveChats([chat('a', 10)], null)).toBe(0);
  });
});
