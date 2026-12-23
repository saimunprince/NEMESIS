import { useCallback, useEffect, useState } from 'react';
import type { IpcClient } from '../../services/ipc';
import type { ReviewDraft } from '../../types/ipc';
import { Group, SaveStatus, Toggle, useSaveState } from '../settings/ui';
import { formFromDraft } from './skillDraft';
import { displayDescription, type SkillForm } from './logic';
import { sx } from './installStrings';

type SkillDraft = Extract<ReviewDraft, { kind: 'skill' }>;
type State = { kind: 'loading' } | { kind: 'memoryOff' } | { kind: 'error' } | { kind: 'ready'; enabled: boolean; drafts: SkillDraft[] };

/**
 * Plan R14 "Learn skills": the look back after a task (memory/review.js, plan D4) may suggest a
 * finished task as a skill. This is the same switch as on the Memory page, shown here with the
 * waiting skill suggestions. A suggestion opens in the editor as a new, unsaved skill; its Save asks
 * in the app's own window like every other. Nothing is saved from here.
 */
export function LearnSkills({ ipc, onOpen }: { ipc: IpcClient; onOpen: (form: SkillForm) => void }) {
  const [state, setState] = useState<State>({ kind: 'loading' });
  const save = useSaveState();

  const load = useCallback(async () => {
    const res = await ipc.invoke('memory:review-drafts');
    if (res && res.ok === true) {
      setState({ kind: 'ready', enabled: res.enabled, drafts: res.items.filter((d): d is SkillDraft => d.kind === 'skill') });
    } else if (res && 'enabled' in res && res.enabled === false) setState({ kind: 'memoryOff' });
    else setState({ kind: 'error' });
  }, [ipc]);

  useEffect(() => {
    void load();
  }, [load]);

  if (state.kind === 'loading') return null;

  const setEnabled = async (enabled: boolean) => {
    save.saving();
    const res = await ipc.invoke('memory:set-review', { enabled });
    if (res && res.ok === true) save.saved(enabled ? sx('sk.learn.on') : sx('sk.learn.off'));
    else save.failed(sx('sk.learn.loadError'));
    await load();
  };

  const dismiss = async (d: SkillDraft) => {
    await ipc.invoke('memory:review-dismiss', { id: d.id });
    await load();
  };

  // The suggestion leaves the waiting list once it is opened (as the Memory page does).
  const open = (d: SkillDraft) => {
    onOpen(formFromDraft(d));
    void dismiss(d);
  };

  return (
    <Group title={sx('sk.learn.title')}>
      {state.kind === 'memoryOff' && <p className="nx-set-hint">{sx('sk.learn.memoryOff')}</p>}
      {state.kind === 'error' && (
        <p className="nx-set-hint" data-kind="error" role="alert">
          {sx('sk.learn.loadError')}
        </p>
      )}
      {state.kind === 'ready' && (
        <>
          <Toggle label={sx('sk.learn.switch')} checked={state.enabled} disabled={save.busy} onChange={(on) => void setEnabled(on)} hint={sx('sk.learn.hint')} />
          {(state.enabled || state.drafts.length > 0) && (
            <>
              <h4 className="nx-micro">{sx('sk.learn.waiting')}</h4>
              {state.drafts.length === 0 ? (
                <p className="nx-set-hint">{sx('sk.learn.none')}</p>
              ) : (
                <ul className="nx-skill-learn-list">
                  {state.drafts.map((d) => (
                    <li key={d.id} className="nx-skill-learn-item">
                      <p>
                        <strong>{d.name}</strong> · {displayDescription(d.description)}
                      </p>
                      <p className="nx-set-hint">{sx('sk.learn.asked', { quote: d.quote })}</p>
                      {d.outside && (
                        <p className="nx-set-hint" data-kind="error">
                          {sx('sk.learn.outside')}
                        </p>
                      )}
                      <div className="nx-set-actions">
                        <button type="button" className="nx-btn nx-btn-primary nx-btn-small" onClick={() => open(d)}>
                          {sx('sk.learn.open')}
                        </button>
                        <button type="button" className="nx-btn nx-btn-ghost nx-btn-small" onClick={() => void dismiss(d)}>
                          {sx('sk.learn.dismiss')}
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
          <SaveStatus state={save.state} />
        </>
      )}
    </Group>
  );
}
