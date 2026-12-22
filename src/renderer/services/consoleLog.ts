/**
 * The side panel's Console: what Jarvis is doing, line by line, as it happens. Each tool it uses
 * (its label, the command or arguments it sent, shortened, and how it ended with a short result or
 * reason), approvals it asked for, the brain's turns, engine and connection changes, errors (a 429
 * from the provider too) and the Status → Problems entries as main records them.
 *
 * Every line comes from something the app really did: the conversation's actions (hooks/useJarvis.ts
 * hands each one to `recordAction`), the approval questions and the problems list
 * (features/console/useConsoleFeeds.ts). It lives in memory only, the newest MAX_CONSOLE lines.
 *
 * Privacy: every text goes through `mask` (services/mask.ts, the same rules main uses for Problems):
 * keys, tokens, passwords, e-mail addresses and the user folder name are hidden. What you and Jarvis
 * say is not shown (only that a turn started). Typed text and secret-looking arguments are never
 * shown, only their length. A tool's result can be page or file text: it is a short excerpt,
 * marked as one.
 */
import { t } from '../i18n';
import type { ChatAction } from '../state/chatMachine';
import type { ProblemItem } from '../types/ipc';
import { isControlStep, stepTarget } from '../state/turnSteps';
import { logTime } from './logs';
import { mask } from './mask';

export type ConsoleLevel = 'info' | 'ok' | 'warn' | 'error';
export type ConsoleKind = 'tool' | 'turn' | 'engine' | 'link' | 'approval' | 'problem' | 'note';

export interface ConsoleLine {
  id: number;
  at: number;
  level: ConsoleLevel;
  kind: ConsoleKind;
  text: string;
  /** The command or arguments a tool was sent, already shortened and masked. */
  args?: string;
  /** A short result, reason or detail, already masked. */
  detail?: string;
  /** `detail` is an excerpt of what a tool read (page or file text), not the app's own words. */
  excerpt?: boolean;
}

export type ConsoleFilter = 'all' | 'tools' | 'errors';

/** The newest lines kept; older ones drop off. */
export const MAX_CONSOLE = 500;
const MAX_TEXT = 200;
const MAX_ARGS = 120;
const MAX_DETAIL = 160;

/** Squash whitespace, cut to `max` characters, then mask. */
export function shorten(input: unknown, max: number): string {
  const raw = typeof input === 'string' ? input : input == null ? '' : typeof input === 'object' ? safeJson(input) : String(input);
  // Mask before cutting, so a key cut in half is still recognised as one.
  const text = mask(raw).replace(/\s+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value) ?? '';
  } catch {
    return '';
  }
}

/** Argument names whose value is never shown: it can be a secret. */
const SECRET_ARG = /pass(word|wd|phrase)?|pwd|secret|token|api[_-]?key|^key$|credential|auth|cookie|otp|pin|cvv|card/i;
/** Argument names whose value is what was typed or written: only its length is shown. */
const TEXT_ARG = /^(text|content|body|message|html|markdown|value|input|data|note|reply|prompt)$/i;
const hostOf = (value: string): string => {
  try {
    const url = new URL(value);
    return url.host ? url.host + (url.pathname && url.pathname !== '/' ? url.pathname : '') : value;
  } catch {
    return value;
  }
};
const length = (text: string) => t('console.chars', { n: [...text].length });

/**
 * One short line for the command or arguments a tool was sent. Screen and browser steps use the
 * same line as the stage's action trail (turnSteps.ts `stepTarget`); others list their arguments,
 * with typed text and secrets reduced to their length.
 */
export function argsLine(tool: string | undefined, args: unknown): string {
  if (args === undefined || args === null || args === '') return '';
  const name = tool || '';
  if (isControlStep(name)) return shorten(stepTarget(name, args), MAX_ARGS);
  if (typeof args !== 'object' || Array.isArray(args)) return shorten(args, MAX_ARGS);
  const parts: string[] = [];
  for (const [key, value] of Object.entries(args as Record<string, unknown>)) {
    if (value === undefined || value === null || value === '') continue;
    let shown: string;
    if (SECRET_ARG.test(key)) shown = t('console.hidden');
    else if (typeof value === 'string') shown = TEXT_ARG.test(key) ? length(value) : /^(url|href|link|uri)$/i.test(key) ? hostOf(value) : value;
    else if (typeof value === 'number' || typeof value === 'boolean') shown = String(value);
    else shown = safeJson(value);
    parts.push(`${key}=${shown.replace(/\s+/g, ' ').slice(0, 80)}`);
  }
  return shorten(parts.join(' '), MAX_ARGS);
}

export interface ConsoleStore {
  add(line: Omit<ConsoleLine, 'id' | 'at'> & { at?: number }): void;
  entries(): readonly ConsoleLine[];
  subscribe(listener: () => void): () => void;
  clear(): void;
  /** One conversation action → at most one line. */
  recordAction(action: ChatAction, at?: number): void;
  /** A Status → Problems entry (new, or counted again). Already masked by main; masked again here. */
  recordProblem(item: ProblemItem): void;
  /** The engine asked before an irreversible action. */
  recordApproval(summary: string, at?: number): void;
  recordApprovalClosed(at?: number): void;
  /** When the store began: problems recorded before it are not shown. */
  readonly since: number;
}

export function createConsoleStore(max = MAX_CONSOLE, now: () => number = () => Date.now()): ConsoleStore {
  let list: readonly ConsoleLine[] = [];
  let nextId = 1;
  const listeners = new Set<() => void>();
  // Tool id → its label and name, so "finished" can name the tool.
  const tools = new Map<string, { label: string; tool?: string }>();
  // Problem id → the count already shown.
  const problems = new Map<number, number>();
  let lastEngine = '';
  let lastBackground = 0;
  let lastVoice = '';
  let thinking = false;
  const since = now();
  const emit = () => listeners.forEach((fn) => fn());

  const add: ConsoleStore['add'] = ({ at = now(), text, args, detail, ...rest }) => {
    const clean = shorten(text, MAX_TEXT);
    if (!clean) return;
    const a = args ? shorten(args, MAX_ARGS) : '';
    const d = detail ? shorten(detail, MAX_DETAIL) : '';
    const line: ConsoleLine = { ...rest, id: nextId++, at, text: clean, ...(a ? { args: a } : null), ...(d ? { detail: d } : null) };
    if (!d) delete line.excerpt;
    // Lines arrive in time order, except a problem read a moment later: it goes where it belongs.
    let i = list.length;
    while (i > 0 && list[i - 1].at > at) i -= 1;
    const next = [...list.slice(0, i), line, ...list.slice(i)];
    list = next.length > max ? next.slice(-max) : next;
    emit();
  };

  const toolName = (tool?: string) => (tool ? ` · ${tool}` : '');

  const recordAction: ConsoleStore['recordAction'] = (action, at) => {
    switch (action.type) {
      case 'engine': {
        const key = `${action.state}:${action.error ?? ''}`;
        if (key === lastEngine) return;
        lastEngine = key;
        return add({ level: action.state === 'error' ? 'error' : action.state === 'ready' ? 'ok' : 'info', kind: 'engine', text: t('console.engine', { state: action.state }), detail: action.state === 'error' ? action.error ?? undefined : undefined, at });
      }
      case 'connect-start':
        return add({ level: 'info', kind: 'link', text: t('console.connecting'), at });
      case 'connected':
        return add({ level: 'ok', kind: 'link', text: t('console.connected'), at });
      case 'connect-failed':
        return add({ level: 'error', kind: 'link', text: action.title, detail: action.detail, at });
      case 'disconnected':
        return add({ level: 'warn', kind: 'link', text: t('console.disconnected'), detail: action.reason, at });
      case 'user-typed':
      case 'user-transcript':
        // The words themselves are not shown.
        if (!action.text.trim()) return;
        thinking = false;
        return add({ level: 'info', kind: 'turn', text: t(action.type === 'user-typed' ? 'console.turnTyped' : 'console.turnSpoken'), at: at ?? action.at });
      case 'thinking':
        // The brain's thoughts stream in small pieces: one line per turn says it is thinking.
        if (thinking || !action.text.trim()) return;
        thinking = true;
        return add({ level: 'info', kind: 'turn', text: t('console.thinking'), at });
      case 'reply-end':
        return add({ level: 'info', kind: 'turn', text: t('console.replyEnd'), at });
      case 'turn-idle':
        thinking = false;
        return add({ level: 'ok', kind: 'turn', text: t('console.turnEnd'), at });
      case 'floor-quiet':
        return add({ level: 'info', kind: 'turn', text: t('console.quiet'), at });
      case 'tool-start': {
        const again = tools.has(action.id);
        tools.set(action.id, { label: action.label, tool: action.tool });
        if (tools.size > 300) tools.delete(tools.keys().next().value as string);
        if (again) return;
        return add({ level: 'info', kind: 'tool', text: `▶ ${action.label}${toolName(action.tool)}`, args: action.args || action.target, at: at ?? action.at });
      }
      case 'tool-done': {
        const known = tools.get(action.id);
        if (!known) return;
        tools.delete(action.id);
        const ms = typeof action.ms === 'number' && action.ms >= 0 ? ` (${action.ms < 1000 ? `${Math.round(action.ms)} ms` : `${(action.ms / 1000).toFixed(1)} s`})` : '';
        return add({
          level: action.ok ? 'ok' : 'error',
          kind: 'tool',
          text: `${action.ok ? '✓' : '✗'} ${known.label}${toolName(known.tool)}${ms}`,
          detail: action.result,
          excerpt: Boolean(action.result) && action.ok,
          at,
        });
      }
      case 'tool-summary': {
        // An app tool this page ran: one line with what it was sent and how it ended. Its engine
        // step (tool-start) then ends without a second line: the same call is not reported twice.
        if (tools.has(action.id)) tools.delete(action.id);
        else for (const [id, known] of tools) if (known.tool === action.tool) { tools.delete(id); break; }
        return add({
          level: action.ok ? 'ok' : 'error',
          kind: 'tool',
          text: `${action.ok ? '✓' : '✗'} ${action.label}${toolName(action.tool)}`,
          args: action.args,
          detail: action.ok ? action.summary : action.reason || action.summary,
          excerpt: action.ok,
          at: at ?? action.at,
        });
      }
      case 'file-made':
        return add({ level: 'ok', kind: 'tool', text: action.label, detail: action.file.name, at: at ?? action.at });
      case 'local-turn':
        return add({ level: 'info', kind: 'turn', text: t('console.local'), at: at ?? action.at });
      case 'background':
        if (action.count === lastBackground) return;
        lastBackground = action.count;
        return add({ level: 'info', kind: 'engine', text: t('console.background', { count: Math.max(0, action.count) }), detail: action.label, at });
      case 'voice':
        if (action.state === lastVoice) return;
        lastVoice = action.state;
        return add({ level: 'info', kind: 'link', text: t('console.voice', { state: action.state }), at });
      case 'stop':
        return add({ level: 'warn', kind: 'turn', text: t('console.stopped'), at });
      case 'interpreter':
        return add({ level: 'info', kind: 'note', text: t(action.on ? 'console.interpOn' : 'console.interpOff'), at });
      case 'notice':
        return add({ level: 'info', kind: 'note', text: action.text, detail: action.detail, at: at ?? action.at });
      case 'error':
        return add({ level: 'error', kind: action.fatal ? 'engine' : 'note', text: action.text, detail: action.detail, at: at ?? action.at });
      default:
        // Streaming text, speaking flags and interim hearing are not console lines.
        return;
    }
  };

  const recordProblem: ConsoleStore['recordProblem'] = (item) => {
    if (!item || typeof item.id !== 'number' || item.lastAt < since) return;
    // A tool that failed in this window is already a line of its own.
    if (item.source === 'tool') return;
    const shown = problems.get(item.id) ?? 0;
    if (item.count <= shown) return;
    problems.set(item.id, item.count);
    if (problems.size > 1000) problems.delete(problems.keys().next().value as number);
    const level: ConsoleLevel = item.kind === 'error' || item.kind === 'failed' ? 'error' : 'warn';
    const again = shown > 0 ? ` (×${item.count})` : '';
    add({ level, kind: 'problem', text: `${t('console.problem', { source: item.source })} ${item.title}${again}`, detail: [item.why, item.where].filter(Boolean).join(' · '), at: item.lastAt });
  };

  return {
    add,
    recordAction,
    recordProblem,
    recordApproval: (summary, at) => add({ level: 'info', kind: 'approval', text: t('console.approvalAsked'), detail: summary, at }),
    recordApprovalClosed: (at) => add({ level: 'info', kind: 'approval', text: t('console.approvalClosed'), at }),
    entries: () => list,
    clear() {
      list = [];
      emit();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    since,
  };
}

/** The lines a filter keeps: Tools = tool calls and approvals, Errors = errors and warnings. */
export function filterLines(lines: readonly ConsoleLine[], filter: ConsoleFilter): readonly ConsoleLine[] {
  if (filter === 'tools') return lines.filter((l) => l.kind === 'tool' || l.kind === 'approval');
  if (filter === 'errors') return lines.filter((l) => l.level === 'error' || l.level === 'warn');
  return lines;
}

/** The lines as plain text for the clipboard. */
export function consoleAsText(lines: readonly ConsoleLine[]): string {
  return lines
    .map((l) => {
      const head = `[${logTime(l.at)}] ${l.level.toUpperCase().padEnd(5)} ${l.text}`;
      const more = [l.args ? `    $ ${l.args}` : '', l.detail ? `    ${l.excerpt ? `${t('console.excerpt')}: ` : ''}${l.detail}` : ''].filter(Boolean);
      return [head, ...more].join('\n');
    })
    .join('\n');
}

let shared: ConsoleStore | null = null;

/** The window's one console (created on first use). */
export function consoleLog(): ConsoleStore {
  if (!shared) shared = createConsoleStore();
  return shared;
}

/** Tests only: start from an empty console. */
export function resetConsoleForTests(): void {
  shared = null;
}
