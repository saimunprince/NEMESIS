import { useCallback, useEffect, useState } from 'react';
import { t } from '../../../i18n';
import { Icon } from '../../../components/Icon';
import type { TaskSummary } from '../../../types/ipc';
import { ACTION_LABEL, OPEN_STATES, STATUS_LABEL, actionsFor, runTaskCommand, taskLine, type TaskAction } from '../../tasks/logic';
import type { PanelDefinition, PanelProps } from '../registry';

/**
 * The `tasks` panel: the brain's background tasks (jarvis_voice/tasks, `voice-beta:tasks`), live
 * through `voice-beta:task`. The engine's store stays the truth (audit T5); this panel only reads it
 * and sends pause / resume / stop. Its own state is just the filter.
 */
export interface TasksPanelState {
  show: 'open' | 'all';
}

type Load = { kind: 'loading' } | { kind: 'ready'; tasks: TaskSummary[] } | { kind: 'offline' } | { kind: 'error'; code: string };

function TasksPanel({ state, save, ctx }: PanelProps<TasksPanelState>) {
  const { ipc } = ctx;
  const [load, setLoad] = useState<Load>({ kind: 'loading' });
  const [busy, setBusy] = useState('');
  const [note, setNote] = useState('');

  const read = useCallback(async () => {
    const res = await ipc.invoke('voice-beta:tasks', { action: 'list' }).catch(() => null);
    if (res && res.ok && Array.isArray((res as { tasks?: unknown }).tasks)) {
      const r = res as { tasks: TaskSummary[]; offline?: boolean };
      setLoad(r.offline && r.tasks.length === 0 ? { kind: 'offline' } : { kind: 'ready', tasks: r.tasks });
    } else {
      const code = (res && (res as { code?: string }).code) || 'unavailable';
      setLoad(code === 'engine_off' ? { kind: 'offline' } : { kind: 'error', code });
    }
  }, [ipc]);

  useEffect(() => {
    void read();
    // One task changed: replace it in the list (or add it), no new read.
    return ipc.on('voice-beta:task', (task) => {
      if (!task || typeof task.id !== 'string') return;
      setLoad((l) => {
        const list = l.kind === 'ready' ? l.tasks : [];
        const at = list.findIndex((x) => x.id === task.id);
        return { kind: 'ready', tasks: at < 0 ? [task, ...list] : list.map((x, i) => (i === at ? task : x)) };
      });
    });
  }, [ipc, read]);

  const act = async (task: TaskSummary, action: TaskAction) => {
    setBusy(task.id);
    setNote('');
    const res = await runTaskCommand(ipc, { action, id: task.id });
    setBusy('');
    if (!res.ok) setNote(res.error === 'engine_off' ? t('ws.tasks.offline') : t('ws.tasks.failed'));
    else if (res.task) setLoad((l) => (l.kind === 'ready' ? { kind: 'ready', tasks: l.tasks.map((x) => (x.id === task.id ? res.task! : x)) } : l));
  };

  const tasks = load.kind === 'ready' ? load.tasks.filter((x) => state.show === 'all' || OPEN_STATES.has(x.status)) : [];

  return (
    <div className="nx-ws-tasks">
      <div className="nx-ws-bar">
        <div className="nx-ws-seg" role="group" aria-label={t('ws.tasks.show')}>
          {(['open', 'all'] as const).map((k) => (
            <button key={k} type="button" className="nx-ws-segbtn" aria-pressed={state.show === k} onClick={() => save({ show: k })}>
              {t(k === 'open' ? 'ws.tasks.open' : 'ws.tasks.all')}
            </button>
          ))}
        </div>
        <button type="button" className="nx-icon-btn nx-icon-btn-small" aria-label={t('ws.refresh')} title={t('ws.refresh')} onClick={() => void read()}>
          <Icon name="refresh" size={13} />
        </button>
      </div>
      {load.kind === 'loading' && (
        <p className="nx-set-loading" role="status">
          <span className="nx-spinner" aria-hidden="true" /> {t('ws.loading')}
        </p>
      )}
      {load.kind === 'offline' && <p className="nx-ws-empty">{t('ws.tasks.offline')}</p>}
      {load.kind === 'error' && (
        <p className="nx-ws-error" role="alert">
          <Icon name="alert" size={14} /> {t('ws.tasks.error')}
        </p>
      )}
      {load.kind === 'ready' && tasks.length === 0 && <p className="nx-ws-empty">{state.show === 'open' ? t('ws.tasks.noneOpen') : t('ws.tasks.none')}</p>}
      {tasks.length > 0 && (
        <ul className="nx-ws-list">
          {tasks.map((task) => (
            <li key={task.id} className="nx-ws-row" data-status={task.status}>
              <div className="nx-ws-rowmain">
                <span className="nx-ws-rowtitle" title={task.goal}>{task.goal}</span>
                <span className="nx-badge">{t(STATUS_LABEL[task.status] ?? 'task.queued')}</span>
              </div>
              {taskLine(task) && <p className="nx-ws-rowline">{taskLine(task)}</p>}
              <div className="nx-ws-rowactions">
                {actionsFor(task).map((a) => (
                  <button key={a} type="button" className="nx-btn nx-btn-small nx-btn-ghost" disabled={busy === task.id} onClick={() => void act(task, a)}>
                    {t(ACTION_LABEL[a])}
                  </button>
                ))}
              </div>
            </li>
          ))}
        </ul>
      )}
      {note && (
        <p className="nx-ws-error" role="alert">
          {note}
        </p>
      )}
    </div>
  );
}

export const tasksPanel: PanelDefinition<TasksPanelState> = {
  type: 'tasks',
  title: 'ws.panel.tasks',
  icon: 'todo',
  component: TasksPanel,
  serialize: (s) => ({ show: s.show }),
  restore: (raw) => ({ show: raw && typeof raw === 'object' && (raw as { show?: unknown }).show === 'all' ? 'all' : 'open' }),
};
