import type { IpcClient } from './ipc';

/**
 * Web agent safety settings and the security log check (electron/main/ipc/web-safety-handlers.js).
 * The channels are not in types/ipc.ts yet (LEAD adds them), so they are called through a loose
 * invoke here and every answer is checked before use.
 */
export interface WebSafetySettings {
  askBeforeImportant: boolean;
  redactPageText: boolean;
}

export type LogCheck =
  | { kind: 'intact'; entries: number; legacy: number }
  | { kind: 'changed'; at: number; ts: string; cut: boolean }
  | { kind: 'unavailable' };

type Loose = (channel: string, arg?: unknown) => Promise<unknown>;
const loose = (ipc: IpcClient): Loose => ipc.invoke as unknown as Loose;
const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' ? (v as Record<string, unknown>) : null);

function readSettings(raw: unknown): WebSafetySettings | null {
  const s = obj(obj(raw)?.settings);
  if (!s || typeof s.askBeforeImportant !== 'boolean' || typeof s.redactPageText !== 'boolean') return null;
  return { askBeforeImportant: s.askBeforeImportant, redactPageText: s.redactPageText };
}

export async function getWebSafety(ipc: IpcClient): Promise<WebSafetySettings | null> {
  const r = obj(await loose(ipc)('web-safety:get'));
  return r?.ok === true ? readSettings(r) : null;
}

export async function setWebSafety(ipc: IpcClient, patch: Partial<WebSafetySettings>): Promise<{ ok: true; settings: WebSafetySettings } | { ok: false; message: string }> {
  const r = obj(await loose(ipc)('web-safety:set', patch));
  const settings = r?.ok === true ? readSettings(r) : null;
  if (settings) return { ok: true, settings };
  return { ok: false, message: typeof r?.message === 'string' ? r.message : '' };
}

const count = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0);

/** security:verify, read into three plain cases. */
export async function checkSecurityLog(ipc: IpcClient): Promise<LogCheck> {
  const r = obj(await loose(ipc)('security:verify'));
  if (!r || r.ok !== true || typeof r.intact !== 'boolean') return { kind: 'unavailable' };
  if (r.intact) return { kind: 'intact', entries: count(r.entries), legacy: count(r.legacy) };
  return { kind: 'changed', at: Math.max(1, count(r.brokenAt)), ts: typeof r.ts === 'string' ? r.ts : '', cut: r.reason === 'cut_at_end' };
}
