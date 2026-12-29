import { describe, expect, it } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { IpcClient } from '../../services/ipc';
import { useMemory } from './useMemory';

const status = { ok: true, enabled: true, ready: true, paused: false, stats: {}, pinned: {}, embeddings: {} };

describe('memory search: the Search button comes back', () => {
  it('a list load that overtakes a running search ends "searching"', async () => {
    let answerRecall: (v: unknown) => void = () => {};
    const invoke = async (channel: string) => {
      if (channel === 'memory:status') return status;
      if (channel === 'memory:recall') return new Promise((resolve) => { answerRecall = resolve; });
      return { ok: true, items: [] };
    };
    const ipc = { available: true, invoke, on: () => () => {} } as unknown as IpcClient;
    const { result } = renderHook(() => useMemory(ipc));
    await waitFor(() => expect(result.current.state.kind).toBe('ready'));

    act(() => { void result.current.runSearch('tea', false); });
    await waitFor(() => expect(result.current.searching).toBe(true));

    // The user presses a filter tab (or a memory:event refresh lands) before the search answers.
    await act(async () => { result.current.changeFilter('pinned'); });
    await act(async () => { answerRecall({ ok: true, items: [] }); });

    expect(result.current.searching).toBe(false);
    expect(result.current.search).toBeNull();
  });
});
