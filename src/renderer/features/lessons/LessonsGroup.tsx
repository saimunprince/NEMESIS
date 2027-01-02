import { useCallback, useEffect, useState } from 'react';
import type { IpcClient } from '../../services/ipc';
import { clearLessons, listLessons, setLessons, setProcedures, type LessonsFail, type LessonsState } from '../../services/lessons';
import { Group, Loading, SaveStatus, Toggle, useSaveState } from '../settings/ui';
import { dx, type DocsKey } from '../mydocs/strings';
import { when } from '../mydocs/MyDocumentsGroup';
import { t } from '../../i18n';
import '../../styles/mydocs.css';

/**
 * Settings → Brain → Lessons from failures (engine lessons.py): see what Jarvis learned from failed
 * steps, switch it off, clear it. On by default: a lesson holds only a tool name and a kind of
 * failure, stays on this PC, and fades out.
 */
export function LessonsGroup({ ipc }: { ipc: IpcClient }) {
  const save = useSaveState();
  const [state, setState] = useState<LessonsState | null>(null);
  const [failed, setFailed] = useState<LessonsFail | null>(null);

  const load = useCallback(async () => {
    const res = await listLessons(ipc);
    if (res.ok) {
      setState(res);
      setFailed(null);
    } else setFailed(res);
  }, [ipc]);

  useEffect(() => {
    void load();
  }, [load]);

  const act = async (fn: () => Promise<LessonsState | LessonsFail>, note: string) => {
    save.saving();
    const res = await fn();
    if (res.ok) {
      setState(res);
      save.saved(note);
    } else save.failed(res.code === 'locked' ? dx('mydocs.err.locked') : dx('lessons.failed'));
  };

  if (!state) {
    return (
      <Group title={dx('lessons.title')}>
        {failed?.code === 'locked' ? (
          <p className="nx-set-hint">{dx('mydocs.locked')}</p>
        ) : failed ? (
          <p className="nx-set-hint" data-kind="error">
            {failed.code === 'not_allowed' || failed.code === 'no_bridge' ? dx(`mydocs.err.${failed.code}`) : dx('lessons.failed')}
          </p>
        ) : (
          <Loading />
        )}
      </Group>
    );
  }

  return (
    <Group title={dx('lessons.title')}>
      <Toggle
        label={dx('lessons.enable')}
        checked={state.enabled}
        onChange={(on) => void act(() => setLessons(ipc, on), t('settings.savedNow'))}
        disabled={save.busy}
        hint={dx('lessons.enableHint')}
      />
      {state.procedures ? (
        <Toggle
          label={dx('lessons.ways.enable')}
          checked={state.enabled && state.procedures.enabled}
          onChange={(on) => void act(() => setProcedures(ipc, on), dx(on ? 'lessons.ways.on' : 'lessons.ways.off'))}
          disabled={save.busy || !state.enabled}
          hint={`${dx('lessons.ways.hint')} ${state.enabled ? dx('lessons.ways.count', { count: state.procedures.count }) : dx('lessons.ways.needsLessons')}`}
        />
      ) : null}
      {state.lessons.length === 0 ? (
        <p className="nx-set-hint">{dx('lessons.none')}</p>
      ) : (
        <ul className="nx-lessons-list">
          {state.lessons.map((l) => (
            <li key={`${l.tool}|${l.kind}`} className="nx-lessons-item">
              <span>{dx(`lessons.kind.${l.kind}` as DocsKey, { tool: l.tool })}</span>
              <span className="nx-mydocs-count">
                {l.count > 1 ? dx('lessons.count', { count: l.count, when: when(l.last) }) : dx('lessons.once', { when: when(l.last) })}
              </span>
            </li>
          ))}
        </ul>
      )}
      <div className="nx-mydocs-actions">
        <button
          type="button"
          className="nx-btn nx-btn-small"
          disabled={save.busy || (state.lessons.length === 0 && !(state.procedures && state.procedures.count > 0))}
          onClick={() => void act(() => clearLessons(ipc), dx('lessons.cleared'))}
        >
          {dx('lessons.clear')}
        </button>
      </div>
      <SaveStatus state={save.state} />
    </Group>
  );
}
