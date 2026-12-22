/**
 * Self-awareness (electron/services/self, docs/SELF_AWARENESS_PLAN.md): the switches and one read
 * per part. Off by default. While People is on, only the Owner and Admins get an answer.
 *
 * Nothing here is a guess: a part that was not read arrives as `{ at, ok: false, reason }`, and a
 * number that was not measured is null with a reason beside it. A page shows "No record yet" for
 * those, never a zero.
 */
import type { IpcClient } from './ipc';

export const SELF_PARTS = ['identity', 'environment', 'capabilities', 'memory', 'behaviour', 'goals'] as const;
export type SelfPart = (typeof SELF_PARTS)[number];

export interface SelfState {
  ok: true;
  /** The master switch. */
  enabled: boolean;
  /** Each part's own switch. A part runs only while the master is on too. */
  parts: Record<SelfPart | 'storage', boolean> & Partial<Record<'decisions' | 'reflection' | 'proposals' | 'snapshot', boolean>>;
  /** The daily roll-up of this app run: null until one has run. */
  job: { lastRollUpAt: number | null; lastPruneAt: number | null };
}

/** A part's own answer. `ok: false` carries the reason it was not read. */
export interface SelfPartData {
  at: number;
  ok: boolean;
  reason?: string;
  [field: string]: unknown;
}

export interface SelfRead {
  ok: true;
  part: SelfPart;
  data: SelfPartData;
}

/** The six tables of kept records (electron/services/self/tables.js). */
export const SELF_TABLES = ['self_snapshots', 'self_decisions', 'self_reflections', 'self_metrics', 'self_proposals', 'self_events'] as const;
export type SelfTable = (typeof SELF_TABLES)[number];

/** The answer to a "Clear": how many rows went, per table. */
export interface SelfCleared {
  ok: true;
  table: SelfTable | 'all';
  deleted: Record<string, number>;
  total: number;
  /** The clear itself was written to the audit trail (only while the feature is on). */
  recorded: boolean;
}

export type SelfFail = { ok: false; code: string; message?: string };

function failure(res: unknown): SelfFail {
  const r = (res && typeof res === 'object' ? res : {}) as { code?: unknown; message?: unknown };
  return { ok: false, code: typeof r.code === 'string' ? r.code : 'failed', ...(typeof r.message === 'string' ? { message: r.message } : null) };
}

function isState(res: unknown): res is SelfState {
  const r = res as { ok?: unknown; enabled?: unknown; parts?: unknown } | null;
  return Boolean(r) && r?.ok === true && typeof r.enabled === 'boolean' && typeof r.parts === 'object' && r.parts !== null;
}

export async function getSelfState(ipc: IpcClient): Promise<SelfState | SelfFail> {
  const res = await ipc.invoke('self:get-state');
  return isState(res) ? res : failure(res);
}

export async function setSelfEnabled(ipc: IpcClient, enabled: boolean): Promise<SelfState | SelfFail> {
  const res = await ipc.invoke('self:set-enabled', { enabled });
  return isState(res) ? res : failure(res);
}

/** The user's own "Clear" of the kept records: one table, or all six. Works while the feature is off. */
export async function clearSelfRecords(ipc: IpcClient, table: SelfTable | 'all' = 'all'): Promise<SelfCleared | SelfFail> {
  const res = await ipc.invoke('self:clear', { table });
  const r = res as { ok?: unknown; total?: unknown } | null;
  return r && r.ok === true && typeof r.total === 'number' ? (res as SelfCleared) : failure(res);
}

export async function readSelfPart(ipc: IpcClient, part: SelfPart): Promise<SelfRead | SelfFail> {
  const res = await ipc.invoke('self:read', { part });
  const r = res as { ok?: unknown; data?: unknown } | null;
  return r && r.ok === true && typeof r.data === 'object' && r.data !== null ? (res as SelfRead) : failure(res);
}

/** The kept records (electron/services/self: decisions.js, reflection.js, proposals.js, snapshot.js). Read-only. */
export const SELF_RECORD_KINDS = ['decisions', 'reflections', 'proposals', 'snapshot'] as const;
export type SelfRecordKind = (typeof SELF_RECORD_KINDS)[number];

export interface SelfRecords {
  ok: true;
  kind: SelfRecordKind;
  /** The part's own answer; `ok: false` carries the reason it was not read. */
  data: SelfPartData;
}

export type SelfProposalDecision = 'accepted' | 'dismissed';

/** A proposal's new state. `applied` is always false: accepting one changes nothing but the record. */
export interface SelfProposalDecided {
  ok: true;
  id: number;
  state: SelfProposalDecision;
  applied: false;
}

export interface SelfSnapshotTaken {
  ok: true;
  /** Whether the record was kept; `too_soon` when this person's last one is younger than 15 minutes. */
  stored: { ok: boolean; reason?: string; id?: number; nextAt?: number };
  unread: { part: string; reason: string }[];
}

export async function readSelfRecords(ipc: IpcClient, kind: SelfRecordKind): Promise<SelfRecords | SelfFail> {
  const res = await ipc.invoke('self:records', { kind });
  const r = res as { ok?: unknown; data?: unknown } | null;
  return r && r.ok === true && typeof r.data === 'object' && r.data !== null ? (res as SelfRecords) : failure(res);
}

/** A person's own Accept or Dismiss. Only the proposal's state changes. */
export async function decideSelfProposal(ipc: IpcClient, id: number, decision: SelfProposalDecision): Promise<SelfProposalDecided | SelfFail> {
  const res = await ipc.invoke('self:proposal-decide', { id, decision });
  const r = res as { ok?: unknown; state?: unknown } | null;
  return r && r.ok === true && (r.state === 'accepted' || r.state === 'dismissed') ? (res as SelfProposalDecided) : failure(res);
}

export async function takeSelfSnapshot(ipc: IpcClient): Promise<SelfSnapshotTaken | SelfFail> {
  const res = await ipc.invoke('self:snapshot-now');
  const r = res as { ok?: unknown; stored?: unknown } | null;
  return r && r.ok === true && typeof r.stored === 'object' && r.stored !== null ? (res as SelfSnapshotTaken) : failure(res);
}
