import { useCallback, useEffect, useId, useState } from 'react';
import { Select } from '../../components/Select';
import type { IpcClient } from '../../services/ipc';
import { PageShell } from '../../components/PageShell';
import { cancelOnEscape, useAskFocus } from '../../components/focusTrap';
import { Icon } from '../../components/Icon';
import { Blank } from '../../components/Blank';
import { Group, Segmented, Toggle } from '../settings/ui';
import {
  createRoutine,
  BRIEF_PARTS,
  deleteRoutine,
  listRoutines,
  onRoutineEvent,
  runRoutineNow,
  setRoutineSettings,
  setSensorTriggers,
  updateRoutine,
  type Routine,
  type RoutineList,
  type ScheduleType,
} from '../../services/routines';
import { deliveredLabel, emptyForm, formOf, inputOf, dayName, lastRunLine, scheduleLabel, sensorLabel, stateLine, statusLabel, triggerLabel, whenText, type RoutineForm } from './logic';
import { loadDailyBrief, saveDailyBrief, type DailyBriefSettings } from './dailyBrief';
import { routineError, rx } from './strings';
import '../../styles/routines.css';

type View = { kind: 'loading' } | { kind: 'error'; text: string } | { kind: 'ready'; data: RoutineList };

/**
 * Routines: scheduled requests to the user's own brain and page watches (electron/services/routines.js),
 * plus the switch for the automatic daily brief. Everything here is the main process's real state;
 * a refused action says why.
 */
export function RoutinesPage({ ipc, onClose }: { ipc: IpcClient; onClose: () => void }) {
  const [view, setView] = useState<View>({ kind: 'loading' });
  const [editing, setEditing] = useState<Routine | 'new' | null>(null);
  const [notice, setNotice] = useState('');

  const load = useCallback(async () => {
    const res = await listRoutines(ipc);
    if (res.ok) setView({ kind: 'ready', data: res });
    else setView((v) => (v.kind === 'ready' ? v : { kind: 'error', text: rx('routines.loadError', { why: routineError(res.code) }) }));
  }, [ipc]);

  useEffect(() => {
    void load();
    return onRoutineEvent(ipc, () => void load());
  }, [ipc, load]);

  const act = async (run: () => Promise<{ ok: boolean; code?: string }>) => {
    setNotice('');
    const res = await run();
    if (!res.ok) setNotice(routineError(res.code));
    await load();
  };

  const data = view.kind === 'ready' ? view.data : null;

  return (
    <PageShell
      id="nx-routines"
      title={rx('routines.title')}
      icon="clock"
      onClose={onClose}
      actions={
        editing === null && data ? (
          <button type="button" className="nx-btn nx-btn-primary" onClick={() => setEditing('new')} disabled={data.locked}>
            <Icon name="plus" size={14} /> {rx('routines.new')}
          </button>
        ) : undefined
      }
    >
      <div className="nx-page-body nx-routines">
        <div className="nx-routines-col">
          <p className="nx-set-intro">{rx('routines.intro')}</p>
          <p className="nx-set-hint nx-routines-limits">
            <Icon name="lock" size={13} /> {rx('routines.limits')} {rx('routines.offNote')}
          </p>

          {notice && (
            <p className="nx-set-hint" data-kind="error" role="alert">
              {notice}
            </p>
          )}

          {editing !== null && <RoutineEditor key={editing === 'new' ? 'new' : editing.id} ipc={ipc} routine={editing === 'new' ? null : editing} onDone={() => { setEditing(null); void load(); }} />}

          {view.kind === 'loading' && (
            <p className="nx-set-loading" role="status">
              <span className="nx-spinner" aria-hidden="true" /> {rx('routines.loading')}
            </p>
          )}
          {view.kind === 'error' && (
            <div className="nx-set-hint" data-kind="error" role="alert">
              {view.text}{' '}
              <button type="button" className="nx-link-btn" onClick={() => void load()}>
                {rx('routines.retry')}
              </button>
            </div>
          )}

          {data && (
            <>
              {data.routines.length === 0 && editing === null ? (
                <Blank icon="clock">{rx('routines.empty')}</Blank>
              ) : (
                <ul className="nx-routine-list">
                  {data.routines.map((r) => (
                    <RoutineRow
                      key={r.id}
                      routine={r}
                      locked={data.locked}
                      onRun={() => void act(() => runRoutineNow(ipc, r.id))}
                      onPause={() => void act(() => updateRoutine(ipc, r.id, { paused: !r.paused }, 'page'))}
                      onEdit={() => setEditing(r)}
                      onDelete={() => void act(() => deleteRoutine(ipc, r.id))}
                    />
                  ))}
                </ul>
              )}
              <LimitGroup data={data} onSet={(n) => void act(() => setRoutineSettings(ipc, n))} />
              <SensorGroup data={data} onSet={(on) => void act(() => setSensorTriggers(ipc, on))} />
            </>
          )}

          <DailyBriefGroup />
        </div>
      </div>
    </PageShell>
  );
}

function RoutineRow({ routine: r, locked, onRun, onPause, onEdit, onDelete }: { routine: Routine; locked: boolean; onRun: () => void; onPause: () => void; onEdit: () => void; onDelete: () => void }) {
  const [sure, setSure] = useState(false);
  const sureFocus = useAskFocus(sure);
  const failed = r.lastStatus === 'error' || r.lastStatus === 'skipped';
  return (
    <li className="nx-routine" data-paused={r.paused ? 'true' : undefined} data-running={r.running ? 'true' : undefined}>
      <div className="nx-routine-head">
        <Icon name={r.kind === 'watch' ? 'globe' : r.kind === 'sensor' ? 'chip' : 'spark'} size={16} />
        <div className="nx-routine-title">
          <h4>{r.name}</h4>
          <p className="nx-micro">
            {scheduleLabel(r.schedule)}
            {r.delivery.phone ? ` · ${rx('routines.phoneOn')}` : ''}
          </p>
        </div>
        <span className="nx-routine-state" data-tone={r.running ? 'live' : r.waiting ? 'warn' : undefined} role={r.running ? 'status' : undefined}>
          {r.running && <span className="nx-spinner" aria-hidden="true" />} {stateLine(r)}
        </span>
      </div>
      <p className="nx-routine-what" title={r.kind === 'watch' ? r.url : r.kind === 'sensor' ? sensorLabel(r.sensor) : r.prompt}>
        {r.kind === 'watch' ? r.url : r.kind === 'sensor' ? sensorLabel(r.sensor) : r.prompt}
      </p>
      <p className="nx-set-hint nx-routine-last">{lastRunLine(r)}</p>
      {r.lastResult && !failed && <p className="nx-routine-result">{r.lastResult}</p>}
      {failed && r.lastError && (
        <p className="nx-set-hint" data-kind="error">
          {rx('routines.lastError', { text: r.lastError })}
        </p>
      )}
      <div className="nx-routine-actions">
        <button type="button" className="nx-btn nx-btn-small" onClick={onRun} disabled={locked || r.running}>
          <Icon name="spark" size={12} /> {rx('routines.runNow')}
        </button>
        <button type="button" className="nx-btn nx-btn-small nx-btn-ghost" onClick={onPause} disabled={locked || r.done}>
          {r.paused ? rx('routines.resume') : rx('routines.pause')}
        </button>
        {r.kind !== 'sensor' && (
          <button type="button" className="nx-btn nx-btn-small nx-btn-ghost" onClick={onEdit} disabled={locked}>
            <Icon name="edit" size={12} /> {rx('routines.edit')}
          </button>
        )}
        {sure ? (
          <span className="nx-routine-sure" role="group" aria-label={rx('routines.deleteSure', { name: r.name })} onKeyDown={cancelOnEscape(() => setSure(false))}>
            <span>{rx('routines.deleteSure', { name: r.name })}</span>
            <button type="button" ref={sureFocus.yes} className="nx-btn nx-btn-small nx-btn-danger" onClick={() => { setSure(false); onDelete(); }}>
              {rx('routines.deleteYes')}
            </button>
            <button type="button" className="nx-btn nx-btn-small nx-btn-ghost" onClick={() => setSure(false)}>
              {rx('routines.cancel')}
            </button>
          </span>
        ) : (
          <button type="button" ref={sureFocus.ask} className="nx-btn nx-btn-small nx-btn-ghost" onClick={() => setSure(true)}>
            <Icon name="trash" size={12} /> {rx('routines.delete')}
          </button>
        )}
      </div>
      <details className="nx-routine-history">
        <summary className="nx-micro">{rx('routines.history', { count: r.history.length })}</summary>
        {r.history.length === 0 ? (
          <p className="nx-set-empty">{rx('routines.noHistory')}</p>
        ) : (
          <ol>
            {r.history.map((h) => (
              <li key={`${h.at}-${h.trigger}`} data-status={h.status}>
                <p className="nx-micro">
                  {whenText(h.at)} · {statusLabel(h.status)} · {triggerLabel(h.trigger)}
                </p>
                {h.text && <p className="nx-routine-htext">{h.text}</p>}
                {h.note && <p className="nx-set-hint">{h.note}</p>}
                {h.delivered.length > 0 && <p className="nx-set-hint">{rx('routines.delivered', { where: deliveredLabel(h.delivered) })}</p>}
              </li>
            ))}
          </ol>
        )}
      </details>
    </li>
  );
}

function RoutineEditor({ ipc, routine, onDone }: { ipc: IpcClient; routine: Routine | null; onDone: () => void }) {
  const ids = useId();
  const [form, setForm] = useState<RoutineForm>(() => (routine ? formOf(routine) : emptyForm()));
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const set = (patch: Partial<RoutineForm>) => setForm((f) => ({ ...f, ...patch }));

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const checked = inputOf(form);
    if ('error' in checked) {
      setError(rx(checked.error));
      return;
    }
    setSaving(true);
    setError('');
    const { kind: _kind, ...patch } = checked.value;
    // An edit always says which of the user's data the routine reads, so unticking all of it sticks.
    if (routine && form.kind === 'prompt') patch.include = [...form.include];
    const res = routine ? await updateRoutine(ipc, routine.id, patch, 'page') : await createRoutine(ipc, checked.value, 'page');
    setSaving(false);
    if (!res.ok) setError(routineError(res.code));
    else onDone();
  };

  const types: { value: ScheduleType; label: string }[] = [
    { value: 'once', label: rx('routines.sOnce') },
    { value: 'daily', label: rx('routines.sDaily') },
    { value: 'weekdays', label: rx('routines.sWeekdays') },
    { value: 'weekly', label: rx('routines.sWeekly') },
    { value: 'hours', label: rx('routines.sHours') },
  ];

  return (
    <form className="nx-set-group nx-routine-form" onSubmit={(e) => void submit(e)} noValidate aria-label={routine ? rx('routines.edit') : rx('routines.new')}>
      {!routine && (
        <Segmented
          label={rx('routines.kind')}
          value={form.kind}
          choices={[
            { value: 'prompt', label: rx('routines.kindPrompt') },
            { value: 'watch', label: rx('routines.kindWatch'), hint: rx('routines.urlHint') },
          ]}
          onChange={(kind) => set({ kind, ...(kind === 'watch' && form.type === 'once' ? { type: 'hours' as const } : null) })}
        />
      )}
      <div className="nx-field">
        <label className="nx-set-label" htmlFor={`${ids}-name`}>
          {rx('routines.name')}
        </label>
        <input id={`${ids}-name`} className="nx-input" value={form.name} maxLength={80} placeholder={rx('routines.namePh')} onChange={(e) => set({ name: e.target.value })} />
      </div>
      {form.kind === 'prompt' ? (
        <div className="nx-field">
          <label className="nx-set-label" htmlFor={`${ids}-prompt`}>
            {rx('routines.prompt')}
          </label>
          <textarea id={`${ids}-prompt`} className="nx-input nx-textarea" rows={3} value={form.prompt} maxLength={1000} placeholder={rx('routines.promptPh')} onChange={(e) => set({ prompt: e.target.value })} />
          {!routine && (
            <button type="button" className="nx-btn nx-btn-ghost nx-routine-template" onClick={() => set({ name: rx('routines.briefName'), prompt: rx('routines.briefPrompt'), include: [...BRIEF_PARTS], type: 'daily', time: '07:30' })}>
              <Icon name="spark" size={12} /> {rx('routines.briefTemplate')}
            </button>
          )}
          <fieldset className="nx-routine-include">
            <legend className="nx-set-label">{rx('routines.include')}</legend>
            {BRIEF_PARTS.map((part) => (
              <Toggle
                key={part}
                label={rx(`routines.include.${part}`)}
                checked={form.include.includes(part)}
                onChange={(on) => set({ include: on ? BRIEF_PARTS.filter((p) => p === part || form.include.includes(p)) : form.include.filter((p) => p !== part) })}
              />
            ))}
            <p className="nx-set-hint">{rx('routines.includeHint')}</p>
          </fieldset>
        </div>
      ) : (
        <div className="nx-field">
          <label className="nx-set-label" htmlFor={`${ids}-url`}>
            {rx('routines.url')}
          </label>
          <input id={`${ids}-url`} className="nx-input" type="url" value={form.url} maxLength={2000} placeholder={rx('routines.urlPh')} onChange={(e) => set({ url: e.target.value })} />
        </div>
      )}

      <div className="nx-field">
        <label className="nx-set-label" htmlFor={`${ids}-type`}>
          {rx('routines.when')}
        </label>
        <div className="nx-routine-when">
          <Select id={`${ids}-type`} value={form.type} onChange={(v) => set({ type: v as ScheduleType })} options={types} />
          {form.type === 'once' && <input aria-label={rx('routines.onDate')} className="nx-input" type="datetime-local" value={form.at} onChange={(e) => set({ at: e.target.value })} />}
          {form.type === 'weekly' && (
            <Select aria-label={rx('routines.day')} value={form.day} onChange={(v) => set({ day: v })} options={[1, 2, 3, 4, 5, 6, 0].map((d) => ({ value: String(d), label: dayName(d) }))} />
          )}
          {(form.type === 'daily' || form.type === 'weekdays' || form.type === 'weekly') && <input aria-label={rx('routines.at')} className="nx-input nx-input-time" type="time" value={form.time} onChange={(e) => set({ time: e.target.value })} />}
          {form.type === 'hours' && (
            <input aria-label={rx('routines.every')} className="nx-input nx-routine-every" type="number" min={1} max={24} step={1} value={form.every} onChange={(e) => set({ every: e.target.value })} />
          )}
        </div>
        {(form.type === 'daily' || form.type === 'weekdays') && (
          <Toggle label={rx('routines.afterWake')} hint={rx('routines.afterWakeHint')} checked={form.afterWake} onChange={(on) => set({ afterWake: on })} />
        )}
      </div>

      <fieldset className="nx-routine-deliver">
        <legend className="nx-set-label">{rx('routines.deliver')}</legend>
        <Toggle label={rx('routines.dDesktop')} checked={form.delivery.desktop} onChange={(on) => set({ delivery: { ...form.delivery, desktop: on } })} />
        <Toggle label={rx('routines.dChat')} checked={form.delivery.chat} onChange={(on) => set({ delivery: { ...form.delivery, chat: on } })} />
        <Toggle label={rx('routines.dPhone')} checked={form.delivery.phone} onChange={(on) => set({ delivery: { ...form.delivery, phone: on } })} hint={rx('routines.dPhoneHint')} />
      </fieldset>

      {error && (
        <p className="nx-set-hint" data-kind="error" role="alert">
          {error}
        </p>
      )}
      <div className="nx-routine-form-actions">
        <button type="button" className="nx-btn nx-btn-ghost" onClick={onDone}>
          {rx('routines.cancel')}
        </button>
        <button type="submit" className="nx-btn nx-btn-primary" disabled={saving}>
          {saving ? rx('routines.saving') : rx('routines.save')}
        </button>
      </div>
    </form>
  );
}

function LimitGroup({ data, onSet }: { data: RoutineList; onSet: (n: number) => void }) {
  const id = useId();
  return (
    <Group title={rx('routines.maxLabel')} hint={rx('routines.maxHint')}>
      <div className="nx-routine-limit">
        <label htmlFor={id} className="nx-visually-hidden">
          {rx('routines.maxLabel')}
        </label>
        <Select
          id={id}
          value={String(data.settings.maxRunsPerDay)}
          onChange={(v) => onSet(Number(v))}
          options={[3, 6, 12, 24, 48].concat([data.settings.maxRunsPerDay]).filter((n, i, all) => all.indexOf(n) === i).sort((a, b) => a - b).map((n) => ({ value: String(n), label: String(n) }))}
        />
        <span className="nx-set-hint" role="status">
          {rx('routines.today', { runs: data.today.runs, max: data.today.max })}
        </span>
      </div>
    </Group>
  );
}

/** Sensor routines (Arduino plan A4): their own switch, off by default (routines.json settings.sensorTriggers). */
function SensorGroup({ data, onSet }: { data: RoutineList; onSet: (on: boolean) => void }) {
  return (
    <Group title={rx('routines.sensorTitle')}>
      <Toggle label={rx('routines.sensorSwitch')} checked={data.settings.sensorTriggers === true} disabled={data.locked} onChange={onSet} hint={rx('routines.sensorHint')} />
    </Group>
  );
}

function DailyBriefGroup() {
  const [s, setS] = useState<DailyBriefSettings>(loadDailyBrief);
  const id = useId();
  const change = (next: DailyBriefSettings) => {
    if (saveDailyBrief(next)) setS(next);
  };
  return (
    <Group title={rx('dbrief.title')}>
      <Toggle label={rx('dbrief.switch')} checked={s.on} onChange={(on) => change({ ...s, on })} hint={rx('dbrief.hint')} />
      <div className="nx-routine-limit">
        <label htmlFor={id} className="nx-set-label">
          {rx('dbrief.after')}
        </label>
        <input id={id} className="nx-input nx-input-time" type="time" value={s.after} disabled={!s.on} onChange={(e) => e.target.value && change({ ...s, after: e.target.value })} />
      </div>
    </Group>
  );
}
