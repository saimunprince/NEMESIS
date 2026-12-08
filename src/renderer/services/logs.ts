/**
 * The app's own event log for this window (Status → Logs). The classic interface kept the same kind
 * of list in the page ("CORE_LOG_STREAM"): connection, engine, tool and error events of this run.
 *
 * Only real events are recorded: every line comes from an action the conversation really took
 * (hooks/useJarvis.ts hands each one to `recordAction`). Nothing is written to disk.
 *
 * Privacy: what you and Jarvis say is never logged (only its length); a tool's target and result are
 * left out (they can hold file paths, file text or search words); every remaining text goes through
 * `redact`, which masks keys, tokens and the user folder name.
 */
import { cx, type CxKey } from '../features/chat/strings';
import type { ChatAction } from '../state/chatMachine';

export type LogLevel = 'info' | 'tool' | 'success' | 'warning' | 'error';
export const LOG_LEVELS: readonly LogLevel[] = ['info', 'tool', 'success', 'warning', 'error'];

export interface LogEntry {
  id: number;
  at: number;
  level: LogLevel;
  text: string;
  /** Extra facts, already redacted: name → value. */
  meta?: Record<string, string>;
}

/** The newest lines kept; older ones drop off. */
export const MAX_LOGS = 300;
const MAX_TEXT = 400;
const MASK = '[hidden]';

// Words come from features/chat/strings.ts until the shared tables carry these keys.
const s = (key: string, vars?: Record<string, string | number>) => cx(key as CxKey, vars);

/** Mask anything that looks like a key, token or password, and the Windows / macOS / Linux user folder name. */
export function redact(input: unknown): string {
  let text = typeof input === 'string' ? input : input == null ? '' : String(input);
  text = text
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{6,}/gi, `$1 ${MASK}`)
    // name = value pairs whose name says it is secret
    .replace(/\b((?:api[_-]?key|access[_-]?token|refresh[_-]?token|token|secret|password|passwd|pwd|authorization|auth|cookie|session[_-]?id|key)["']?\s*[=:]\s*["']?)([^\s"',;&}]+)/gi, `$1${MASK}`)
    // well-known key shapes
    .replace(/\bsk-[A-Za-z0-9_-]{8,}/g, MASK)
    .replace(/\bAIza[0-9A-Za-z_-]{10,}/g, MASK)
    .replace(/\bgh[pousr]_[A-Za-z0-9]{10,}/g, MASK)
    .replace(/\bxox[abprs]-[A-Za-z0-9-]{8,}/g, MASK)
    .replace(/\beyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]*/g, MASK)
    // any long unbroken run of key-like characters
    .replace(/[A-Za-z0-9_+/=-]{32,}/g, MASK)
    // e-mail addresses
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, MASK)
    // the user folder name in a path
    .replace(/([A-Za-z]:[\\/]+Users[\\/]+)[^\\/\s"']+/gi, `$1${MASK}`)
    .replace(/(\/(?:Users|home)\/)[^/\s"']+/g, `$1${MASK}`);
  text = text.replace(/\s+/g, ' ').trim();
  return text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT - 1)}…` : text;
}

function cleanMeta(meta?: Record<string, unknown>): Record<string, string> | undefined {
  if (!meta) return undefined;
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(meta)) {
    if (value === undefined || value === null || value === '') continue;
    const text = redact(typeof value === 'object' ? '' : value);
    if (text) out[name] = text;
  }
  return Object.keys(out).length ? out : undefined;
}

export interface LogStore {
  add(level: LogLevel, text: string, meta?: Record<string, unknown>, at?: number): void;
  entries(): readonly LogEntry[];
  subscribe(listener: () => void): () => void;
  /** One conversation action → at most one line. */
  recordAction(action: ChatAction, at?: number): void;
}

export function createLogStore(max = MAX_LOGS): LogStore {
  let list: readonly LogEntry[] = [];
  let nextId = 1;
  const listeners = new Set<() => void>();
  // Tool id → its label, so "finished" can name the tool.
  const tools = new Map<string, string>();
  let lastEngine = '';
  let lastBackground = 0;
  let lastVoice = '';

  const add: LogStore['add'] = (level, text, meta, at = Date.now()) => {
    const clean = redact(text);
    if (!clean) return;
    const entry: LogEntry = { id: nextId++, at, level, text: clean, ...(cleanMeta(meta) ? { meta: cleanMeta(meta) } : null) };
    list = [...list, entry].slice(-max);
    listeners.forEach((fn) => fn());
  };

  const recordAction: LogStore['recordAction'] = (action, at) => {
    switch (action.type) {
      case 'engine': {
        const key = `${action.state}:${action.error ?? ''}`;
        if (key === lastEngine) return;
        lastEngine = key;
        return add(action.state === 'error' ? 'error' : 'info', s('logs.ev.engine', { state: action.state }), action.state === 'error' ? { error: action.error } : undefined, at);
      }
      case 'connect-start':
        return add('info', s('logs.ev.connectStart'), undefined, at);
      case 'connect-webrtc':
        return add('info', s('logs.ev.line'), { agent: action.agent ? 'yes' : 'no' }, at);
      case 'connected':
        return add('success', s('logs.ev.connected'), undefined, at);
      case 'connect-failed':
        return add('error', action.title, { detail: action.detail }, at);
      case 'disconnected':
        return add('warning', s('logs.ev.disconnected'), { reason: action.reason }, at);
      case 'user-typed':
        // The words themselves are never logged.
        return action.text.trim() ? add('info', s('logs.ev.typed'), { characters: action.text.trim().length }, at ?? action.at) : undefined;
      case 'user-transcript':
        return action.text.trim() ? add('info', s('logs.ev.spoken'), { characters: action.text.trim().length }, at ?? action.at) : undefined;
      case 'reply-end':
        return add('info', s('logs.ev.replyEnd'), undefined, at);
      case 'tool-start': {
        const again = tools.has(action.id);
        tools.set(action.id, action.label);
        if (tools.size > 200) tools.delete(tools.keys().next().value as string);
        if (again) return;
        return add('tool', s('logs.ev.toolStart', { label: action.label }), { tool: action.tool }, at ?? action.at);
      }
      case 'tool-done': {
        const label = tools.get(action.id);
        if (!label) return;
        tools.delete(action.id);
        return add(action.ok ? 'success' : 'warning', s(action.ok ? 'logs.ev.toolDone' : 'logs.ev.toolFailed', { label }), { ms: action.ms }, at);
      }
      case 'tool-summary':
        // The one-line result can quote what the user saved or searched: only the outcome is kept.
        return add(action.ok ? 'success' : 'warning', s(action.ok ? 'logs.ev.toolDone' : 'logs.ev.toolFailed', { label: action.label }), { tool: action.tool }, at ?? action.at);
      case 'floor-quiet':
        return add('info', s('logs.ev.quiet'), undefined, at);
      case 'background':
        if (action.count === lastBackground) return;
        lastBackground = action.count;
        return add('info', s('logs.ev.background', { count: Math.max(0, action.count) }), undefined, at);
      case 'voice':
        if (action.state === lastVoice) return;
        lastVoice = action.state;
        return add('info', s('logs.ev.voice', { state: action.state }), undefined, at);
      case 'stop':
        return add('warning', s('logs.ev.stopped'), undefined, at);
      case 'notice':
        return add('info', action.text, { detail: action.detail }, at ?? action.at);
      case 'error':
        return add('error', action.text, { detail: action.detail, ...(action.fatal ? { fatal: 'yes' } : null) }, at ?? action.at);
      default:
        // Streaming text, speaking flags, thoughts and interim hearing are not log lines.
        return;
    }
  };

  return {
    add,
    recordAction,
    entries: () => list,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

let shared: LogStore | null = null;

/** The window's one log (created on first use). */
export function logs(): LogStore {
  if (!shared) shared = createLogStore();
  return shared;
}

/** Tests only: start from an empty log. */
export function resetLogsForTests(): void {
  shared = null;
}

const pad = (n: number) => String(n).padStart(2, '0');

export function logTime(at: number): string {
  const d = new Date(at);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/** The lines as plain text for the clipboard: time, level, text, then each extra fact. */
export function logsAsText(entries: readonly LogEntry[]): string {
  return entries
    .map((e) => {
      const head = `[${logTime(e.at)}] ${e.level.toUpperCase()} ${e.text}`;
      const meta = e.meta ? Object.entries(e.meta).map(([k, v]) => `    ${k}: ${v}`) : [];
      return [head, ...meta].join('\n');
    })
    .join('\n');
}
