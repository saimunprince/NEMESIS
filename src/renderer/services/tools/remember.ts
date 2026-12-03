import { brief, fail, messageOf, ok, type ToolSpec } from './types';

/** `remember` → memory:remember (electron/services/memory/service.js `remember`). */
export const remember: ToolSpec = {
  name: 'remember',
  description:
    'Save one fact about the user in long-term memory, when they ask you to remember something or tell you something worth keeping ' +
    '(a preference, a person in their life, a plan). Write it as one clear sentence in English, in the third person ' +
    '("Their favourite colour is teal."). Never save passwords, codes or card numbers.',
  parameters: {
    type: 'object',
    properties: {
      text: { type: 'string', description: 'The fact, as one clear sentence.', maxLength: 1000 },
      about: { type: 'string', description: 'Optional: the person or thing it is about.', maxLength: 80 },
      pin: { type: 'boolean', description: 'Optional: true to keep it always in mind (use rarely).' },
    },
    required: ['text'],
  },
  async run(args, { ipc }) {
    const text = String(args.text);
    const result = await ipc.invoke('memory:remember', {
      text,
      source: 'voice',
      ...(args.about ? { about: String(args.about) } : null),
      ...(args.pin === true ? { pin: true } : null),
    });
    const message = messageOf(result, '');
    if (result.ok) return ok(message || `Saved to memory: "${text}"`, `Saved: ${brief(text)}`);
    return fail(message || 'Memory did not save it.', 'Memory did not save it');
  },
};
