/**
 * Notes and to-dos live in PostgREST-style tables: the local store on this PC
 * (electron/services/local-data.js) or, when signed in, the account's project. The main process
 * hands over the address and key (`jarvis-cloud-supabase-config`) and the session token
 * (`jarvis-cloud-token`). Never throws.
 */
import type { IpcClient } from '../ipc';
import type { FetchLike } from '../engine';

export type Rows = Array<Record<string, unknown>>;
/** Why a call failed. `error` is the English line (the brain's tools read it); the pages say `code` in the interface language (services/personalData.ts). */
export type StoreCode = 'store_off' | 'refused' | 'status' | 'unreachable';
export type StoreFailure = { ok: false; error: string; code: StoreCode; status?: number; detail?: string };
export type StoreAnswer = { ok: true; rows: Rows } | StoreFailure;

export interface DataStore {
  userId: string | null;
  request(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', table: string, query: string, body?: unknown): Promise<StoreAnswer>;
}

/** The `sub` of a session token, without checking it (the server does that). */
export function tokenSubject(token: string): string | null {
  const part = String(token || '').split('.')[1];
  if (!part) return null;
  try {
    const json = JSON.parse(atob(part.replace(/-/g, '+').replace(/_/g, '/')));
    return typeof json?.sub === 'string' ? json.sub : null;
  } catch {
    return null;
  }
}

export async function openDataStore(ipc: IpcClient, fetchImpl: FetchLike): Promise<DataStore | { error: string; code: 'store_off' }> {
  const config = (await ipc.invoke('jarvis-cloud-supabase-config')) as { url?: string | null; anonKey?: string | null };
  if (!config || typeof config !== 'object' || !config.url || !config.anonKey) return { error: 'The notes and to-do store is not running.', code: 'store_off' };
  const token = await ipc.invoke('jarvis-cloud-token');
  const headers: Record<string, string> = { apikey: config.anonKey, 'content-type': 'application/json' };
  let userId: string | null = null;
  if (token && 'success' in token && token.success) {
    headers.authorization = `Bearer ${token.token}`;
    userId = tokenSubject(token.token);
  }
  const base = config.url;
  return {
    userId,
    async request(method, table, query, body) {
      try {
        const res = await fetchImpl(`${base}/rest/v1/${table}${query ? `?${query}` : ''}`, {
          method,
          headers: method === 'GET' ? headers : { ...headers, prefer: 'return=representation' },
          ...(body !== undefined ? { body: JSON.stringify(body) } : null),
        });
        if (!res.ok) {
          const detail = (await res.json().catch(() => null)) as { message?: string } | null;
          return detail?.message
            ? { ok: false, code: 'refused', status: res.status, detail: `${res.status}: ${detail.message}`, error: `${res.status}: ${detail.message}` }
            : { ok: false, code: 'status', status: res.status, error: `The store answered ${res.status}.` };
        }
        const rows = (await res.json().catch(() => [])) as unknown;
        return { ok: true, rows: Array.isArray(rows) ? (rows as Rows) : [] };
      } catch (err) {
        return err instanceof Error && err.message
          ? { ok: false, code: 'unreachable', detail: err.message, error: err.message }
          : { ok: false, code: 'unreachable', error: 'The store could not be reached.' };
      }
    },
  };
}

/** A PostgREST filter value: ids are UUIDs, so anything else is refused before it reaches the URL. */
export const ID_PATTERN = /^[A-Za-z0-9-]{6,64}$/;
