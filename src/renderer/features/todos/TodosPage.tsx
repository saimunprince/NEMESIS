import { useCallback, useEffect, useId, useState } from 'react';
import type { IpcClient } from '../../services/ipc';
import type { FetchLike } from '../../services/engine';
import { ConfirmButton, PageShell } from '../../components/PageShell';
import { Icon } from '../../components/Icon';
import { LoadError, Loading, Segmented } from '../settings/ui';
import { addTodo, deleteTodo, dueFromForm, dueToForm, listTodoItems, setTodoDone, updateTodo, type TodoItem } from '../../services/personalData';
import { dueKind } from '../../services/todos';

type List = { kind: 'loading' } | { kind: 'error'; text: string } | { kind: 'ready'; items: TodoItem[] };

const timeFmt = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const dayFmt = new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short' });

export function dueLabel(item: Pick<TodoItem, 'dueAt' | 'allDay'>, now = new Date()): string {
  if (!item.dueAt) return '';
  const at = new Date(item.dueAt);
  if (Number.isNaN(at.getTime())) return '';
  const kind = dueKind({ id: '', title: '', focus: false, dueAt: item.dueAt, allDay: item.allDay }, now);
  const day = kind === 'today' ? 'Today' : dayFmt.format(at);
  return item.allDay ? day : `${day}, ${timeFmt.format(at)}`;
}

/** To-dos: the same list the brain keeps with manage_tasks and the left panel shows. */
export function TodosPage({ ipc, fetchImpl, onClose, onChanged }: { ipc: IpcClient; fetchImpl?: FetchLike; onClose: () => void; onChanged?: () => void }) {
  const [show, setShow] = useState<'open' | 'done'>('open');
  const [list, setList] = useState<List>({ kind: 'loading' });
  const [rowError, setRowError] = useState('');
  const [editing, setEditing] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await listTodoItems(ipc, show, fetchImpl);
    setList(res.ok ? { kind: 'ready', items: res.value } : { kind: 'error', text: `To-dos could not be loaded: ${res.error}` });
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
    if (!res.ok) setRowError(`“${item.title}” was not changed: ${res.error}`);
    await changed();
  };

  const remove = async (item: TodoItem) => {
    setRowError('');
    const res = await deleteTodo(ipc, item.id, fetchImpl);
    if (!res.ok) setRowError(`“${item.title}” was not deleted: ${res.error}`);
    await changed();
  };

  return (
    <PageShell id="nx-todos" title="To-dos" icon="todo" onClose={onClose}>
      <div className="nx-page-body nx-page-pad nx-todos">
        <AddTodo ipc={ipc} fetchImpl={fetchImpl} onAdded={() => (show === 'open' ? void changed() : setShow('open'))} />
        <div className="nx-todos-bar">
          <Segmented
            label="Show"
            value={show}
            choices={[
              { value: 'open', label: 'Open' },
              { value: 'done', label: 'Done' },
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
        {list.kind === 'loading' && <Loading what="to-dos" />}
        {list.kind === 'error' && <LoadError text={list.text} onRetry={() => void load()} />}
        {list.kind === 'ready' && !list.items.length && <p className="nx-set-empty">{show === 'open' ? 'Nothing open. Add one above, or ask Jarvis.' : 'Nothing finished yet.'}</p>}
        {list.kind === 'ready' && list.items.length > 0 && (
          <ul className="nx-todo-rows" aria-label={show === 'open' ? 'Open to-dos' : 'Finished to-dos'}>
            {list.items.map((item) =>
              editing === item.id ? (
                <li key={item.id} className="nx-todo-row" data-editing="true">
                  <TodoForm
                    initial={{ title: item.title, ...dueToForm(item.dueAt, item.allDay) }}
                    submitLabel="Save"
                    onCancel={() => setEditing(null)}
                    onSubmit={async (fields) => {
                      const res = await updateTodo(ipc, item.id, fields, fetchImpl);
                      if (!res.ok) return `Not saved: ${res.error}`;
                      setEditing(null);
                      await changed();
                      return '';
                    }}
                  />
                </li>
              ) : (
                <li key={item.id} className="nx-todo-row" data-due={item.done ? undefined : dueKind({ ...item, focus: item.focus })}>
                  <label className="nx-check nx-todo-check">
                    <input type="checkbox" checked={item.done} onChange={(e) => void toggle(item, e.target.checked)} aria-label={`${item.done ? 'Open again' : 'Done'}: ${item.title}`} />
                    <span className="nx-todo-row-title" data-done={item.done ? 'true' : undefined}>
                      {item.title}
                    </span>
                  </label>
                  {item.dueAt && <span className="nx-micro nx-todo-row-due">{dueLabel(item)}</span>}
                  <span className="nx-todo-row-actions">
                    {!item.done && (
                      <button type="button" className="nx-icon-btn nx-icon-btn-small" onClick={() => setEditing(item.id)} aria-label={`Edit ${item.title}`} title="Edit">
                        <Icon name="edit" size={14} />
                      </button>
                    )}
                    <ConfirmButton
                      label={
                        <>
                          <Icon name="trash" size={13} />
                          <span className="nx-visually-hidden">Delete {item.title}</span>
                        </>
                      }
                      question="Delete it?"
                      yes="Delete"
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
    <section className="nx-set-group nx-todo-add" aria-label="Add a to-do">
      <TodoForm
        key={round}
        initial={{ title: '', date: '', time: '' }}
        submitLabel="Add"
        onSubmit={async (fields) => {
          const res = await addTodo(ipc, fields, fetchImpl);
          if (!res.ok) return `Not added: ${res.error}`;
          setRound((r) => r + 1);
          onAdded();
          return '';
        }}
      />
    </section>
  );
}

/** Title + optional due day and time. `onSubmit` answers '' when it worked, else the problem. */
export function TodoForm({
  initial,
  submitLabel,
  onSubmit,
  onCancel,
}: {
  initial: { title: string; date: string; time: string };
  submitLabel: string;
  onSubmit: (fields: { title: string; dueAt: string | null; allDay: boolean }) => Promise<string>;
  onCancel?: () => void;
}) {
  const [title, setTitle] = useState(initial.title);
  const [date, setDate] = useState(initial.date);
  const [time, setTime] = useState(initial.time);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const ids = useId();

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return setError('Write what to do first.');
    const due = dueFromForm(date, time);
    if (!due.ok) return setError(due.error);
    setBusy(true);
    setError('');
    const problem = await onSubmit({ title: title.trim(), dueAt: due.dueAt, allDay: due.allDay });
    setBusy(false);
    if (problem) setError(problem);
  };

  return (
    <form className="nx-todo-form" onSubmit={(e) => void submit(e)} noValidate>
      <div className="nx-field nx-todo-form-title">
        <label className="nx-set-label" htmlFor={`${ids}-title`}>
          To-do
        </label>
        <input id={`${ids}-title`} className="nx-input" value={title} maxLength={300} onChange={(e) => setTitle(e.target.value)} placeholder="Call the bank" aria-invalid={error && !title.trim() ? true : undefined} />
      </div>
      <div className="nx-field">
        <label className="nx-set-label" htmlFor={`${ids}-date`}>
          Due <span className="nx-optional">(optional)</span>
        </label>
        <input id={`${ids}-date`} className="nx-input" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
      </div>
      <div className="nx-field">
        <label className="nx-set-label" htmlFor={`${ids}-time`}>
          Time <span className="nx-optional">(optional)</span>
        </label>
        <input id={`${ids}-time`} className="nx-input nx-input-time" type="time" value={time} onChange={(e) => setTime(e.target.value)} />
      </div>
      <div className="nx-todo-form-actions">
        <button type="submit" className="nx-btn nx-btn-primary nx-btn-small" disabled={busy}>
          {submitLabel}
        </button>
        {onCancel && (
          <button type="button" className="nx-btn nx-btn-ghost nx-btn-small" onClick={onCancel}>
            Cancel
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
