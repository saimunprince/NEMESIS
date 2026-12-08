/**
 * The Visual Hub: pages the brain draws, one at a time, streamed as they are written.
 *
 *   this page ──voice-beta:visual-run {run, kind:'page', system, prompt}──> main ──> engine visual.py
 *   engine ──stdout "visual" started / delta / done──> main ──voice-beta:visual──> here
 *
 * A request comes from the brain's show_visual tool or from the prompt box on the hub. A new one
 * stops the one still drawing. The last few visuals of this session stay in the list. Never throws.
 */
import type { IpcClient } from '../ipc';
import type { VisualEvent } from '../../types/ipc';
import { brainErrorText } from '../brainErrors';
import { DESIGNER_SYSTEM, buildVisualPrompt } from './designer';
import { MAX_PAGE_CHARS, extractHtml, pageTitle } from './html';

export type VisualStatus = 'starting' | 'drawing' | 'done' | 'failed' | 'stopped';

export interface VisualItem {
  id: string;
  title: string;
  /** The title was cut from the brief: the page's own <title> replaces it when the page is done. */
  autoTitle?: boolean;
  brief: string;
  origin: 'brain' | 'user';
  status: VisualStatus;
  /** Everything the brain wrote so far (raw, before extractHtml). */
  raw: string;
  error: string;
  truncated: boolean;
  startedAt: number;
  endedAt: number | null;
}

export interface HubState {
  items: VisualItem[];
  /** The visual on screen (null = none yet). */
  shownId: string | null;
  /** Bumped by every new request, so the app can bring the hub forward. */
  requests: number;
  lastOrigin: 'brain' | 'user' | null;
}

export const MAX_ITEMS = 6;
/** The app's own clock for one page (the engine gives up at 200 s). */
export const VISUAL_TIMEOUT_MS = 180_000;

export const initialHubState: HubState = { items: [], shownId: null, requests: 0, lastOrigin: null };

export type HubAction =
  | { type: 'request'; id: string; title: string; autoTitle?: boolean; brief: string; origin: 'brain' | 'user'; at: number }
  | { type: 'started'; id: string }
  | { type: 'delta'; id: string; text: string }
  | { type: 'done'; id: string; status: 'done' | 'failed' | 'stopped'; error?: string; truncated?: boolean; at: number }
  | { type: 'show'; id: string }
  | { type: 'remove'; id: string };

const live = (s: VisualStatus) => s === 'starting' || s === 'drawing';

/** Pure state step (tested on its own). Events for unknown runs are ignored. */
export function hubReducer(state: HubState, action: HubAction): HubState {
  const patch = (id: string, change: (item: VisualItem) => VisualItem): HubState => {
    const at = state.items.findIndex((i) => i.id === id);
    if (at < 0) return state;
    const next = change(state.items[at]);
    if (next === state.items[at]) return state;
    return { ...state, items: state.items.map((i, n) => (n === at ? next : i)) };
  };
  switch (action.type) {
    case 'request': {
      const item: VisualItem = { id: action.id, title: action.title, autoTitle: action.autoTitle, brief: action.brief, origin: action.origin, status: 'starting', raw: '', error: '', truncated: false, startedAt: action.at, endedAt: null };
      return { items: [item, ...state.items.filter((i) => i.id !== action.id)].slice(0, MAX_ITEMS), shownId: action.id, requests: state.requests + 1, lastOrigin: action.origin };
    }
    case 'started':
      return patch(action.id, (i) => (live(i.status) ? { ...i, status: 'drawing' } : i));
    case 'delta':
      return patch(action.id, (i) => (live(i.status) && i.raw.length < MAX_PAGE_CHARS ? { ...i, status: 'drawing', raw: (i.raw + action.text).slice(0, MAX_PAGE_CHARS) } : i));
    case 'done':
      return patch(action.id, (i) => {
        if (!live(i.status)) return i;
        // "done" with nothing usable is a failure, said plainly.
        const page = extractHtml(i.raw);
        const empty = action.status === 'done' && !page;
        const title = i.autoTitle && page ? pageTitle(page) || i.title : i.title;
        return { ...i, title, status: empty ? 'failed' : action.status, error: empty ? brainErrorText('empty') : action.error || '', truncated: Boolean(action.truncated), endedAt: action.at };
      });
    case 'show':
      return state.items.some((i) => i.id === action.id) ? { ...state, shownId: action.id } : state;
    case 'remove': {
      const items = state.items.filter((i) => i.id !== action.id);
      return { ...state, items, shownId: state.shownId === action.id ? items[0]?.id ?? null : state.shownId };
    }
  }
}

export interface VisualRequest {
  brief: string;
  title?: string;
  /** Change the page on screen instead of drawing a new one. */
  change?: boolean;
  origin: 'brain' | 'user';
}

export type RequestResult = { ok: true; id: string; changed: boolean } | { ok: false; code: string; text: string };

export interface HubOptions {
  ipc: IpcClient;
  now?: () => number;
  newId?: () => string;
  timeoutMs?: number;
}

let counter = 0;
const defaultId = () => `vis-${Date.now().toString(36)}-${(++counter).toString(36)}`;

export class VisualHub {
  private state: HubState = initialHubState;
  private readonly listeners = new Set<() => void>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private off: (() => void) | null = null;
  private readonly now: () => number;
  private readonly newId: () => string;
  private readonly timeoutMs: number;

  constructor(private readonly opts: HubOptions) {
    this.now = opts.now ?? (() => Date.now());
    this.newId = opts.newId ?? defaultId;
    this.timeoutMs = opts.timeoutMs ?? VISUAL_TIMEOUT_MS;
    this.off = opts.ipc.on('voice-beta:visual', (event) => this.onEvent(event));
  }

  getState = (): HubState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** The visual on screen. */
  shown(): VisualItem | null {
    return this.state.items.find((i) => i.id === this.state.shownId) ?? null;
  }

  /** The visual still being drawn, if any. */
  running(): VisualItem | null {
    return this.state.items.find((i) => live(i.status)) ?? null;
  }

  show(id: string): void {
    this.dispatch({ type: 'show', id });
  }

  remove(id: string): void {
    const item = this.state.items.find((i) => i.id === id);
    if (item && live(item.status)) void this.stop(id);
    this.dispatch({ type: 'remove', id });
  }

  /** Draw a page (or change the one on screen). Answers once the engine took it or refused it. */
  async request(req: VisualRequest): Promise<RequestResult> {
    const brief = String(req.brief || '').trim();
    if (!brief) return { ok: false, code: 'bad_request', text: 'Say what to draw.' };
    const current = req.change ? this.shown() : null;
    const currentPage = current && current.status === 'done' ? extractHtml(current.raw) : '';
    const changed = Boolean(currentPage);
    const given = String(req.title || '').trim().slice(0, 120) || (changed && current ? current.title : '');
    const title = given || shortTitle(brief);

    const previous = this.running();
    if (previous) await this.stop(previous.id);

    const id = this.newId();
    this.dispatch({ type: 'request', id, title, autoTitle: !given, brief, origin: req.origin, at: this.now() });
    const res = await this.opts.ipc.invoke('voice-beta:visual-run', { run: id, kind: 'page', system: DESIGNER_SYSTEM, prompt: buildVisualPrompt({ brief, title: req.title, current: currentPage || undefined }) });
    if (!res || !res.ok) {
      const code = (res && 'code' in res && res.code) || 'failed';
      const text = brainErrorText(code, (res as { message?: string })?.message);
      this.dispatch({ type: 'done', id, status: 'failed', error: text, at: this.now() });
      return { ok: false, code, text };
    }
    // Stopped (or removed) while it was still starting: that stop came before main knew the run, so say it again.
    const now = this.state.items.find((i) => i.id === id);
    if (!now || now.status === 'stopped') {
      await this.opts.ipc.invoke('voice-beta:visual-stop', { run: id });
      return { ok: true, id, changed };
    }
    this.timers.set(
      id,
      setTimeout(() => {
        this.timers.delete(id);
        const item = this.state.items.find((i) => i.id === id);
        if (!item || !live(item.status)) return;
        void this.opts.ipc.invoke('voice-beta:visual-stop', { run: id });
        this.dispatch({ type: 'done', id, status: 'failed', error: brainErrorText('timeout'), at: this.now() });
      }, this.timeoutMs),
    );
    return { ok: true, id, changed };
  }

  /** Stop the page being drawn (what was written so far stays). */
  async stop(id = this.running()?.id): Promise<void> {
    if (!id) return;
    this.dispatch({ type: 'done', id, status: 'stopped', at: this.now() });
    this.clearTimer(id);
    await this.opts.ipc.invoke('voice-beta:visual-stop', { run: id });
  }

  dispose(): void {
    this.off?.();
    this.off = null;
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    this.listeners.clear();
  }

  private onEvent(event: VisualEvent): void {
    const id = String(event?.run || '');
    if (!id) return;
    if (event.kind === 'started') this.dispatch({ type: 'started', id });
    else if (event.kind === 'delta' && typeof event.text === 'string') this.dispatch({ type: 'delta', id, text: event.text });
    else if (event.kind === 'done') {
      this.clearTimer(id);
      const status = event.status === 'done' || event.status === 'stopped' ? event.status : 'failed';
      this.dispatch({ type: 'done', id, status, error: status === 'failed' ? brainErrorText(event.error, event.detail) : '', truncated: event.truncated, at: this.now() });
    }
  }

  private clearTimer(id: string): void {
    const timer = this.timers.get(id);
    if (timer) clearTimeout(timer);
    this.timers.delete(id);
  }

  private dispatch(action: HubAction): void {
    const next = hubReducer(this.state, action);
    if (next === this.state) return;
    this.state = next;
    for (const listener of [...this.listeners]) listener();
  }
}

function shortTitle(brief: string): string {
  const line = brief.replace(/\s+/g, ' ').trim();
  return line.length > 60 ? `${line.slice(0, 59)}…` : line;
}

const hubs = new WeakMap<IpcClient, VisualHub>();

/** One hub per IPC client (the page has one; tests make their own). */
export function visualHubFor(ipc: IpcClient): VisualHub {
  let hub = hubs.get(ipc);
  if (!hub) {
    hub = new VisualHub({ ipc });
    hubs.set(ipc, hub);
  }
  return hub;
}
