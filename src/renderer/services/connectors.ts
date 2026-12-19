/**
 * User-added MCP connectors (B1, electron/services/mcp/connectors.js): Settings → Connectors and the
 * privacy flag. Tokens and secret values go to main once (connectors:add) and never come back.
 *
 * The channels are typed here until the app's IPC table (types/ipc.ts) carries them.
 */
import { useEffect, useState } from 'react';
import type { IpcClient } from './ipc';

export type ConnectorPolicy = 'ask' | 'reads' | 'all';

export interface ConnectorTool {
  name: string;
  description: string;
  readOnly: boolean;
}

export type ConnectorStatus =
  | { state: 'untested' }
  | { state: 'connected'; toolCount: number; at: number; server?: string }
  | { state: 'error'; error: string; at: number };

export interface Connector {
  id: string;
  name: string;
  kind: 'local' | 'remote';
  command?: string;
  args?: string[];
  commandLine?: string;
  env?: { name: string; secret: boolean; value: string }[];
  url?: string;
  host?: string;
  tokenHeader?: string;
  hasToken?: boolean;
  /** Data leaves this PC (a server by URL that is not on this PC). */
  remote: boolean;
  policy: ConnectorPolicy;
  enabled: boolean;
  tools: ConnectorTool[];
  status: ConnectorStatus;
  addedAt: number;
}

export interface ConnectorList {
  ok: true;
  connectors: Connector[];
  max: number;
  secureStorage: boolean;
  /** Saved tokens whose connector was removed but whose delete did not reach the disk yet. */
  leftoverTokens?: number;
}

export interface LocalDraft {
  kind: 'local';
  name: string;
  command: string;
  args: string[];
  env: { name: string; value: string; secret: boolean }[];
  policy: ConnectorPolicy;
}

export interface RemoteDraft {
  kind: 'remote';
  name: string;
  url: string;
  token: string;
  tokenHeader: string;
  policy: ConnectorPolicy;
}

export type ConnectorDraft = LocalDraft | RemoteDraft;

export type ConnectorPreview =
  | { ok: true; kind: 'local'; commandLine: string; resolved: string; found: boolean; launcher: string; envNames: string[] }
  | { ok: true; kind: 'remote'; url: string; host: string; remote: boolean; hasToken: boolean };

export type TestResult = { ok: true; status: ConnectorStatus; tools: ConnectorTool[] } | ConnectorFail;
export type ConnectorFail = { ok: false; code: string; message?: string };
export type BusyConnector = { id: string; name: string; remote: boolean; host: string };
export type ConnectorEvent = { type: 'busy'; id: string; name: string; remote: boolean; host: string; running: boolean } | { type: 'changed' };

type Invoke = (channel: string, args?: unknown) => Promise<unknown>;
type Listen = (channel: string, cb: (payload: unknown) => void) => () => void;
const invokeOf = (ipc: IpcClient) => ipc.invoke as unknown as Invoke;

function asFail(res: unknown): ConnectorFail {
  const r = (res && typeof res === 'object' ? res : {}) as { code?: unknown; message?: unknown };
  return { ok: false, code: typeof r.code === 'string' && r.code ? r.code : 'failed', ...(typeof r.message === 'string' ? { message: r.message } : null) };
}

const isOk = (res: unknown): boolean => !!res && typeof res === 'object' && (res as { ok?: unknown }).ok === true;

async function call<T>(ipc: IpcClient, channel: string, args?: unknown): Promise<T | ConnectorFail> {
  const res = args === undefined ? await invokeOf(ipc)(channel) : await invokeOf(ipc)(channel, args);
  return isOk(res) ? (res as T) : asFail(res);
}

export const listConnectors = (ipc: IpcClient) => call<ConnectorList>(ipc, 'connectors:list');
export const previewConnector = (ipc: IpcClient, draft: ConnectorDraft) => call<ConnectorPreview>(ipc, 'connectors:preview', { draft });
export const addConnector = (ipc: IpcClient, draft: ConnectorDraft, confirmLine?: string) =>
  call<{ ok: true; connector: Connector; test: TestResult }>(ipc, 'connectors:add', { draft, ...(confirmLine !== undefined ? { confirmLine } : null) });
export const setConnector = (ipc: IpcClient, id: string, patch: { enabled?: boolean; policy?: ConnectorPolicy; name?: string }) =>
  call<{ ok: true; connector: Connector }>(ipc, 'connectors:set', { id, ...patch });
export const removeConnector = (ipc: IpcClient, id: string) => call<{ ok: true }>(ipc, 'connectors:remove', { id });
export const testConnector = (ipc: IpcClient, id: string) => call<{ ok: true; status: ConnectorStatus; tools: ConnectorTool[] }>(ipc, 'connectors:test', { id });
export const busyConnectors = (ipc: IpcClient) => call<{ ok: true; busy: BusyConnector[] }>(ipc, 'connectors:busy');

export function onConnectorEvent(ipc: IpcClient, cb: (e: ConnectorEvent) => void): () => void {
  return (ipc.on as unknown as Listen)('connectors:event', (payload) => {
    const e = payload as ConnectorEvent;
    if (e && (e.type === 'busy' || e.type === 'changed')) cb(e);
  });
}

/** Split a typed argument line into arguments: spaces separate, "double quotes" keep spaces together. */
export function splitArgs(line: string): string[] {
  const out: string[] = [];
  const re = /"([^"]*)"|(\S+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(line)) !== null) out.push(m[1] ?? m[2] ?? '');
  return out;
}

/** Privacy strip: the connectors working right now (main's 'busy' events), newest last. */
export function useConnectorsBusy(ipc: IpcClient): BusyConnector[] {
  const [busy, setBusy] = useState<BusyConnector[]>([]);
  useEffect(() => {
    let live = true;
    void busyConnectors(ipc).then((res) => {
      if (live && res.ok && Array.isArray(res.busy)) setBusy((b) => (b.length ? b : res.busy));
    });
    const off = onConnectorEvent(ipc, (e) => {
      if (e.type !== 'busy' || typeof e.id !== 'string') return;
      setBusy((b) => {
        const rest = b.filter((x) => x.id !== e.id);
        return e.running ? [...rest, { id: e.id, name: String(e.name ?? ''), remote: e.remote === true, host: String(e.host ?? '') }] : rest;
      });
    });
    return () => {
      live = false;
      off();
    };
  }, [ipc]);
  return busy;
}
