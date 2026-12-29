// JSON over a WebSocket, one frame per message, the same frames as the cockpit's named pipe (Pipe.cs). Lets the owner write the
// core in any language. Reconnects every half second while the page lives, like PipeClient.Stay.
import type { Backend, BackendStatus, EventHandler } from './types';

export class WsBackend implements Backend {
  readonly kind = 'ws' as const;
  status: BackendStatus = 'offline';
  private ws: WebSocket | null = null; private n = 0; private wait = new Map<string, { ok: (v: any) => void; no: (e: Error) => void; timer: number }>();
  private handlers = new Map<string, Set<EventHandler>>(); private statusHandlers = new Set<(on: boolean) => void>(); private started = false;
  constructor(readonly url: string) {}

  connect() { if (this.started) return; this.started = true; this.open(); }
  private open() {
    this.status = 'connecting'; let ws: WebSocket;
    try { ws = new WebSocket(this.url); } catch { this.retry(); return; }
    this.ws = ws;
    ws.onopen = () => { this.status = 'online'; this.statusHandlers.forEach(h => h(true)); };
    ws.onmessage = m => {
      let f: any; try { f = JSON.parse(typeof m.data === 'string' ? m.data : ''); } catch { return; }
      if (f && typeof f.event === 'string') { this.handlers.get(f.event)?.forEach(h => h(f.data ?? {})); this.handlers.get('*')?.forEach(h => (h as any)(f.event, f.data ?? {})); }
      else if (f && f.id != null) { const w = this.wait.get(String(f.id)); if (w) { this.wait.delete(String(f.id)); clearTimeout(w.timer); f.error != null ? w.no(new Error(String(f.error))) : w.ok(f.result ?? {}); } }
    };
    ws.onclose = () => {
      const was = this.status === 'online'; this.status = 'offline'; this.ws = null;
      for (const [k, w] of this.wait) { clearTimeout(w.timer); w.no(new Error("the cockpit's core stopped.")); this.wait.delete(k); }
      if (was) this.statusHandlers.forEach(h => h(false)); this.retry();
    };
    ws.onerror = () => { /* onclose follows */ };
  }
  /** Half a second between tries; ten once the core said no, so a wrong code isn't hammered at it. */
  refused = false;
  private retry() { setTimeout(() => this.open(), this.refused ? 10_000 : 500); }

  send(method: string, args: unknown = {}, ms = 120_000): Promise<any> {
    const ws = this.ws; if (!ws || this.status !== 'online') return Promise.reject(new Error("the cockpit's core isn't running."));
    const id = String(++this.n);
    return new Promise((ok, no) => { const timer = window.setTimeout(() => { this.wait.delete(id); no(new Error('timed out')); }, ms); this.wait.set(id, { ok, no, timer }); ws.send(JSON.stringify({ id, method, params: args ?? {} })); });
  }
  on(event: string, handler: EventHandler) { let s = this.handlers.get(event); if (!s) this.handlers.set(event, s = new Set()); s.add(handler); return () => s!.delete(handler); }
  onStatus(h: (on: boolean) => void) { this.statusHandlers.add(h); return () => this.statusHandlers.delete(h); }
}
