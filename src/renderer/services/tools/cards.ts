import { brief, fail, ok, type ToolSpec } from './types';
import { KINDS, LIMITS, validateCard } from '../../features/cards/schema';

/** The card's data as JSON text, at most this long (the whole card is capped at LIMITS.json). */
export const MAX_DATA_CHARS = 6000;

/** What the brain is told whenever no card was drawn: answer in words, do not try again. */
const IN_WORDS = 'No card was shown. Answer the user in plain words instead, and do not call show_card again for this answer.';

/**
 * `show_card` (plan R5): a small card beside the floating orb or the mouse, for an answer that
 * reads better as a table, a bar chart, a timeline, a flowchart or a short quiz. The brain sends
 * DATA only; the data is checked against a strict schema here and again in main
 * (electron/services/answer-cards-schema.js), and the app's own components draw it. Bad data
 * opens nothing: the brain is told to answer in plain words. Offered only while answer cards are
 * on (electron/services/tool-availability.js).
 */
export const showCard: ToolSpec = {
  name: 'show_card',
  description:
    'Show a small card beside the floating Jarvis or the mouse, without opening the app: a table, a bar chart, a timeline, a flowchart or a short quiz. ' +
    'Use it when the answer is a comparison, numbers, dates, steps or a quiz the user asked for. Send DATA only, as JSON text in "data", never HTML or markup:\n' +
    `- table: {"columns":["Phone","Price"],"rows":[["Pixel 10",699]]}  (1-${LIMITS.table.columns} columns, 1-${LIMITS.table.rows} rows, each row one cell per column; a cell is text or a number)\n` +
    `- bar: {"unit":"USD","bars":[{"label":"Pixel 10","value":699}]}  (1-${LIMITS.bar.bars} bars; unit optional)\n` +
    `- timeline: {"events":[{"when":"Mar 2027","label":"Launch","detail":"optional"}]}  (1-${LIMITS.timeline.events} events)\n` +
    `- flow: {"steps":[{"label":"Boil water","detail":"optional"}]}  (${LIMITS.flow.minSteps}-${LIMITS.flow.steps} steps, in order)\n` +
    `- quiz: {"questions":[{"question":"…","choices":["a","b"],"answer":0,"explain":"optional"}]}  (1-${LIMITS.quiz.questions} questions, ${LIMITS.quiz.minChoices}-${LIMITS.quiz.choices} choices; answer is the number of the right choice, from 0)\n` +
    `Text is short: a column ${LIMITS.table.column} characters, a cell ${LIMITS.table.cell}, a label ${LIMITS.bar.label}. Write it in the user's language. ` +
    'After it shows, say one short line about it; do not read the whole card aloud. If it fails, answer in words.',
  parameters: {
    type: 'object',
    properties: {
      kind: { type: 'string', enum: KINDS, description: 'Which card.' },
      title: { type: 'string', description: 'A short title.', maxLength: LIMITS.title },
      data: { type: 'string', description: 'The card data as JSON text, in the shape for its kind.', maxLength: MAX_DATA_CHARS },
      note: { type: 'string', description: 'Optional one line under the card, such as where the numbers came from.', maxLength: LIMITS.note },
    },
    required: ['kind', 'title', 'data'],
  },
  async run(args, { ipc }) {
    let data: unknown;
    try {
      data = JSON.parse(String(args.data));
    } catch {
      return fail(`"data" is not valid JSON. ${IN_WORDS}`, 'Card data was not valid');
    }
    const checked = validateCard({ kind: args.kind, title: args.title, ...(args.note ? { note: args.note } : null), data });
    if (!checked.ok) return fail(`The card data does not fit the schema: ${checked.error} ${IN_WORDS}`, 'Card data was not valid');
    const res = await ipc.invoke('cards:show', checked.card);
    if (res && res.ok === true) {
      const where = res.anchor === 'orb' ? 'beside the floating Jarvis' : 'beside the mouse pointer';
      return ok(`The card "${checked.card.title}" is on screen ${where}. The user can pin, enlarge, copy or close it. Say one short line about it.`, `Card: ${brief(checked.card.title, 60)}`);
    }
    const code = res && typeof res === 'object' && 'code' in res ? String(res.code || '') : '';
    if (code === 'off') return fail(`Answer cards are turned off in Settings. ${IN_WORDS}`, 'Cards are off');
    if (code === 'locked') return fail(`Jarvis is locked, so nothing is shown. ${IN_WORDS}`, 'Locked');
    if (code === 'invalid') return fail(`The card data does not fit the schema: ${String((res as { message?: string }).message || '')} ${IN_WORDS}`, 'Card data was not valid');
    return fail(`The card could not be shown. ${IN_WORDS}`, 'Card not shown');
  },
};
