import { useEffect, useSyncExternalStore } from 'react';
import type { IpcClient } from './ipc';

/**
 * What Jarvis does on its own and how the user keeps it in check (electron/main/ipc/proactive-handlers.js;
 * ported from the owner's Zoya repo):
 *   - timed quiet: "be quiet" / "chup thako" for a while (6 h by default, 24 h at most), ends by itself;
 *   - silenced kinds: a kind of suggestion turned down 3 times in a week stays quiet for 14 days;
 *   - automatic follow-ups: "how did the interview go?", asked once after the event.
 *
 * A small shared cache (read again every 30 s while something shows it, and right after every change)
 * lets the Awareness brain ask "may I speak?" without waiting for the main process.
 */

export interface QuietState {
  quiet: boolean;
  hush: { until: number; reason: string; leftMs: number } | null;
  quietHours: { on: boolean; start: string; end: string; now: boolean };
  /** One plain sentence: why Jarvis is (or is not) quiet, and until when. */
  text: string;
}

export interface Silenced {
  kind: string;
  until: number;
  count: number;
  expiresInDays: number;
}

export interface ProactiveState {
  quiet: QuietState | null;
  silenced: Silenced[];
  followUps: { enabled: boolean };
  /** How much longer than usual Awareness waits between two things said (0.5..3; 1 = as usual). */
  awarenessGap: number;
}

export type ProactiveResult<T> = ({ ok: true } & T) | { ok: false; code: string };

/** Fired on the window after any change made from this window. */
export const PROACTIVE_EVENT = 'jarvis-next:proactive-changed';
const POLL_MS = 30_000;

// The channels are new: until types/ipc.ts carries them, they are called through this untyped door.
type LooseInvoke = (channel: string, args?: unknown) => Promise<unknown>;
const call = (ipc: IpcClient, channel: string, args?: unknown) => (ipc.invoke as unknown as LooseInvoke)(channel, args);

const rec = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

function failure(raw: unknown): { ok: false; code: string } {
  const code = rec(raw).code;
  return { ok: false, code: typeof code === 'string' && code ? code : 'failed' };
}

function asQuiet(raw: unknown): QuietState | null {
  const r = rec(raw);
  if (typeof r.quiet !== 'boolean' || typeof r.text !== 'string') return null;
  const h = rec(r.hush);
  const q = rec(r.quietHours);
  const until = Number(h.until);
  return {
    quiet: r.quiet,
    hush: r.hush && Number.isFinite(until) ? { until, reason: typeof h.reason === 'string' ? h.reason : '', leftMs: Math.max(0, Number(h.leftMs) || 0) } : null,
    quietHours: { on: q.on === true, start: typeof q.start === 'string' ? q.start : '', end: typeof q.end === 'string' ? q.end : '', now: q.now === true },
    text: r.text,
  };
}

function asSilenced(raw: unknown): Silenced | null {
  const r = rec(raw);
  if (typeof r.kind !== 'string' || !Number.isFinite(Number(r.until))) return null;
  return { kind: r.kind, until: Number(r.until), count: Number(r.count) || 0, expiresInDays: Number(r.expiresInDays) || 0 };
}

function asState(raw: unknown): ProactiveState | null {
  const r = rec(raw);
  if (r.ok !== true) return null;
  return {
    quiet: asQuiet(r.quiet),
    silenced: (Array.isArray(r.silenced) ? r.silenced : []).map(asSilenced).filter((s): s is Silenced => s !== null),
    followUps: { enabled: rec(r.followUps).enabled !== false },
    awarenessGap: Math.max(0.5, Math.min(3, Number(rec(r.factors).awareness) || 1)),
  };
}

// ── shared cache ────────────────────────────────────────────────────────────

let cache: ProactiveState | null = null;
const listeners = new Set<() => void>();

function publish(next: ProactiveState | null): void {
  cache = next;
  listeners.forEach((fn) => fn());
}

/** The last state read (null before the first answer, or when the main process does not answer). */
export function proactiveSnapshot(): ProactiveState | null {
  return cache;
}

/** Test helper: forget what was read. */
export function resetProactive(): void {
  publish(null);
  lastNudgeSeen = null;
}

export async function refreshProactive(ipc: IpcClient): Promise<ProactiveState | null> {
  let next: ProactiveState | null = null;
  try {
    next = asState(await call(ipc, 'proactive:state'));
  } catch {
    next = null;
  }
  // A failed read keeps the last good answer rather than pretending nothing is quiet.
  if (next) publish(next);
  return next ?? cache;
}

function changed(): void {
  try {
    window.dispatchEvent(new CustomEvent(PROACTIVE_EVENT));
  } catch {
    /* no window */
  }
}

/** True while Jarvis should not speak up on its own: told to be quiet, or inside quiet hours. */
export function isQuietNow(now = Date.now()): boolean {
  const q = cache?.quiet;
  if (!q) return false; // not known: fail toward speaking, as the main process does
  if (q.hush && q.hush.until > now) return true;
  return q.quietHours.now;
}

/** Awareness's gap between two things said, times this (1 when not known). */
export function awarenessGapFactor(): number {
  return cache?.awarenessGap ?? 1;
}

/** Is this kind (or its broader family, 'awareness' for 'awareness:break') silenced right now? */
export function isSilenced(kind: string, now = Date.now()): boolean {
  const family = kind.includes(':') ? kind.slice(0, kind.indexOf(':')) : kind;
  return (cache?.silenced ?? []).some((s) => (s.kind === kind || s.kind === family) && s.until > now);
}

export function useProactive(ipc: IpcClient): ProactiveState | null {
  const state = useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    () => cache,
  );
  useEffect(() => {
    void refreshProactive(ipc);
    const timer = window.setInterval(() => void refreshProactive(ipc), POLL_MS);
    const again = () => void refreshProactive(ipc);
    window.addEventListener(PROACTIVE_EVENT, again);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener(PROACTIVE_EVENT, again);
    };
  }, [ipc]);
  return state;
}

// ── changes ─────────────────────────────────────────────────────────────────

export async function startQuiet(ipc: IpcClient, input: { hours?: number; reason?: string } = {}): Promise<ProactiveResult<{ quiet: QuietState | null }>> {
  const raw = await call(ipc, 'proactive:quiet', { ...(input.hours != null ? { hours: input.hours } : null), ...(input.reason ? { reason: input.reason.slice(0, 200) } : null) });
  if (rec(raw).ok !== true) return failure(raw);
  const quiet = asQuiet(rec(raw).quiet);
  if (cache) publish({ ...cache, quiet });
  changed();
  return { ok: true, quiet };
}

export async function endQuiet(ipc: IpcClient): Promise<ProactiveResult<{ quiet: QuietState | null }>> {
  const raw = await call(ipc, 'proactive:quiet', { off: true });
  if (rec(raw).ok !== true) return failure(raw);
  const quiet = asQuiet(rec(raw).quiet);
  if (cache) publish({ ...cache, quiet });
  changed();
  return { ok: true, quiet };
}

/** The user turned down a suggestion of this kind. */
export async function dismissKind(ipc: IpcClient, kind: string): Promise<ProactiveResult<{ suppressed: boolean; opened: boolean; until: number | null }>> {
  const raw = await call(ipc, 'proactive:dismiss', { kind });
  const r = rec(raw);
  if (r.ok !== true) return failure(raw);
  changed();
  return { ok: true, suppressed: r.suppressed === true, opened: r.opened === true, until: Number.isFinite(Number(r.until)) ? Number(r.until) : null };
}

export async function allowKind(ipc: IpcClient, kind: string): Promise<ProactiveResult<object>> {
  const raw = await call(ipc, 'proactive:allow', { kind });
  if (rec(raw).ok !== true) return failure(raw);
  if (cache) publish({ ...cache, silenced: cache.silenced.filter((s) => s.kind !== kind) });
  changed();
  return { ok: true };
}

export async function setFollowUps(ipc: IpcClient, enabled: boolean): Promise<ProactiveResult<{ enabled: boolean }>> {
  const raw = await call(ipc, 'proactive:follow-ups', { enabled });
  const r = rec(raw);
  if (r.ok !== true) return failure(raw);
  const on = rec(r.settings).enabled !== false;
  if (cache) publish({ ...cache, followUps: { enabled: on } });
  changed();
  return { ok: true, enabled: on };
}

// ── the last thing Jarvis brought up on its own (for "stop suggesting that") ──

let lastNudgeSeen: { kind: string; text: string; at: number } | null = null;
const LAST_NUDGE_MS = 30 * 60_000;

export function noteNudge(kind: string, text: string, at = Date.now()): void {
  lastNudgeSeen = { kind, text: text.slice(0, 200), at };
}

/** What Jarvis last brought up on its own in the past 30 minutes, or null. */
export function lastNudge(now = Date.now()): { kind: string; text: string; at: number } | null {
  return lastNudgeSeen && now - lastNudgeSeen.at < LAST_NUDGE_MS ? lastNudgeSeen : null;
}

// ── open follow-ups (the memory's own channels) ─────────────────────────────

export interface FollowUpItem {
  id: number;
  what: string;
  /** 'event': asks once how it went, after the event. 'time': brought up when it is due. */
  cue: 'event' | 'time';
  dueTs: number | null;
  /** For an event: when it happens ("2026-12-10T15:00"). */
  eventAt: string;
  asked: boolean;
}

export async function listFollowUps(ipc: IpcClient): Promise<ProactiveResult<{ items: FollowUpItem[] }>> {
  const raw = await call(ipc, 'memory:intentions', { status: 'open', limit: 100 });
  const r = rec(raw);
  if (r.ok !== true || !Array.isArray(r.items)) return failure(raw);
  const items = r.items
    .map((x): FollowUpItem | null => {
      const i = rec(x);
      const id = Number(i.id);
      if (!Number.isInteger(id) || typeof i.what !== 'string') return null;
      return {
        id,
        what: i.what,
        cue: i.cue_type === 'event' ? 'event' : 'time',
        dueTs: Number.isFinite(Number(i.due_ts)) && Number(i.due_ts) > 0 ? Number(i.due_ts) : null,
        eventAt: typeof i.cue_text === 'string' && i.cue_type === 'event' ? i.cue_text : '',
        asked: Number(i.surfaced_count) > 0,
      };
    })
    .filter((x): x is FollowUpItem => x !== null);
  return { ok: true, items };
}

/** Delete = the follow-up is dropped (kept in memory's history as dismissed, never brought up). */
export async function deleteFollowUp(ipc: IpcClient, id: number): Promise<ProactiveResult<object>> {
  const raw = await call(ipc, 'memory:intention-resolve', { id, status: 'dismissed' });
  return rec(raw).ok === true ? { ok: true } : failure(raw);
}
