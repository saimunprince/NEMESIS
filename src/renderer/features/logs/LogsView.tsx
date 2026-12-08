import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { cx, type CxKey } from '../chat/strings';
import type { IpcClient } from '../../services/ipc';
import { copyText } from '../../services/copyText';
import { LOG_LEVELS, MAX_LOGS, logTime, logs, logsAsText, type LogLevel, type LogStore } from '../../services/logs';
import '../../styles/chat-extras.css';

// Words come from features/chat/strings.ts until the shared tables carry these keys.
const s = (key: string, vars?: Record<string, string | number>) => cx(key as CxKey, vars);

type Filter = 'all' | LogLevel;

/**
 * This window's event log since it opened: time, level, text and the extra facts of each line.
 * Filter by level; Copy puts the lines shown on the clipboard. Lines are already free of keys,
 * tokens and of what was said (services/logs.ts).
 */
export function LogsView({ ipc, store = logs() }: { ipc: IpcClient; store?: LogStore }) {
  const entries = useSyncExternalStore(store.subscribe, store.entries, store.entries);
  const [filter, setFilter] = useState<Filter>('all');
  const [copied, setCopied] = useState<'' | 'yes' | 'no'>('');
  const timer = useRef<ReturnType<typeof setTimeout>>();
  useEffect(() => () => clearTimeout(timer.current), []);

  const shown = useMemo(() => (filter === 'all' ? entries : entries.filter((e) => e.level === filter)), [entries, filter]);

  const copy = async () => {
    const ok = await copyText(ipc, logsAsText(shown));
    setCopied(ok ? 'yes' : 'no');
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(''), 1800);
  };

  return (
    <div className="nx-status-tab nx-logs">
      <div className="nx-logs-bar">
        <h3 className="nx-micro nx-status-heading">{s('logs.title')}</h3>
        <label className="nx-logs-filter">
          <span className="nx-micro">{s('logs.level')}</span>
          <select className="nx-input" value={filter} onChange={(e) => setFilter(e.target.value as Filter)}>
            <option value="all">{s('logs.all')}</option>
            {LOG_LEVELS.map((level) => (
              <option key={level} value={level}>
                {s(`logs.lv.${level}`)}
              </option>
            ))}
          </select>
        </label>
        <button type="button" className="nx-btn nx-btn-small" onClick={() => void copy()} disabled={!shown.length} title={s('logs.copyHint')}>
          {copied === 'yes' ? s('copy.done') : s('copy.copy')}
        </button>
      </div>
      <p className="nx-set-hint">{s('logs.hint', { max: MAX_LOGS })}</p>
      {copied === 'no' && (
        <p className="nx-set-hint" data-kind="error" role="alert">
          {s('copy.failed')}
        </p>
      )}
      {!shown.length ? (
        <p className="nx-status-empty">{entries.length ? s('logs.noneAtLevel') : s('logs.empty')}</p>
      ) : (
        <ol className="nx-logs-list" aria-label={s('logs.title')}>
          {shown.map((e) => (
            <li key={e.id} className="nx-logs-row" data-level={e.level}>
              <time className="nx-logs-time" dateTime={new Date(e.at).toISOString()}>
                {logTime(e.at)}
              </time>
              <span className="nx-logs-level">{s(`logs.lv.${e.level}`)}</span>
              <span className="nx-logs-text">{e.text}</span>
              {e.meta && (
                <dl className="nx-logs-meta">
                  {Object.entries(e.meta).map(([name, value]) => (
                    <div key={name}>
                      <dt>{name}</dt>
                      <dd>{value}</dd>
                    </div>
                  ))}
                </dl>
              )}
            </li>
          ))}
        </ol>
      )}
      <p className="nx-micro nx-logs-foot" role="status">
        {shown.length === entries.length ? s('logs.count', { count: entries.length }) : s('logs.countOf', { shown: shown.length, count: entries.length })}
      </p>
    </div>
  );
}
