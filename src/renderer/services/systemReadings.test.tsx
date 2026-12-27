import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import type { IpcClient } from './ipc';
import type { SystemReadings } from '../types/ipc';
import { CORE_HISTORY, DRIVES_EVERY_MS, READINGS_EVERY_MS, useSystemDrives, useSystemReadings } from './systemReadings';

const reading = (n: number): SystemReadings => ({
  ok: true,
  at: n,
  cpu: { percent: n, cores: n === 0 ? null : [n, null] },
  memory: { totalBytes: 8, usedBytes: 4 },
  gpu: null,
  network: { online: true, downBytesPerSec: null, upBytesPerSec: null },
});

function fakeIpc(answers: Record<string, () => unknown>) {
  const calls: string[] = [];
  const client = {
    available: true,
    invoke: vi.fn(async (channel: string) => { calls.push(channel); return answers[channel]?.() ?? { ok: false, code: 'not_allowed', message: '' }; }),
    on: () => () => {},
  } as unknown as IpcClient;
  return { client, count: (channel: string) => calls.filter((c) => c === channel).length };
}

const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const setVisible = (state: 'visible' | 'hidden') => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
  act(() => { document.dispatchEvent(new Event('visibilitychange')); });
};

describe('system readings for the cockpit panels', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { setVisible('visible'); vi.useRealTimers(); });

  it('asks nothing until a panel uses it, shares one poll between panels, and stops with the last one', async () => {
    let n = 0;
    const ipc = fakeIpc({ 'system:readings': () => reading(n++) });
    expect(ipc.count('system:readings')).toBe(0);

    const a = renderHook(() => useSystemReadings(ipc.client));
    const b = renderHook(() => useSystemReadings(ipc.client));
    await flush();
    expect(ipc.count('system:readings')).toBe(1);
    expect(a.result.current.readings?.cpu.percent).toBe(0);
    expect(a.result.current.coreHistory).toEqual([]); // the first answer has no core numbers

    await advance(READINGS_EVERY_MS);
    expect(ipc.count('system:readings')).toBe(2);
    expect(b.result.current.readings?.at).toBe(1);
    expect(b.result.current.coreHistory).toEqual([[1, null]]);
    expect(ipc.count('system:drives')).toBe(0); // the storage panel is not shown

    a.unmount();
    await advance(READINGS_EVERY_MS);
    expect(ipc.count('system:readings')).toBe(3);
    b.unmount();
    await advance(READINGS_EVERY_MS * 4);
    expect(ipc.count('system:readings')).toBe(3);

    // Shown again: a new start, no old numbers.
    const c = renderHook(() => useSystemReadings(ipc.client));
    expect(c.result.current).toEqual({ readings: null, coreHistory: [], error: '' });
    await flush();
    expect(ipc.count('system:readings')).toBe(4);
    c.unmount();
  });

  it('keeps the last core samples only, pauses while the page is hidden, and reports a failure', async () => {
    let n = 1;
    let fail = false;
    const ipc = fakeIpc({ 'system:readings': () => (fail ? { ok: false, code: 'ipc_failed', message: '' } : reading(n++)) });
    const h = renderHook(() => useSystemReadings(ipc.client));
    await flush();
    await advance(READINGS_EVERY_MS * (CORE_HISTORY + 2));
    expect(h.result.current.coreHistory).toHaveLength(CORE_HISTORY);
    expect(h.result.current.coreHistory[CORE_HISTORY - 1]).toEqual([n - 1, null]);

    const before = ipc.count('system:readings');
    setVisible('hidden');
    await advance(READINGS_EVERY_MS * 3);
    expect(ipc.count('system:readings')).toBe(before);
    setVisible('visible');
    await flush();
    expect(ipc.count('system:readings')).toBe(before + 1);

    fail = true;
    await advance(READINGS_EVERY_MS);
    expect(h.result.current).toEqual({ readings: null, coreHistory: [], error: 'ipc_failed' });
    h.unmount();
  });

  it('reads the drive list on first use and once a minute after', async () => {
    const drives = [{ name: 'C:', mount: 'C:\\', totalBytes: 100, freeBytes: 40 }];
    const ipc = fakeIpc({ 'system:drives': () => ({ ok: true, at: 1, drives }) });
    const h = renderHook(() => useSystemDrives(ipc.client));
    expect(h.result.current.drives).toBeNull();
    await flush();
    expect(h.result.current).toEqual({ drives, error: '' });
    expect(ipc.count('system:readings')).toBe(0);
    await advance(DRIVES_EVERY_MS);
    expect(ipc.count('system:drives')).toBe(2);
    h.unmount();
    await advance(DRIVES_EVERY_MS * 2);
    expect(ipc.count('system:drives')).toBe(2);
  });
});
