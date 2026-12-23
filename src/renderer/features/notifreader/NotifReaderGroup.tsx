import { dateLocale, formatNumber } from '../../i18n';
import { useCallback, useEffect, useState } from 'react';
import type { IpcClient } from '../../services/ipc';
import { notifApps, notifStatus, notifSummary, onNotifEvent, setNotifReader, type NotifApp, type NotifMode, type NotifStatus, type NotifSummary } from '../../services/notifReader';
import { SaveStatus, Segmented, Toggle, useSaveState } from '../settings/ui';
import { nrError, nrText, type NrKey } from './strings';
import '../../styles/notifreader.css';

/**
 * Settings → Notifications → Windows notifications (B10): the opt-in switch (off by default), the
 * app filter, a local "what did I miss" view, and how it reads. Everything shown is main's real
 * state (electron/services/notification-reader.js); the summary shown here is never sent anywhere.
 */
export function NotifReaderGroup({ ipc }: { ipc: IpcClient }) {
  const [st, setSt] = useState<NotifStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [apps, setApps] = useState<NotifApp[] | null>(null);
  const [summary, setSummary] = useState<NotifSummary | null>(null);
  const act = useSaveState();

  const load = useCallback(async () => {
    const res = await notifStatus(ipc);
    if (res.ok) {
      setSt(res);
      setError(null);
    } else setError(nrError(res));
  }, [ipc]);

  useEffect(() => {
    void load();
    return onNotifEvent(ipc, (e) => {
      if (e.type === 'changed') void load();
    });
  }, [ipc, load]);

  const change = async (c: { enabled?: boolean; mode?: NotifMode; apps?: string[] }) => {
    act.saving();
    const res = await setNotifReader(ipc, c);
    if (res.ok) {
      setSt(res);
      act.saved(nrText('nr.saved'));
      if (c.enabled === false) {
        setApps(null);
        setSummary(null);
      }
    } else act.failed(nrError(res));
  };

  const loadApps = async () => {
    act.reset();
    const res = await notifApps(ipc);
    if (res.ok) setApps(res.apps);
    else act.failed(nrError(res));
  };

  const show = async () => {
    act.reset();
    const res = await notifSummary(ipc, { max: 30 });
    if (res.ok) setSummary(res);
    else {
      setSummary(null);
      act.failed(nrError(res));
    }
  };

  if (!st) return error ? <p className="nx-set-hint nx-nr-error">{error}</p> : null;
  const unavailable = st.available !== 'ok';
  // Linux: main watches notifications as they arrive instead of reading a list, so the words differ.
  const word = (key: 'title' | 'toggle' | 'toggleHint' | 'how1' | 'how2') => nrText((st.method === 'live' ? `nr.live.${key}` : `nr.${key}`) as NrKey);
  const flip = (id: string) => void change({ apps: st.apps.includes(id) ? st.apps.filter((a) => a !== id) : [...st.apps, id] });
  const when = (ms: number) => new Date(ms).toLocaleString(dateLocale(), { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

  return (
    <div className="nx-set-group nx-nr-group">
      <h4 className="nx-micro nx-set-group-title">{word('title')}</h4>
      {st.locked && <p className="nx-set-empty">{nrText('nr.locked')}</p>}
      <Toggle label={word('toggle')} checked={st.enabled} disabled={st.locked || act.busy || (unavailable && !st.enabled)} onChange={(on) => void change({ enabled: on })} hint={word('toggleHint')} />
      {unavailable && (
        <p className="nx-set-hint nx-nr-warn" role="note">
          {nrError({ code: st.available })}
        </p>
      )}
      {st.enabled && st.lastError && (
        <p className="nx-set-hint nx-nr-warn" role="note">
          {nrError({ code: st.lastError })}
        </p>
      )}
      {st.enabled && !st.locked && !unavailable && (
        <>
          <Segmented<NotifMode>
            label={nrText('nr.filter')}
            value={st.mode}
            disabled={act.busy}
            choices={(['all', 'only', 'except'] as const).map((m) => ({ value: m, label: nrText(`nr.mode.${m}` as NrKey) }))}
            onChange={(m) => void change({ mode: m })}
          />
          {st.mode !== 'all' &&
            (apps === null ? (
              <div className="nx-set-actions">
                <button type="button" className="nx-btn" onClick={() => void loadApps()} disabled={act.busy}>
                  {nrText('nr.apps.load')}
                </button>
              </div>
            ) : apps.length === 0 ? (
              <p className="nx-set-empty">{nrText('nr.apps.none')}</p>
            ) : (
              <fieldset className="nx-nr-apps">
                <legend className="nx-set-hint">{nrText('nr.apps.hint')}</legend>
                {apps.map((a) => (
                  <label key={a.id} className="nx-nr-app">
                    <input type="checkbox" checked={st.apps.includes(a.id)} onChange={() => flip(a.id)} disabled={act.busy} />
                    <span>{a.name}</span>
                    <span className="nx-nr-count">{nrText('nr.apps.count', { n: a.count })}</span>
                  </label>
                ))}
              </fieldset>
            ))}
          <div className="nx-set-actions">
            <button type="button" className="nx-btn nx-btn-primary" onClick={() => void show()} disabled={act.busy}>
              {nrText('nr.show')}
            </button>
          </div>
        </>
      )}
      <SaveStatus state={act.state} />
      {summary && (
        <div className="nx-nr-summary" aria-live="polite">
          <p className="nx-set-hint">{summary.total ? nrText('nr.since', { time: when(summary.since), count: summary.total }) : nrText('nr.empty', { time: when(summary.since) })}</p>
          {summary.byApp.length > 0 && (
            <ul className="nx-nr-byapp">
              {summary.byApp.map((g) => (
                <li key={g.appId}>
                  <span>{g.app}</span> <span className="nx-nr-count">{formatNumber(g.count)}</span>
                </li>
              ))}
            </ul>
          )}
          {summary.items.length > 0 && (
            <ul className="nx-nr-items">
              {summary.items.map((it, i) => (
                <li key={`${it.appId}-${it.at}-${i}`} className="nx-nr-item">
                  <span className="nx-nr-meta">
                    {it.app} · {new Date(it.at).toLocaleTimeString(dateLocale(), { hour: '2-digit', minute: '2-digit' })}
                  </span>
                  <span className="nx-nr-title">{it.title}</span>
                  {it.text && <span className="nx-nr-text">{it.text}</span>}
                </li>
              ))}
            </ul>
          )}
          {summary.hidden > 0 && <p className="nx-set-hint">{nrText('nr.hidden', { n: summary.hidden })}</p>}
          <p className="nx-set-hint">{nrText('nr.local')}</p>
        </div>
      )}
      <details className="nx-nr-how">
        <summary>{nrText('nr.how')}</summary>
        <p className="nx-set-hint">{word('how1')}</p>
        <p className="nx-set-hint">{word('how2')}</p>
      </details>
    </div>
  );
}
