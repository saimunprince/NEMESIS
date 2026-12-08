/**
 * Asking a provider whether a key works, and which models it offers (voice-beta:check-provider:
 * the engine lists the provider's models with the key, so one call answers both).
 *
 * The key itself is only ever passed on to the main process. Nothing here logs it, and the
 * provider's own error text is dropped (it can quote the request): the screen shows a fixed
 * line per kind of problem instead.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { IpcClient } from '../../services/ipc';
import { MODEL_NAME, tx } from './logic';

export interface ProviderModel {
  id: string;
  label: string;
  /** A short word from the engine about this model ("Fastest"), or ''. */
  note: string;
}

export type CheckResult = { ok: true; models: ProviderModel[] } | { ok: false; code: string };

/** What can be wrong with a key, in the words of the classic status badge. */
export type KeyIssue = 'needed' | 'rejected' | 'credits' | 'keyLimit' | 'quota' | 'busy' | 'blocked' | 'modelBlocked' | 'providerBusy' | 'region' | 'offline' | 'locked' | 'unknown';

const ISSUES: readonly [RegExp, KeyIssue][] = [
  [/(^|_)(key_missing|no_key)$/, 'needed'],
  [/(^|_)(key_invalid|invalid_key)$/, 'rejected'],
  [/(^|_)no_credits?$/, 'credits'],
  [/(^|_)key_limit$/, 'keyLimit'],
  [/(^|_)(daily_quota|quota)$/, 'quota'],
  [/(^|_)rate_limit$/, 'busy'],
  [/(^|_)forbidden$/, 'blocked'],
  [/(^|_)model_unavailable$/, 'modelBlocked'],
  [/(^|_)overloaded$/, 'providerBusy'],
  [/(^|_)region$/, 'region'],
  [/^network$/, 'offline'],
  [/^no_access$/, 'locked'],
];

/** An engine code ("gemini_key_invalid", "network") → the kind of problem. Anything else: unknown. */
export function issueFor(code: string): KeyIssue {
  const text = String(code || '').toLowerCase();
  return ISSUES.find(([pattern]) => pattern.test(text))?.[1] ?? 'unknown';
}

/** The short badge and the one-line explanation for a problem. */
export const issueBadge = (issue: KeyIssue): string => tx(`keys.badge.${issue}`);
export const issueHelp = (issue: KeyIssue): string => tx(`keys.help.${issue}`);

const short = (value: unknown, max: number) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '');

/** Keep only what the screen needs from the answer: model rows, or a code. Never a message. */
export function parseCheck(raw: unknown): CheckResult {
  const r = (raw && typeof raw === 'object' ? raw : {}) as { ok?: unknown; code?: unknown; models?: unknown };
  if (r.ok !== true) return { ok: false, code: short(r.code, 60) || 'failed' };
  const models: ProviderModel[] = [];
  for (const item of Array.isArray(r.models) ? r.models : []) {
    const row = (item && typeof item === 'object' ? item : {}) as { id?: unknown; label?: unknown; note?: unknown };
    const id = typeof row.id === 'string' ? row.id : '';
    if (!MODEL_NAME.test(id) || models.some((m) => m.id === id)) continue;
    models.push({ id, label: short(row.label, 80) || id, note: short(row.note, 40) });
  }
  return { ok: true, models };
}

type Invoke = (channel: string, arg: unknown) => Promise<unknown>;

// Answers for SAVED keys, per client, so the keys list and the model picker share one call.
const CACHE_MS = 5 * 60 * 1000;
const cache = new WeakMap<IpcClient, Map<string, { at: number; promise: Promise<CheckResult> }>>();

/**
 * Check one provider. With `key`: that typed key (never cached). Without: the saved key, and the
 * answer is reused for a few minutes (problems are not kept, so the next look asks again).
 */
export function checkProvider(ipc: IpcClient, provider: string, key?: string): Promise<CheckResult> {
  const ask = () => (ipc.invoke as unknown as Invoke)('voice-beta:check-provider', key ? { provider, key } : { provider }).then(parseCheck, () => ({ ok: false, code: 'failed' }) as CheckResult);
  if (key) return ask();
  let mine = cache.get(ipc);
  if (!mine) cache.set(ipc, (mine = new Map()));
  const hit = mine.get(provider);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.promise;
  const promise = ask();
  const table = mine;
  table.set(provider, { at: Date.now(), promise });
  void promise.then((result) => {
    if (!result.ok && table.get(provider)?.promise === promise) table.delete(provider);
  });
  return promise;
}

/** After a key is saved or removed: the old answer no longer counts. */
export function forgetProviderCheck(ipc: IpcClient, provider?: string): void {
  if (provider) cache.get(ipc)?.delete(provider);
  else cache.delete(ipc);
}

export type CheckState = { kind: 'idle' } | { kind: 'checking' } | { kind: 'done'; result: CheckResult };

/**
 * The check of a provider's SAVED key, run while `active` (the key is saved). `again()` asks
 * afresh. A newer question, or leaving the screen, drops an older answer.
 */
export function useSavedCheck(ipc: IpcClient, provider: string, active: boolean): { state: CheckState; again: () => void } {
  const [state, setState] = useState<CheckState>({ kind: 'idle' });
  const [turn, setTurn] = useState(0);
  const seq = useRef(0);

  useEffect(() => {
    const mine = ++seq.current;
    if (!active || !provider) {
      setState({ kind: 'idle' });
      return undefined;
    }
    setState({ kind: 'checking' });
    void checkProvider(ipc, provider).then((result) => {
      if (seq.current === mine) setState({ kind: 'done', result });
    });
    return () => {
      seq.current += 1;
    };
  }, [ipc, provider, active, turn]);

  const again = useCallback(() => {
    forgetProviderCheck(ipc, provider);
    setTurn((n) => n + 1);
  }, [ipc, provider]);

  return { state, again };
}

export const DRAFT_CHECK_DELAY_MS = 700;

/**
 * The check of a key being typed: waits until typing stops, then asks once. `key` is '' while
 * the text is not a plausible key. Every change, and leaving the screen, cancels what was pending.
 */
export function useDraftCheck(ipc: IpcClient, provider: string, key: string): CheckState {
  const [state, setState] = useState<CheckState>({ kind: 'idle' });
  const seq = useRef(0);

  useEffect(() => {
    const mine = ++seq.current;
    if (!key) {
      setState({ kind: 'idle' });
      return undefined;
    }
    setState({ kind: 'checking' });
    const timer = setTimeout(() => {
      void checkProvider(ipc, provider, key).then((result) => {
        if (seq.current === mine) setState({ kind: 'done', result });
      });
    }, DRAFT_CHECK_DELAY_MS);
    return () => {
      clearTimeout(timer);
      seq.current += 1;
    };
  }, [ipc, provider, key]);

  return state;
}
