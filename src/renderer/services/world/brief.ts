/**
 * "Your world": a short personal brief for today, written by the user's own brain (engine world.py).
 * The brain reads the memory folder (read-only, that folder only), searches the web a few times
 * through the app, and answers with JSON. These are the instructions, the parsing of the answer,
 * and the state of one run. The last brief is kept for the day in localStorage.
 */
import type { WorldEvent, WorldSource } from '../../types/ipc';
import { brainErrorText } from '../brainErrors';

export const BRIEF_SYSTEM = [
  'You write a short brief of today for one person, shown in the Jarvis desktop app.',
  '',
  'Your tools',
  '- Read, Glob and Grep work only inside the memory folder: the notes Jarvis keeps about this person. Look for an index file first, then read the few notes that tell you what they care about: their work, city, interests, plans and people they follow.',
  '- web_search finds what is happening now. Search for what matters to them: one focused, public topic per search. Never put private details in a search (no names of private people, addresses, health or money details). You have at most 5 searches; use them well.',
  '',
  'Then answer with one JSON object and nothing else (no Markdown fence, no text before or after):',
  '{"greeting": "one short line", "items": [{"title": "short headline", "summary": "two or three plain sentences", "why": "one short line on why it matters to them", "refs": [1, 2]}]}',
  '',
  'Rules',
  '- 3 to 6 items, the most relevant first.',
  '- "refs" are the numbers of the search sources ([n] in the search results) that back the item. Every item that reports news needs at least one. Never make up a number, a fact or a date.',
  '- Prefer concrete, dated news from your searches over general trends. Leave out anything you cannot back with a source or their own notes.',
  '- An item may also be a reminder from their own notes (a plan or date coming up); it then has no refs.',
  '- If the memory folder tells you nothing about them, write a general brief of the main world news and say so in the greeting.',
  '- Write in the language they use in their notes. If they write Bangla, write the brief in Bangla.',
  '- Plain, calm words. No hype, no emoji.',
].join('\n');

export function briefPrompt(now: Date, userName?: string): string {
  const day = new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(now);
  let zone = '';
  try {
    zone = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
  } catch {
    /* unknown */
  }
  return `Today is ${day}${zone ? ` (time zone ${zone})` : ''}.${userName ? ` The person is called ${userName}.` : ''} Write today's brief.`;
}

export interface BriefItem {
  title: string;
  summary: string;
  why: string;
  sources: WorldSource[];
}

export interface Brief {
  greeting: string;
  items: BriefItem[];
  /** The answer was not the JSON asked for: shown as plain text instead. */
  plain: string;
  /** Every source the searches found (for "all sources"). */
  sources: WorldSource[];
}

const text = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');

/** The brain's answer → items with their real links. Unknown numbers are dropped; nothing is made up. */
export function parseBrief(raw: string, sources: readonly WorldSource[]): Brief {
  const all = sources.filter((s) => s && /^https:\/\//i.test(s.uri));
  const answer = String(raw || '').trim();
  const start = answer.indexOf('{');
  const end = answer.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try {
      const data = JSON.parse(answer.slice(start, end + 1)) as { greeting?: unknown; items?: unknown };
      if (data && Array.isArray(data.items)) {
        const items: BriefItem[] = [];
        for (const it of data.items.slice(0, 10)) {
          if (!it || typeof it !== 'object') continue;
          const o = it as Record<string, unknown>;
          const title = text(o.title, 200);
          const summary = text(o.summary, 1200);
          if (!title && !summary) continue;
          const refs = Array.isArray(o.refs) ? o.refs : [];
          const linked: WorldSource[] = [];
          for (const r of refs) {
            const n = typeof r === 'number' ? r : Number.parseInt(String(r), 10);
            const source = Number.isInteger(n) && n >= 1 ? sources[n - 1] : undefined;
            if (source && /^https:\/\//i.test(source.uri) && !linked.some((l) => l.uri === source.uri)) linked.push(source);
          }
          items.push({ title, summary, why: text(o.why, 300), sources: linked.slice(0, 5) });
        }
        if (items.length) return { greeting: text(data.greeting, 300), items, plain: '', sources: all };
      }
    } catch {
      /* not JSON: shown as text below */
    }
  }
  return { greeting: '', items: [], plain: answer.replace(/```[a-z]*\n?|```/gi, '').trim().slice(0, 6000), sources: all };
}

/** The host name of a link, for the source chip. */
export function sourceLabel(s: WorldSource): string {
  if (s.title && s.title.length <= 40) return s.title;
  try {
    return new URL(s.uri).hostname.replace(/^www\./, '');
  } catch {
    return s.title.slice(0, 40) || 'source';
  }
}

// ── one run ────────────────────────────────────────────────────────────────

export type BriefRun =
  | { phase: 'idle' }
  | { phase: 'running'; run: string; steps: string[]; memory: boolean | null; startedAt: number }
  | { phase: 'done'; brief: Brief; at: number; memory: boolean | null }
  | { phase: 'failed'; error: string; at: number }
  | { phase: 'stopped'; at: number };

const STEP_WORDS: Record<string, string> = { read: 'Reading your notes', search: 'Searching', write: 'Writing' };

/** One brief event → the next run state (pure; events of other runs are ignored). */
export function briefStep(state: BriefRun, event: WorldEvent, now: number): BriefRun {
  if (state.phase !== 'running' || event.run !== state.run) return state;
  switch (event.kind) {
    case 'started':
      return { ...state, memory: Boolean(event.memory) };
    case 'step': {
      const word = STEP_WORDS[event.tool || ''] || 'Working';
      const line = event.detail ? `${word}: ${event.detail}` : `${word}…`;
      return state.steps[state.steps.length - 1] === line ? state : { ...state, steps: [...state.steps, line].slice(-8) };
    }
    case 'searched':
      return event.ok === false ? { ...state, steps: [...state.steps, 'A search did not work; carrying on.'].slice(-8) } : state;
    case 'done':
      if (event.status === 'stopped') return { phase: 'stopped', at: now };
      if (event.status !== 'done') return { phase: 'failed', error: brainErrorText(event.error, event.detail), at: now };
      {
        const brief = parseBrief(event.text || '', event.sources || []);
        if (!brief.items.length && !brief.plain) return { phase: 'failed', error: brainErrorText('empty'), at: now };
        return { phase: 'done', brief, at: now, memory: state.memory };
      }
    default:
      return state;
  }
}

// ── the day's brief, kept ──────────────────────────────────────────────────

const KEY = 'jarvis-next:world-brief';

export function dayKey(d: Date): string {
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

export function saveBrief(brief: Brief, at: number, memory: boolean | null, storage: Pick<Storage, 'setItem'> | null = safeLocal()): void {
  try {
    storage?.setItem(KEY, JSON.stringify({ day: dayKey(new Date(at)), at, memory, brief }));
  } catch {
    /* not kept */
  }
}

/** Today's brief if one was written today (an older one is not shown as today's). */
export function loadBrief(now: Date, storage: Pick<Storage, 'getItem'> | null = safeLocal()): { brief: Brief; at: number; memory: boolean | null } | null {
  try {
    const raw = storage?.getItem(KEY);
    if (!raw) return null;
    const data = JSON.parse(raw) as { day?: string; at?: number; memory?: boolean | null; brief?: Brief };
    if (data.day !== dayKey(now) || !data.brief || !Array.isArray(data.brief.items) || typeof data.at !== 'number') return null;
    return { brief: data.brief, at: data.at, memory: data.memory ?? null };
  } catch {
    return null;
  }
}

function safeLocal(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}
