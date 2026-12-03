import { brief, fail, messageOf, ok, type ToolSpec } from './types';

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
    return ok(text, `Found ${items} ${items === 1 ? 'match' : 'matches'} for "${brief(query, 40)}"`);
  },
};
