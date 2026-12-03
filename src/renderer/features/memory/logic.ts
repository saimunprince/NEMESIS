/**
 * The Memory page's data rules, without React: turning the memory service's rows into what the
 * page shows (where a memory came from, how sure Jarvis is, whether it was replaced or
 * contradicted), and the service's reason codes into plain sentences.
 */
import type { EmbeddingStatus, MemoryEvent, MemoryRow, MemorySource, MemoryStatus, RecallItem } from '../../types/ipc';

export interface MemoryView {
  id: number;
  text: string;
  type: string;
  source: MemorySource;
  /** 0..1 */
  confidence: number;
  status: MemoryStatus;
  pinned: boolean;
  createdAt: number | null;
  updatedAt: number | null;
  /** The id of the memory that replaced this one. */
  replacedBy: number | null;
}

export type Filter = 'current' | 'pinned' | 'maybe' | 'replaced';

export const FILTERS: readonly { id: Filter; label: string }[] = [
  { id: 'current', label: 'All current' },
  { id: 'pinned', label: 'Always remembered' },
  { id: 'maybe', label: 'Maybe' },
  { id: 'replaced', label: 'Replaced' },
];

/** memory:list arguments for a filter. "Maybe" is filtered here (the service has no source filter). */
export function listArgs(filter: Filter): { status: MemoryStatus[]; pinned?: boolean; limit: number } {
  if (filter === 'pinned') return { status: ['active'], pinned: true, limit: 500 };
  if (filter === 'replaced') return { status: ['superseded'], limit: 500 };
  return { status: ['active', 'candidate'], limit: 500 };
}

const SOURCES: readonly MemorySource[] = ['user_said', 'inferred', 'imported', 'tool', 'legacy'];

/** Older rows have no `source`: it follows from `origin`, as the store does it. */
function sourceOf(source: unknown, origin: unknown): MemorySource {
  if (typeof source === 'string' && (SOURCES as readonly string[]).includes(source)) return source as MemorySource;
  switch (origin) {
    case 'stated':
    case 'manual':
      return 'user_said';
    case 'assistant_tool':
    case 'agent_action':
      return 'tool';
    case 'imported':
      return 'imported';
    case 'inferred':
      return 'inferred';
    default:
      return 'legacy';
  }
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

export function fromRow(row: MemoryRow): MemoryView {
  return {
    id: Number(row.id),
    text: String(row.text_original ?? ''),
    type: String(row.type || 'other'),
    source: sourceOf(row.source, row.origin),
    confidence: num(row.confidence) ?? 1,
    status: row.status,
    pinned: row.pinned === true || row.pinned === 1,
    createdAt: num(row.recorded_at) ?? num(row.mentioned_at),
    updatedAt: num(row.updated_at),
    replacedBy: num(row.superseded_by),
  };
}

/** A recall hit (search) as a list row. Only memories; conversation lines are left out. */
export function fromRecall(item: RecallItem): MemoryView | null {
  if (item.kind !== 'memory') return null;
  return {
    id: Number(item.id),
    text: String(item.text ?? ''),
    type: String(item.type || 'other'),
    source: sourceOf(item.source, item.origin),
    confidence: num(item.confidence) ?? 1,
    status: item.status ?? (item.past ? 'superseded' : 'active'),
    pinned: item.pinned === true,
    createdAt: num(item.when),
    updatedAt: null,
    replacedBy: null,
  };
}

/** A guess, not something the user said: shown with "(maybe)". */
export function isMaybe(m: Pick<MemoryView, 'source' | 'status'>): boolean {
  return m.status === 'candidate' || m.source === 'inferred';
}

export function applyFilter(items: MemoryView[], filter: Filter): MemoryView[] {
  return filter === 'maybe' ? items.filter(isMaybe) : items;
}

export const SOURCE_LABELS: Record<MemorySource, string> = {
  user_said: 'You said',
  inferred: 'Inferred (maybe)',
  imported: 'Imported',
  tool: 'Noted by Jarvis',
  legacy: 'Earlier version',
};

export const SOURCE_HINTS: Record<MemorySource, string> = {
  user_said: 'You told Jarvis this, or wrote it yourself.',
  inferred: 'Jarvis worked this out from your conversations. It is treated as a maybe until you confirm it.',
  imported: 'Came in from a memory file you imported.',
  tool: 'Jarvis saved this during a conversation.',
  legacy: 'Saved by an older version of the app.',
};

export const TYPE_LABELS: Record<string, string> = {
  identity: 'About you',
  preference: 'Preference',
  relationship: 'People',
  project: 'Project',
  routine: 'Routine',
  event: 'Event',
  opinion: 'Opinion',
  instruction: 'Instruction',
  other: 'Other',
};

export const typeLabel = (type: string) => TYPE_LABELS[type] ?? type;

export function confidenceText(c: number): string {
  const pct = Math.round(Math.max(0, Math.min(1, c)) * 100);
  return `${pct}%`;
}

const dateFmt = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
const dateTimeFmt = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });

export function dateText(ms: number | null | undefined, withTime = false): string {
  if (!ms) return '—';
  return (withTime ? dateTimeFmt : dateFmt).format(new Date(ms));
}

/** One line per change in a memory's history. */
export function describeEvent(e: MemoryEvent): string {
  const who = e.actor === 'user' ? 'You' : e.actor === 'system' || e.actor === 'digest' ? 'Jarvis' : e.actor === 'voice' ? 'Jarvis (in a conversation)' : 'Jarvis';
  switch (e.op) {
    case 'add':
      return `${who} saved it`;
    case 'update':
      return `${who} edited it`;
    case 'pin':
      return `${who} set it to always remember`;
    case 'unpin':
      return `${who} stopped always remembering it`;
    case 'forget':
      return `${who} forgot it`;
    case 'supersede':
      return 'Replaced by a newer memory';
    case 'contradiction':
      return 'A newer memory says something different';
    case 'weaken':
      return 'Jarvis became less sure of it';
    case 'confirm':
      return 'You confirmed it';
    case 'promote':
      return 'Heard again, so Jarvis is now sure of it';
    case 'import':
      return 'Imported';
    default:
      return `${who}: ${e.op.replace(/_/g, ' ')}`;
  }
}

/** Marks from the history: was it contradicted, was it replaced? */
export function marksFrom(history: MemoryEvent[], m: Pick<MemoryView, 'status' | 'replacedBy'>): { contradicted: boolean; replaced: boolean } {
  return {
    contradicted: history.some((e) => e.op === 'contradiction' || e.cause === 'contradiction' || e.op === 'weaken'),
    replaced: m.status === 'superseded' || m.replacedBy != null || history.some((e) => e.op === 'supersede'),
  };
}

/** The service's reason codes, as sentences. */
export function reasonText(reason: string | undefined, fallback = 'That did not work.'): string {
  const r = String(reason || '');
  if (r.startsWith('pin_limit_count')) return `The always-remember list is full (${r.split(':')[1] || 'the most'} memories). Unpin one first.`;
  if (r.startsWith('pin_limit_chars')) return 'The always-remember list is full (too much text). Unpin one first.';
  switch (r) {
    case 'paused':
      return 'Memory is paused. Turn it back on to save or change memories.';
    case 'not_initialised':
    case 'off':
      return 'Memory is not running in this app.';
    case 'not_active':
      return 'Only current memories can be set to always remember.';
    case 'too_long':
      return 'Too long for one memory. Split it into two.';
    case 'empty':
      return 'Write something first.';
    case 'secret_only':
      return 'That looks like a password or code, which is never stored.';
    case 'not_found':
      return 'That memory is no longer there.';
    case 'bad_model':
      return 'That model name is not valid.';
    case 'cancelled':
      return 'Cancelled.';
    case 'bad_file':
      return 'That file is not a memory export.';
    default:
      return fallback;
  }
}

/** Any memory:* answer → error text, or '' when it worked. */
export function errorOf(result: unknown, fallback?: string): string {
  if (!result || typeof result !== 'object') return fallback ?? 'No answer.';
  const r = result as { ok?: boolean; reason?: string; code?: string; message?: string; error?: string };
  if (r.ok !== false) return '';
  if (r.code === 'no_bridge' || r.code === 'not_allowed' || r.code === 'ipc_failed') return r.message || 'The app did not answer.';
  if (r.reason === 'error') return r.error || fallback || 'Something went wrong.';
  return reasonText(r.reason, r.message || fallback);
}

export const EMBED_STATES: Record<string, string> = {
  off: 'Off: no Ollama server set',
  ready: 'Ready',
  indexing: 'Indexing…',
  down: 'Ollama is not answering',
  model_missing: 'Model not found on the Ollama server',
};

export function embeddingLine(e: EmbeddingStatus | undefined): string {
  if (!e) return 'Unknown';
  const state = EMBED_STATES[e.state] ?? e.state;
  if (!e.enabled) return state;
  return `${state} · ${e.indexed} of ${e.total} indexed`;
}

/** 0..100 for the progress bar. */
export function embeddingPercent(e: EmbeddingStatus | undefined): number {
  if (!e || !e.total) return 0;
  return Math.round((Math.min(e.indexed, e.total) / e.total) * 100);
}
