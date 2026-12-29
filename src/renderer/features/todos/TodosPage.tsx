import { DateField, TimeField } from '../../components/DateTimeFields';
import { Blank } from '../../components/Blank';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { t, dateFormat } from '../../i18n';
import { cx, type CxKey } from '../chat/strings';
import type { IpcClient } from '../../services/ipc';
import type { FetchLike } from '../../services/engine';
import { ConfirmButton, PageShell } from '../../components/PageShell';
import { Icon } from '../../components/Icon';
import { LoadError, Loading } from '../settings/ui';
import { ViewSwitch } from '../../components/ViewSwitch';
import { addTodo, deleteTodo, dueFromForm, dueToForm, listTodoItems, setTodoDone, updateTodo, type TodoItem } from '../../services/personalData';
import { dueKind } from '../../services/todos';
import { parseQuickDue } from './quickDue';
import '../../styles/chat-extras.css';

// Words come from features/chat/strings.ts until the shared tables carry these keys.
const s = (key: string, vars?: Record<string, string | number>) => cx(key as CxKey, vars);

/** Open to-dos that need doing today: due today, or overdue. */
export function dueToday<T extends Pick<TodoItem, 'id' | 'title' | 'dueAt' | 'allDay' | 'focus'>>(items: readonly T[], now = new Date()): T[] {
  return items.filter((item) => {
    const kind = dueKind({ id: item.id, title: item.title, focus: item.focus, dueAt: item.dueAt, allDay: item.allDay }, now);
    return kind === 'today' || kind === 'overdue';
  });
}

type List = { kind: 'loading' } | { kind: 'error'; text: string } | { kind: 'ready'; items: TodoItem[] };

const timeFmt = dateFormat({ hour: 'numeric', minute: '2-digit' });
const dayFmt = dateFormat({ weekday: 'short', day: 'numeric', month: 'short' });

export function dueLabel(item: Pick<TodoItem, 'dueAt' | 'allDay'>, now = new Date()): string {
  if (!item.dueAt) return '';
  const at = new Date(item.dueAt);
  if (Number.isNaN(at.getTime())) return '';
  const kind = dueKind({ id: '', title: '', focus: false, dueAt: item.dueAt, allDay: item.allDay }, now);
  const day = kind === 'today' ? t('todos.today') : dayFmt.format(at);
  return item.allDay ? day : `${day}, ${timeFmt.format(at)}`;
}

/** To-dos: the same list the brain keeps with manage_tasks and the left panel shows. */
export function TodosPage({ ipc, fetchImpl, onClose, onChanged }: { ipc: IpcClient; fetchImpl?: FetchLike; onClose: () => void; onChanged?: () => void }) {
  const [show, setShow] = useState<'open' | 'today' | 'done'>('open');
  const [list, setList] = useState<List>({ kind: 'loading' });
  const [rowError, setRowError] = useState('');
  const [editing, setEditing] = useState<string | null>(null);

  // Only the newest request may fill the list (a slow answer for the other tab is dropped).
  const asked = useRef(0);

  const load = useCallback(async () => {
    const mine = ++asked.current;
    // "Today" is the open list narrowed to what is due today or overdue.
    const res = await listTodoItems(ipc, show === 'done' ? 'done' : 'open', fetchImpl);
    if (mine !== asked.current) return;
    setList(res.ok ? { kind: 'ready', items: show === 'today' ? dueToday(res.value) : res.value } : { kind: 'error', text: t('todos.loadError', { error: res.error }) });
  }, [ipc, show, fetchImpl]);

  useEffect(() => {
    setList({ kind: 'loading' });
    void load();
  }, [load]);

  const changed = async () => {
    await load();
    onChanged?.();
  };

  const toggle = async (item: TodoItem, done: boolean) => {
    setRowError('');
    // Off the list at once; back if the store refuses.
    setList((l) => (l.kind === 'ready' ? { kind: 'ready', items: l.items.filter((i) => i.id !== item.id) } : l));
    const res = await setTodoDone(ipc, item.id, done, fetchImpl);
    if (!res.ok) setRowError(t('todos.notChanged', { title: item.title, error: res.error }));
    await changed();
  };

  const remove = async (item: TodoItem) => {
    setRowError('');
    const res = await deleteTodo(ipc, item.id, fetchImpl);
    if (!res.ok) setRowError(t('todos.notDeleted', { title: item.title, error: res.error }));
    await changed();
  };

  return (
    <PageShell id="nx-todos" title={t('nav.todos')} icon="todo" onClose={onClose}>
      <div className="nx-page-body nx-page-pad nx-todos">
        <AddTodo ipc={ipc} fetchImpl={fetchImpl} onAdded={() => (show === 'done' ? setShow('open') : void changed())} />
        <div className="nx-todos-bar">
          <ViewSwitch
            showLabel
            label={t('todos.show')}
            value={show}
            choices={[
              { value: 'open', label: t('todos.open') },
              { value: 'today', label: t('todos.today') },
              { value: 'done', label: t('todos.done') },
            ]}
            onChange={(v) => {
              setEditing(null);
              setShow(v);
            }}
          />
        </div>
        {rowError && (
          <p className="nx-set-hint" data-kind="error" role="alert">
            {rowError}
          </p>
        )}
        {list.kind === 'loading' && <Loading what={t('load.todos')} />}
        {list.kind === 'error' && <LoadError text={list.text} onRetry={() => void load()} />}
        {list.kind === 'ready' && !list.items.length && <Blank icon="check">{show === 'open' ? t('todos.emptyOpen') : show === 'today' ? s('todos.emptyToday') : t('todos.emptyDone')}</Blank>}
        {list.kind === 'ready' && list.items.length > 0 && (
          <ul className="nx-todo-rows" aria-label={show === 'open' ? t('todos.openList') : show === 'today' ? s('todos.todayList') : t('todos.doneList')}>
            {list.items.map((item) =>
              editing === item.id ? (
                <li key={item.id} className="nx-todo-row" data-editing="true">
                  <TodoForm
                    initial={{ title: item.title, ...dueToForm(item.dueAt, item.allDay) }}
                    submitLabel={t('common.save')}
                    onCancel={() => setEditing(null)}
                    onSubmit={async (fields) => {
                      const res = await updateTodo(ipc, item.id, fields, fetchImpl);
                      if (!res.ok) return t('common.notSaved', { error: res.error });
                      setEditing(null);
                      await changed();
                      return '';
                    }}
                  />
                </li>
              ) : (
                <li key={item.id} className="nx-todo-row" data-due={item.done ? undefined : dueKind({ ...item, focus: item.focus })}>
                  <label className="nx-check nx-todo-check">
                    <input type="checkbox" checked={item.done} onChange={(e) => void toggle(item, e.target.checked)} aria-label={t(item.done ? 'todos.reopenItem' : 'todos.doneItem', { title: item.title })} />
                    <span className="nx-todo-row-title" data-done={item.done ? 'true' : undefined} title={item.title}>
                      {item.title}
                    </span>
                  </label>
                  {item.dueAt && <span className="nx-micro nx-todo-row-due">{dueLabel(item)}</span>}
                  <span className="nx-todo-row-actions">
                    {!item.done && (
                      <button type="button" className="nx-icon-btn nx-icon-btn-small" onClick={() => setEditing(item.id)} aria-label={t('todos.editItem', { title: item.title })} title={t('common.edit')}>
                        <Icon name="edit" size={14} />
                      </button>
                    )}
                    <ConfirmButton
                      label={
                        <>
                          <Icon name="trash" size={13} />
                          <span className="nx-visually-hidden">{t('todos.deleteItem', { title: item.title })}</span>
                        </>
                      }
                      question={t('todos.deleteQ')}
                      yes={t('common.delete')}
                      onConfirm={() => void remove(item)}
                    />
                  </span>
                </li>
              ),
            )}
          </ul>
        )}
      </div>
    </PageShell>
  );
}

function AddTodo({ ipc, fetchImpl, onAdded }: { ipc: IpcClient; fetchImpl?: FetchLike; onAdded: () => void }) {
  const [round, setRound] = useState(0);
  return (
    <section className="nx-set-group nx-todo-add" aria-label={t('todos.add')}>
      <TodoForm
        key={round}
        initial={{ title: '', date: '', time: '' }}
        quickDue
        submitLabel={t('common.add')}
        onSubmit={async (fields) => {
          const res = await addTodo(ipc, fields, fetchImpl);
          if (!res.ok) return t('todos.notAdded', { error: res.error });
          setRound((r) => r + 1);
          onAdded();
          return '';
        }}
      />
    </section>
  );
}

/** A day as the date field writes it (local time), `days` from today. */
export function dayInput(days: number, now = new Date()): string {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + days);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** How a read due day is shown before saving: "Tomorrow, 6:00 PM" / "Tue, 15 Dec". */
function guessLabel(guess: { date: string; time: string }): string {
  const due = dueFromForm(guess.date, guess.time);
  if (!due.ok || !due.dueAt) return guess.date;
  const at = new Date(due.dueAt);
  const day = guess.date === dayInput(0) ? t('todos.today') : guess.date === dayInput(1) ? t('todos.tomorrow') : dayFmt.format(at);
  return due.allDay ? day : `${day}, ${timeFmt.format(at)}`;
}

/** Title + optional due day and time. `onSubmit` answers '' when it worked, else the problem. */
export function TodoForm({
  initial,
  submitLabel,
  onSubmit,
  onCancel,
  quickDue = false,
}: {
  initial: { title: string; date: string; time: string };
  submitLabel: string;
  onSubmit: (fields: { title: string; dueAt: string | null; allDay: boolean }) => Promise<string>;
  onCancel?: () => void;
  /** Read a due day typed in the title ("Call mom tomorrow 6pm") when the day and time fields are empty. */
  quickDue?: boolean;
}) {
  const [title, setTitle] = useState(initial.title);
  const [date, setDate] = useState(initial.date);
  const [time, setTime] = useState(initial.time);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const ids = useId();
  // The user can decline the reading ("keep my words"); typing a different date phrase asks again.
  const [declined, setDeclined] = useState('');
  const read = quickDue && !date && !time ? parseQuickDue(title) : null;
  const guess = read && declined !== `${read.date} ${read.time}` ? read : null;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return setError(t('todos.writeFirst'));
    const due = guess ? dueFromForm(guess.date, guess.time) : dueFromForm(date, time);
    if (!due.ok) return setError(due.error);
    // One at a time: a second Enter before the first answers must not add the to-do twice.
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setError('');
    const problem = await onSubmit({ title: guess ? guess.title : title.trim(), dueAt: due.dueAt, allDay: due.allDay });
    sending.current = false;
    setBusy(false);
    if (problem) setError(problem);
  };

  return (
    <form className="nx-todo-form" onSubmit={(e) => void submit(e)} noValidate>
      <div className="nx-field nx-todo-form-title">
        <label className="nx-set-label" htmlFor={`${ids}-title`}>
          {t('todo.title')}
        </label>
        <input id={`${ids}-title`} className="nx-input" value={title} maxLength={300} onChange={(e) => setTitle(e.target.value)} placeholder={t('todos.placeholder')} aria-invalid={error && !title.trim() ? true : undefined} aria-describedby={quickDue ? `${ids}-quick` : undefined} />
        {quickDue && (
          <p id={`${ids}-quick`} className="nx-set-hint nx-todo-guess" role="status">
            {guess ? (
              <>
                <span>{s('todos.guess', { title: guess.title, when: guessLabel(guess) })}</span>{' '}
                <button type="button" className="nx-link-btn" onClick={() => setDeclined(`${guess.date} ${guess.time}`)}>
                  {s('todos.guessKeep')}
                </button>
              </>
            ) : (
              s('todos.guessHint')
            )}
          </p>
        )}
      </div>
      <div className="nx-field">
        <label className="nx-set-label" htmlFor={`${ids}-date`}>
          {t('todos.due')} <span className="nx-optional">{t('common.optional')}</span>
        </label>
        <DateField id={`${ids}-date`} value={date} onChange={setDate} />
      </div>
      <div className="nx-field">
        <label className="nx-set-label" htmlFor={`${ids}-time`}>
          {t('todos.time')} <span className="nx-optional">{t('common.optional')}</span>
        </label>
        <TimeField id={`${ids}-time`} value={time} onChange={setTime} />
      </div>
      <div className="nx-todo-quick" role="group" aria-label={t('todos.quick')}>
        {([['todos.today', 0], ['todos.tomorrow', 1]] as const).map(([key, days]) => {
          const day = dayInput(days);
          return (
            <button key={key} type="button" className="nx-chip" aria-pressed={date === day} onClick={() => setDate(date === day ? '' : day)}>
              {t(key)}
            </button>
          );
        })}
      </div>
      <div className="nx-todo-form-actions">
        <button type="submit" className="nx-btn nx-btn-primary nx-btn-small" disabled={busy}>
          {submitLabel}
        </button>
        {onCancel && (
          <button type="button" className="nx-btn nx-btn-ghost nx-btn-small" onClick={onCancel}>
            {t('common.cancel')}
          </button>
        )}
      </div>
      {error && (
        <p className="nx-set-hint nx-todo-form-error" data-kind="error" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}
