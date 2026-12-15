import { fail, ok, type ToolSpec } from './types';

/**
 * `past_conversations` (plan D6) → memory:conversations: earlier conversations grouped by
 * conversation, newest first, for "what did we talk about yesterday / about the trip". No model
 * call. `recall` finds facts; this one answers "when and what about".
 */
const WHEN = ['today', 'yesterday', 'this_week', 'this_month', 'any'] as const;
type When = (typeof WHEN)[number];

const DAY = 24 * 3600 * 1000;

export function windowFor(when: When, now: number): { sinceTs: number; untilTs: number } {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  const midnight = start.getTime();
  if (when === 'today') return { sinceTs: midnight, untilTs: now };
  if (when === 'yesterday') return { sinceTs: midnight - DAY, untilTs: midnight };
  if (when === 'this_week') return { sinceTs: midnight - 6 * DAY, untilTs: now };
  if (when === 'this_month') return { sinceTs: midnight - 29 * DAY, untilTs: now };
  return { sinceTs: 0, untilTs: now };
}

interface Conversation { startedAt?: number; turns?: number; title?: string; topics?: string[]; opening?: string; matches?: { speaker?: string; text?: string }[] }

function line(c: Conversation): string {
  const when = new Date(Number(c.startedAt) || 0).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
  const topics = (c.topics || []).filter(Boolean);
  const about = topics.length ? `about ${topics.join('; ')}` : c.opening ? `opened with "${c.opening}"` : 'no words kept';
  const matches = (c.matches || []).map((m) => `\n    ${m.speaker === 'user' ? 'They' : 'You'}: ${m.text}`).join('');
  return `- ${when} (${Number(c.turns) || 0} lines): ${about}${matches}`;
}

export const pastConversations: ToolSpec = {
  name: 'past_conversations',
  description:
    'Earlier conversations with the user, grouped by conversation, newest first: when they were and what they were about. ' +
    'Use for "what did we talk about yesterday", "when did we discuss the trip". For facts about the user use recall instead.',
  parameters: {
    type: 'object',
    properties: {
      when: { type: 'string', enum: [...WHEN], description: 'Which time (default any).' },
      about: { type: 'string', description: 'Optional words that a line of the conversation must contain.', maxLength: 200 },
    },
  },
  async run(args, { ipc, now }) {
    const when = (WHEN as readonly string[]).includes(String(args.when)) ? (args.when as When) : 'any';
    const about = String(args.about ?? '').trim();
    const res = (await ipc.invoke('memory:conversations', { ...windowFor(when, now()), query: about, limit: 8 })) as { ok?: boolean; items?: Conversation[]; error?: string } | null;
    if (!res || res.ok !== true) return fail('Past conversations could not be read right now.', 'Not available');
    const items = Array.isArray(res.items) ? res.items : [];
    if (!items.length) return ok(about ? `No conversation ${when === 'any' ? '' : `from ${when.replace('_', ' ')} `}mentions "${about}".` : 'No earlier conversations in that time.', 'None found');
    return ok(`${items.length} conversation(s), newest first:\n${items.map(line).join('\n')}`, `${items.length} conversation${items.length === 1 ? '' : 's'}`);
  },
};
