/**
 * The Memory page's data rules, without React: turning the memory service's rows into what the
 * page shows (where a memory came from, how sure Jarvis is, whether it was replaced or
 * contradicted), and the service's reason codes into plain sentences.
 */
import type { EmbeddingStatus, MemoryEvent, MemoryRow, MemorySource, MemoryStatus, RecallItem } from '../../types/ipc';
import { t, dateFormat, localDigits, type MessageKey } from '../../i18n';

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
  { id: 'current', get label() { return t('memory.filter.current'); } },
  { id: 'pinned', get label() { return t('memory.filter.pinned'); } },
  { id: 'maybe', get label() { return t('memory.filter.maybe'); } },
  { id: 'replaced', get label() { return t('memory.filter.replaced'); } },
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
  get user_said() {
    return t('memory.source.user_said');
  },
  get inferred() {
    return t('memory.source.inferred');
  },
  get imported() {
    return t('memory.source.imported');
  },
  get tool() {
    return t('memory.source.tool');
  },
  get legacy() {
    return t('memory.source.legacy');
  },
};

export const SOURCE_HINTS: Record<MemorySource, string> = {
  get user_said() {
    return t('memory.sourceHint.user_said');
  },
  get inferred() {
    return t('memory.sourceHint.inferred');
  },
  get imported() {
    return t('memory.sourceHint.imported');
  },
  get tool() {
    return t('memory.sourceHint.tool');
  },
  get legacy() {
    return t('memory.sourceHint.legacy');
  },
};

export const TYPE_LABELS: Record<string, string> = {
  get identity() {
    return t('memory.type.identity');
  },
  get preference() {
    return t('memory.type.preference');
  },
  get relationship() {
    return t('memory.type.relationship');
  },
  get project() {
    return t('memory.type.project');
  },
  get routine() {
    return t('memory.type.routine');
  },
  get event() {
    return t('memory.type.event');
  },
  get opinion() {
    return t('memory.type.opinion');
  },
  get instruction() {
    return t('memory.type.instruction');
  },
  get other() {
    return t('memory.type.other');
  },
};

export const typeLabel = (type: string) => TYPE_LABELS[type] ?? type;

export function confidenceText(c: number): string {
  const pct = Math.round(Math.max(0, Math.min(1, c)) * 100);
  return localDigits(`${pct}%`);
}

const dateFmt = dateFormat({ day: 'numeric', month: 'short', year: 'numeric' });
const dateTimeFmt = dateFormat({ day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });

export function dateText(ms: number | null | undefined, withTime = false): string {
  if (!ms) return '—';
  return (withTime ? dateTimeFmt : dateFmt).format(new Date(ms));
}

/** One line per change in a memory's history. */
export function describeEvent(e: MemoryEvent): string {
  const who = e.actor === 'user' ? t('chat.you') : e.actor === 'voice' ? t('memory.who.voice') : t('chat.jarvis');
  switch (e.op) {
    case 'add':
      return t('memory.ev.add', { who });
    case 'update':
      return t('memory.ev.update', { who });
    case 'pin':
      return t('memory.ev.pin', { who });
    case 'unpin':
      return t('memory.ev.unpin', { who });
    case 'forget':
      return t('memory.ev.forget', { who });
    case 'supersede':
      return t('memory.ev.supersede');
    case 'contradiction':
      return t('memory.ev.contradiction');
    case 'weaken':
      return t('memory.ev.weaken');
    case 'confirm':
      return t('memory.ev.confirm');
    case 'promote':
      return t('memory.ev.promote');
    case 'import':
      return t('memory.source.imported');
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
export function reasonText(reason: string | undefined, fallback: string = t('memory.r.fallback')): string {
  const r = String(reason || '');
  if (r.startsWith('pin_limit_count')) return r.split(':')[1] ? t('memory.r.pinCount', { count: r.split(':')[1] }) : t('memory.r.pinCountMost');
  if (r.startsWith('pin_limit_chars')) return t('memory.r.pinChars');
  switch (r) {
    case 'paused':
      return t('memory.r.paused');
    case 'not_initialised':
    case 'off':
      return t('memory.r.off');
    case 'not_active':
      return t('memory.r.notActive');
    case 'too_long':
      return t('memory.r.tooLong');
    case 'empty':
      return t('memory.r.empty');
    case 'secret_only':
      return t('memory.r.secret');
    case 'not_found':
      return t('memory.r.notFound');
    case 'bad_model':
      return t('memory.r.badModel');
    case 'cancelled':
      return t('memory.r.cancelled');
    case 'bad_file':
      return t('memory.r.badFile');
    case 'too_big':
      return t('memory.r.tooBig');
    case 'too_new':
      return t('memory.r.tooNew');
    default:
      return fallback;
  }
}

/** Any memory:* answer → error text, or '' when it worked. */
/**
 * Why a picture memory call failed: main's code said in the user's language (`photos.err.*`), else the
 * fallback. Main's own sentence is English and meant for the voice brain, so it is used only when main
 * gave no code; its technical answers (bad_input, error) never are.
 */
export function photoProblem(result: unknown, fallback: string): string {
  const r = (result && typeof result === 'object' ? result : {}) as { code?: unknown; text?: unknown; reason?: unknown };
  if (typeof r.code === 'string' && /^[A-Za-z]{1,40}$/.test(r.code)) {
    const key = `photos.err.${r.code}`;
    const said = t(key as MessageKey);
    if (said !== key) return said;
  }
  if (r.reason === 'bad_input' || r.reason === 'error' || r.reason === 'forbidden' || r.reason === 'not_initialised') return fallback;
  return typeof r.text === 'string' && r.text ? r.text : fallback;
}

export function errorOf(result: unknown, fallback?: string): string {
  if (!result || typeof result !== 'object') return fallback ?? t('memory.r.noAnswer');
  const r = result as { ok?: boolean; reason?: string; code?: string; message?: string; error?: string };
  if (r.ok !== false) return '';
  if (r.code === 'no_bridge' || r.code === 'not_allowed' || r.code === 'ipc_failed') return r.message || t('memory.r.appSilent');
  if (r.reason === 'error') return r.error || fallback || t('memory.r.wrong');
  return reasonText(r.reason, r.message || fallback);
}

export const EMBED_STATES: Record<string, string> = {
  get off() {
    return t('memory.embed.off');
  },
  get ready() {
    return t('memory.embed.ready');
  },
  get indexing() {
    return t('memory.embed.indexing');
  },
  get down() {
    return t('memory.embed.down');
  },
  get model_missing() {
    return t('memory.embed.model_missing');
  },
};

export function embeddingLine(e: EmbeddingStatus | undefined): string {
  if (!e) return t('memory.embedUnknown');
  const state = EMBED_STATES[e.state] ?? e.state;
  if (!e.enabled) return state;
  return t('memory.embedLine', { state, indexed: e.indexed, total: e.total });
}

/** 0..100 for the progress bar. */
export function embeddingPercent(e: EmbeddingStatus | undefined): number {
  if (!e || !e.total) return 0;
  return Math.round((Math.min(e.indexed, e.total) / e.total) * 100);
}
