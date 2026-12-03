import { brief, fail, messageOf, ok, type ToolSpec } from './types';

/** `follow_up` → memory:follow-up (a promise to bring something up later, or closing one). */
export const followUp: ToolSpec = {
  name: 'follow_up',
  description:
    'Note something to bring up with the user later ("remind me in 10 minutes", "ask me tomorrow how it went"), ' +
    'or close one that is done. Times: "+10m", "+2h", "today 17:00", "tomorrow 09:00", "fri 15:00" or "2026-10-12 10:00".',
  parameters: {
    type: 'object',
    properties: {
      what: { type: 'string', description: 'What to follow up on, as a short sentence.', maxLength: 500 },
      when: { type: 'string', description: 'Optional: when to bring it up.', maxLength: 40 },
      done: { type: 'boolean', description: 'Optional: true to close an open follow-up instead.' },
    },
    required: ['what'],
  },
  async run(args, { ipc }) {
    const what = String(args.what);
    const result = await ipc.invoke('memory:follow-up', {
      what,
      source: 'voice',
      ...(args.when ? { when: String(args.when) } : null),
      ...(args.done === true ? { done: true } : null),
    });
    const message = messageOf(result, '');
    if (result.ok) return ok(message || 'Noted.', args.done === true ? `Closed: ${brief(what)}` : `Follow-up: ${brief(what)}`);
    return fail(message || 'The follow-up was not saved.', 'Follow-up not saved');
  },
};
