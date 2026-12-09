/**
 * Chrome control (B9, electron/services/chrome-control.js): Jarvis works in tabs of the user's own
 * signed-in Chrome that they handed over, on sites they allowed. Off by default.
 *
 * The channels are typed here until the app's IPC table (types/ipc.ts) carries them.
 */
import { useEffect, useState } from 'react';
import type { IpcClient } from './ipc';

export interface ChromeTab {
  id: number;
  site: string;
}

export interface ChromeStatus {
  ok: true;
  enabled: boolean;
  locked: boolean;
  paired: boolean;
  connected: boolean;
  extensionVersion: string;
  port: number;
  sites: string[];
  tabs: ChromeTab[];
  /** '' | port_busy | listen_failed | secure_storage_unavailable | not_saved */
  problem: string;
  limits: { sites: number; tabs: number };
}

export type ChromeFail = { ok: false; code: string; message?: string };
export type ChromeEvent = { type: 'changed'; status: ChromeStatus };

type Invoke = (channel: string, args?: unknown) => Promise<unknown>;
type Listen = (channel: string, cb: (payload: unknown) => void) => () => void;
const invokeOf = (ipc: IpcClient) => ipc.invoke as unknown as Invoke;

const str = (v: unknown) => (typeof v === 'string' ? v : '');

/** A status from main, checked field by field; null when it is not one. */
export function asStatus(raw: unknown): ChromeStatus | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (r.ok !== true || typeof r.enabled !== 'boolean') return null;
  const limits = (r.limits && typeof r.limits === 'object' ? r.limits : {}) as Record<string, unknown>;
  return {
    ok: true,
    enabled: r.enabled,
    locked: r.locked === true,
    paired: r.paired === true,
    connected: r.connected === true,
    extensionVersion: str(r.extensionVersion).slice(0, 20),
    port: typeof r.port === 'number' ? r.port : 0,
    sites: Array.isArray(r.sites) ? r.sites.filter((s): s is string => typeof s === 'string').slice(0, 100) : [],
    tabs: Array.isArray(r.tabs)
      ? r.tabs
          .filter((t): t is { id: number; site: string } => !!t && typeof t === 'object' && typeof (t as ChromeTab).id === 'number' && typeof (t as ChromeTab).site === 'string')
          .map((t) => ({ id: t.id, site: t.site.slice(0, 200) }))
          .slice(0, 10)
      : [],
    problem: str(r.problem),
    limits: { sites: typeof limits.sites === 'number' ? limits.sites : 50, tabs: typeof limits.tabs === 'number' ? limits.tabs : 3 },
  };
}

function asFail(res: unknown): ChromeFail {
  const r = (res && typeof res === 'object' ? res : {}) as { code?: unknown; message?: unknown };
  return { ok: false, code: typeof r.code === 'string' && r.code ? r.code : 'failed', ...(typeof r.message === 'string' ? { message: r.message } : null) };
}

async function statusCall(ipc: IpcClient, channel: string, args?: unknown): Promise<ChromeStatus | ChromeFail> {
  let res: unknown;
  try {
    res = args === undefined ? await invokeOf(ipc)(channel) : await invokeOf(ipc)(channel, args);
  } catch {
    return { ok: false, code: 'no_bridge' };
  }
  return asStatus(res) ?? asFail(res);
}

export const chromeStatus = (ipc: IpcClient) => statusCall(ipc, 'chrome:status');
export const setChromeEnabled = (ipc: IpcClient, enabled: boolean) => statusCall(ipc, 'chrome:set', { enabled });
export const addChromeSite = (ipc: IpcClient, site: string) => statusCall(ipc, 'chrome:add-site', { site });
export const removeChromeSite = (ipc: IpcClient, site: string) => statusCall(ipc, 'chrome:remove-site', { site });
export const unpairChrome = (ipc: IpcClient) => statusCall(ipc, 'chrome:unpair');
export const stopChrome = (ipc: IpcClient) => statusCall(ipc, 'chrome:stop');

/** A new pairing code (shown once; the old pairing stops working). */
export async function pairChrome(ipc: IpcClient): Promise<{ ok: true; code: string; status: ChromeStatus } | ChromeFail> {
  let res: unknown;
  try { res = await invokeOf(ipc)('chrome:pair'); } catch { return { ok: false, code: 'no_bridge' }; }
  const r = (res && typeof res === 'object' ? res : {}) as { ok?: unknown; code?: unknown; status?: unknown };
  const status = asStatus(r.status);
  if (r.ok === true && typeof r.code === 'string' && /^JARVIS-\d+-/.test(r.code) && status) return { ok: true, code: r.code, status };
  return asFail(res);
}

export async function openExtensionFolder(ipc: IpcClient): Promise<{ ok: true } | ChromeFail> {
  let res: unknown;
  try { res = await invokeOf(ipc)('chrome:open-extension-folder'); } catch { return { ok: false, code: 'no_bridge' }; }
  return res && typeof res === 'object' && (res as { ok?: unknown }).ok === true ? { ok: true } : asFail(res);
}

export function onChromeEvent(ipc: IpcClient, cb: (e: ChromeEvent) => void): () => void {
  const on = ipc.on as unknown as Listen | undefined;
  if (typeof on !== 'function') return () => {};
  return on('chrome:event', (payload) => {
    const e = payload as { type?: unknown; status?: unknown };
    const status = e && e.type === 'changed' ? asStatus(e.status) : null;
    if (status) cb({ type: 'changed', status });
  });
}

/** Live status (null until the first answer, or when Chrome control is not in this app). */
export function useChromeStatus(ipc: IpcClient): ChromeStatus | null {
  const [status, setStatus] = useState<ChromeStatus | null>(null);
  useEffect(() => {
    let live = true;
    let fromEvent = false;
    const off = onChromeEvent(ipc, (e) => {
      fromEvent = true;
      setStatus(e.status);
    });
    void chromeStatus(ipc).then((res) => {
      if (live && res.ok && !fromEvent) setStatus(res);
    });
    return () => {
      live = false;
      off();
    };
  }, [ipc]);
  return status;
}
