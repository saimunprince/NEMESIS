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

/**
 * `correct_memory` → memory:remember with `corrects` (memory service `remember` → store.supersede).
 * Intelligence plan I2, off by default: main leaves this tool out of the list while the Memory
 * page's "Corrections" switch is off (electron/services/tool-availability.js `withMemoryTools`),
 * and the service refuses the call then.
 */
export const correctMemory: ToolSpec = {
  name: 'correct_memory',
  description:
    'Replace one saved memory with a corrected fact, when the user says something you remembered is wrong or has changed ' +
    '("actually it is blue, not teal"). Describe the old memory in a few English words and give the new fact as one clear ' +
    'sentence in English, in the third person. Only a clear match is replaced, and the old one is kept as history; ' +
    'with no clear match nothing changes, so ask them which memory they mean.',
  parameters: {
    type: 'object',
    properties: {
      old: { type: 'string', description: 'Which saved memory is wrong, in a few English words.', maxLength: 300 },
      text: { type: 'string', description: 'The corrected fact, as one clear sentence.', maxLength: 1000 },
    },
    required: ['old', 'text'],
  },
  async run(args, { ipc }) {
    const text = String(args.text);
    const result = await ipc.invoke('memory:remember', { text, source: 'voice', corrects: String(args.old) });
    const message = messageOf(result, '');
    if (result.ok) return ok(message || `Corrected in memory: "${text}"`, `Corrected: ${brief(text)}`);
    return fail(message || 'Memory did not change anything.', 'Nothing was corrected');
  },
};
