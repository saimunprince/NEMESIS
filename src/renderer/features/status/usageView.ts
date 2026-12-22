import { t, type MessageKey } from '../../i18n';
import type { UsageBucket, UsageTotals } from '../../types/ipc';
import { clip, count, money } from './logic';

/**
 * Plan I4: how the Status page words the usage log's figures (engine usage.py `totals`).
 *
 * A cost the provider reported and an estimate from list prices are never added together and never
 * look alike: an estimate always says "about" and "estimate". No figure at all reads "not known",
 * never "$0".
 */

const finite = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);

/** The cost of one bucket, in words. */
export function costText(bucket: UsageBucket | null | undefined): string {
  const reported = finite(bucket?.cost_usd);
  const estimate = finite(bucket?.est_cost_usd);
  if (reported !== null && estimate !== null) return t('status.costBoth', { cost: money(reported), est: money(estimate) });
  if (reported !== null) return money(reported);
  if (estimate !== null) return t('status.costEstimate', { est: money(estimate) });
  return t('status.costUnknown');
}

const KIND_KEYS: Record<string, MessageKey> = {
  voice_turn: 'status.kind.voice_turn',
  work: 'status.kind.work',
  background_task: 'status.kind.background_task',
  research: 'status.kind.research',
  summary: 'status.kind.summary',
  brief: 'status.kind.brief',
  reflection: 'status.kind.reflection',
  visual: 'status.kind.visual',
  translation: 'status.kind.translation',
  memory_digest: 'status.kind.memory_digest',
  recall_rephrase: 'status.kind.recall_rephrase',
};

/** The name of a kind of work; an unknown one is shown under "Other". */
export function kindLabel(kind: string): string {
  const key = KIND_KEYS[kind];
  return key ? t(key) : t('status.kind.other');
}

export interface UsageRow {
  key: string;
  name: string;
  line: string;
}

function rowLine(name: string, bucket: UsageBucket): string {
  return t('status.usageLine', {
    name,
    calls: count(bucket.calls),
    tin: count(bucket.input_tokens),
    tout: count(bucket.output_tokens),
    cached: count(bucket.cache_read_tokens ?? 0),
    cost: costText(bucket),
  });
}

function rows<T extends UsageBucket>(group: Record<string, T> | undefined, name: (key: string, bucket: T) => string, limit: number): UsageRow[] {
  return Object.entries(group ?? {})
    .filter(([, bucket]) => bucket && typeof bucket === 'object')
    .sort((a, b) => (Number(b[1].calls) || 0) - (Number(a[1].calls) || 0) || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([key, bucket]) => {
      const label = name(key, bucket);
      return { key, name: label, line: rowLine(label, bucket) };
    });
}

/** Per model, most calls first. The name is "provider · model". */
export function modelRows(totals: UsageTotals | null | undefined, limit = 12): UsageRow[] {
  return rows(totals?.by_model, (key, bucket) => {
    const provider = clip(String(bucket.provider || key.split(':')[0] || ''), 24);
    const model = clip(String(bucket.model || key.split(':').slice(1).join(':') || ''), 60);
    return model ? `${provider} · ${model}` : provider;
  }, limit);
}

/** Per kind of work, most calls first. */
export function kindRows(totals: UsageTotals | null | undefined, limit = 12): UsageRow[] {
  return rows(totals?.by_kind, (key) => kindLabel(key), limit);
}

/** Per provider, most calls first. */
export function providerUsageRows(totals: UsageTotals | null | undefined, limit = 8): UsageRow[] {
  return rows(totals?.by_provider, (key) => clip(key, 40), limit);
}

/** Which brain answered the last conversation turn, or '' when the log has none. */
export function lastTurnLine(totals: UsageTotals | null | undefined, when: (ts: number) => string): string {
  const last = totals?.last_turn;
  if (!last || typeof last !== 'object' || !last.provider) return '';
  const brain = last.model ? `${clip(String(last.provider), 24)} · ${clip(String(last.model), 60)}` : clip(String(last.provider), 24);
  const rung = finite(last.rung);
  const place = rung === null ? '' : rung === 0 ? t('status.lastTurn.main') : t('status.lastTurn.spare', { n: count(rung) });
  const at = finite(last.ts);
  return [
    t(last.ok === false ? 'status.lastTurn.failed' : 'status.lastTurn', { brain }),
    place,
    at !== null ? when(at) : '',
  ].filter(Boolean).join(' · ');
}

/** The notes under the totals: what the estimate is, and how many calls have no figure. */
export function costNotes(totals: UsageTotals | null | undefined): string[] {
  const notes: string[] = [];
  if (finite(totals?.est_cost_usd) !== null) {
    notes.push(t('status.estimateNote', { date: clip(String(totals?.prices_as_of || ''), 10) || t('status.costUnknown') }));
  }
  const unpriced = finite(totals?.unpriced_calls);
  if (unpriced !== null && unpriced > 0) notes.push(unpriced === 1 ? t('status.unpricedOne') : t('status.unpriced', { n: count(unpriced) }));
  return notes;
}
