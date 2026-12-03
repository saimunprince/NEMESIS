import type { ElectronBridge, EventChannel, EventMap, Failure, InvokeChannel, InvokeMap } from '../types/ipc';

/**
 * Typed client over `window.electronAPI` (electron/preload.js).
 *
 * - `invoke` never throws: a missing bridge, a channel the preload refuses or a handler that throws
 *   all come back as `{ ok: false, code, message }`, so every caller handles one failure shape.
 * - `on` returns an unsubscribe function and ignores payloads that are not objects.
 */
export interface IpcClient {
  readonly available: boolean;
  invoke<K extends InvokeChannel>(channel: K, ...args: InvokeMap[K][0] extends undefined ? [] : [InvokeMap[K][0]]): Promise<InvokeMap[K][1]>;
  on<K extends EventChannel>(channel: K, callback: (payload: EventMap[K]) => void): () => void;
}

export function failure(code: string, message = ''): Failure {
  return { ok: false, code, message };
}

export function createIpcClient(bridge: ElectronBridge | undefined = typeof window !== 'undefined' ? window.electronAPI : undefined): IpcClient {
  return {
    available: Boolean(bridge && typeof bridge.invoke === 'function'),

    async invoke(channel, ...args) {
      if (!bridge || typeof bridge.invoke !== 'function') return failure('no_bridge', 'This page is not running inside the Jarvis app.') as never;
      try {
        const result = await bridge.invoke(channel, ...args);
        if (result === undefined || result === null) return failure('empty', `No answer from ${channel}.`) as never;
        return result as never;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return failure(/blocked by preload allowlist|No handler registered/i.test(message) ? 'not_allowed' : 'ipc_failed', message) as never;
      }
    },

    on(channel, callback) {
      if (!bridge || typeof bridge.on !== 'function') return () => {};
      const off = bridge.on(channel, (payload: unknown) => {
        if (payload && typeof payload === 'object') callback(payload as never);
      });
      return typeof off === 'function' ? off : () => {};
    },
  };
}

let shared: IpcClient | null = null;

/** The page-wide client (created on first use, so tests can install a fake bridge first). */
export function ipc(): IpcClient {
  if (!shared) shared = createIpcClient();
  return shared;
}

/** Tests only: drop the shared client so the next `ipc()` picks up a new `window.electronAPI`. */
export function resetIpcForTests(): void {
  shared = null;
}
