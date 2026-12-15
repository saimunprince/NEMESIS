import { describe, expect, it, vi } from 'vitest';
import { pastConversations, windowFor } from './pastConversations';

const NOW = new Date(2026, 11, 15, 10, 0, 0).getTime();

describe('past_conversations (plan D6)', () => {
  it('turns words for time into a window', () => {
    const midnight = new Date(2026, 11, 15).getTime();
    expect(windowFor('today', NOW)).toEqual({ sinceTs: midnight, untilTs: NOW });
    expect(windowFor('yesterday', NOW)).toEqual({ sinceTs: midnight - 86400000, untilTs: midnight });
    expect(windowFor('any', NOW).sinceTs).toBe(0);
  });

  it('asks the memory store and lists conversations with their topics and matching lines', async () => {
    const invoke = vi.fn(async (_c: string, _a?: unknown) => ({ ok: true, items: [{ startedAt: NOW - 3600e3, turns: 4, topics: ['Trip to Sylhet'], matches: [{ speaker: 'user', text: 'by train?' }] }] }));
    const res = await pastConversations.run({ when: 'today', about: 'train' }, { ipc: { invoke } as never, fetchImpl: vi.fn() as never, now: () => NOW });
    expect(invoke).toHaveBeenCalledWith('memory:conversations', expect.objectContaining({ query: 'train', limit: 8 }));
    expect(res.ok).toBe(true);
    expect(res.text).toContain('about Trip to Sylhet');
    expect(res.text).toContain('They: by train?');
  });

  it('says plainly when there is nothing, or memory is off', async () => {
    const empty = vi.fn(async () => ({ ok: true, items: [] }));
    let res = await pastConversations.run({ about: 'boat' }, { ipc: { invoke: empty } as never, fetchImpl: vi.fn() as never, now: () => NOW });
    expect(res.text).toContain('mentions "boat"');
    const off = vi.fn(async () => ({ ok: false, error: 'off' }));
    res = await pastConversations.run({}, { ipc: { invoke: off } as never, fetchImpl: vi.fn() as never, now: () => NOW });
    expect(res.ok).toBe(false);
  });
});
