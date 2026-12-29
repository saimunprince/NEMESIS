// Chooses the backend. In order: the page address (?backend=ws&url=ws://127.0.0.1:8765), then the saved settings
// (localStorage "cockpit.backend" = "demo" | "ws" and "cockpit.backend.url"), then the demo.
import type { Backend } from './types';
import { DemoBackend } from './demo';
import { WsBackend } from './ws';
export type { Backend, BackendStatus, CockpitBridge } from './types';
export { DemoBackend, WsBackend };

export const DEFAULT_WS_URL = 'ws://127.0.0.1:8765';

function stored(key: string): string | null { try { return localStorage.getItem(key); } catch { return null; } }

export function chooseBackend(): Backend {
  const inside = window.cockpit?.link; if (inside) return new WsBackend(inside.url);   // the program this window is part of says where its core is
  const q = new URLSearchParams(location.search);
  const kind = q.get('backend') ?? stored('cockpit.backend') ?? 'demo';
  const url = q.get('url') ?? stored('cockpit.backend.url') ?? DEFAULT_WS_URL;
  return kind === 'ws' ? new WsBackend(url) : new DemoBackend();
}
