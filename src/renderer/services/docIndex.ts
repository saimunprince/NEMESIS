/**
 * "My documents" meaning search (electron/services/doc-index.js): the folders the user chose are
 * indexed in the main process and searched by meaning through the user's own embedding server.
 * Folders are added only through the main-process folder picker: this page never sends a path to
 * add.
 *
 * The channels are typed here until the app's IPC table (types/ipc.ts) carries them.
 */
import { useEffect, useState } from 'react';
import type { IpcClient } from './ipc';

export interface DocFolder {
  path: string;
  files: number;
  chunks: number;
}

export interface DocLastRun {
  at: number;
  durationMs: number;
  added: number;
  updated: number;
  removed: number;
  failed: number;
  unchanged: number;
  embedded: number;
  /** '' = finished; locked | off | closed | embed_failed | no_folders = stopped early. */
  reason: string;
}

export interface DocIndexStatus {
  ok: true;
  enabled: boolean;
  locked: boolean;
  database: string;
  folders: DocFolder[];
  files: number;
  chunks: number;
  vectors: number;
  failed: number;
  running: boolean;
  progress: { done: number; total: number } | null;
  lastRun: DocLastRun | null;
  embedder: { place: 'none' | 'local' | 'remote'; host: string; model: string; allowed: boolean; problem: string };
  mode: 'meaning' | 'words';
  limits: { folders: number; chunks: number };
}

export interface DocPassage {
  path: string;
  name: string;
  kind: string;
  page: number | null;
  section: string;
  line: number | null;
  text: string;
  how: 'meaning' | 'words' | 'both';
  similarity: number | null;
}

export interface DocSearchResult {
  ok: true;
  mode: 'meaning' | 'words';
  /** Why words only: no_embedder | remote_not_allowed | embedder_down | not_embedded_yet ('' in meaning mode). */
  reason: string;
  partial: boolean;
  sentTo: string;
  lastRun: DocLastRun | null;
  results: DocPassage[];
}

export type DocFail = { ok: false; code: string; message?: string };
export type DocIndexEvent = { type: 'busy'; reading: boolean; sending: string } | { type: 'changed' };

type Invoke = (channel: string, args?: unknown) => Promise<unknown>;
type Listen = (channel: string, cb: (payload: unknown) => void) => () => void;
const invokeOf = (ipc: IpcClient) => ipc.invoke as unknown as Invoke;

function asFail(res: unknown): DocFail {
  const r = (res && typeof res === 'object' ? res : {}) as { code?: unknown; message?: unknown };
  return { ok: false, code: typeof r.code === 'string' && r.code ? r.code : 'failed', ...(typeof r.message === 'string' ? { message: r.message } : null) };
}

const isOk = (res: unknown): boolean => !!res && typeof res === 'object' && (res as { ok?: unknown }).ok === true;

async function call<T>(ipc: IpcClient, channel: string, args?: unknown): Promise<T | DocFail> {
  const res = args === undefined ? await invokeOf(ipc)(channel) : await invokeOf(ipc)(channel, args);
  return isOk(res) ? (res as T) : asFail(res);
}

export const docIndexStatus = (ipc: IpcClient) => call<DocIndexStatus>(ipc, 'docindex:status');
export const setDocIndex = (ipc: IpcClient, patch: { enabled?: boolean; allowRemote?: boolean }) => call<DocIndexStatus>(ipc, 'docindex:set', patch);
export const addDocFolder = (ipc: IpcClient) => call<DocIndexStatus>(ipc, 'docindex:add-folder');
export const removeDocFolder = (ipc: IpcClient, path: string) => call<DocIndexStatus>(ipc, 'docindex:remove-folder', { path });
export const reindexDocs = (ipc: IpcClient, full = false) => call<{ ok: true; started: boolean }>(ipc, 'docindex:reindex', { full });
export const searchDocs = (ipc: IpcClient, query: string, limit?: number) =>
  call<DocSearchResult>(ipc, 'docindex:search', { query, ...(limit !== undefined ? { limit } : null) });

export function onDocIndexEvent(ipc: IpcClient, cb: (e: DocIndexEvent) => void): () => void {
  return (ipc.on as unknown as Listen)('docindex:event', (payload) => {
    const e = payload as DocIndexEvent;
    if (e && (e.type === 'busy' || e.type === 'changed')) cb(e);
  });
}

/** Privacy strip: is the index reading the user's files right now, and is text going to another computer? */
export function useDocIndexBusy(ipc: IpcClient): { reading: boolean; sending: string } {
  const [busy, setBusy] = useState({ reading: false, sending: '' });
  useEffect(() => {
    let live = true;
    void docIndexStatus(ipc).then((res) => {
      if (live && res.ok) setBusy((b) => (b.reading ? b : { reading: res.running, sending: '' }));
    });
    const off = onDocIndexEvent(ipc, (e) => {
      if (e.type === 'busy') setBusy({ reading: e.reading === true, sending: e.reading === true && typeof e.sending === 'string' ? e.sending : '' });
    });
    return () => {
      live = false;
      off();
    };
  }, [ipc]);
  return busy;
}
