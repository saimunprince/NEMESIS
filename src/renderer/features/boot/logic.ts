import type { MessageKey } from '../../i18n';

/**
 * The start-up sequence: one row per subsystem the page really asks about when it opens. A row is
 * "pending" until its own answer arrives; nothing is timed, staged or invented. The sequence ends
 * when every row has an answer, when the user skips it, or at BOOT_LIMIT_MS (rows still pending
 * then say so).
 */
export type BootState = 'pending' | 'ready' | 'standby' | 'off' | 'unavailable';

export interface BootRow {
  id: 'interface' | 'model' | 'pc' | 'todos' | 'tasks' | 'wake' | 'engine';
  label: MessageKey;
  state: BootState;
  /** Extra words from the real answer (the model's name, the number of cores). */
  detail?: string;
}

type Load = 'loading' | 'ready' | 'unavailable';

export interface BootInput {
  /** The model setting: loading, ready with its name, or not available. */
  brain: { status: Load; name?: string };
  todos: Load;
  tasks: Load;
  /** The first machine sample: undefined while asked, null when it failed. */
  pc: { cores: number | null } | null | undefined;
  /** The wake word setting: null until answered. */
  wakeWord: boolean | null;
  engine: 'unknown' | 'stopped' | 'starting' | 'ready' | 'error';
}

/** Long enough to read, short enough not to be in the way. */
export const BOOT_MIN_MS = 1200;
/** A subsystem that has not answered by now is shown as not answering; the app opens anyway. */
export const BOOT_LIMIT_MS = 6000;
/** The sequence's own closing fade. */
export const BOOT_FADE_MS = 700;

const ofLoad = (l: Load): BootState => (l === 'loading' ? 'pending' : l === 'ready' ? 'ready' : 'unavailable');

export function bootRows(input: BootInput): BootRow[] {
  const engine: BootState = input.engine === 'ready' ? 'ready' : input.engine === 'error' ? 'unavailable' : input.engine === 'starting' ? 'pending' : 'standby';
  return [
    // This row is drawn by the interface it reports on.
    { id: 'interface', label: 'boot.interface', state: 'ready' },
    { id: 'model', label: 'boot.model', state: ofLoad(input.brain.status), detail: input.brain.status === 'ready' ? input.brain.name : undefined },
    { id: 'pc', label: 'boot.pc', state: input.pc === undefined ? 'pending' : input.pc === null ? 'unavailable' : 'ready', detail: input.pc?.cores ? String(input.pc.cores) : undefined },
    { id: 'todos', label: 'boot.todos', state: ofLoad(input.todos) },
    { id: 'tasks', label: 'boot.tasks', state: ofLoad(input.tasks) },
    { id: 'wake', label: 'boot.wake', state: input.wakeWord === null ? 'pending' : input.wakeWord ? 'ready' : 'off' },
    // The engine starts with the first message or the first word; asleep is its normal state here.
    { id: 'engine', label: 'boot.engine', state: engine },
  ];
}

/** Every row has its answer. A waking engine does not hold the sequence: it reports on the stage. */
export function bootSettled(rows: BootRow[]): boolean {
  return rows.every((row) => row.state !== 'pending' || row.id === 'engine');
}

const KEY = 'jarvis-next:boot';

export function bootEnabled(): boolean {
  try {
    return localStorage.getItem(KEY) !== 'off';
  } catch {
    return true;
  }
}

export function setBootEnabled(on: boolean): void {
  try {
    if (on) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, 'off');
  } catch {
    // Private mode: the choice lasts for this page only.
  }
}
