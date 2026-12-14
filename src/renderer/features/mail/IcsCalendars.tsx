import { dateLocale } from '../../i18n';
import { useCallback, useEffect, useState } from 'react';
import type { IpcClient } from '../../services/ipc';
import { icsAddFile, icsAddLink, icsList, icsRefresh, icsRemove, type IcsList, type IcsSource, type MailFail } from '../../services/mailCalendar';
import { SaveStatus, useSaveState } from '../settings/ui';
import { icsError, icsText } from './icsStrings';
import '../../styles/ics.css';

/**
 * Settings → Mail & calendar → Calendar links (.ics) (B3): read-only calendars from a private link
 * or an .ics file. Main reads them (electron/services/mail-calendar/ics-sources.js); this page only
 * ever sees each link's site name, never the link itself. The file is picked in main's own dialog.
 */
export function IcsCalendars({ ipc, onChange }: { ipc: IpcClient; onChange?: () => void }) {
  const [list, setList] = useState<IcsList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [link, setLink] = useState('');
  const act = useSaveState();

  const load = useCallback(async () => {
    const res = await icsList(ipc);
    if (res.ok) {
      setList(res);
      setError(null);
    } else setError(icsError(res));
  }, [ipc]);

  useEffect(() => {
    void load();
  }, [load]);

  const after = (res: IcsList | MailFail, note: string) => {
    if (res.ok) {
      setList(res);
      setError(null);
      act.saved(note);
      onChange?.();
      return true;
    }
    act.failed(icsError(res));
    return false;
  };

  const addLink = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!link.trim()) return;
    act.saving();
    if (after(await icsAddLink(ipc, link.trim(), name.trim() || undefined), icsText('ics.added'))) {
      setLink('');
      setName('');
    }
  };

  const addFile = async () => {
    act.saving();
    const res = await icsAddFile(ipc, name.trim() || undefined);
    if (!res.ok && res.code === 'cancelled') {
      act.reset();
      return;
    }
    if (after(res, icsText('ics.added'))) setName('');
  };

  const remove = async (s: IcsSource) => {
    act.saving();
    after(await icsRemove(ipc, s.id), icsText('ics.removed'));
  };

  const refresh = async (s?: IcsSource) => {
    act.saving();
    after(await icsRefresh(ipc, s?.id), icsText('ics.refreshed'));
  };

  const full = Boolean(list && list.sources.length >= list.max);

  return (
    <div className="nx-set-group nx-ics-group">
      <h4 className="nx-micro nx-set-group-title">{icsText('ics.title')}</h4>
      <p className="nx-set-hint">{icsText('ics.hint')}</p>
      {error && !list && (
        <p className="nx-set-hint nx-ics-error" role="alert">
          {error}
        </p>
      )}
      {list && (
        <>
          {list.sources.length === 0 ? (
            <p className="nx-set-empty">{icsText('ics.none')}</p>
          ) : (
            <ul className="nx-ics-list">
              {list.sources.map((s) => (
                <SourceRow key={s.id} source={s} busy={act.busy} onRefresh={() => void refresh(s)} onRemove={() => void remove(s)} />
              ))}
            </ul>
          )}
          {full ? (
            <p className="nx-set-hint">{icsText('ics.full', { max: list.max })}</p>
          ) : (
            <form className="nx-set-form nx-ics-form" onSubmit={(e) => void addLink(e)} noValidate>
              <label className="nx-set-label" htmlFor="nx-ics-name">
                {icsText('ics.name')}
              </label>
              <input id="nx-ics-name" className="nx-input" type="text" maxLength={60} value={name} placeholder={icsText('ics.namePlaceholder')} onChange={(e) => setName(e.target.value)} />
              <label className="nx-set-label" htmlFor="nx-ics-link">
                {icsText('ics.link')}
              </label>
              {/* A private link is a password: hidden while typed, never shown again. */}
              <input
                id="nx-ics-link"
                className="nx-input"
                type="password"
                autoComplete="off"
                spellCheck={false}
                maxLength={2000}
                value={link}
                placeholder={icsText('ics.linkPlaceholder')}
                onChange={(e) => setLink(e.target.value)}
              />
              <div className="nx-set-actions">
                <button type="submit" className="nx-btn nx-btn-primary" disabled={act.busy || !link.trim()}>
                  {icsText('ics.addLink')}
                </button>
                <button type="button" className="nx-btn" onClick={() => void addFile()} disabled={act.busy}>
                  {icsText('ics.addFile')}
                </button>
                {list.sources.length > 1 && (
                  <button type="button" className="nx-btn" onClick={() => void refresh()} disabled={act.busy}>
                    {icsText('ics.refreshAll')}
                  </button>
                )}
              </div>
            </form>
          )}
          <SaveStatus state={act.state} />
          <p className="nx-set-hint">{icsText('ics.refreshNote', { minutes: list.refreshMin })}</p>
        </>
      )}
    </div>
  );
}

const when = (ms: number) => new Date(ms).toLocaleString(dateLocale(), { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

function stateLine(s: IcsSource): { text: string; tone: 'good' | 'bad' | 'warn' | 'off' } {
  if (s.stale) return { text: icsText('ics.stale', { text: s.error, time: when(s.fetchedAt) }), tone: 'warn' };
  if (s.error) return { text: icsText('ics.failed', { text: s.error }), tone: 'bad' };
  if (s.fetchedAt) return { text: icsText('ics.read', { time: when(s.fetchedAt), count: s.events ?? 0 }), tone: 'good' };
  return { text: icsText('ics.notRead'), tone: 'off' };
}

function SourceRow({ source: s, busy, onRefresh, onRemove }: { source: IcsSource; busy: boolean; onRefresh: () => void; onRemove: () => void }) {
  const line = stateLine(s);
  return (
    <li className="nx-ics-row" data-kind={s.kind}>
      <div className="nx-ics-main">
        <span className="nx-ics-name">{s.name}</span>
        <span className="nx-ics-where">
          <span className="nx-ics-kind">{icsText(s.kind === 'url' ? 'ics.kind.url' : 'ics.kind.file')}</span> {s.where}
        </span>
        <span className="nx-ics-state" data-tone={line.tone}>
          {line.text}
        </span>
      </div>
      <div className="nx-ics-actions">
        <button type="button" className="nx-btn nx-btn-small" onClick={onRefresh} disabled={busy} aria-label={icsText('ics.refreshLabel', { name: s.name })}>
          {icsText('ics.refresh')}
        </button>
        <button type="button" className="nx-btn nx-btn-small" onClick={onRemove} disabled={busy} aria-label={icsText('ics.removeLabel', { name: s.name })}>
          {icsText('ics.remove')}
        </button>
      </div>
    </li>
  );
}
