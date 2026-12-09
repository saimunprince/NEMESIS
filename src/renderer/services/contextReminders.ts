import type { IpcClient } from './ipc';

/**
 * Reminders for a situation instead of a time (electron/services/context-reminders.js):
 * "when I open Excel", "when I'm back at the PC", "when my call ends". Each fires once.
 */
export type ContextKind = 'app' | 'back' | 'call_end';

export interface ContextReminder {
  id: string;
  kind: ContextKind;
  text: string;
  /** kind 'app': the app as the user named it. */
  app?: string;
  createdAt: number;
  /** Came due while Jarvis was locked: shown after unlock. */
  due?: boolean;
}

export type ContextResult<T> = ({ ok: true } & T) | { ok: false; code: string };

// The channels are new: until types/ipc.ts carries them, they are called through this untyped door.
type LooseInvoke = (channel: string, args?: unknown) => Promise<unknown>;
const call = (ipc: IpcClient, channel: string, args?: unknown) => (ipc.invoke as unknown as LooseInvoke)(channel, args);

function failure(raw: unknown): { ok: false; code: string } {
  const r = (raw && typeof raw === 'object' ? raw : {}) as { code?: unknown };
  return { ok: false, code: typeof r.code === 'string' && r.code ? r.code : 'failed' };
}

function asItem(raw: unknown): ContextReminder | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== 'string' || typeof r.text !== 'string' || !['app', 'back', 'call_end'].includes(String(r.kind))) return null;
  return {
    id: r.id,
    kind: r.kind as ContextKind,
    text: r.text,
    ...(typeof r.app === 'string' && r.app ? { app: r.app } : null),
    createdAt: Number(r.createdAt) || 0,
    ...(r.due === true ? { due: true } : null),
  };
}

export async function listContextReminders(ipc: IpcClient): Promise<ContextResult<{ items: ContextReminder[]; awareness: boolean }>> {
  const raw = (await call(ipc, 'context-reminders:list')) as { ok?: unknown; items?: unknown; awareness?: unknown } | null;
  if (!raw || raw.ok !== true || !Array.isArray(raw.items)) return failure(raw);
  return { ok: true, items: raw.items.map(asItem).filter((i): i is ContextReminder => i !== null), awareness: raw.awareness === true };
}

export async function addContextReminder(ipc: IpcClient, input: { kind: ContextKind; text: string; app?: string }): Promise<ContextResult<{ item: ContextReminder; awareness: boolean }>> {
  const raw = (await call(ipc, 'context-reminders:add', input)) as { ok?: unknown; item?: unknown; awareness?: unknown } | null;
  const item = raw && raw.ok === true ? asItem(raw.item) : null;
  if (!item) return failure(raw);
  return { ok: true, item, awareness: raw?.awareness === true };
}

export async function deleteContextReminder(ipc: IpcClient, id: string): Promise<ContextResult<object>> {
  const raw = (await call(ipc, 'context-reminders:delete', { id })) as { ok?: unknown } | null;
  return raw && raw.ok === true ? { ok: true } : failure(raw);
}
