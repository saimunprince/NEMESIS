import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { SessionDepsContext, useJarvis } from './useJarvis';
import { createIpcClient } from '../services/ipc';
import { MicManager } from '../services/micManager';
import { loadChats } from '../state/chats';
import { fakeBridge, fakeRtc } from '../test/fakes';

function mount() {
  const ipc = fakeBridge({ 'load-chats': { ok: true, chats: [] }, 'save-chats': { ok: true } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <SessionDepsContext.Provider value={{ ipc: createIpcClient(ipc.bridge), createClient: fakeRtc().factory, fetchImpl: vi.fn(async () => new Response('{}')) }}>{children}</SessionDepsContext.Provider>
  );
  const writes = vi.spyOn(Storage.prototype, 'setItem');
  const chatWrites = () => writes.mock.calls.filter(([key]) => key === 'jarvis-next:chats').length;
  const hook = renderHook(() => useJarvis(), { wrapper });
  return { ipc, hook, chatWrites };
}

const lines = () => loadChats()[0]?.messages.length ?? 0;

describe('useJarvis', () => {
  beforeEach(() => sessionStorage.clear());
  afterEach(() => vi.restoreAllMocks());

  it('saves the chats at most once a second: the first change at once, the rest together', async () => {
    const { hook, chatWrites } = mount();
    act(() => hook.result.current.localTurn('one', 'One.'));
    expect(lines()).toBe(2);
    const after = chatWrites();
    act(() => {
      hook.result.current.localTurn('two', 'Two.');
    });
    act(() => {
      hook.result.current.localTurn('three', 'Three.');
    });
    act(() => {
      hook.result.current.localTurn('four', 'Four.');
    });
    // Nothing is dropped: the lines wait for the end of the quiet second.
    expect(lines()).toBe(2);
    expect(chatWrites()).toBe(after);
    await waitFor(() => expect(lines()).toBe(8), { timeout: 2500 });
    expect(chatWrites()).toBe(after + 1);
  });

  it('a waiting save is written when the page goes away', () => {
    const { hook } = mount();
    act(() => hook.result.current.localTurn('one', 'One.'));
    act(() => {
      hook.result.current.localTurn('two', 'Two.');
    });
    expect(lines()).toBe(2);
    hook.unmount();
    expect(lines()).toBe(4);
  });

  it('startVoice({ greet: false }) does not greet a new chat (a wake word with a command)', async () => {
    vi.spyOn(MicManager.prototype, 'acquire').mockResolvedValue(undefined);
    const { ipc, hook } = mount();
    act(() => hook.result.current.startVoice({ greet: false }));
    await waitFor(() => expect(ipc.invoke.mock.calls.some(([c]) => c === 'voice-beta:start')).toBe(true));
    const start = ipc.invoke.mock.calls.find(([c]) => c === 'voice-beta:start')!;
    expect((start[1] as { agent: { greet: boolean } }).agent.greet).toBe(false);
    hook.unmount();
  });
});
