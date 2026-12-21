/**
 * The window's view of the workspaces (docs/JARVIS_WORKSPACE_PLAN.md Phase C).
 *
 * The Workspace Controller in the main process is the only writer (decision 0007). This store holds
 * no truth of its own: it shows the last answer it read, sends every change as a command, and
 * reads the state again when a `workspaces:event` says something changed (or when its own command
 * was answered: the event can arrive before or after, the revision decides). Never throws.
 *
 *   restore()  once at start ─ the whole state, crash recovery reported
 *   event      ─ revision newer than ours → list + get(active) again
 */
import type { IpcClient } from '../ipc';
import type { Workspace, WorkspaceClosed, WorkspacePanel, WorkspaceTemplate } from '../../types/ipc';

export type WorkspacesStatus = 'loading' | 'ready' | 'error';

export interface WorkspacesState {
  status: WorkspacesStatus;
  /** The refusal code when status is 'error' (unavailable, locked, not_ready, too_new, ...). */
  error: string;
  activeId: string | null;
  /** Open workspaces in strip order (no panels). */
  workspaces: Workspace[];
  closed: WorkspaceClosed[];
  /** The active workspace with its panels. */
  active: Workspace | null;
  revision: number;
  /** The last run ended without closing; what was saved came back. */
  recovered: boolean;
  /** The code of the last refused command, for a short note ('' = none). */
  lastError: string;
}

export const initialWorkspacesState: WorkspacesState = { status: 'loading', error: '', activeId: null, workspaces: [], closed: [], active: null, revision: 0, recovered: false, lastError: '' };

type Answer = { ok: boolean; code?: string; revision?: number; [key: string]: unknown } | null | undefined;
const codeOf = (res: Answer) => (res && typeof res.code === 'string' && res.code) || 'failed';

export class WorkspaceStore {
  private state: WorkspacesState = initialWorkspacesState;
  private readonly listeners = new Set<() => void>();
  private off: (() => void) | null = null;
  private refreshing: Promise<void> | null = null;
  private again = false;
  private started = false;
  private disposed = false;

  constructor(private readonly ipc: IpcClient) {}

  getState = (): WorkspacesState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Reads the whole state once and starts listening. Safe to call more than once. */
  async start(): Promise<void> {
    if (this.started) return;
    this.started = true;
    this.off = this.ipc.on('workspaces:event', (event) => {
      if (!event || typeof event !== 'object') return;
      if (event.type === 'restore-failed') {
        this.set({ status: 'error', error: typeof event.code === 'string' ? event.code : 'unavailable' });
        return;
      }
      if (typeof event.revision === 'number' && event.revision <= this.state.revision && this.state.status === 'ready') return;
      void this.refresh();
    });
    let res: Answer;
    try {
      res = (await this.ipc.invoke('workspaces:restore')) as Answer;
    } catch {
      res = null;
    }
    if (this.disposed) return;
    if (!res || !res.ok) {
      this.set({ status: 'error', error: res ? codeOf(res) : 'unavailable' });
      return;
    }
    const r = res as unknown as { activeId: string; recovered: boolean; workspaces: Workspace[]; closed: WorkspaceClosed[]; revision: number };
    const active = r.workspaces.find((w) => w.id === r.activeId) ?? null;
    this.set({
      status: 'ready',
      error: '',
      activeId: r.activeId,
      workspaces: r.workspaces.map(({ panels, ...w }) => ({ ...w, panelCount: panels?.length ?? 0 })),
      closed: r.closed ?? [],
      active,
      revision: r.revision ?? 0,
      recovered: Boolean(r.recovered),
    });
  }

  /** Reads the strip and the active workspace again. Calls that overlap are folded into one more read. */
  refresh(): Promise<void> {
    if (this.refreshing) {
      this.again = true;
      return this.refreshing;
    }
    this.refreshing = (async () => {
      do {
        this.again = false;
        await this.readOnce();
      } while (this.again && !this.disposed);
      this.refreshing = null;
    })();
    return this.refreshing;
  }

  private async readOnce(): Promise<void> {
    let list: Answer;
    try {
      list = (await this.ipc.invoke('workspaces:list')) as Answer;
    } catch {
      list = null;
    }
    if (this.disposed) return;
    if (!list || !list.ok) {
      // A failed read keeps what is on screen and says so; a locked app shows nothing.
      if (list && (list.code === 'locked' || list.code === 'signed_out')) this.set({ status: 'error', error: list.code });
      else this.set({ lastError: codeOf(list) });
      return;
    }
    const l = list as unknown as { activeId: string | null; workspaces: Workspace[]; closed: WorkspaceClosed[]; revision: number };
    let active: Workspace | null = null;
    if (l.activeId) {
      let got: Answer;
      try {
        got = (await this.ipc.invoke('workspaces:get', { id: l.activeId })) as Answer;
      } catch {
        got = null;
      }
      if (this.disposed) return;
      active = got && got.ok ? ((got as unknown as { workspace: Workspace }).workspace ?? null) : null;
    }
    this.set({ status: 'ready', error: '', activeId: l.activeId, workspaces: l.workspaces ?? [], closed: l.closed ?? [], active, revision: l.revision ?? this.state.revision });
  }

  /** Sends one command; a refusal is kept as `lastError`. Answers the controller's reply (or null). */
  private async command<T = Record<string, unknown>>(run: () => Promise<unknown>): Promise<(T & { ok: true }) | null> {
    let res: Answer;
    try {
      res = (await run()) as Answer;
    } catch {
      res = null;
    }
    if (this.disposed) return null;
    if (!res || !res.ok) {
      this.set({ lastError: codeOf(res) });
      return null;
    }
    if (this.state.lastError) this.set({ lastError: '' });
    if (!res.unchanged) void this.refresh();
    return res as unknown as T & { ok: true };
  }

  /** After a failed start (or a lock): read everything again. */
  async retry(): Promise<void> {
    this.off?.();
    this.off = null;
    this.started = false;
    this.set({ status: 'loading', error: '' });
    await this.start();
  }

  clearError(): void {
    if (this.state.lastError) this.set({ lastError: '' });
  }

  create(args: { title?: string; template?: WorkspaceTemplate; pinned?: boolean } = {}) {
    return this.command<{ workspace: Workspace; activeId: string | null }>(() => this.ipc.invoke('workspaces:create', args));
  }
  rename(id: string, title: string) {
    return this.command(() => this.ipc.invoke('workspaces:rename', { id, title }));
  }
  close(id: string) {
    return this.command(() => this.ipc.invoke('workspaces:close', { id }));
  }
  reopen(id?: string) {
    return this.command(() => this.ipc.invoke('workspaces:reopen', id ? { id } : undefined));
  }
  duplicate(id: string) {
    return this.command<{ workspace: Workspace }>(() => this.ipc.invoke('workspaces:duplicate', { id }));
  }
  reorder(ids: string[]) {
    return this.command(() => this.ipc.invoke('workspaces:reorder', { ids }));
  }
  pin(id: string, pinned: boolean) {
    return this.command(() => this.ipc.invoke('workspaces:pin', { id, pinned }));
  }
  switchTo(id: string) {
    if (id === this.state.activeId) return Promise.resolve(null);
    return this.command(() => this.ipc.invoke('workspaces:switch', { id }));
  }
  openPanel(workspaceId: string, type: string, extra: { title?: string; state?: Record<string, unknown> } = {}) {
    return this.command<{ panel: WorkspacePanel; existed?: boolean }>(() => this.ipc.invoke('workspaces:open-panel', { workspaceId, type, ...extra }));
  }
  /** A panel to another open workspace (at its end), or to `position` in its own. */
  movePanel(panelId: string, workspaceId?: string, position?: number) {
    return this.command<{ panel: WorkspacePanel }>(() => this.ipc.invoke('workspaces:move-panel', { panelId, ...(workspaceId ? { workspaceId } : {}), ...(position !== undefined ? { position } : {}) }));
  }
  closePanel(panelId: string) {
    return this.command(() => this.ipc.invoke('workspaces:close-panel', { panelId }));
  }
  /** Layout, active panel and panel states of one workspace, in one change. */
  save(workspaceId: string, args: { layout?: Record<string, unknown>; activePanelId?: string | null; panels?: { id: string; title?: string; state?: Record<string, unknown> }[] }) {
    return this.command(() => this.ipc.invoke('workspaces:save', { workspaceId, ...args }));
  }
  /** One workspace with its panels (also a closed or inactive one). */
  async get(id: string): Promise<Workspace | null> {
    if (this.state.active?.id === id) return this.state.active;
    try {
      const res = await this.ipc.invoke('workspaces:get', { id });
      return res && res.ok ? res.workspace : null;
    } catch {
      return null;
    }
  }

  dispose(): void {
    this.disposed = true;
    this.off?.();
    this.off = null;
    this.listeners.clear();
  }

  private set(patch: Partial<WorkspacesState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of [...this.listeners]) listener();
  }
}

const stores = new WeakMap<IpcClient, WorkspaceStore>();

/** One store per IPC client (the page has one; tests make their own). */
export function workspaceStoreFor(ipc: IpcClient): WorkspaceStore {
  let store = stores.get(ipc);
  if (!store) {
    store = new WorkspaceStore(ipc);
    stores.set(ipc, store);
  }
  return store;
}
