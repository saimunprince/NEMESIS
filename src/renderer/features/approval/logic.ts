import type { ApprovalAsk } from '../../types/ipc';

/**
 * "Ask before irreversible actions": the engine asks (voice-beta:approve), the user answers
 * Approve or Deny (voice-beta:approve-answer). No answer before the time runs out counts as Deny.
 */
export interface OpenAsk {
  id: string;
  summary: string;
  endsAt: number;
  /** The app's own questions (an email to send, an event to add): the whole thing, as it will go. */
  detail?: string;
}

export const DEFAULT_TIMEOUT_SECS = 90;
const MAX_TIMEOUT_SECS = 600;
const MAX_SUMMARY = 500;
const MAX_DETAIL = 4100;

/** A payload from main → an open question, or null when it is not one. */
export function readAsk(raw: ApprovalAsk | null | undefined, now: number): OpenAsk | null {
  if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || !raw.id) return null;
  const summary = typeof raw.summary === 'string' ? raw.summary.replace(/\s+/g, ' ').trim().slice(0, MAX_SUMMARY) : '';
  if (!summary) return null;
  const secs = Number(raw.timeoutSecs);
  const timeout = Number.isFinite(secs) && secs > 0 ? Math.min(Math.floor(secs), MAX_TIMEOUT_SECS) : DEFAULT_TIMEOUT_SECS;
  const rawDetail = (raw as ApprovalAsk & { detail?: unknown }).detail;
  const detail = typeof rawDetail === 'string' ? rawDetail.trim().slice(0, MAX_DETAIL) : '';
  return { id: raw.id, summary, endsAt: now + timeout * 1000, ...(detail ? { detail } : null) };
}

/** Add (or replace, same id) a question; newest last. */
export function addAsk(list: OpenAsk[], ask: OpenAsk): OpenAsk[] {
  return [...list.filter((a) => a.id !== ask.id), ask];
}

/** Drop one question, or all of them (id null / undefined). */
export function dropAsk(list: OpenAsk[], id: string | null | undefined): OpenAsk[] {
  if (id === null || id === undefined) return [];
  return list.filter((a) => a.id !== id);
}

export function secondsLeft(ask: OpenAsk, now: number): number {
  return Math.max(0, Math.ceil((ask.endsAt - now) / 1000));
}

/** The questions whose time is up: each is answered Deny. */
export function expired(list: OpenAsk[], now: number): OpenAsk[] {
  return list.filter((a) => secondsLeft(a, now) <= 0);
}
