/**
 * Routines (electron/services/routines.js): jobs that run on a schedule while Jarvis is running.
 * Kind 'prompt' asks the user's own brain (memory + web search only, never the screen); kind
 * 'watch' re-reads a public page and tells the user only when its text changed.
 *
 * The channels are typed here until the app's IPC table (types/ipc.ts) carries them.
 */
import { useEffect, useState } from 'react';
import type { IpcClient } from './ipc';

export type ScheduleType = 'once' | 'daily' | 'weekdays' | 'weekly' | 'hours' | 'sensor';

export type Schedule =
  | { type: 'once'; at: number }
  /** `afterWake`: run at the learned wake time (+15 min) when there is one, else at `time`. */
  | { type: 'daily' | 'weekdays'; time: string; afterWake?: boolean }
  | { type: 'weekly'; time: string; day: number }
  | { type: 'hours'; every: number }
  /** A sensor routine (Arduino plan A4) has no time slots: it is checked by value. */
  | { type: 'sensor' };

/** "When temp goes above 30 for 10 minutes" (main: routines.js cleanSensor). `high` only for 'outside'. */
export interface SensorRule {
  sensor: string;
  board?: string;
  op: 'above' | 'below' | 'outside';
  value: number;
  high?: number;
  forMinutes: number;
}

/** What the last check of a sensor routine saw. */
export interface SensorWatch {
  phase: 'idle' | 'holding' | 'fired';
  since: number | null;
  value: number | null;
  at: number | null;
  problem: string;
}

export interface Delivery {
  desktop: boolean;
  chat: boolean;
  phone: boolean;
}

export type RunStatus = 'ok' | 'error' | 'skipped' | 'baseline' | 'changed' | 'nochange' | 'alert';
export type RunTrigger = 'schedule' | 'missed' | 'after-unlock' | 'manual' | 'sensor';

export interface RunEntry {
  at: number;
  slot: number | null;
  trigger: RunTrigger;
  status: RunStatus;
  text: string;
  error: string;
  note: string;
  ms: number;
  delivered: string[];
  sources?: { uri: string; title: string }[];
}

export interface Routine {
  id: string;
  name: string;
  kind: 'prompt' | 'watch' | 'sensor';
  prompt?: string;
  /** Plan D1: the user's own data a prompt routine reads before it runs. */
  include?: BriefPart[];
  url?: string;
  sensor?: SensorRule;
  watching?: SensorWatch;
  schedule: Schedule;
  delivery: Delivery;
  paused: boolean;
  done: boolean;
  createdAt: number;
  nextAt: number | null;
  lastRunAt: number | null;
  lastStatus: RunStatus | null;
  /** Plan R15: how the last run started (older main processes leave it out). */
  lastTrigger?: RunEntry['trigger'] | null;
  lastResult: string;
  lastError: string;
  waiting: 'locked' | null;
  /** Resting after failures in a row: until when, and how many failed. */
  backoff?: { until: number; failures: number } | null;
  running?: boolean;
  history: RunEntry[];
}

export interface RoutineList {
  ok: true;
  routines: Routine[];
  /** sensorTriggers: sensor routines (Arduino plan A4), off by default; older main processes leave it out. */
  settings: { maxRunsPerDay: number; sensorTriggers?: boolean };
  today: { runs: number; max: number };
  running: { id: string; name: string; kind: string; startedAt: number } | null;
  locked: boolean;
}

export type Fail = { ok: false; code: string; message?: string };

/** Plan D1: what a brief routine may read from the user's own accounts (main: brief-context.js). */
export const BRIEF_PARTS = ['calendar', 'mail', 'reminders'] as const;
export type BriefPart = (typeof BRIEF_PARTS)[number];

export interface RoutineInput {
  kind: 'prompt' | 'watch' | 'sensor';
  name: string;
  prompt?: string;
  include?: BriefPart[];
  url?: string;
  sensor?: SensorRule;
  schedule: Schedule;
  delivery: Delivery;
}

export type RoutineEvent =
  | { type: 'changed'; id: string | null }
  | { type: 'running'; id: string; name: string; kind: string; startedAt: number }
  | { type: 'result'; id: string; name: string; kind: 'prompt' | 'watch' | 'sensor'; status: RunStatus; text: string; error: string; note: string; at: number };

type Invoke = (channel: string, args?: unknown) => Promise<unknown>;
type Listen = (channel: string, cb: (payload: unknown) => void) => () => void;

const invokeOf = (ipc: IpcClient) => ipc.invoke as unknown as Invoke;

function asFail(res: unknown): Fail {
  const r = (res && typeof res === 'object' ? res : {}) as { code?: unknown; message?: unknown };
  return { ok: false, code: typeof r.code === 'string' ? r.code : 'failed', ...(typeof r.message === 'string' && r.message ? { message: r.message } : null) };
}

const isOk = (res: unknown): boolean => Boolean(res && typeof res === 'object' && (res as { ok?: unknown }).ok === true);

export async function listRoutines(ipc: IpcClient): Promise<RoutineList | Fail> {
  const res = await invokeOf(ipc)('routines:list');
  if (isOk(res) && Array.isArray((res as RoutineList).routines)) return res as RoutineList;
  return asFail(res);
}

export async function createRoutine(ipc: IpcClient, routine: RoutineInput, source: 'page' | 'tool'): Promise<{ ok: true; routine: Routine } | Fail> {
  const res = await invokeOf(ipc)('routines:create', { routine, source });
  return isOk(res) ? (res as { ok: true; routine: Routine }) : asFail(res);
}

export async function updateRoutine(ipc: IpcClient, id: string, patch: Partial<RoutineInput> & { paused?: boolean }, source: 'page' | 'tool'): Promise<{ ok: true; routine: Routine } | Fail> {
  const res = await invokeOf(ipc)('routines:update', { id, patch, source });
  return isOk(res) ? (res as { ok: true; routine: Routine }) : asFail(res);
}

export async function deleteRoutine(ipc: IpcClient, id: string): Promise<{ ok: true } | Fail> {
  const res = await invokeOf(ipc)('routines:delete', { id });
  return isOk(res) ? { ok: true } : asFail(res);
}

export async function runRoutineNow(ipc: IpcClient, id: string): Promise<{ ok: true } | Fail> {
  const res = await invokeOf(ipc)('routines:run-now', { id });
  return isOk(res) ? { ok: true } : asFail(res);
}

export async function setRoutineSettings(ipc: IpcClient, maxRunsPerDay: number): Promise<{ ok: true } | Fail> {
  const res = await invokeOf(ipc)('routines:set-settings', { maxRunsPerDay });
  return isOk(res) ? { ok: true } : asFail(res);
}

/** Sensor routines on or off (Arduino plan A4; main keeps it in routines.json, off by default). The Routines page's Sensor alerts switch. */
export async function setSensorTriggers(ipc: IpcClient, on: boolean): Promise<{ ok: true } | Fail> {
  const res = await invokeOf(ipc)('routines:set-settings', { sensorTriggers: on });
  return isOk(res) ? { ok: true } : asFail(res);
}

/** Routine events from main (results, start of a run, list changed). Returns the way to stop listening. */
export function onRoutineEvent(ipc: IpcClient, cb: (event: RoutineEvent) => void): () => void {
  return (ipc.on as unknown as Listen)('routines:event', (payload) => {
    const e = payload as RoutineEvent;
    if (e && typeof e === 'object' && typeof e.type === 'string') cb(e);
  });
}

/** Is a routine running right now (for the privacy strip)? Follows main's events; asks once on mount. */
export function useRoutineRunning(ipc: IpcClient): { id: string; name: string } | null {
  const [running, setRunning] = useState<{ id: string; name: string } | null>(null);
  useEffect(() => {
    let live = true;
    const refresh = () =>
      void listRoutines(ipc).then((res) => {
        if (live && res.ok) setRunning(res.running ? { id: res.running.id, name: res.running.name } : null);
      });
    refresh();
    const off = onRoutineEvent(ipc, (e) => {
      if (e.type === 'running') setRunning({ id: e.id, name: e.name });
      else if (e.type === 'result' || e.type === 'changed') refresh();
    });
    return () => {
      live = false;
      off();
    };
  }, [ipc]);
  return running;
}

// ── schedule helpers (shared by the page and the tool) ──────────────────────

export const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
export const DAY_NAMES = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'] as const;

/** A local "YYYY-MM-DDTHH:MM" (or ISO) → epoch ms, or null. */
export function parseLocalDateTime(text: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})$/.exec(text.trim());
  if (m) {
    const [y, mo, d, h, mi] = m.slice(1).map(Number);
    const at = new Date(y, mo - 1, d, h, mi);
    return at.getMonth() === mo - 1 && at.getDate() === d ? at.getTime() : null;
  }
  const at = Date.parse(text);
  return Number.isFinite(at) ? at : null;
}

/** "HH:MM" from a loose "8", "8:5", "08:05", "8am", "8:30 pm". */
export function normaliseTime(raw: string): string | null {
  const m = /^\s*(\d{1,2})(?::(\d{1,2}))?\s*(am|pm)?\s*$/i.exec(raw);
  if (!m) return null;
  let h = Number(m[1]);
  const mi = Number(m[2] ?? 0);
  const ap = m[3]?.toLowerCase();
  if (ap) {
    if (h < 1 || h > 12) return null;
    if (ap === 'pm' && h < 12) h += 12;
    if (ap === 'am' && h === 12) h = 0;
  }
  if (h > 23 || mi > 59) return null;
  return `${String(h).padStart(2, '0')}:${String(mi).padStart(2, '0')}`;
}
