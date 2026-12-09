import { useCallback, useContext, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { t } from '../i18n';
import { ipc as sharedIpc } from '../services/ipc';
import { loadOpenTodos, type Todo } from '../services/todos';
import { setTodoDone } from '../services/personalData';
import type { TaskSummary } from '../types/ipc';
import { SessionDepsContext } from './useJarvis';
import { deskFor } from '../services/workDesk';

export type Loadable<T> = { status: 'loading' } | { status: 'ready'; value: T } | { status: 'unavailable'; reason: string };

export interface Brain {
  provider: string;
  model: string;
  mode: 'cloud' | 'custom';
}

const PROVIDER_NAMES: Record<string, string> = { anthropic: 'Claude', gemini: 'Gemini', openrouter: 'OpenRouter', groq: 'Groq', ollama: 'Ollama' };

export const providerName = (id: string) => PROVIDER_NAMES[id] || id;

const ACTIVE = new Set(['queued', 'running', 'waiting', 'blocked', 'paused', 'needs_input']);

/**
 * Real data for the side panels: open to-dos, background tasks and the configured brain.
 * Each panel shows "loading", the data, or an honest "not available" — never made-up content.
 */
export function useDashboard(engineState: string, connection = 'offline') {
  const deps = useContext(SessionDepsContext);
  const client = deps.ipc ?? sharedIpc();
  const fetchImpl = deps.fetchImpl;
  const [todos, setTodos] = useState<Loadable<Todo[]>>({ status: 'loading' });
  // How many are open in all (the list itself is cut short for the panel).
  const [todoTotal, setTodoTotal] = useState<number | undefined>(undefined);
  const [tasks, setTasks] = useState<Loadable<TaskSummary[]>>({ status: 'loading' });
  const [brain, setBrain] = useState<Loadable<Brain>>({ status: 'loading' });

  const refreshTodos = useCallback(async () => {
    const result = await loadOpenTodos(client, fetchImpl);
    setTodos(result.ok ? { status: 'ready', value: result.todos } : { status: 'unavailable', reason: result.reason });
    setTodoTotal(result.ok ? result.total : undefined);
  }, [client, fetchImpl]);

  const [todoError, setTodoError] = useState('');

  /** Tick a to-do off from the left panel: gone at once, back if the store refuses. */
  const completeTodo = useCallback(
    async (id: string) => {
      setTodoError('');
      setTodos((current) => (current.status === 'ready' ? { status: 'ready', value: current.value.filter((t) => t.id !== id) } : current));
      const res = await setTodoDone(client, id, true, fetchImpl);
      if (!res.ok) setTodoError(t('todo.notTicked', { error: res.error }));
      await refreshTodos();
    },
    [client, fetchImpl, refreshTodos],
  );

  const refreshTasks = useCallback(async () => {
    const result = await client.invoke('voice-beta:tasks', { action: 'list' });
    if (result.ok) setTasks({ status: 'ready', value: (result.tasks ?? []).filter((t) => t && ACTIVE.has(t.status)) });
    else setTasks({ status: 'unavailable', reason: result.code || 'unknown' });
  }, [client]);

  /** One task changed (an event, or the answer to a Pause / Resume / Stop / reply). */
  const applyTask = useCallback((task: TaskSummary) => {
    if (!task || typeof task.id !== 'string') return;
    setTasks((current) => {
      const list = current.status === 'ready' ? current.value.filter((t) => t.id !== task.id) : [];
      return { status: 'ready', value: ACTIVE.has(task.status) ? [task, ...list] : list };
    });
  }, []);

  const refreshBrain = useCallback(async () => {
    const result = await client.invoke('voice-beta:get-config');
    if (result.ok) setBrain({ status: 'ready', value: { provider: result.provider, model: result.models?.[result.provider] || '', mode: result.mode } });
    else setBrain({ status: 'unavailable', reason: result.code || 'unknown' });
  }, [client]);

  useEffect(() => {
    void refreshTodos();
    void refreshTasks();
    void refreshBrain();
    const timer = setInterval(() => void refreshTodos(), 60_000);
    const onFocus = () => {
      void refreshTodos();
      void refreshBrain();
    };
    window.addEventListener('focus', onFocus);
    const offTask = client.on('voice-beta:task', applyTask);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', onFocus);
      offTask();
    };
  }, [client, refreshTodos, refreshTasks, refreshBrain, applyTask]);

  // A new conversation uses the brain as saved now: show that one.
  useEffect(() => {
    if (connection === 'online') void refreshBrain();
  }, [connection, refreshBrain]);

  // The task list comes from the engine: ask again once it is up.
  useEffect(() => {
    if (engineState === 'ready') void refreshTasks();
  }, [engineState, refreshTasks]);

  // Jobs of the classic work desk (services/workDesk.ts) are background work too: they lead the list.
  // They come from the desk's own events, so they show even while the engine's task list cannot be read.
  const desk = deskFor(client);
  const deskJobs = useSyncExternalStore(desk.subscribe, desk.jobs);
  const allTasks = useMemo<Loadable<TaskSummary[]>>(() => {
    if (!deskJobs.length) return tasks;
    return { status: 'ready', value: [...deskJobs, ...(tasks.status === 'ready' ? tasks.value : [])] };
  }, [tasks, deskJobs]);

  return { todos, todoTotal, tasks: allTasks, brain, refreshTodos, refreshTasks, applyTask, completeTodo, todoError };
}
