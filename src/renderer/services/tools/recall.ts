import { brief, fail, messageOf, ok, type ToolSpec } from './types';

const oneLine = (text: unknown) => String(text ?? '').replace(/\s+/g, ' ').trim();

/**
 * The saved memories (kind "memory", not past conversation lines) whose text is really in what the
 * brain read. The memory service may leave items out of its text when it runs out of room
 * (context.js formatRecall), so an item counts only when its line is there word for word.
 */
export function memoriesIn(items: unknown, text: string): { id: number; text: string }[] {
  if (!Array.isArray(items) || !text) return [];
  const read = oneLine(text);
  const seen = new Set<number>();
  const out: { id: number; text: string }[] = [];
  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const it = item as { kind?: unknown; id?: unknown; text?: unknown };
    const id = Number(it.id);
    const line = oneLine(it.text);
    if (it.kind !== 'memory' || !Number.isInteger(id) || id <= 0 || !line || seen.has(id) || !read.includes(line)) continue;
    seen.add(id);
    out.push({ id, text: line.length > 400 ? `${line.slice(0, 399)}…` : line });
  }
  return out;
}

/** `recall` → memory:recall (memory service `recallHybrid`: word search, plus meaning search when available). */
export const recall: ToolSpec = {
  name: 'recall',
  description:
    'Search long-term memory before you answer anything about the user, their life or earlier conversations ' +
    '("what is my…", "do you remember…"). Give a few English words for what you are looking for.',
  parameters: {
    type: 'object',
    properties: {
      query: { type: 'string', description: 'What to look for, in a few English words.', maxLength: 300 },
    },
    required: ['query'],
  },
  async run(args, { ipc }) {
    const query = String(args.query);
    const result = await ipc.invoke('memory:recall', { query, mind: 'voice', purpose: 'answer' });
    if (!result.ok) return fail(messageOf(result, 'Memory could not be searched.'), 'Memory search failed');
    const items = Array.isArray(result.items) ? result.items.length : 0;
    const text = typeof result.text === 'string' ? result.text.trim() : '';
    if (!items || !text) return ok(`Nothing in memory matches "${query}".`, `Nothing found for "${brief(query, 40)}"`);
    const memories = memoriesIn(result.items, text);
    return { ...ok(text, `Found ${items} ${items === 1 ? 'match' : 'matches'} for "${brief(query, 40)}"`), ...(memories.length ? { memories } : null) };
  },
};
