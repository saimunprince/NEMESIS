import { t } from '../../i18n';
import { Icon } from '../../components/Icon';
import { dueKind, type Todo } from '../../services/todos';
import type { TaskSummary } from '../../types/ipc';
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

export function TodoPanel({ todos, onRefresh, onComplete, error, onOpen }: { todos: Loadable<Todo[]>; onRefresh: () => void; onComplete?: (id: string) => void; error?: string; onOpen?: () => void }) {
  return (
    <Panel
      id="nx-todo-title"
      title={t('todo.title')}
      count={todos.status === 'ready' ? todos.value.length : undefined}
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

const STATUS_KEY: Record<string, Parameters<typeof t>[0]> = {
  queued: 'task.queued',
  running: 'task.running',
  paused: 'task.paused',
  needs_input: 'task.needsInput',
};

export function TasksPanel({ tasks }: { tasks: Loadable<TaskSummary[]> }) {
  return (
    <Panel id="nx-tasks-title" title={t('task.title')} count={tasks.status === 'ready' ? tasks.value.length : undefined}>
      {tasks.status === 'loading' && <p className="nx-panel-empty">{t('panel.loading')}</p>}
      {tasks.status === 'unavailable' && <p className="nx-panel-empty">{t('task.unavailable')}</p>}
      {tasks.status === 'ready' && !tasks.value.length && <p className="nx-panel-empty">{t('task.empty')}</p>}
      {tasks.status === 'ready' && tasks.value.length > 0 && (
        <ul className="nx-task-list">
          {tasks.value.map((task) => (
            <li key={task.id} className="nx-task" data-status={task.status}>
              <span className="nx-task-goal">{task.goal || task.agent}</span>
              <span className="nx-micro nx-task-status">{STATUS_KEY[task.status] ? t(STATUS_KEY[task.status]) : task.status}</span>
              {(task.question || task.progress) && <span className="nx-task-note">{task.question || task.progress}</span>}
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}
