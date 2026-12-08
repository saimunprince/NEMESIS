import { vi } from 'vitest';
import type { IpcClient } from '../../services/ipc';

/** A stand-in for the app's bridge: awareness and soul channels answer as the main process does. */
export function fakeAwarenessIpc(over: { replies?: string[]; refuse?: string; snapshot?: object; shot?: object; config?: object; configure?: object | null } = {}) {
  const handlers = new Map<string, Set<(payload: unknown) => void>>();
  const emit = (channel: string, payload: unknown) => handlers.get(channel)?.forEach((fn) => fn(payload));
  const replies = [...(over.replies ?? [])];
  const invoke = vi.fn(async (channel: string, arg?: Record<string, unknown>) => {
    if (channel === 'awareness:configure') return over.configure === undefined ? { ok: true, running: arg?.enabled === true, focusWatcher: true } : over.configure;
    if (channel === 'awareness:snapshot')
      return { ok: true, running: true, now: 1_700_000_000_000, idleSeconds: 3, away: false, locked: false, watching: false, onBattery: false, active: { app: 'Code', title: 'notes.md', private: false, own: false }, micInCallBy: null, activeStretchMinutes: 42, appOpenMinutes: 60, digest: ['09:00 Code'], recentDays: [], ...over.snapshot };
    if (channel === 'awareness:screenshot') return over.shot ?? { ok: true, dataUrl: 'data:image/jpeg;base64,AAAA', bytes: 3 };
    if (channel === 'awareness:log') return { ok: true };
    if (channel === 'voice-beta:soul-think') {
      if (over.refuse) return { ok: false, code: over.refuse };
      const text = replies.shift() ?? '{"action":"silent","note":"nothing to add"}';
      setTimeout(() => emit('voice-beta:soul', { run: arg?.run, kind: 'done', status: 'done', text, writes: [], error: '', model: '' }), 0);
      return { ok: true, run: arg?.run, route: 'anthropic' };
    }
    if (channel === 'voice-beta:get-config') return over.config ?? { ok: true, mode: 'custom', provider: 'anthropic', models: {}, ready: true, missing: [], characterId: null };
    return { ok: true };
  });
  const ipc = {
    available: true,
    invoke,
    on: (channel: string, fn: (payload: unknown) => void) => {
      if (!handlers.has(channel)) handlers.set(channel, new Set());
      handlers.get(channel)!.add(fn);
      return () => handlers.get(channel)?.delete(fn);
    },
  } as unknown as IpcClient;
  const calls = (channel: string) => invoke.mock.calls.filter((c) => c[0] === channel).map((c) => c[1] as Record<string, unknown>);
  return { ipc, invoke, emit, calls };
}

/** Let queued promises and zero-delay timers run. */
export async function settle(rounds = 6): Promise<void> {
  for (let i = 0; i < rounds; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}
