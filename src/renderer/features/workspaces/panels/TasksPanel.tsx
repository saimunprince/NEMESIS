import { useCallback, useEffect, useState } from 'react';
import { t } from '../../../i18n';
import { Icon } from '../../../components/Icon';
import type { TaskSummary, WorkspaceTaskLink } from '../../../types/ipc';
import { ACTION_LABEL, OPEN_STATES, STATUS_LABEL, actionsFor, runTaskCommand, taskLine, type TaskAction } from '../../tasks/logic';
import type { PanelDefinition, PanelProps } from '../registry';

/**
 * The `tasks` panel: the brain's background tasks and workflows (jarvis_voice/tasks, `voice-beta:tasks`),
 * live through `voice-beta:task`. The engine's store stays the truth (audit T5); this panel only reads it
 * and sends pause / resume / stop. Its own state is just the filter.
 *
 * Phase G: each task's role, the workspace it belongs to, the tasks it waits for, why it waits and the
 * workspace / browser tab it holds, and its status history. Phase H: a task a restart stopped in the
 * middle of work that changes things is `interrupted`; it is offered here for Resume (never resumed by
 * itself), with where it stopped from this workspace's checkpoints (`workspaces:tasks`).
 */
export interface TasksPanelState {
  show: 'open' | 'all';
}

type Load = { kind: 'loading' } | { kind: 'ready'; tasks: TaskSummary[] } | { kind: 'offline' } | { kind: 'error'; code: string };

/** `workspace:<id|active>` / `tab:<id|active>` → plain words. */
export function lockText(lock: string): string {
  const [kind, id] = lock.split(':');
  if (kind === 'tab') return id === 'active' ? t('ws.tasks.lockActiveTab') : `${t('ws.tasks.lockTab')} ${id}`;
  if (kind === 'workspace') return id === 'active' ? t('ws.tasks.lockActiveWorkspace') : `${t('ws.tasks.lockWorkspace')} ${id}`;
  return lock;
}

const statusWord = (s: string) => (s ? t(STATUS_LABEL[s] ?? 'task.queued') : '');

function timeOf(seconds: number | null): string {
  if (!seconds) return '';
  try {
    return new Date(seconds * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

function TasksPanel({ state, save, ctx }: PanelProps<TasksPanelState>) {
  const { ipc, workspaceId } = ctx;
  const [load, setLoad] = useState<Load>({ kind: 'loading' });
  const [links, setLinks] = useState<Record<string, WorkspaceTaskLink>>({});
  const [busy, setBusy] = useState('');
  const [note, setNote] = useState('');

  const readLinks = useCallback(async () => {
    const res = await ipc.invoke('workspaces:tasks', workspaceId ? { workspaceId } : undefined).catch(() => null);
    if (!res || !res.ok || !Array.isArray((res as { tasks?: unknown }).tasks)) return;
    const next: Record<string, WorkspaceTaskLink> = {};
    for (const link of (res as { tasks: WorkspaceTaskLink[] }).tasks) if (link.engineTaskId) next[link.engineTaskId] = link;
    setLinks(next);
  }, [ipc, workspaceId]);

  const read = useCallback(async () => {
    const res = await ipc.invoke('voice-beta:tasks', { action: 'list' }).catch(() => null);
    if (res && res.ok && Array.isArray((res as { tasks?: unknown }).tasks)) {
      const r = res as { tasks: TaskSummary[]; offline?: boolean };
      setLoad(r.offline && r.tasks.length === 0 ? { kind: 'offline' } : { kind: 'ready', tasks: r.tasks });
    } else {
      const code = (res && (res as { code?: string }).code) || 'unavailable';
      setLoad(code === 'engine_off' ? { kind: 'offline' } : { kind: 'error', code });
    }
    void readLinks();
  }, [ipc, readLinks]);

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
      // Its checkpoint is written by main as the same event passes (workspace_tasks); read it again.
      if (task.workspaceId) void readLinks();
    });
  }, [ipc, read, readLinks]);

  const act = async (task: TaskSummary, action: TaskAction) => {
    setBusy(task.id);
    setNote('');
    const res = await runTaskCommand(ipc, { action, id: task.id });
    setBusy('');
    if (!res.ok) setNote(res.error === 'engine_off' ? t('ws.tasks.offline') : t('ws.tasks.failed'));
    else if (res.task) setLoad((l) => (l.kind === 'ready' ? { kind: 'ready', tasks: l.tasks.map((x) => (x.id === task.id ? res.task! : x)) } : l));
  };

  const all = load.kind === 'ready' ? load.tasks : [];
  const tasks = all.filter((x) => state.show === 'all' || OPEN_STATES.has(x.status));
  const interrupted = all.filter((x) => x.status === 'interrupted');
  const goalOf = (id: string) => all.find((x) => x.id === id)?.goal || id;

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
      {interrupted.length > 0 && (
        <p className="nx-ws-note" role="status" data-kind="interrupted">
          <Icon name="alert" size={14} /> {t('ws.tasks.interruptedNote', { n: interrupted.length })}
        </p>
      )}
      {load.kind === 'loading' && (
        <p className="nx-set-loading" role="status">
          <span className="nx-spinner" aria-hidden="true" /> {t('ws.loading')}
        </p>
      )}
      {/* The engine is only idle or not started: the drawer's words, not a fault. A real failure stays an error below. */}
      {load.kind === 'offline' && <p className="nx-ws-empty">{t('task.empty')}</p>}
      {load.kind === 'error' && (
        <p className="nx-ws-error" role="alert">
          <Icon name="alert" size={14} /> {t('ws.tasks.error')}
        </p>
      )}
      {load.kind === 'ready' && tasks.length === 0 && <p className="nx-ws-empty">{state.show === 'open' ? t('ws.tasks.noneOpen') : t('ws.tasks.none')}</p>}
      {tasks.length > 0 && (
        <ul className="nx-ws-list">
          {tasks.map((task) => {
            const link = links[task.id];
            const cp = link?.checkpoint;
            const steps = task.steps ?? [];
            const done = steps.filter((s) => s.status === 'done' || s.status === 'skipped').length;
            const history = task.history ?? [];
            return (
              <li key={task.id} className="nx-ws-row" data-status={task.status} data-task={task.id}>
                <div className="nx-ws-rowmain">
                  <span className="nx-ws-rowtitle" title={task.goal}>{task.goal}</span>
                  {task.role && <span className="nx-badge" data-tone="dim">{t(`ws.tasks.role.${task.role}`)}</span>}
                  {workspaceId && task.workspaceId === workspaceId && <span className="nx-badge" data-tone="info">{t('ws.tasks.thisWorkspace')}</span>}
                  <span className="nx-badge" data-tone={task.status === 'interrupted' ? 'warn' : undefined}>{statusWord(task.status)}</span>
                </div>
                {taskLine(task) && <p className="nx-ws-rowline">{taskLine(task)}</p>}
                {task.status === 'interrupted' && cp && cp.step > 0 && (
                  <p className="nx-ws-rowline" data-kind="checkpoint">{t('ws.tasks.stoppedAt', { step: cp.step, total: cp.total, text: cp.text })}</p>
                )}
                {task.status !== 'interrupted' && steps.length > 0 && OPEN_STATES.has(task.status) && (
                  <p className="nx-ws-rowline">{t('ws.tasks.stepsDone', { done, total: steps.length })}</p>
                )}
                {task.waiting && OPEN_STATES.has(task.status) && <p className="nx-ws-rowline" data-kind="waiting">{task.waiting}</p>}
                {task.dependsOn && task.dependsOn.length > 0 && (
                  <p className="nx-ws-rowline" data-kind="depends">{t('ws.tasks.waitsFor', { list: task.dependsOn.map(goalOf).join(', ') })}</p>
                )}
                {task.locks && task.locks.length > 0 && (
                  <p className="nx-ws-rowline" data-kind="locks">{t('ws.tasks.holds', { list: task.locks.map(lockText).join(', ') })}</p>
                )}
                {history.length > 0 && (
                  <details className="nx-ws-history">
                    <summary>{t('ws.tasks.history')}</summary>
                    <ol>
                      {history.map((h, i) => (
                        <li key={i}>
                          <span>{timeOf(h.at)}</span> {t('ws.tasks.historyItem', { from: statusWord(h.from) || '·', to: statusWord(h.to) })}
                          {h.reason ? ` (${h.reason.replace(/_/g, ' ')})` : ''}
                        </li>
                      ))}
                    </ol>
                  </details>
                )}
                <div className="nx-ws-rowactions">
                  {actionsFor(task).map((a) => (
                    <button key={a} type="button" className="nx-btn nx-btn-small nx-btn-ghost" disabled={busy === task.id} onClick={() => void act(task, a)}>
                      {t(ACTION_LABEL[a])}
                    </button>
                  ))}
                </div>
              </li>
            );
          })}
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
