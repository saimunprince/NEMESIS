import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { t } from '../../i18n';
import type { IpcClient } from '../../services/ipc';
import { copyText } from '../../services/copyText';
import { logTime } from '../../services/logs';
import { MAX_CONSOLE, consoleAsText, consoleLog, filterLines, type ConsoleFilter, type ConsoleStore } from '../../services/consoleLog';
import { useConsoleFeeds } from './useConsoleFeeds';
import '../../styles/console.css';

const FILTERS: readonly ConsoleFilter[] = ['all', 'tools', 'errors'];
const FILTER_LABEL = { all: 'console.fAll', tools: 'console.fTools', errors: 'console.fErrors' } as const;
const LEVEL_LABEL = { info: 'console.lvInfo', ok: 'console.lvOk', warn: 'console.lvWarn', error: 'console.lvError' } as const;
/** Within this many pixels of the bottom counts as "at the newest line". */
const BOTTOM_PX = 24;

/**
 * The side panel's Console: what Jarvis is doing, live (services/consoleLog.ts). Monospace lines
 * with the time and a level colour; a filter (All / Tools / Errors); it follows the newest line
 * until the user scrolls up, and a button brings it back. Clear empties it, Copy puts the lines
 * shown on the clipboard. It draws only while its tab is open; the feeds keep running.
 */
export function ConsolePanel({ ipc, active, store = consoleLog() }: { ipc: IpcClient; active: boolean; store?: ConsoleStore }) {
  const lines = useSyncExternalStore(store.subscribe, store.entries, store.entries);
  const [filter, setFilter] = useState<ConsoleFilter>('all');
  const [follow, setFollow] = useState(true);
  const [copied, setCopied] = useState<'' | 'yes' | 'no'>('');
  const listRef = useRef<HTMLOListElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  useEffect(() => () => clearTimeout(timer.current), []);
  useConsoleFeeds(ipc, store, active);

  const shown = useMemo(() => filterLines(lines, filter), [lines, filter]);

  useLayoutEffect(() => {
    const el = listRef.current;
    if (el && follow && active) el.scrollTop = el.scrollHeight;
  }, [shown, follow, active]);

  const onScroll = () => {
    const el = listRef.current;
    if (!el) return;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight <= BOTTOM_PX;
    if (atBottom !== follow) setFollow(atBottom);
  };

  const copy = async () => {
    const ok = await copyText(ipc, consoleAsText(shown));
    setCopied(ok ? 'yes' : 'no');
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(''), 1800);
  };

  // Off screen, the lines are kept in the store but not drawn (no work while another tab is open).
  if (!active) return null;

  return (
    <section className="nx-console" aria-label={t('console.title')}>
      <div className="nx-console-bar">
        <div className="nx-console-filters" role="group" aria-label={t('console.filter')}>
          {FILTERS.map((id) => (
            <button key={id} type="button" className="nx-console-filter" aria-pressed={filter === id} onClick={() => setFilter(id)}>
              {t(FILTER_LABEL[id])}
            </button>
          ))}
        </div>
        <button type="button" className="nx-btn nx-btn-small" onClick={() => store.clear()} disabled={!lines.length} title={!lines.length ? t('why.nothingHere') : undefined}>
          {t('console.clear')}
        </button>
        <button type="button" className="nx-btn nx-btn-small" onClick={() => void copy()} disabled={!shown.length} title={t('console.copyHint')}>
          {copied === 'yes' ? t('console.copied') : t('console.copy')}
        </button>
      </div>
      {copied === 'no' && (
        <p className="nx-console-note" data-kind="error" role="alert">
          {t('console.copyFailed')}
        </p>
      )}
      <ol ref={listRef} className="nx-console-list" aria-label={t('console.title')} aria-live="polite" aria-relevant="additions" tabIndex={0} onScroll={onScroll}>
        {!shown.length && <li className="nx-console-empty">{lines.length ? t('console.noneHere') : t('console.empty')}</li>}
        {shown.map((l) => (
          <li key={l.id} className="nx-console-line" data-level={l.level} data-kind={l.kind}>
            <time className="nx-console-time" dateTime={new Date(l.at).toISOString()}>
              {logTime(l.at)}
            </time>
            <span className="nx-console-level" title={t(LEVEL_LABEL[l.level])}>
              {t(LEVEL_LABEL[l.level])}
            </span>
            <span className="nx-console-text">{l.text}</span>
            {l.args && (
              <span className="nx-console-args">
                <span aria-hidden="true">$ </span>
                {l.args}
              </span>
            )}
            {l.detail && (
              <span className="nx-console-detail" data-excerpt={l.excerpt ? 'true' : undefined}>
                {l.excerpt && <span className="nx-console-tag">{t('console.excerpt')}</span>}
                {l.excerpt ? `“${l.detail}”` : l.detail}
              </span>
            )}
          </li>
        ))}
      </ol>
      <div className="nx-console-foot">
        <span className="nx-micro" role="status">
          {shown.length === lines.length ? t('console.count', { count: lines.length }) : t('console.countOf', { shown: shown.length, count: lines.length })}
          {' · '}
          {t('console.kept', { max: MAX_CONSOLE })}
        </span>
        {!follow && (
          <button
            type="button"
            className="nx-btn nx-btn-small nx-console-latest"
            onClick={() => {
              setFollow(true);
              const el = listRef.current;
              if (el) el.scrollTop = el.scrollHeight;
            }}
          >
            {t('console.latest')}
          </button>
        )}
      </div>
      <p className="nx-console-note">{t('console.privacy')}</p>
    </section>
  );
}
