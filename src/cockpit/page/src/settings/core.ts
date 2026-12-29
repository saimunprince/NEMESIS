/**
 * How the settings window talks to the cockpit's core. The C# window calls the core over the pipe (PipeClient.Call); here
 * the same method names and arguments go through the app's Backend. When no backend is connected (development, or the
 * demo), a small stand-in answers the same calls with sample data, so every page works and every choice is kept in
 * the local SettingsStore.
 */
import { settingsStore, type SettingsStore } from './store';
import { DemoCore } from './demo-core';

/** The part of the app's Backend the settings window needs (web/src/backend). */
export interface BackendLike {
  send(method: string, args?: object): Promise<unknown>;
  /** Optional: whether a real core is connected right now. Without it, a failing call falls back to the demo. */
  readonly status?: unknown;
}

/** Thrown by the stand-in for things only a real core can do. */
export class NeedsCore extends Error {}

function isConnected(b: BackendLike): boolean | null {
  const s = b.status as unknown;
  if (s == null) return null;
  if (typeof s === 'boolean') return s;
  if (typeof s === 'string') return /^(connected|online|live|ready|open)$/i.test(s);
  if (typeof s === 'object') {
    const o = s as Record<string, unknown>;
    if (typeof o.online === 'boolean') return o.online;
    if (typeof o.connected === 'boolean') return o.connected;
    if (typeof o.state === 'string') return /^(connected|online|live|ready|open)$/i.test(o.state);
  }
  return null;
}

export class Core {
  readonly demo: DemoCore;
  constructor(public backend: BackendLike | null = null, readonly store: SettingsStore = settingsStore) {
    this.demo = new DemoCore(store);
  }

  private own = false;
  /** True when answers come from a real core rather than the stand-in. */
  get live(): boolean {
    return !this.own && this.backend != null && isConnected(this.backend) !== false;
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  async call(method: string, args: object = {}): Promise<any> {
    if (this.backend && isConnected(this.backend) !== false) {
      try {
        const r = await this.backend.send(method, args);
        if (method === 'settings' && r && typeof r === 'object') this.store.merge(r as Record<string, unknown>);
        if (method === 'settings.set') this.keepLocal(args);
        return r;
      } catch (e) {
        // Jarvis keeps its settings in its own window and says so: these pages then work on the cockpit's own copy.
        if (/not available/.test(String(e))) { this.own = true; return this.demo.call(method, args); }
        // A backend that knows it is connected reports real errors; one that doesn't say falls back to the stand-in.
        if (isConnected(this.backend) === true) throw e;
      }
    }
    return this.demo.call(method, args);
  }

  private keepLocal(args: object): void {
    const a = args as { key?: string; value?: string };
    if (a.key) this.store.set(a.key, a.value ?? '');
  }
}
