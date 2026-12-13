/**
 * Windows notification reader (B10, electron/services/notification-reader.js): "What did I miss?"
 * from the notifications Windows still holds. Off until the user switches it on in Settings →
 * Notifications; main does every read (read-only) and refuses while Jarvis is locked or signed out.
 *
 * The channels are typed here until the app's IPC table (types/ipc.ts) carries them.
 */
import { useEffect, useState } from 'react';
import type { IpcClient } from './ipc';

export type NotifMode = 'all' | 'only' | 'except';
export type NotifAvailability = 'ok' | 'not_windows' | 'no_database' | 'no_tool';

export interface NotifStatus {
  ok: true;
  locked: boolean;
  enabled: boolean;
  available: NotifAvailability | string;
  /** Why the last read failed ('' = it worked or nothing was read yet). */
  lastError: string;
  mode: NotifMode;
  apps: string[];
  lastSummaryAt: number;
  reading: boolean;
  /** 'database': the Windows notification centre file. 'live': watched as they arrive (Linux). */
  method: 'database' | 'live';
}

export interface NotifApp {
  id: string;
  name: string;
  count: number;
}

export interface NotifItem {
  app: string;
  appId: string;
  at: number;
  title: string;
  text: string;
}

export interface NotifSummary {
  ok: true;
  since: number;
  until: number;
  total: number;
  hidden: number;
  byApp: { app: string; appId: string; count: number }[];
  items: NotifItem[];
}

export type NotifFail = { ok: false; code: string; message?: string };
export type NotifEvent = { type: 'busy'; reading: boolean } | { type: 'changed' };

type Invoke = (channel: string, args?: unknown) => Promise<unknown>;
type Listen = (channel: string, cb: (payload: unknown) => void) => () => void;
const invokeOf = (ipc: IpcClient) => ipc.invoke as unknown as Invoke;

const isOk = (res: unknown): boolean => Boolean(res && typeof res === 'object' && (res as { ok?: unknown }).ok === true);

function asFail(res: unknown): NotifFail {
  const r = (res && typeof res === 'object' ? res : {}) as { code?: unknown; message?: unknown };
  return { ok: false, code: typeof r.code === 'string' && r.code ? r.code : 'failed', ...(typeof r.message === 'string' && r.message ? { message: r.message } : null) };
}

const asStatus = (res: unknown): NotifStatus | NotifFail => (isOk(res) && typeof (res as NotifStatus).enabled === 'boolean' ? (res as NotifStatus) : asFail(res));

export async function notifStatus(ipc: IpcClient): Promise<NotifStatus | NotifFail> {
  return asStatus(await invokeOf(ipc)('notif-reader:status'));
}

export async function setNotifReader(ipc: IpcClient, change: { enabled?: boolean; mode?: NotifMode; apps?: string[] }): Promise<NotifStatus | NotifFail> {
  return asStatus(await invokeOf(ipc)('notif-reader:set', change));
}

export async function notifApps(ipc: IpcClient): Promise<{ ok: true; apps: NotifApp[] } | NotifFail> {
  const res = await invokeOf(ipc)('notif-reader:apps');
  return isOk(res) && Array.isArray((res as { apps?: unknown }).apps) ? (res as { ok: true; apps: NotifApp[] }) : asFail(res);
}

export async function notifSummary(ipc: IpcClient, args: { hours?: number; max?: number; markSeen?: boolean } = {}): Promise<NotifSummary | NotifFail> {
  const res = await invokeOf(ipc)('notif-reader:summary', args);
  return isOk(res) && Array.isArray((res as { items?: unknown }).items) ? (res as NotifSummary) : asFail(res);
}

export function onNotifEvent(ipc: IpcClient, cb: (e: NotifEvent) => void): () => void {
  return (ipc.on as unknown as Listen)('notif-reader:event', (payload) => {
    const e = payload as NotifEvent;
    if (e && typeof e === 'object' && (e.type === 'busy' || e.type === 'changed')) cb(e);
  });
}

/** A read takes milliseconds: the flag stays this long after it, so it can be seen at all. */
export const FLAG_HOLD_MS = 4000;

/** Is Jarvis reading the notifications now (or did it a moment ago)? For the privacy strip. */
export function useNotifReading(ipc: IpcClient): boolean {
  const [reading, setReading] = useState(false);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const off = onNotifEvent(ipc, (e) => {
      if (e.type !== 'busy') return;
      if (timer) clearTimeout(timer);
      timer = null;
      if (e.reading) setReading(true);
      else timer = setTimeout(() => setReading(false), FLAG_HOLD_MS);
    });
    return () => {
      off();
      if (timer) clearTimeout(timer);
    };
  }, [ipc]);
  return reading;
}
