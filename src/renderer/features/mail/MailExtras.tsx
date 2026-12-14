import { dateLocale } from '../../i18n';
import { useCallback, useEffect, useState } from 'react';
import type { IpcClient } from '../../services/ipc';
import { cancelMailReminder, mailWatch, onMailEvent, setMailWatch, type MailWatchState } from '../../services/mailCalendar';
import { SaveStatus, Toggle, useSaveState } from '../settings/ui';
import { mailxError, mxx, type MailxKey } from './extrasStrings';
import '../../styles/mail-extras.css';

/**
 * Settings → Mail & calendar, below the accounts (only while one is connected): working hours for
 * "find free time", the VIP senders check (off by default), and the mail reminders Jarvis keeps
 * (reply checks and snoozed mail) with Cancel. Everything shown is main's real state
 * (electron/services/mail-calendar/watch.js).
 */
export function MailExtras({ ipc }: { ipc: IpcClient }) {
  const [state, setState] = useState<MailWatchState | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await mailWatch(ipc);
    if (res.ok) {
      setState(res);
      setError(null);
    } else setError(mailxError(res));
  }, [ipc]);

  useEffect(() => {
    void load();
    return onMailEvent(ipc, (e) => {
      if (e.type === 'changed') void load();
    });
  }, [ipc, load]);

  if (!state) return error ? <p className="nx-set-hint nx-mailx-error">{error}</p> : null;
  return (
    <>
      <WorkHours ipc={ipc} state={state} onState={setState} />
      <VipSenders ipc={ipc} state={state} onState={setState} />
      <Reminders ipc={ipc} state={state} onState={setState} />
    </>
  );
}

type Part = { ipc: IpcClient; state: MailWatchState; onState: (s: MailWatchState) => void };

const zone = () => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || '';
  } catch {
    return '';
  }
};
const when = (ms: number) => new Date(ms).toLocaleString(dateLocale(), { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

function WorkHours({ ipc, state, onState }: Part) {
  const [start, setStart] = useState(state.work.start);
  const [end, setEnd] = useState(state.work.end);
  const [days, setDays] = useState<number[]>(state.work.days);
  const act = useSaveState();
  useEffect(() => {
    setStart(state.work.start);
    setEnd(state.work.end);
    setDays(state.work.days);
  }, [state.work.start, state.work.end, state.work.days]);

  const edited = start !== state.work.start || end !== state.work.end || days.join() !== state.work.days.join();
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    act.saving();
    const res = await setMailWatch(ipc, { work: { start, end, days } });
    if (res.ok) {
      onState(res);
      act.saved(mxx('mailx.work.saved'));
    } else act.failed(mailxError(res));
  };
  const flip = (d: number) => setDays((cur) => (cur.includes(d) ? cur.filter((x) => x !== d) : [...cur, d].sort()));

  return (
    <div className="nx-set-group nx-mailx-group">
      <h4 className="nx-micro nx-set-group-title">{mxx('mailx.work.title')}</h4>
      <form className="nx-set-form" onSubmit={(e) => void save(e)} noValidate>
        <div className="nx-mailx-hours">
          <label className="nx-set-label">
            {mxx('mailx.work.start')}
            <input className="nx-input" type="time" value={start} onChange={(e) => setStart(e.target.value)} required />
          </label>
          <label className="nx-set-label">
            {mxx('mailx.work.end')}
            <input className="nx-input" type="time" value={end} onChange={(e) => setEnd(e.target.value)} required />
          </label>
        </div>
        <fieldset className="nx-mailx-days">
          <legend className="nx-set-label">{mxx('mailx.work.days')}</legend>
          {[1, 2, 3, 4, 5, 6, 0].map((d) => (
            <label key={d} className="nx-mailx-day">
              <input type="checkbox" checked={days.includes(d)} onChange={() => flip(d)} />
              <span>{mxx(`mailx.day.${d}` as MailxKey)}</span>
            </label>
          ))}
        </fieldset>
        <div className="nx-set-actions">
          <button type="submit" className="nx-btn" disabled={act.busy || !edited}>
            {mxx('mailx.work.save')}
          </button>
        </div>
      </form>
      <SaveStatus state={act.state} />
      <p className="nx-set-hint">{mxx('mailx.work.hint', { zone: zone() })}</p>
    </div>
  );
}

const INTERVALS = [10, 15, 30, 60, 120];
const HELD_SHOWN = ['quiet', 'silenced', 'no_senders', 'not_connected'];

function VipSenders({ ipc, state, onState }: Part) {
  const [draft, setDraft] = useState('');
  const act = useSaveState();
  const vip = state.vip;

  const change = async (vipChange: { enabled?: boolean; senders?: string[]; intervalMin?: number }, after?: () => void) => {
    act.saving();
    const res = await setMailWatch(ipc, { vip: vipChange });
    if (res.ok) {
      onState(res);
      act.saved(mxx('mailx.vip.saved'));
      after?.();
    } else act.failed(mailxError(res));
  };

  const add = (e: React.FormEvent) => {
    e.preventDefault();
    const who = draft.trim();
    if (!who) return;
    void change({ senders: [...vip.senders, who] }, () => setDraft(''));
  };

  // Why the VIP look is waiting, when the user can do something about it (locked / between looks: nothing to say).
  const held = vip.enabled && HELD_SHOWN.includes(vip.held) ? (`mailx.vip.held.${vip.held}` as MailxKey) : null;

  return (
    <div className="nx-set-group nx-mailx-group">
      <h4 className="nx-micro nx-set-group-title">{mxx('mailx.vip.title')}</h4>
      <Toggle label={mxx('mailx.vip.toggle')} checked={vip.enabled} disabled={act.busy} onChange={(on) => void change({ enabled: on })} hint={mxx('mailx.vip.hint', { minutes: vip.intervalMin })} />
      {held && (
        <p className="nx-set-hint nx-mailx-held" role="status">
          {mxx(held)}
        </p>
      )}
      {vip.enabled && vip.lastCheck > 0 && <p className="nx-set-hint">{mxx('mailx.vip.lastCheck', { time: when(vip.lastCheck) })}</p>}

      <label className="nx-set-label nx-mailx-every">
        {mxx('mailx.vip.every')}
        <select className="nx-input" value={vip.intervalMin} disabled={act.busy} onChange={(e) => void change({ intervalMin: Number(e.target.value) })}>
          {[...new Set([...INTERVALS, vip.intervalMin])].sort((a, b) => a - b).map((n) => (
            <option key={n} value={n}>
              {mxx('mailx.vip.minutes', { n })}
            </option>
          ))}
        </select>
      </label>

      {vip.senders.length ? (
        <ul className="nx-mailx-list" aria-label={mxx('mailx.vip.title')}>
          {vip.senders.map((s) => (
            <li key={s} className="nx-mailx-row">
              <span className="nx-mailx-text">{s}</span>
              <button type="button" className="nx-btn nx-btn-small" aria-label={mxx('mailx.vip.remove', { who: s })} disabled={act.busy} onClick={() => void change({ senders: vip.senders.filter((x) => x !== s) })}>
                ×
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="nx-set-empty">{mxx('mailx.vip.none')}</p>
      )}
      <form className="nx-mailx-add" onSubmit={add} noValidate>
        <label className="nx-set-label" htmlFor="nx-mailx-vip-new">
          {mxx('mailx.vip.addLabel')}
        </label>
        <div className="nx-mailx-addrow">
          <input id="nx-mailx-vip-new" className="nx-input" type="text" spellCheck={false} autoComplete="off" maxLength={120} placeholder={mxx('mailx.vip.placeholder')} value={draft} onChange={(e) => setDraft(e.target.value)} />
          <button type="submit" className="nx-btn" disabled={act.busy || !draft.trim()}>
            {mxx('mailx.vip.add')}
          </button>
        </div>
      </form>
      <SaveStatus state={act.state} />
    </div>
  );
}

function Reminders({ ipc, state, onState }: Part) {
  const act = useSaveState();
  const cancel = async (id: string) => {
    act.saving();
    const res = await cancelMailReminder(ipc, id);
    if (res.ok) {
      onState(res);
      act.reset();
    } else act.failed(mailxError(res));
  };
  const empty = !state.followUps.length && !state.snoozes.length;
  return (
    <div className="nx-set-group nx-mailx-group">
      <h4 className="nx-micro nx-set-group-title">{mxx('mailx.rem.title')}</h4>
      {empty ? (
        <p className="nx-set-empty">{mxx('mailx.rem.none')}</p>
      ) : (
        <ul className="nx-mailx-list" aria-label={mxx('mailx.rem.title')}>
          {state.followUps.map((f) => (
            <li key={f.id} className="nx-mailx-row" data-state={f.state}>
              <span className="nx-mailx-text">
                {f.subject ? mxx('mailx.rem.fuAbout', { who: f.who, subject: f.subject }) : mxx('mailx.rem.fu', { who: f.who })}
                <span className="nx-mailx-when"> · {f.state === 'waiting' ? mxx('mailx.rem.fu.waiting', { time: when(f.due) }) : mxx(`mailx.rem.fu.${f.state}` as MailxKey)}</span>
              </span>
              <button type="button" className="nx-btn nx-btn-small" title={mxx('mailx.rem.cancelHint')} disabled={act.busy} onClick={() => void cancel(f.id)}>
                {mxx('mailx.rem.cancel')}
              </button>
            </li>
          ))}
          {state.snoozes.map((s) => (
            <li key={s.id} className="nx-mailx-row" data-state={s.state}>
              <span className="nx-mailx-text">
                {mxx('mailx.rem.sn', { subject: s.subject || '—', from: s.from || '—' })}
                <span className="nx-mailx-when"> · {s.state === 'back' ? mxx('mailx.rem.sn.back', { time: when(s.backAt || s.until) }) : mxx('mailx.rem.sn.waiting', { time: when(s.until) })}</span>
              </span>
              <button type="button" className="nx-btn nx-btn-small" title={mxx('mailx.rem.cancelHint')} disabled={act.busy} onClick={() => void cancel(s.id)}>
                {mxx('mailx.rem.cancel')}
              </button>
            </li>
          ))}
        </ul>
      )}
      <SaveStatus state={act.state} />
      <p className="nx-set-hint">{mxx('mailx.rem.local')}</p>
    </div>
  );
}
