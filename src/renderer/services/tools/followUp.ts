import { brief, fail, messageOf, ok, type ToolSpec } from './types';

/** Tool `follow_up`: IPC memory:follow-up, which stores a promise to raise something later or marks an earlier one done. */
export const followUp: ToolSpec = {
  name: 'follow_up',
  description:
    'Keeps a promise to raise a topic with the user at a later time, for asks like "remind me in 10 minutes" or "ask me tomorrow how it went"; ' +
    'it also closes one that is finished. Accepted times look like "+10m", "+2h", "today 17:00", "tomorrow 09:00", "fri 15:00" or "2026-10-12 10:00". ' +
    'When the user names an event such as an interview, an exam or an appointment, pass event:true with the event\'s own time in "when"; ' +
    'roughly 45 minutes after it you will check in a single time to hear how it went.',
  parameters: {
    type: 'object',
    required: ['what'],
    properties: {
      what: { type: 'string', description: 'One short sentence saying what to come back to.', maxLength: 500 },
      when: { type: 'string', description: 'Optional time to raise it.', maxLength: 40 },
      done: { type: 'boolean', description: 'Optional; true marks an open follow-up as finished rather than adding one.' },
      event: { type: 'boolean', description: 'Optional; true when "what" names an event and "when" is the moment it happens, so it is asked about once afterwards.' },
    },
  },
  async run(args, { ipc }) {
    const what = String(args.what);
    const result = await ipc.invoke('memory:follow-up', {
      what,
      source: 'voice',
      ...(args.when ? { when: String(args.when) } : null),
      ...(args.done === true ? { done: true } : null),
      ...(args.event === true && args.done !== true ? { event: true } : null),
    });
    const message = messageOf(result, '');
    if (result.ok) return ok(message || 'Noted.', args.done === true ? `Closed: ${brief(what)}` : `Follow-up: ${brief(what)}`);
    return fail(message || 'The follow-up was not saved.', 'Follow-up not saved');
  },
};
