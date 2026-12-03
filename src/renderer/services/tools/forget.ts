import { brief, fail, messageOf, ok, type ToolSpec } from './types';

/** `forget` → memory:forget-query (only a clear match is removed; otherwise the brain asks which one). */
export const forget: ToolSpec = {
  name: 'forget',
  description:
    'Remove one saved memory when the user asks you to forget something. Describe the memory in a few English words; ' +
    'only a clear match is removed, otherwise ask them which memory they mean.',
  parameters: {
    type: 'object',
    properties: {
      query: { type: 'string', description: 'Which memory, in a few English words.', maxLength: 300 },
    },
    required: ['query'],
  },
  async run(args, { ipc }) {
    const result = await ipc.invoke('memory:forget-query', { query: String(args.query), mind: 'voice' });
    const message = messageOf(result, '');
    if (result.ok) {
      const gone = typeof result.forgotten === 'string' ? result.forgotten : String(args.query);
      return ok(message || `Forgotten: "${gone}".`, `Forgot: ${brief(gone)}`);
    }
    return fail(message || 'Nothing was forgotten.', 'Nothing was forgotten');
  },
};
