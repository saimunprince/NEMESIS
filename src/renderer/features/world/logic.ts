import type { MemoryStatusResult, WorldFeed } from '../../types/ipc';
import { language, t } from '../../i18n';

export type FeedView = { kind: 'loading' } | { kind: 'ready'; feed: WorldFeed } | { kind: 'error'; text: string };

/**
 * A world-feed answer → what the headlines column shows. A failed refresh keeps the list already on
 * screen (marked out of date) instead of replacing it with an error.
 */
export function feedView(res: unknown, current: FeedView): FeedView {
  const r = res as Partial<WorldFeed> & { ok?: boolean; error?: string; message?: string };
  if (r && r.ok === true && Array.isArray(r.items)) {
    const items = r.items.filter((it) => it && typeof it.url === 'string' && /^https:\/\//i.test(it.url) && typeof it.title === 'string' && it.title.trim());
    return { kind: 'ready', feed: { ok: true, items, fetchedAt: typeof r.fetchedAt === 'number' ? r.fetchedAt : null, stale: Boolean(r.stale), refreshing: Boolean(r.refreshing), attribution: r.attribution, attributionUrl: r.attributionUrl, error: r.error } };
  }
  if (current.kind === 'ready') return { kind: 'ready', feed: { ...current.feed, stale: true, refreshing: false } };
  const why = (r && (r.error || r.message)) || '';
  if (rateLimited(why)) return { kind: 'error', text: t('world.rateLimitedEmpty') };
  return { kind: 'error', text: why ? t('world.feedErrorWhy', { why: String(why).slice(0, 160) }) : t('world.feedError') };
}

/** The free news source (GDELT) said "too many requests" (429): main's code 'rate-limited', or the raw text. */
export function rateLimited(error: unknown): boolean {
  return typeof error === 'string' && (error === 'rate-limited' || /\b429\b|rate.?limit/i.test(error));
}

/** True when Jarvis knows nothing about the user yet (memory off, or no memories). null = unknown. */
export function profileIsEmpty(status: MemoryStatusResult | unknown): boolean | null {
  const s = status as { ok?: boolean; enabled?: boolean; stats?: { memories?: number } };
  if (!s || typeof s !== 'object') return null;
  if (s.ok === true && s.enabled === true && s.stats && typeof s.stats.memories === 'number') return s.stats.memories === 0;
  if (s.enabled === false) return true;
  return null;
}

const rtfFor = () => new Intl.RelativeTimeFormat(language() === 'bn' ? 'bn' : 'en', { numeric: 'auto' });

/** "5 minutes ago", "yesterday"… */
export function relativeTime(at: number, now: number): string {
  const diff = Math.round((at - now) / 1000);
  const abs = Math.abs(diff);
  if (abs < 45) return t('world.justNow');
  const rtf = rtfFor();
  if (abs < 3600) return rtf.format(Math.round(diff / 60), 'minute');
  if (abs < 86_400) return rtf.format(Math.round(diff / 3600), 'hour');
  return rtf.format(Math.round(diff / 86_400), 'day');
}
