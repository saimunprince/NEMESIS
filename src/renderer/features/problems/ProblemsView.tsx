import { useEffect, useMemo, useRef, useState } from 'react';
import { Select } from '../../components/Select';
import type { IpcClient } from '../../services/ipc';
import { copyText } from '../../services/copyText';
import type { ProblemItem, ProblemKind, ProblemSummary } from '../../types/ipc';
import { px } from './strings';
import { t } from '../../i18n';
import '../../styles/problems.css';

const KINDS: readonly ProblemKind[] = ['error', 'failed', 'unmet', 'warning'];
type Range = 'day' | 'week' | 'all';
const RANGE_MS: Record<Range, number> = { day: 24 * 3600_000, week: 7 * 24 * 3600_000, all: 0 };

/** Local midnight of the day `ms` falls in ("Hide older than today"). */
export function startOfDay(ms: number): number {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

function when(at: number): string {
  const d = new Date(at);
  const today = new Date();
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return d.toDateString() === today.toDateString() ? time : `${d.toLocaleDateString([], { day: 'numeric', month: 'short' })} ${time}`;
}

/**
 * Status → Problems: every error, failed step, warning and request Jarvis could not do, kept across
 * restarts (electron/services/problems.js). Copy or download the report for a coding agent.
 */
export function ProblemsView({ ipc, now = () => Date.now() }: { ipc: IpcClient; now?: () => number }) {
  const [items, setItems] = useState<ProblemItem[] | null>(null);
  const [summary, setSummary] = useState<ProblemSummary>({ error: 0, failed: 0, unmet: 0, warning: 0 });
  const [failed, setFailed] = useState(false);
  const [range, setRange] = useState<Range>('week');
  // On by default: old errors from earlier days (usually already fixed) do not keep the list busy.
  const [todayOnly, setTodayOnly] = useState(true);
  const [kind, setKind] = useState<'all' | ProblemKind>('all');
  const [note, setNote] = useState<{ text: string; bad?: boolean } | null>(null);
  const [asking, setAsking] = useState(false);
  const [open, setOpen] = useState<number | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  useEffect(() => () => clearTimeout(timer.current), []);

  const since = () => {
    const byRange = RANGE_MS[range] ? now() - RANGE_MS[range] : 0;
    return todayOnly ? Math.max(byRange, startOfDay(now())) : byRange;
  };

  const load = async () => {
    const res = await ipc.invoke('problems:list', { since: since() }).catch(() => null);
    if (!res || res.ok !== true) {
      setFailed(true);
      return;
    }
    setFailed(false);
    setItems([...res.items].sort((a, b) => b.lastAt - a.lastAt));
    setSummary(res.summary);
  };
  useEffect(() => {
    void load();
    const poll = setInterval(() => void load(), 5000);
    return () => clearInterval(poll);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [range, todayOnly]);

  const shown = useMemo(() => (items ?? []).filter((p) => kind === 'all' || p.kind === kind), [items, kind]);

  const flash = (text: string, bad = false) => {
    setNote({ text, bad });
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setNote(null), 4000);
  };

  const copy = async () => {
    const res = await ipc.invoke('problems:report', { since: since(), kinds: kind === 'all' ? [...KINDS] : [kind] }).catch(() => null);
    const ok = Boolean(res && res.ok === true && (await copyText(ipc, res.text)));
    flash(ok ? px('pr.copied') : px('pr.copyFailed'), !ok);
  };
  const save = async () => {
    const res = await ipc.invoke('problems:save', { since: since() }).catch(() => null);
    if (res && res.ok === true) flash(px('pr.saved', { path: res.path }));
    else if (!(res && 'code' in res && res.code === 'cancelled')) flash(px('pr.saveFailed'), true);
  };
  // "Mark as fixed": only this entry leaves the list; nothing else changes.
  const resolve = async (id: number) => {
    const res = await ipc.invoke('problems:resolve', { id }).catch(() => null);
    if (!res || res.ok !== true) flash(px('pr.resolveFailed'), true);
    await load();
  };
  const clear = async () => {
    setAsking(false);
    const res = await ipc.invoke('problems:clear').catch(() => null);
    // The list is read again either way; a Clear that did nothing is said, not left looking like a success.
    if (!res || res.ok !== true) flash(px('pr.clearFailed'), true);
    await load();
  };

  const total = summary.error + summary.failed + summary.unmet + summary.warning;

  return (
    <div className="nx-status-tab nx-problems">
      <div className="nx-logs-bar">
        <h3 className="nx-micro nx-status-heading">{px('pr.title')}</h3>
        <label className="nx-logs-filter">
          <span className="nx-micro">{px('pr.range')}</span>
          <Select value={range} onChange={(v) => setRange(v as Range)} options={(['day', 'week', 'all'] as Range[]).map((r) => ({ value: r, label: px(`pr.r.${r}`) }))} />
        </label>
        <label className="nx-logs-filter">
          <span className="nx-micro">{px('pr.kind')}</span>
          <Select value={kind} onChange={(v) => setKind(v as 'all' | ProblemKind)} options={[{ value: 'all', label: px('pr.k.all') }, ...KINDS.map((k) => ({ value: k as string, label: px(`pr.k.${k}`) }))]} />
        </label>
        <label className="nx-logs-filter nx-problems-today">
          <input type="checkbox" checked={todayOnly} onChange={(e) => setTodayOnly(e.target.checked)} />
          <span className="nx-micro">{px('pr.todayOnly')}</span>
        </label>
      </div>
      <p className="nx-set-hint">{px('pr.hint')}</p>
      <div className="nx-problems-actions">
        <button type="button" className="nx-btn nx-btn-small nx-btn-primary" onClick={() => void copy()}>
          {px('pr.copy')}
        </button>
        <button type="button" className="nx-btn nx-btn-small" onClick={() => void save()}>
          {px('pr.save')}
        </button>
        {!asking ? (
          <button type="button" className="nx-btn nx-btn-small" onClick={() => setAsking(true)} disabled={!items?.length} title={items?.length ? undefined : t('why.nothingToClear')}>
            {px('pr.clear')}
          </button>
        ) : (
          <span className="nx-problems-ask" role="group" aria-label={px('pr.clearAsk')}>
            <span>{px('pr.clearAsk')}</span>
            <button type="button" className="nx-btn nx-btn-small nx-btn-danger" onClick={() => void clear()}>
              {px('pr.clearYes')}
            </button>
            <button type="button" className="nx-btn nx-btn-small" onClick={() => setAsking(false)}>
              {px('pr.cancel')}
            </button>
          </span>
        )}
      </div>
      {note && (
        <p className="nx-set-hint" data-kind={note.bad ? 'error' : undefined} role={note.bad ? 'alert' : 'status'}>
          {note.text}
        </p>
      )}
      <p className="nx-micro nx-problems-counts" data-good={total === 0 ? 'true' : undefined}>
        {total === 0 ? px('pr.allGood') : px('pr.counts', summary)}
      </p>
      {failed ? (
        <p className="nx-status-empty" role="alert">
          {px('pr.loadFailed')}
        </p>
      ) : items === null ? null : !shown.length ? (
        <p className="nx-status-empty">{items.length ? px('pr.noneHere') : px('pr.allGood')}</p>
      ) : (
        <ol className="nx-problems-list" aria-label={px('pr.title')}>
          {shown.map((p) => {
            const expanded = open === p.id;
            const more = Boolean(p.detail || p.asks.length || p.fix);
            return (
              <li key={p.id} className="nx-problems-row" data-kind={p.kind}>
                <div className="nx-problems-head">
                  <span className="nx-problems-kind">{px(`pr.one.${p.kind}`)}</span>
                  <span className="nx-problems-source">{p.source}</span>
                  <span className="nx-problems-title">{p.title}</span>
                  {p.count > 1 && <span className="nx-problems-count">{px('pr.times', { n: p.count })}</span>}
                  <time className="nx-problems-time" dateTime={new Date(p.lastAt).toISOString()}>
                    {px('pr.last', { when: when(p.lastAt) })}
                  </time>
                  {more && (
                    <button type="button" className="nx-btn nx-btn-small nx-problems-more" aria-expanded={expanded} onClick={() => setOpen(expanded ? null : p.id)}>
                      {px('pr.details')}
                    </button>
                  )}
                  <button type="button" className="nx-btn nx-btn-small nx-problems-resolve" title={px('pr.resolveHint', { title: p.title })} aria-label={px('pr.resolveHint', { title: p.title })} onClick={() => void resolve(p.id)}>
                    {px('pr.resolve')}
                  </button>
                </div>
                <p className="nx-problems-cause">
                  <span className="nx-micro">{px('pr.where')}</span> {p.where || p.source}
                  {p.why && (
                    <>
                      {' · '}
                      <span className="nx-micro">{px('pr.why')}</span> {p.why}
                    </>
                  )}
                </p>
                {expanded && (
                  <div className="nx-problems-body">
                    {p.fix && (
                      <p className="nx-problems-fix">
                        <span className="nx-micro">{px('pr.fix')}</span> {p.fix}
                      </p>
                    )}
                    {p.asks.map((a, i) => (
                      <p key={i} className="nx-problems-asked">
                        <span className="nx-micro">{px('pr.asked')}</span> “{a}”
                      </p>
                    ))}
                    {p.detail && <pre className="nx-problems-detail">{p.detail}</pre>}
                  </div>
                )}
              </li>
            );
          })}
        </ol>
      )}
      <p className="nx-set-hint nx-problems-private">{px('pr.private')}</p>
    </div>
  );
}
