import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { initialChatState, type ChatState, type Message } from '../state/chatMachine';
import { COMPLETED_MS } from '../state/coreState';
import type { IpcClient } from '../services/ipc';
import { useCoreState } from './useCoreState';

const chat = (patch: Partial<ChatState> = {}): ChatState => ({ ...initialChatState, connection: 'online', engine: 'ready', ...patch });
const msg = (patch: Partial<Message>): Message => ({ id: String(Math.random()), role: 'assistant', text: 'x', at: 1, ...patch });
const ipc = { invoke: vi.fn(async () => false), on: vi.fn(() => () => {}) } as unknown as IpcClient;

describe('useCoreState completed pulse', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('goes back to rest even when the chat changes again right after the turn', () => {
    const user = msg({ role: 'user', text: 'save it' });
    const before = chat({ turn: 'waiting', messages: [user, msg({ role: 'tool', tool: 'Write', live: true })] });
    const after = chat({ turn: 'idle', messages: [user, msg({ role: 'tool', tool: 'Write', live: false })] });
    const { result, rerender } = renderHook(({ c }) => useCoreState(c, 0, ipc), { initialProps: { c: before } });
    rerender({ c: after });
    expect(result.current.core).toBe('completed');
    // Something else in the chat moves (levels, a new transcript line) before the pulse ends.
    rerender({ c: { ...after, userSpeaking: false } });
    act(() => {
      vi.advanceTimersByTime(COMPLETED_MS + 50);
    });
    expect(result.current.core).toBe('idle');
  });
});
