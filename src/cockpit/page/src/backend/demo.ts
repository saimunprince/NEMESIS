// Behaves like the cockpit started with --alone: there is no core, so every call fails the way PipeClient.Call does,
// the chips say "Core not running", and the cockpit shows its sample contents (marked "Demo data").
import type { Backend, BackendStatus, EventHandler } from './types';

export class DemoBackend implements Backend {
  readonly kind = 'demo' as const;
  readonly status: BackendStatus = 'offline';
  private handlers = new Map<string, Set<EventHandler>>();
  connect() {}
  async send(method: string): Promise<any> { throw new Error(`the cockpit's core isn't running. (${method})`); }
  on(event: string, handler: EventHandler) { let s = this.handlers.get(event); if (!s) this.handlers.set(event, s = new Set()); s.add(handler); return () => s!.delete(handler); }
  onStatus(_h: (online: boolean) => void) { return () => {}; }
  /** For tests and the settings page: plays an event into the cockpit as if a core had sent it. */
  emit(event: string, data: unknown) { this.handlers.get(event)?.forEach(h => h(data)); this.handlers.get('*')?.forEach(h => (h as any)(event, data)); }
}
