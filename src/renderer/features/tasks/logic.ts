import { t, type MessageKey } from '../../i18n';
import type { IpcClient } from '../../services/ipc';
import type { TaskCommand, TaskSummary } from '../../types/ipc';
import { deskFor, isDeskJob } from '../../services/workDesk';

/** Work the brain started in the background (jarvis_voice/tasks), and what the user can do with it. */

export type TaskAction = 'pause' | 'resume' | 'cancel';

export const OPEN_STATES = new Set(['queued', 'running', 'waiting', 'blocked', 'paused', 'needs_input', 'interrupted']);

/** The buttons a task offers in its state. */
export function actionsFor(task: Pick<TaskSummary, 'status'> & { desk?: boolean; stopping?: boolean }): TaskAction[] {
  // A job of the classic work desk can only be stopped (the desk has no pause).
  if (isDeskJob(task)) return task.stopping ? [] : ['cancel'];
  const out: TaskAction[] = [];
  if (task.status === 'running' || task.status === 'queued') out.push('pause');
  // 'interrupted' (a restart stopped it mid-work): it goes on only when the user resumes it.
  if (task.status === 'paused' || task.status === 'interrupted') out.push('resume');
  if (OPEN_STATES.has(task.status)) out.push('cancel');
  return out;
}

export const ACTION_LABEL: Record<TaskAction, MessageKey> = { pause: 'task.pause', resume: 'task.resume', cancel: 'task.stop' };

export const STATUS_LABEL: Record<string, MessageKey> = {
  queued: 'task.queued',
  running: 'task.running',
  waiting: 'task.queued',
  blocked: 'task.paused',
  paused: 'task.paused',
  needs_input: 'task.needsInput',
  interrupted: 'task.interrupted',
  done: 'task.done',
  failed: 'task.failed',
  cancelled: 'task.cancelled',
  stopped: 'task.cancelled',
};

/** Plan I13 (jarvis_voice/tasks/runner.py): why a task paused at its own token or cost limit. */
const LIMIT_LINE: Record<string, MessageKey> = { budget_tokens: 'task.limitTokens', budget_cost: 'task.limitCost' };

/** The one line under the goal: the question, the progress, or how it ended. */
export function taskLine(task: TaskSummary): string {
  if (task.status === 'needs_input') return task.question || '';
  if (task.status === 'paused' && task.reason && LIMIT_LINE[task.reason]) return t(LIMIT_LINE[task.reason]);
  if (OPEN_STATES.has(task.status)) return task.progress || '';
  return task.result || task.reason || '';
}

export type StepMark = 'done' | 'now' | 'check' | 'failed' | 'todo';

export function stepMark(status: string): StepMark {
  if (status === 'done') return 'done';
  if (status === 'started') return 'now';
  if (status === 'needs_verify') return 'check';
  if (status === 'failed') return 'failed';
  return 'todo';
}

/** Send one command. Answers `{ ok, task?, error? }`; never throws. */
export async function runTaskCommand(ipc: IpcClient, command: TaskCommand): Promise<{ ok: boolean; task?: TaskSummary; error?: string }> {
  if (command.action === 'steer' && !command.note.trim()) return { ok: false, error: 'empty' };
  // A job of the classic work desk is stopped through the desk (voice-beta:work-stop), not the task list.
  const desk = deskFor(ipc);
  if (desk.has(command.id)) {
    if (command.action !== 'cancel') return { ok: false, error: 'failed' };
    await desk.stop();
    return { ok: true };
  }
  const args: TaskCommand = command.action === 'steer' ? { ...command, note: command.note.trim().slice(0, 2000) } : command;
  const res = await ipc.invoke('voice-beta:tasks', args);
  const task = res && typeof res === 'object' && 'task' in res && res.task && typeof res.task === 'object' ? (res.task as TaskSummary) : undefined;
  if (res && res.ok) return { ok: true, task };
  const r = (res || {}) as { code?: string; message?: string };
  return { ok: false, task, error: r.code === 'engine_off' ? 'engine_off' : r.message || r.code || 'failed' };
}
