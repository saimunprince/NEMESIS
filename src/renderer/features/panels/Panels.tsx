import { useEffect, useId, useState } from 'react';
import { t } from '../../i18n';
import type { IpcClient } from '../../services/ipc';
import { ACTION_LABEL, STATUS_LABEL, actionsFor, runTaskCommand, stepMark, taskLine } from '../tasks/logic';
import { Icon } from '../../components/Icon';
import { dueKind, type Todo } from '../../services/todos';
import type { TaskCommand, TaskSummary } from '../../types/ipc';
import type { Loadable } from '../../hooks/useDashboard';

export function Panel({ id, title, count, children, action }: { id: string; title: string; count?: number; children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <section className="nx-panel" aria-labelledby={id}>
      <header className="nx-panel-head">
        <h2 id={id} className="nx-micro nx-panel-title">
          {title}
          {typeof count === 'number' && count > 0 && <span className="nx-panel-count">{count}</span>}
        </h2>
        {action}
      </header>
      {children}
    </section>
  );
}

const timeFmt = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const dayFmt = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' });

function dueText(todo: Todo): string {
  const kind = dueKind(todo);
  if (kind === 'none' || !todo.dueAt) return '';
  const at = new Date(todo.dueAt);
  if (kind === 'overdue') return t('todo.overdue');
  if (kind === 'today') return todo.allDay ? t('todo.today') : timeFmt.format(at);
  return dayFmt.format(at);
}

/** `total` is how many open to-dos there are in all (the list shows only the first few). */
export function TodoPanel({ todos, total, onRefresh, onComplete, error, onOpen }: { todos: Loadable<Todo[]>; total?: number; onRefresh: () => void; onComplete?: (id: string) => void; error?: string; onOpen?: () => void }) {
  return (
    <Panel
      id="nx-todo-title"
      title={t('todo.title')}
      count={todos.status === 'ready' ? Math.max(total ?? 0, todos.value.length) : undefined}
      action={
        <span className="nx-panel-actions">
          {onOpen && (
            <button type="button" className="nx-icon-btn nx-icon-btn-small" onClick={onOpen} aria-label={t('todo.open')} title={t('todo.open')}>
              <Icon name="edit" size={14} />
            </button>
          )}
          <button type="button" className="nx-icon-btn nx-icon-btn-small" onClick={onRefresh} aria-label={t('todo.refresh')} title={t('todo.refresh')}>
            <Icon name="refresh" size={14} />
          </button>
        </span>
      }
    >
      {error && (
        <p className="nx-panel-empty" data-kind="error" role="alert">
          {error}
        </p>
      )}
      {todos.status === 'loading' && <p className="nx-panel-empty">{t('panel.loading')}</p>}
      {todos.status === 'unavailable' && <p className="nx-panel-empty">{t('todo.unavailable')}</p>}
      {todos.status === 'ready' && !todos.value.length && <p className="nx-panel-empty">{t('todo.empty')}</p>}
      {todos.status === 'ready' && todos.value.length > 0 && (
        <ul className="nx-todo-list">
          {todos.value.map((todo) => {
            const kind = dueKind(todo);
            return (
              <li key={todo.id} className="nx-todo" data-due={kind} data-focus={todo.focus ? 'true' : undefined}>
                {onComplete ? (
                  <input type="checkbox" className="nx-todo-tick" checked={false} onChange={() => onComplete(todo.id)} aria-label={t('todo.done', { title: todo.title })} title={t('todo.doneHint')} />
                ) : (
                  <span className="nx-todo-box" aria-hidden="true" />
                )}
                <span className="nx-todo-title">{todo.title}</span>
                {dueText(todo) && <span className="nx-micro nx-todo-due">{dueText(todo)}</span>}
              </li>
            );
          })}
        </ul>
      )}
    </Panel>
  );
}

/** The background work panel: each task with its state, its steps, and Pause / Resume / Stop or a reply box. */
export function TasksPanel({ tasks, ipc, onTask }: { tasks: Loadable<TaskSummary[]>; ipc?: IpcClient; onTask?: (task: TaskSummary) => void }) {
  return (
    <Panel id="nx-tasks-title" title={t('task.title')} count={tasks.status === 'ready' ? tasks.value.length : undefined}>
      {tasks.status === 'loading' && <p className="nx-panel-empty">{t('panel.loading')}</p>}
      {tasks.status === 'unavailable' && <p className="nx-panel-empty">{t('task.unavailable')}</p>}
      {tasks.status === 'ready' && !tasks.value.length && <p className="nx-panel-empty">{t('task.empty')}</p>}
      {tasks.status === 'ready' && tasks.value.length > 0 && (
        <ul className="nx-task-list">
          {tasks.value.map((task) => (
            <TaskItem key={task.id} task={task} ipc={ipc} onTask={onTask} />
          ))}
        </ul>
      )}
    </Panel>
  );
}

function TaskItem({ task, ipc, onTask }: { task: TaskSummary; ipc?: IpcClient; onTask?: (task: TaskSummary) => void }) {
  const [open, setOpen] = useState(task.status === 'needs_input');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [reply, setReply] = useState('');
  const ids = useId();
  const line = taskLine(task);
  const steps = (task.steps ?? []).slice(0, 8);
  const meta = [task.agent, task.rounds != null && task.maxRounds ? t('task.round', { n: task.rounds, max: task.maxRounds }) : '', task.minutes != null ? t('task.minutes', { n: task.minutes }) : '']
    .filter(Boolean)
    .join(' · ');

  useEffect(() => {
    if (task.status === 'needs_input') setOpen(true);
  }, [task.status]);

  const run = async (command: TaskCommand) => {
    if (!ipc || busy) return;
    setBusy(true);
    setError('');
    const res = await runTaskCommand(ipc, command);
    setBusy(false);
    if (res.task) onTask?.(res.task);
    if (!res.ok) setError(res.error === 'engine_off' ? t('task.engineOff') : res.error === 'empty' ? t('task.replyEmpty') : t('task.commandFailed'));
    else if (command.action === 'steer') setReply('');
  };

  return (
    <li className="nx-task" data-status={task.status} data-open={open ? 'true' : undefined}>
      <button type="button" className="nx-task-head" aria-expanded={open} aria-controls={`${ids}-body`} onClick={() => setOpen((o) => !o)}>
        <span className="nx-task-goal">{task.goal || task.agent || t('task.noGoal')}</span>
        <span className="nx-micro nx-task-status">{STATUS_LABEL[task.status] ? t(STATUS_LABEL[task.status]) : task.status}</span>
      </button>
      {line && <span className="nx-task-note">{line}</span>}
      {open && (
        <div id={`${ids}-body`} className="nx-task-body">
          {meta && <p className="nx-task-meta">{meta}</p>}
          {steps.length > 0 && (
            <ol className="nx-task-steps" aria-label={t('task.steps')}>
              {steps.map((step, i) => (
                <li key={i} data-mark={stepMark(step.status)}>
                  {step.text}
                </li>
              ))}
            </ol>
          )}
          {ipc && task.status === 'needs_input' && (
            <form
              className="nx-task-reply"
              onSubmit={(e) => {
                e.preventDefault();
                void run({ action: 'steer', id: task.id, note: reply });
              }}
            >
              <label className="nx-sr-only" htmlFor={`${ids}-reply`}>
                {t('task.replyLabel')}
              </label>
              <input id={`${ids}-reply`} className="nx-input" value={reply} maxLength={2000} placeholder={t('task.replyPlaceholder')} onChange={(e) => setReply(e.target.value)} disabled={busy} />
              <button type="submit" className="nx-btn nx-btn-small nx-btn-primary" disabled={busy || !reply.trim()}>
                {t('task.send')}
              </button>
            </form>
          )}
          {ipc && actionsFor(task).length > 0 && (
            <div className="nx-task-actions">
              {actionsFor(task).map((action) => (
                <button key={action} type="button" className={`nx-btn nx-btn-small${action === 'cancel' ? ' nx-btn-danger' : ''}`} disabled={busy} onClick={() => void run({ action, id: task.id })}>
                  {t(ACTION_LABEL[action])}
                </button>
              ))}
            </div>
          )}
          {error && (
            <p className="nx-task-error" role="alert">
              {error}
            </p>
          )}
        </div>
      )}
    </li>
  );
}
