import { describe, expect, it } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { createIpcClient } from '../../services/ipc';
import { fakeBridge, fakeRtc } from '../../test/fakes';
import { SessionDepsContext, useJarvis } from '../../hooks/useJarvis';

// Production readiness 5A (26 Dec 2026): deleting an earlier chat took it out of the file and the Earlier
// list only. The same chat could still be in this session's list (they overlap after a reload), and its
// next save put the whole chat back into the file. forgetChat drops it from the session too.
const msg = (id: string, role: 'user' | 'assistant', text: string) => ({ id, role, text, at: 1 });
const CHATS = [
  { id: 'a', title: 'Trip', messages: [msg('a1', 'user', 'Plan a trip'), msg('a2', 'assistant', 'Sure')], updatedAt: 2 },
  { id: 'b', title: 'Food', messages: [msg('b1', 'user', 'Dinner ideas'), msg('b2', 'assistant', 'Rice')], updatedAt: 1 },
];

function world() {
  sessionStorage.setItem('jarvis-next:chats', JSON.stringify(CHATS));
  const fake = fakeBridge({ 'chats:upsert': { ok: true }, 'load-user-profile': { name: 'Sam' } });
  const ipc = createIpcClient(fake.bridge);
  const rtc = fakeRtc();
  const wrapper = ({ children }: { children: ReactNode }) => <SessionDepsContext.Provider value={{ ipc, createClient: rtc.factory }}>{children}</SessionDepsContext.Provider>;
  const upserts = () => fake.invoke.mock.calls.filter((c) => c[0] === 'chats:upsert').map((c) => (c[1] as { id: string }).id);
  return { wrapper, upserts };
}

describe('forgetting a deleted chat in this session', () => {
  it('a chat that is not open leaves the session list and its stored copy', () => {
    const w = world();
    const { result } = renderHook(() => useJarvis(), { wrapper: w.wrapper });
    expect(result.current.chats.map((c) => c.id)).toEqual(['a', 'b']);
    act(() => result.current.forgetChat('b'));
    expect(result.current.chats.map((c) => c.id)).toEqual(['a']);
    expect(JSON.parse(sessionStorage.getItem('jarvis-next:chats') || '[]').map((c: { id: string }) => c.id)).toEqual(['a']);
  });

  it('the open chat is closed for a new one and is never written back', async () => {
    const w = world();
    const { result } = renderHook(() => useJarvis(), { wrapper: w.wrapper });
    act(() => result.current.openChat('a'));
    expect(result.current.activeChatId).toBe('a');
    const before = w.upserts().length;
    act(() => result.current.forgetChat('a'));
    expect(result.current.activeChatId).not.toBe('a');
    expect(result.current.state.messages).toEqual([]);
    expect(result.current.chats.map((c) => c.id)).toEqual(['b']);
    // Opening another chat saves the one that was open: the forgotten one must not be it.
    act(() => result.current.openChat('b'));
    await new Promise((r) => setTimeout(r, 50));
    await waitFor(() => expect(result.current.activeChatId).toBe('b'));
    expect(w.upserts().slice(before)).not.toContain('a');
    expect(result.current.chats.map((c) => c.id)).not.toContain('a');
  });
});
