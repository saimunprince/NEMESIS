/**
 * The classic lane's work desk, driven from this interface.
 *
 * A typed job goes to the main process (`voice-beta:work-task`), which hands it to the voice
 * engine's work desk: the same Claude Code brain, safety checks, approval questions and screen
 * control as Jarvis Voice, run in the background (jarvis-voice/jarvis_voice/work.py). Steps and the
 * final report come back as `voice-beta:work` events. `voice-beta:work-stop` stops the job,
 * `voice-beta:work-status` reads where it is, `voice-beta:work-warm` / `-idle` keep the engine
 * ready while the classic lane is chosen.
 *
 * Nothing starts while Jarvis is locked (facelock:status is asked before every start).
 */
import type { IpcClient } from './ipc';
import type { TaskStep, TaskSummary } from '../types/ipc';
import { readStatus } from '../features/facelock/logic';
import { lx } from '../features/lane/strings';
import { toolKind } from '../state/coreState';

/** A work-desk job in the shape of the task list (features/panels TasksPanel). */
export interface DeskJob extends TaskSummary {
  desk: true;
  /** Stop was asked and the desk has not confirmed the end yet. */
  stopping?: boolean;
  /** The running step looks at or controls the screen (known only when the event names its tool). */
  screen?: boolean;
}

export type DeskEvent =
  | { kind: 'started'; task: string; origin: 'task' | 'notice' | 'followup'; text: string }
  | { kind: 'step'; task: string; step: number; label: string; tool: string }
  | { kind: 'step_failed'; task: string; step: number; output: string }
  | { kind: 'done'; task: string; origin: 'task' | 'notice' | 'followup'; status: 'completed' | 'failed' | 'stopped'; report: string; steps: number; error: string };

export type StartResult = { ok: true; task: string; joined: boolean; duplicate: boolean } | { ok: false; code: string; message: string };
export type WarmResult = { ok: true; ready: boolean; code: string } | { ok: false; code: string };

/** Can the desk take a job? "unknown" until the engine was asked (warm, or a first job). */
export type DeskReady = { state: 'unknown' | 'checking' | 'ready' } | { state: 'blocked'; code: string };

/** The channels of the work desk; typed here because types/ipc.ts does not list them yet. */
type Invoke = (channel: string, args?: unknown) => Promise<unknown>;
type Listen = (channel: string, cb: (payload: unknown) => void) => () => void;

const STORE_KEY = 'jarvis-next:work-desk';
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_TEXT = 8000;
const MAX_STEPS = 8;

const str = (v: unknown, max: number) => (typeof v === 'string' ? v : '').slice(0, max);
const origin = (v: unknown) => (v === 'notice' || v === 'followup' ? v : 'task');

function randomId(prefix: string): string {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  return `${prefix}-${[...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
}

interface Stored {
  desk: string;
  task?: string;
  goal?: string;
}

function readStored(): Stored | null {
  try {
    const raw = JSON.parse(sessionStorage.getItem(STORE_KEY) || 'null') as Stored | null;
    return raw && typeof raw.desk === 'string' && ID.test(raw.desk) ? raw : null;
  } catch {
    return null;
  }
}

function writeStored(value: Stored): void {
  try {
    sessionStorage.setItem(STORE_KEY, JSON.stringify(value));
  } catch {
    /* a reload then starts a fresh desk */
  }
}

export class WorkDesk {
  /** This window's desk at the engine. Kept across a reload so a running job is found again. */
  readonly deskId: string;
  private readonly invoke: Invoke;
  private open: DeskJob[] = [];
  private readonly listeners = new Set<() => void>();
  private readonly eventListeners = new Set<(event: DeskEvent) => void>();
  private offWork: (() => void) | null = null;
  private recovered = false;
  private ready: DeskReady = { state: 'unknown' };

  constructor(private readonly ipc: IpcClient) {
    this.invoke = ipc.invoke as unknown as Invoke;
    const stored = readStored();
    this.deskId = stored?.desk ?? randomId('next');
    if (!stored) writeStored({ desk: this.deskId });
    this.offWork = (ipc.on as unknown as Listen)('voice-beta:work', (payload) => this.onWork(payload));
  }

  /** Open jobs (the same array until something changes). */
  jobs = (): DeskJob[] => this.open;

  /** What the engine last said about taking jobs (the same object until it changes). */
  readiness = (): DeskReady => this.ready;

  get busy(): boolean {
    return this.open.length > 0;
  }

  has(id: string): boolean {
    return this.open.some((j) => j.id === id);
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** The desk's steps and reports, for the conversation. */
  onEvent(listener: (event: DeskEvent) => void): () => void {
    this.eventListeners.add(listener);
    return () => this.eventListeners.delete(listener);
  }

  /** True while Face Lock holds Jarvis locked (asked from the main process each time). */
  async locked(): Promise<boolean> {
    const raw = await this.ipc.invoke('facelock:status');
    return readStatus(raw && (raw as { ok?: boolean }).ok === false ? null : raw).locked;
  }

  /** Hand a job to the desk. A job already running takes the text as a new instruction. */
  async start(text: string, userName = ''): Promise<StartResult> {
    const body = text.trim().slice(0, MAX_TEXT);
    if (!body) return { ok: false, code: 'bad_request', message: '' };
    if (await this.locked()) return { ok: false, code: 'locked', message: '' };
    const running = this.open[0];
    const task = randomId('task');
    const res = (await this.invoke('voice-beta:work-task', { desk: this.deskId, task, text: body, userName: userName.slice(0, 60), intent: running ? 'update' : 'task' })) as
      | { ok?: boolean; task?: unknown; joined?: unknown; duplicate?: unknown; code?: unknown; message?: unknown }
      | null
      | undefined;
    if (!res || res.ok !== true) {
      const code = str(res?.code, 60) || 'engine_failed';
      // A refusal for this text only says nothing about the desk itself.
      if (code !== 'bad_request' && code !== 'stopped_by_user') this.setReady({ state: 'blocked', code });
      return { ok: false, code, message: str(res?.message, 300) };
    }
    this.setReady({ state: 'ready' });
    const id = ID.test(str(res.task, 64)) ? str(res.task, 64) : task;
    const joined = res.joined === true;
    if (!joined && !this.has(id)) this.add(id, body);
    return { ok: true, task: id, joined, duplicate: res.duplicate === true };
  }

  /** Stop the running job. True when the desk had one to stop. */
  async stop(): Promise<boolean> {
    if (this.open.length) this.patch(this.open[0].id, { stopping: true, progress: lx('lane.deskStopping') });
    const res = (await this.invoke('voice-beta:work-stop', { desk: this.deskId })) as { ok?: boolean; stopped?: boolean } | null | undefined;
    const stopped = Boolean(res && res.ok === true && res.stopped === true);
    // Nothing was running at the engine (it stopped or was restarted): ask what is true now.
    if (!stopped) await this.refresh();
    return stopped;
  }

  /** The classic lane was chosen: start the engine now so the first job begins at once. */
  async warm(): Promise<WarmResult> {
    if (await this.locked()) {
      this.setReady({ state: 'blocked', code: 'locked' });
      return { ok: false, code: 'locked' };
    }
    this.setReady({ state: 'checking' });
    const res = (await this.invoke('voice-beta:work-warm')) as { ok?: boolean; warmed?: boolean; code?: unknown } | null | undefined;
    if (!res || res.ok !== true) {
      const code = str(res?.code, 60) || 'engine_failed';
      this.setReady({ state: 'blocked', code });
      return { ok: false, code };
    }
    const code = str(res.code, 60);
    const ready = res.warmed === true && !code;
    this.setReady(ready ? { state: 'ready' } : { state: 'blocked', code: code || 'engine_failed' });
    return { ok: true, ready, code };
  }

  /** The classic lane was left: the engine may stop once no job is running. */
  async idle(): Promise<void> {
    this.setReady({ state: 'unknown' });
    await this.invoke('voice-beta:work-idle');
  }

  /**
   * Ask the engine where the desk is. A job it reports that this page does not know (the window
   * was reloaded while it ran) is listed again; a job the engine no longer has is taken off.
   */
  async refresh(): Promise<void> {
    const res = (await this.invoke('voice-beta:work-status', { desk: this.deskId })) as { ok?: boolean; busy?: boolean; task?: unknown; steps?: unknown; stopping?: boolean } | null | undefined;
    if (!res || res.ok !== true) return;
    const task = str(res.task, 64);
    if (res.busy === true && ID.test(task)) {
      if (!this.has(task)) {
        const stored = readStored();
        this.add(task, stored?.task === task && stored.goal ? stored.goal : lx('lane.deskRecovered'));
      }
      if (res.stopping) this.patch(task, { stopping: true, progress: lx('lane.deskStopping') });
    } else if (res.busy !== true && this.open.length) {
      this.open = [];
      this.changed();
    }
  }

  /** Once per page: find a job that was running before a reload. */
  async recover(): Promise<void> {
    if (this.recovered) return;
    this.recovered = true;
    if (readStored()?.task) await this.refresh();
  }

  dispose(): void {
    this.offWork?.();
    this.offWork = null;
    this.listeners.clear();
    this.eventListeners.clear();
  }

  // ── internals ─────────────────────────────────────────────────────────────

  private add(id: string, goal: string): void {
    const job: DeskJob = { desk: true, id, agent: lx('lane.deskAgent'), goal, status: 'running', progress: '', question: '', result: '', steps: [] };
    this.open = [...this.open.filter((j) => j.id !== id), job];
    writeStored({ desk: this.deskId, task: id, goal: goal.slice(0, 300) });
    this.changed();
  }

  private patch(id: string, patch: Partial<DeskJob>): void {
    if (!this.has(id)) return;
    this.open = this.open.map((j) => (j.id === id ? { ...j, ...patch } : j));
    this.changed();
  }

  private remove(id: string): void {
    if (!this.has(id)) return;
    this.open = this.open.filter((j) => j.id !== id);
    if (!this.open.length) writeStored({ desk: this.deskId });
    this.changed();
  }

  private setReady(next: DeskReady): void {
    this.ready = next;
    this.changed();
  }

  private changed(): void {
    this.listeners.forEach((l) => l());
  }

  private emit(event: DeskEvent): void {
    this.eventListeners.forEach((l) => l(event));
  }

  /** One `voice-beta:work` event. Events of another desk (the classic page's) are not ours. */
  private onWork(payload: unknown): void {
    const e = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>;
    if (e.desk !== this.deskId) return;
    const task = str(e.task, 64);
    if (!ID.test(task)) return;
    const job = this.open.find((j) => j.id === task);

    if (e.kind === 'started') {
      const from = origin(e.origin);
      const text = str(e.text, 300);
      // The desk began on its own: a follow-up instruction, or a background command that ended.
      if (!job) this.add(task, text || lx(from === 'followup' ? 'lane.deskFollowup' : from === 'notice' ? 'lane.deskNotice' : 'lane.deskRecovered'));
      this.emit({ kind: 'started', task, origin: from, text });
    } else if (e.kind === 'step') {
      const label = str(e.label, 160);
      const step = Number(e.step) || 0;
      if (job) {
        const steps: TaskStep[] = [...(job.steps ?? []).map((s) => (s.status === 'started' ? { ...s, status: 'done' } : s)), { text: label || `#${step}`, status: 'started' }].slice(-MAX_STEPS);
        this.patch(task, { steps, rounds: step, screen: toolKind(str(e.tool, 80)) === 'vision', ...(job.stopping ? null : { progress: label }) });
      }
      this.emit({ kind: 'step', task, step, label, tool: str(e.tool, 80) });
    } else if (e.kind === 'step_failed') {
      if (job) {
        const steps = [...(job.steps ?? [])];
        const last = steps.length - 1;
        if (last >= 0 && steps[last].status === 'started') steps[last] = { ...steps[last], status: 'failed' };
        this.patch(task, { steps });
      }
      this.emit({ kind: 'step_failed', task, step: Number(e.step) || 0, output: str(e.output, 400) });
    } else if (e.kind === 'job') {
      // A long command the brain left running in the background, or its end.
      const label = str(e.label, 160);
      if (job && label && !job.stopping) this.patch(task, { progress: label });
    } else if (e.kind === 'done') {
      const status = e.status === 'completed' || e.status === 'stopped' ? e.status : 'failed';
      this.remove(task);
      this.emit({ kind: 'done', task, origin: origin(e.origin), status, report: str(e.report, 6000), steps: Number(e.steps) || 0, error: str(e.error, 600) });
    }
  }
}

const desks = new WeakMap<IpcClient, WorkDesk>();

/** The one desk of a page (one per IPC client, so tests each get their own). */
export function deskFor(ipc: IpcClient): WorkDesk {
  let desk = desks.get(ipc);
  if (!desk) {
    desk = new WorkDesk(ipc);
    desks.set(ipc, desk);
  }
  return desk;
}

/** Is this task one of the work desk's jobs (they are stopped through the desk, not the task list)? */
export function isDeskJob(task: { desk?: unknown } | null | undefined): task is DeskJob {
  return Boolean(task && (task as { desk?: unknown }).desk === true);
}
