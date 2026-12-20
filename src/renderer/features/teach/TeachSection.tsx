import { useCallback, useEffect, useId, useState } from 'react';
import { assistantName, t, type MessageKey } from '../../i18n';
import type { IpcClient } from '../../services/ipc';
import type { TeachDraft, TeachState, TeachStep } from '../../types/ipc';
import { Group, LoadError, Loading, SaveStatus, Section, Toggle, useSaveState } from '../settings/ui';
import '../../styles/teach.css';

/**
 * Plan R6: teach by showing (electron/services/teach/recorder.js). The switch (off by default), the
 * Start / Stop of a recording, and the recordings waiting to be checked. A draft is edited here: the
 * name, what it does, when to use it, which steps stay, and whether a typed text is kept. The typed
 * text itself is only fetched when the user presses Show for that one step. Saving asks once more in
 * main (a native dialog) before the skill is written; the recording is then deleted.
 */

/** A string with the assistant's name filled in (never written into the strings themselves). */
export function tx(key: MessageKey, vars: Record<string, string | number> = {}): string {
  return t(key, { name: assistantName(), ...vars });
}

const ERRORS = new Set(['off', 'not_available', 'locked', 'busy', 'too_many', 'no_sign', 'runtime_missing', 'no_name', 'no_steps', 'flagged', 'cancelled', 'not_saved', 'not_found']);

/** The user's words for a refusal from main. */
export function teachError(res: { code?: string; message?: string } | null | undefined): string {
  const code = res?.code || '';
  if (code === 'not_saved') return tx('teach.err.not_saved', { message: res?.message || '' });
  if (ERRORS.has(code)) return tx(`teach.err.${code}` as MessageKey);
  return tx('teach.err.failed');
}

const isState = (v: unknown): v is TeachState =>
  Boolean(v && typeof v === 'object' && typeof (v as TeachState).enabled === 'boolean' && Array.isArray((v as TeachState).drafts));

const isDraft = (v: unknown): v is TeachDraft => Boolean(v && typeof v === 'object' && (v as TeachDraft).ok === true && Array.isArray((v as TeachDraft).steps));

/** mm:ss */
export function clock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

function when(at: number): string {
  try {
    return new Date(at).toLocaleString();
  } catch {
    return '';
  }
}

/** One step in plain words (the names come from the recorded app: shown as text, never as markup). */
export function stepLine(step: TeachStep): string {
  const what = step.name ? `"${step.name}"` : tx('teach.step.noName');
  let line: string;
  if (step.kind === 'click') line = tx(step.double ? 'teach.step.double' : step.button === 'right' ? 'teach.step.right' : 'teach.step.click', { what });
  else if (step.kind === 'type') line = tx('teach.step.type', { what });
  else line = tx(step.kind === 'shortcut' ? 'teach.step.shortcut' : 'teach.step.key', { keys: step.keys || '' });
  if ((step.repeat || 0) > 1) line += ` · ${tx('teach.step.times', { count: step.repeat || 0 })}`;
  return line;
}

interface StepEdit {
  keep: boolean;
  keepText: boolean;
  shown: string | null;
}

export function TeachSection({ ipc }: { ipc: IpcClient }) {
  const [state, setState] = useState<TeachState | null>(null);
  const [failed, setFailed] = useState(false);
  const [message, setMessage] = useState('');
  const [problem, setProblem] = useState('');
  const [openId, setOpenId] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const save = useSaveState();

  const load = useCallback(async () => {
    try {
      const result = await ipc.invoke('teach:get-state');
      if (isState(result)) {
        setState(result);
        setFailed(false);
      } else setFailed(true);
    } catch {
      setFailed(true);
    }
  }, [ipc]);

  useEffect(() => {
    void load();
    return ipc.on('teach:event', (e) => {
      if (e.phase === 'stopped') {
        if (e.draftId) setMessage('');
        else setMessage(tx(e.problem ? 'teach.stoppedProblem' : 'teach.stoppedEmpty'));
      }
      void load();
    });
  }, [ipc, load]);

  const recording = state?.recording ?? null;
  useEffect(() => {
    if (!recording) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [recording]);

  const setEnabled = async (on: boolean) => {
    save.saving();
    try {
      const result = await ipc.invoke('teach:set-enabled', on);
      if (result && isState(result.state)) setState(result.state);
      if (result?.ok) save.saved();
      else save.failed(teachError(result));
    } catch {
      save.failed(tx('teach.err.failed'));
    }
  };

  const start = async () => {
    setMessage('');
    setProblem('');
    try {
      const result = await ipc.invoke('teach:start');
      if (result && result.ok) setState(result.state);
      else setProblem(teachError(result));
    } catch {
      setProblem(tx('teach.err.failed'));
    }
  };

  const stop = async () => {
    try {
      await ipc.invoke('teach:stop');
    } catch {
      setProblem(tx('teach.err.failed'));
    }
    void load();
  };

  if (!state) {
    return (
      <Section id="teach" title={tx('teach.title')} intro={tx('teach.intro')}>
        {failed ? <LoadError text={tx('teach.err.load')} onRetry={() => void load()} /> : <Loading />}
      </Section>
    );
  }

  return (
    <Section id="teach" title={tx('teach.title')} intro={tx('teach.intro')}>
      <Group>
        <Toggle label={tx('teach.label')} checked={state.enabled} disabled={save.busy} onChange={(on) => void setEnabled(on)} hint={tx('teach.hint')} />
        <SaveStatus state={save.state} />
        {!state.available && (
          <p className="nx-set-hint" data-teach="not-available">
            {tx('teach.notAvailable')}
          </p>
        )}
        {state.enabled && state.available && (
          <div className="nx-set-actions" data-teach="controls">
            {recording ? (
              <>
                <p className="nx-set-status" role="status" aria-live="polite" data-teach="recording">
                  <span className="nx-teach-dot" aria-hidden="true" />
                  {recording.ready ? tx('teach.recording', { time: clock(now - recording.startedAt), steps: recording.steps }) : tx('teach.starting')}
                </p>
                <button type="button" className="nx-btn nx-btn-primary" onClick={() => void stop()}>
                  {tx('teach.stop')}
                </button>
              </>
            ) : (
              <button type="button" className="nx-btn nx-btn-primary" onClick={() => void start()}>
                {tx('teach.start')}
              </button>
            )}
          </div>
        )}
        {recording && <p className="nx-set-hint">{tx('teach.howStop', { minutes: state.limits.maxMinutes })}</p>}
        {problem && (
          <p className="nx-set-status" data-kind="error" role="alert">
            {problem}
          </p>
        )}
        {message && (
          <p className="nx-set-status" role="status" aria-live="polite">
            {message}
          </p>
        )}
      </Group>

      <Group title={tx('teach.drafts')}>
        {state.drafts.length === 0 ? (
          <p className="nx-set-hint">{tx('teach.noDrafts')}</p>
        ) : (
          <ul className="nx-teach-list" data-teach="drafts">
            {state.drafts.map((d) => (
              <li key={d.id} data-draft={d.id}>
                <span>{tx('teach.draftLine', { date: when(d.startedAt), steps: d.steps })}</span>{' '}
                {openId !== d.id && (
                  <button type="button" className="nx-btn nx-btn-small" onClick={() => setOpenId(d.id)}>
                    {tx('teach.open')}
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </Group>

      {openId && (
        <DraftEditor
          key={openId}
          ipc={ipc}
          id={openId}
          onClose={() => setOpenId(null)}
          onDone={(text) => {
            setOpenId(null);
            setMessage(text);
            void load();
          }}
        />
      )}
    </Section>
  );
}

function DraftEditor({ ipc, id, onClose, onDone }: { ipc: IpcClient; id: string; onClose: () => void; onDone: (text: string) => void }) {
  const [draft, setDraft] = useState<TeachDraft | null>(null);
  const [loadFailed, setLoadFailed] = useState('');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [whenToUse, setWhenToUse] = useState('');
  const [edits, setEdits] = useState<Record<number, StepEdit>>({});
  const [badSteps, setBadSteps] = useState<number[]>([]);
  const act = useSaveState();
  const base = useId();

  const load = useCallback(async () => {
    setLoadFailed('');
    try {
      const result = await ipc.invoke('teach:draft', { id });
      if (isDraft(result)) {
        setDraft(result);
        const next: Record<number, StepEdit> = {};
        // A step whose names read like an instruction starts unticked: it must go before saving.
        for (const s of result.steps) next[s.index] = { keep: s.flags.length === 0, keepText: false, shown: null };
        setEdits(next);
      } else setLoadFailed(teachError(result as { code?: string }));
    } catch {
      setLoadFailed(tx('teach.err.failed'));
    }
  }, [ipc, id]);

  useEffect(() => {
    void load();
  }, [load]);

  const edit = (index: number, patch: Partial<StepEdit>) => setEdits((all) => ({ ...all, [index]: { ...all[index], ...patch } }));

  const show = async (index: number) => {
    try {
      const result = await ipc.invoke('teach:reveal', { id, index });
      if (result && result.ok) edit(index, { shown: result.text });
    } catch {
      /* the text stays hidden */
    }
  };

  const approve = async () => {
    if (!draft) return;
    setBadSteps([]);
    if (!name.trim()) {
      act.failed(tx('teach.err.no_name'));
      return;
    }
    act.saving();
    try {
      const result = await ipc.invoke('teach:approve', {
        id,
        name: name.trim(),
        description: description.trim(),
        whenToUse: whenToUse.trim(),
        steps: draft.steps.map((s) => ({ index: s.index, keep: edits[s.index]?.keep ?? true, keepText: edits[s.index]?.keepText ?? false })),
      });
      if (result && result.ok) {
        act.reset();
        onDone(tx('teach.saved', { skill: result.skill }));
        return;
      }
      if (result && Array.isArray((result as { steps?: number[] }).steps)) setBadSteps((result as { steps: number[] }).steps);
      act.failed(teachError(result));
    } catch {
      act.failed(tx('teach.err.failed'));
    }
  };

  const discard = async () => {
    try {
      const result = await ipc.invoke('teach:discard', { id });
      if (result && result.ok) onDone(tx('teach.discarded'));
      else act.failed(teachError(result));
    } catch {
      act.failed(tx('teach.err.failed'));
    }
  };

  if (loadFailed) {
    return (
      <Group title={tx('teach.steps')}>
        <LoadError text={loadFailed} onRetry={() => void load()} />
        <div className="nx-set-actions">
          <button type="button" className="nx-btn nx-btn-small" onClick={onClose}>
            {tx('teach.close')}
          </button>
        </div>
      </Group>
    );
  }
  if (!draft) return <Loading />;

  const { notes } = draft;
  return (
    <div className="nx-set-group" data-teach="draft">
      <form
        className="nx-set-form"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void approve();
        }}
      >
        <div className="nx-set-field">
          <label className="nx-set-label" htmlFor={`${base}-name`}>
            {tx('teach.name')}
          </label>
          <input id={`${base}-name`} className="nx-input" value={name} maxLength={64} onChange={(e) => setName(e.target.value)} aria-describedby={`${base}-name-hint`} />
          <p id={`${base}-name-hint`} className="nx-set-hint">
            {tx('teach.nameHint')}
          </p>
        </div>
        <div className="nx-set-field">
          <label className="nx-set-label" htmlFor={`${base}-desc`}>
            {tx('teach.description')}
          </label>
          <input id={`${base}-desc`} className="nx-input" value={description} maxLength={300} onChange={(e) => setDescription(e.target.value)} />
        </div>
        <div className="nx-set-field">
          <label className="nx-set-label" htmlFor={`${base}-when`}>
            {tx('teach.when')}
          </label>
          <input id={`${base}-when`} className="nx-input" value={whenToUse} maxLength={300} onChange={(e) => setWhenToUse(e.target.value)} />
        </div>

        <h4 className="nx-micro nx-set-group-title">{tx('teach.steps')}</h4>
        <ol className="nx-teach-list" data-teach="steps">
          {draft.steps.map((s) => {
            const e = edits[s.index] ?? { keep: true, keepText: false, shown: null };
            const line = stepLine(s);
            return (
              <li key={s.index} data-step={s.index} data-risk={s.risk} data-flagged={s.flags.length > 0 || badSteps.includes(s.index) ? 'true' : undefined}>
                <label className="nx-check">
                  <input type="checkbox" checked={e.keep} onChange={(ev) => edit(s.index, { keep: ev.target.checked })} aria-label={`${tx('teach.keepStep')}: ${line}`} />
                  <span>{line}</span>
                </label>
                <p className="nx-set-hint">{tx('teach.step.where', { app: s.app || '?', window: s.window || '?' })}</p>
                {s.kind === 'type' && s.password && <p className="nx-set-hint">{tx('teach.password')}</p>}
                {s.kind === 'type' && !s.password && (
                  <div data-teach="text">
                    <p className="nx-set-hint">{tx('teach.masked', { chars: s.chars ?? 0 })}</p>
                    {e.shown !== null ? (
                      <>
                        <p className="nx-set-hint" data-teach="shown">
                          <code>{e.shown}</code>
                        </p>
                        <button type="button" className="nx-btn nx-btn-small" onClick={() => edit(s.index, { shown: null })}>
                          {tx('teach.hide')}
                        </button>
                      </>
                    ) : (
                      <button type="button" className="nx-btn nx-btn-small" onClick={() => void show(s.index)}>
                        {tx('teach.show')}
                      </button>
                    )}
                    <label className="nx-check">
                      <input type="checkbox" checked={e.keepText} disabled={!e.keep || !s.chars} onChange={(ev) => edit(s.index, { keepText: ev.target.checked })} />
                      <span>{tx('teach.keepText')}</span>
                    </label>
                  </div>
                )}
                {(s.dropped ?? 0) > 0 && <p className="nx-set-hint">{tx('teach.dropped', { count: s.dropped ?? 0 })}</p>}
                {s.kind === 'click' && !s.name && <p className="nx-set-hint">{tx('teach.noNameNote')}</p>}
                {s.risk === 'high' && <p className="nx-set-hint">{tx('teach.high')}</p>}
                {(s.flags.length > 0 || badSteps.includes(s.index)) && (
                  <p className="nx-set-hint" data-kind="error">
                    {tx('teach.flagged')}
                  </p>
                )}
              </li>
            );
          })}
        </ol>
        {(notes.own > 0 || notes.private > 0) && <p className="nx-set-hint">{tx('teach.leftOut', { own: notes.own, private: notes.private })}</p>}
        <p className="nx-set-hint">{tx('teach.replay')}</p>
        <SaveStatus state={act.state} />
        <div className="nx-set-actions">
          <button type="submit" className="nx-btn nx-btn-primary" disabled={act.busy}>
            {tx('teach.save')}
          </button>
          <button type="button" className="nx-btn" disabled={act.busy} onClick={() => void discard()}>
            {tx('teach.discard')}
          </button>
          <button type="button" className="nx-btn" onClick={onClose}>
            {tx('teach.close')}
          </button>
        </div>
      </form>
    </div>
  );
}
